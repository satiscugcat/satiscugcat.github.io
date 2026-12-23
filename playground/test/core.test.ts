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

test("the running example needs a second iteration, since counter_n comes before wrap", () => {
  const run = new CodeRun(design(COUNTER), new Map([["C1/counter_q", bv(4, 0n)]]), new Map());
  run.finishIteration();
  assert.deepEqual(run.unknown(), ["C1/counter_n"]);
  assert.equal(run.nextState(), null);
  run.run();
  assert.equal(run.iteration, 3); // the last one confirms the fixed point
});

test("the code runner needs three iterations for the feedback example", () => {
  const d = design(FEEDBACK);
  const run = new CodeRun(d, new Map([["C1/counter_q", bv(4, 0n)]]), new Map());
  run.run();
  assert.equal(run.iteration, 4); // three that learn something, one that confirms the fixed point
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
  assert.equal(out.cycle, true);
  // Pins after an undriven wire stay ⊥ too, but that isn't a cycle.
  const undriven = new CircuitRun(flatten(construct(design(`module m(output logic y); logic p, q; assign q = p; assign y = ~q; endmodule`)).lib), new Map(), new Map());
  undriven.run();
  assert.deepEqual([undriven.outcome().undriven, undriven.outcome().cycle], [["w:p.i"], false]);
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

test("reserved words can't be names, and nothing else is reserved", () => {
  const named = (name: string) => `module m(input logic a, output logic y); logic ${name}; assign ${name} = a; assign y = ${name}; endmodule`;
  for (const w of ["before", "table", "cell", "strong", "global", "this"]) assert.match(errorOf(named(w)), /reserved word/, w);
  assert.match(errorOf(named("wire")), /use `logic` instead/);
  for (const w of ["constructor", "toString", "in", "step", "after"]) assert.equal(errorOf(named(w)), "(no error)", w);
  assert.match(errorOf(`module cell(input logic a, output logic y); assign y = a; endmodule`), /reserved word/);
});

test("construction goes into submodules like function calls", () => {
  const c = construct(design(COUNTER));
  const titles = c.steps.map((s) => `${s.path}${s.module}: ${s.title.split(":")[0]}`);
  assert.deepEqual(titles, [
    "top: module top",
    "top: declare digit",
    "top: C1",
    "C1/counter: module counter",
    "C1/counter: declare wrap",
    "C1/counter: declare last, counter_q, counter_n",
    "C1/counter: assign last",
    "C1/counter: assign counter_n",
    "C1/counter: assign wrap",
    "C1/counter: counter_q <= ...",
    "C1/counter: assign count",
    "C1/counter: endmodule",
    "top: endmodule",
  ]);
  for (const s of c.steps.filter((x) => x.ends)) assert.equal(COUNTER.slice(s.span.start, s.span.end), "endmodule");
  // Every instance is built, also when two are of the same module.
  const twice = COUNTER.replace("logic [3:0] digit;", "logic [3:0] digit, other; counter C0(.clk(clock), .limit(digit), .count(other));");
  const paths = construct(design(twice)).steps.map((s) => s.path);
  assert.deepEqual(paths.filter((p, i) => p !== paths[i - 1]), ["", "C0/", "", "C1/", ""]);
  // The clock has no wire.
  assert.ok(!c.lib.modules.get("counter")!.nodes.some((n) => n.kind === "wire" && n.name === "clk"));
});

test("any module can be the top one", () => {
  const top = (name?: string) => check(COUNTER, parse(COUNTER), name);
  assert.equal(top().root, "top");
  assert.equal(top("nothing").root, "top");
  const d = top("counter");
  assert.equal(d.root, "counter");
  // Only the modules that are part of the circuit are built.
  assert.deepEqual([...new Set(construct(d).steps.map((s) => s.module))], ["counter"]);
  // Its inputs are now ours to set, and both ways of running it agree.
  const tables = runBoth(d, new Map([["counter_q", bv(4, 3n)]]), new Map([["limit", bv(4, 3n)]]), 2);
  assert.deepEqual(tables.map((t) => t.get("count")), [bv(4, 3n), bv(4, 0n)]);
});

test("constants are known from the start, as in the tutorial", () => {
  const flat = flatten(construct(design(COUNTER)).lib);
  const run = new CircuitRun(flat, new Map(), new Map());
  const consts = flat.nodes.filter((n) => n.kind === "const");
  assert.equal(consts.length, 3);
  for (const n of consts) assert.ok(run.pins.has(`${n.id}.o`));
});

test("a wire's input pin is the output pin it is snapped onto", () => {
  const flat = flatten(construct(design(COUNTER)).lib);
  const run = new CircuitRun(flat, new Map([["C1/r:counter_q", bv(4, 3n)]]), new Map());
  const same = () => {
    for (const e of flat.edges) {
      if (flat.nodes.find((n) => n.id === e.to.node)!.kind !== "wire") continue;
      assert.deepEqual(run.pins.get(`${e.to.node}.i`), run.pins.get(`${e.from.node}.${e.from.pin}`), e.id);
    }
  };
  same();
  while (run.step()) same();
  assert.ok(run.outcome().complete);
});

test("a second visit to a submodule doesn't report its known ports as missing", () => {
  const run = new CodeRun(design(COUNTER), new Map([["C1/counter_q", bv(4, 0n)]]), new Map());
  run.run();
  const visits = run.events.filter((e) => e.k === "enter" || e.k === "leave");
  assert.equal(visits.length, 6);
  for (const e of visits) assert.deepEqual(e.missing, []);
  assert.deepEqual(visits.map((e) => e.wrote), [["limit"], ["digit"], [], [], [], []]);
});
