import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser.ts";
import { check } from "../src/check.ts";
import type { Design } from "../src/check.ts";
import { construct } from "../src/construct.ts";
import { flatten } from "../src/circuit.ts";
import { CircuitRun } from "../src/simCircuit.ts";
import { CodeRun, registerKeys, inputKeys } from "../src/simSV.ts";
import { bv } from "../src/values.ts";
import type { BV } from "../src/values.ts";
import { SvError } from "../src/ast.ts";
import { COUNTER, FEEDBACK, COMB_CYCLE, TOGGLE } from "./examples.ts";

function design(src: string): Design {
  return check(src, parse(src));
}

function errorOf(src: string): string {
  try {
    design(src);
  } catch (e) {
    if (e instanceof SvError) return e.message;
    throw e;
  }
  return "(no error)";
}

/** Register key "C1/counter_q" -> register node id "C1/r:counter_q". */
function regNode(k: string): string {
  const i = k.lastIndexOf("/");
  return k.slice(0, i + 1) + "r:" + k.slice(i + 1);
}

/** Runs n cycles with both engines from the given state; returns each cycle's table. */
function runBoth(d: Design, state: Map<string, BV>, inputs: Map<string, BV>, cycles: number) {
  const flat = flatten(construct(d).lib);
  const tables: Map<string, BV>[] = [];
  let s = state;
  for (let i = 0; i < cycles; i++) {
    const code = new CodeRun(d, s, inputs);
    code.run();
    const circ = new CircuitRun(flat, new Map([...s].map(([k, v]) => [regNode(k), v])), new Map([...inputs].map(([k, v]) => [`w:${k}`, v])));
    circ.run();
    // Every named signal has the same value in both.
    for (const [k, v] of code.table) {
      const i2 = k.lastIndexOf("/");
      const wire = k.slice(0, i2 + 1) + "w:" + k.slice(i2 + 1);
      assert.deepEqual(circ.pins.get(`${wire}.o`), v, `cycle ${i}: ${k}`);
    }
    assert.equal(code.unknown().length, 0, `cycle ${i}: unknown ${code.unknown().join(", ")}`);
    assert.ok(circ.outcome().complete);
    tables.push(code.table);
    const next = code.nextState();
    assert.ok(next);
    const cnext = circ.nextState();
    assert.ok(cnext);
    for (const [k, v] of next) assert.deepEqual(cnext.get(regNode(k)), v);
    s = next;
  }
  return tables;
}

test("the tutorial's counter counts 0..9 and wraps", () => {
  const d = design(COUNTER);
  assert.equal(d.root, "top");
  assert.deepEqual([...registerKeys(d)], [["C1/counter_q", 4]]);
  assert.deepEqual([...inputKeys(d)], []);
  const tables = runBoth(d, new Map([["C1/counter_q", bv(4, 0n)]]), new Map(), 12);
  const digits = tables.map((t) => Number(t.get("digit")!.value));
  assert.deepEqual(digits, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1]);
});

test("a counter started above its limit counts up and wraps through 15", () => {
  const d = design(COUNTER);
  const tables = runBoth(d, new Map([["C1/counter_q", bv(4, 13n)]]), new Map(), 5);
  assert.deepEqual(tables.map((t) => Number(t.get("digit")!.value)), [13, 14, 15, 0, 1]);
});

test("feedback through a submodule is not a combinational cycle", () => {
  const d = design(FEEDBACK);
  const tables = runBoth(d, new Map([["C1/counter_q", bv(4, 0n)]]), new Map(), 8);
  assert.deepEqual(tables.map((t) => Number(t.get("digit")!.value)), [0, 1, 2, 3, 4, 5, 0, 1]);
});

test("the code runner needs two iterations for the feedback example", () => {
  const d = design(FEEDBACK);
  const run = new CodeRun(d, new Map([["C1/counter_q", bv(4, 0n)]]), new Map());
  run.run();
  assert.equal(run.iteration, 3); // two that learn something, one that confirms the fixed point
});

test("a combinational cycle leaves pins at ⊥ in both engines", () => {
  const d = design(COMB_CYCLE);
  const inputs = new Map([["a", bv(4, 1n)]]);
  const code = new CodeRun(d, new Map(), inputs);
  code.run();
  assert.deepEqual(code.unknown().sort(), ["p", "q", "y"]);
  const circ = new CircuitRun(flatten(construct(d).lib), new Map(), new Map([["w:a", bv(4, 1n)]]));
  circ.run();
  const out = circ.outcome();
  assert.equal(out.complete, false);
  assert.equal(out.undriven.length, 0);
  assert.ok(out.stuck.includes("w:y.o"));
});

test("reset works from either state of the toggle", () => {
  const d = design(TOGGLE);
  for (const q of [0n, 1n]) {
    const run = new CodeRun(d, new Map([["q", bv(1, q)]]), new Map([["rst", bv(1, 1n)]]));
    run.run();
    assert.deepEqual(run.nextState()!.get("q"), bv(1, 0n));
  }
});

test("width rules are strict", () => {
  assert.match(errorOf(`module m(input logic [3:0] a, output logic [3:0] y); assign y = a + 1'b1; endmodule`), /same width/);
  assert.match(errorOf(`module m(input logic [3:0] a, output logic [4:0] y); assign y = a; endmodule`), /widths must match/);
  assert.match(errorOf(`module m(input logic [3:0] a, output logic y); assign y = a ? 1'b1 : 1'b0; endmodule`), /condition/);
  assert.match(errorOf(`module m(input logic [3:0] a, output logic [3:0] y); assign y = a + 1; endmodule`), /give this number a width/);
  assert.equal(errorOf(`module m(input logic [3:0] a, output logic y); assign y = a == 4'd3; endmodule`), "(no error)");
});

test("single drivers, the clock, and the subset's edges", () => {
  assert.match(errorOf(`module m(input logic a, output logic y); assign y = a; assign y = a; endmodule`), /already has a driver/);
  assert.match(errorOf(`module m(input logic a, output logic y); assign a = y; endmodule`), /is an input/);
  assert.match(
    errorOf(`module m(input logic clk, output logic y); always_ff @(posedge clk) y <= clk; endmodule`),
    /is the clock/,
  );
  assert.match(errorOf(`module m(input logic a, output logic y); always @(a) y = a; endmodule`), /isn't part of the tutorial's subset/);
  assert.match(errorOf(`module m(input logic a, output logic y); logic b = a; endmodule`), /initial values/);
  assert.match(errorOf(`module m(input logic clk, output logic y); always_ff @(posedge clk) y = 1'b0; endmodule`), /blocking/);
  assert.match(errorOf(COUNTER.replace(".limit(4'd9), ", "")), /limit is missing/);
});

test("construction makes one step per statement", () => {
  const c = construct(design(COUNTER));
  const titles = c.steps.map((s) => `${s.module}: ${s.title.split(":")[0]}`);
  assert.deepEqual(titles, [
    "counter: module counter",
    "counter: declare wrap",
    "counter: declare last, counter_q, counter_n",
    "counter: assign last",
    "counter: assign wrap",
    "counter: assign counter_n",
    "counter: counter_q <= ...",
    "counter: assign counter",
    "top: module top",
    "top: declare digit",
    "top: C1",
  ]);
  // The clock has no wire.
  assert.ok(!c.lib.modules.get("counter")!.nodes.some((n) => n.kind === "wire" && n.name === "clk"));
});
