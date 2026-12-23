// The exercises of "Practice Makes Perfect", and the check of an answer.
//
// The task's text is in the tutorial's Org source; here is what an answer has
// to do. An answer is judged only by what it does: the check runs it from
// random starting states and compares its outputs, cycle by cycle, with what
// the task asks for. Why these exercises: notes/verilog-exercises.org.

import type { Design } from "./check.ts";
import type { Flat } from "./circuit.ts";
import { displayName } from "./circuit.ts";
import { CircuitRun, splitPin } from "./simCircuit.ts";
import { bv, randomBV } from "./values.ts";

export interface Port {
  readonly name: string;
  readonly w: number;
  /** Show its values bit by bit. */
  readonly binary?: boolean;
}

export type Values = Readonly<Record<string, bigint>>;

export interface Cycle {
  readonly in: Values;
  readonly out: Values;
}

/** A module's name, and its ports (without the clock, which is always called clk). */
export interface Shape {
  readonly top: string;
  readonly inputs: readonly Port[];
  readonly outputs: readonly Port[];
}

export interface Exercise extends Shape {
  readonly title: string;
  /** How the reader answers: by building a circuit, or by writing code. */
  readonly answer: "circuit" | "code";
  /** The code the reader starts from. */
  readonly start?: string;
  /** A module whose circuit the reader is shown, with its parts (by id) in a row. */
  readonly figure?: { readonly code: string; readonly row: readonly string[] };
  /** What to do, one part after another. */
  readonly parts: readonly Part[];
}

/** A part whose answer is run and compared with what the task asks for. */
export interface Behaviour {
  /** The module this part asks for, if it isn't the exercise's own. */
  readonly module?: Shape;
  /** How many times to run the answer, each from a random state, and for how long. */
  readonly runs: number;
  readonly cycles: number;
  /** The inputs in a cycle of a run. */
  drive(run: number, cycle: number, random: () => number): Values;
  /** What the outputs should be, given the earlier cycles; an output that is left out can be anything. */
  expect(now: Values, past: readonly Cycle[]): Values;
  /** What is wrong with an answer that did what was expected in every run, if anything. */
  readonly also?: (runs: readonly (readonly Cycle[])[], design: Design | null) => string | null;
  /** What to say about a right answer. */
  readonly done: string;
}

/** A part whose answer is a combinational cycle through the wire `loop`, so running it gives only ⊥. */
export interface Loop {
  readonly loop: string;
  /** What the circuit would make of a value of that wire, if it had one. */
  value(now: bigint): bigint;
  readonly done: string;
}

export type Part = Behaviour | Loop;

/** The module that a part of an exercise asks for. */
export const shapeOf = (ex: Exercise, part: Part): Shape => ("module" in part && part.module) || ex;

/** An input called in that is 0 or 1 at random. */
const coin = (_run: number, _cycle: number, random: () => number): Values => ({ in: random() < 0.5 ? 1n : 0n });

const ONE_LIGHT = new Set([1n, 2n, 4n, 8n]);
/** The lights a cycle after `on`. */
const moveLight = (on: bigint): bigint => ((on << 1n) | (on >> 3n)) & 15n;

/** Inputs for the exercises with a reset: on in the first cycle, and in later runs now and then. */
const reset = (run: number, cycle: number, random: () => number): Values => ({
  rst: cycle === 0 || (run > 0 && random() < 0.1) ? 1n : 0n,
});

/** Outputs that start from `first` after a reset, and otherwise follow from the previous cycle's. */
function afterReset(now: Values, past: readonly Cycle[], first: Values, next: (out: Values) => Values): Values {
  const before = past[past.length - 1];
  // Before the first reset anything goes, and so it does while the reset is on.
  if (!before || now["rst"] === 1n || !past.some((c) => c.in["rst"] === 1n)) return {};
  return before.in["rst"] === 1n ? first : next(before.out);
}

export const EXERCISES: Readonly<Record<string, Exercise>> = {
  addsub: {
    title: "Add or subtract",
    answer: "circuit",
    top: "addsub",
    inputs: [{ name: "a", w: 4 }, { name: "b", w: 4 }, { name: "sub", w: 1 }],
    outputs: [{ name: "y", w: 4 }],
    parts: [
      {
        // Every possible input, in a mixed order.
        runs: 512,
        cycles: 1,
        drive: (run) => {
          const n = BigInt((run * 167 + 91) % 512);
          return { a: n & 15n, b: (n >> 4n) & 15n, sub: n >> 8n };
        },
        expect: (now) => ({ y: (now["sub"] === 1n ? now["a"]! - now["b"]! : now["a"]! + now["b"]!) & 15n }),
        done: "Right! The circuit is the same whichever statement you start with. And both boxes are always there: sub only picks which result you see.",
      },
    ],
  },
  increment: {
    title: "x = x + 1",
    answer: "circuit",
    top: "increment",
    inputs: [],
    outputs: [{ name: "x", w: 4 }],
    parts: [
      {
        loop: "x",
        value: (x) => (x + 1n) & 15n,
        done: "Right, that is what the code says! And x can never get a value.",
      },
      {
        runs: 20,
        cycles: 6,
        drive: () => ({}),
        expect: (_, past) => (past.length ? { x: (past[past.length - 1]!.out["x"]! + 1n) & 15n } : {}),
        done: "Right! The register keeps the old x apart from the new x, so there is no more combinational cycle.",
      },
    ],
  },
  swap: {
    title: "Swap",
    answer: "code",
    top: "swap",
    inputs: [],
    outputs: [{ name: "a", w: 4 }, { name: "b", w: 4 }],
    start: `module swap(input  logic       clk,
            output logic [3:0] a,
            output logic [3:0] b);

endmodule
`,
    figure: {
      code: `module swap(input logic clk, output logic [3:0] a, output logic [3:0] b);
   always_ff @(posedge clk) begin
      a <= b;
      b <= a;
   end
endmodule
`,
      row: ["r:a", "w:a", "r:b", "w:b"],
    },
    parts: [
      {
        runs: 20,
        cycles: 5,
        drive: () => ({}),
        expect: (_, past) => {
          const before = past[past.length - 1]?.out;
          return before ? { a: before["b"]!, b: before["a"]! } : {};
        },
        also: (runs) =>
          runs.every((cs) => cs.every((c) => c.out["a"] === c.out["b"])) ? "a and b always have the same value here, so there is nothing to swap. Each needs a register of its own." : null,
        done: "Right! Remember the swap function in C, which needed a tmp? Both registers take their new values at the same clock edge, so here there is no need for one.",
      },
    ],
  },
  rising: {
    title: "Rising edge",
    answer: "circuit",
    top: "rising",
    inputs: [{ name: "in", w: 1 }],
    outputs: [{ name: "out", w: 1 }],
    parts: [
      {
        runs: 20,
        cycles: 8,
        drive: coin,
        expect: (_, past) => (past.length ? { out: past[past.length - 1]!.in["in"]! } : {}),
        done: "Right! The register remembers in until the next cycle.",
      },
      {
        runs: 20,
        cycles: 8,
        drive: coin,
        expect: (now, past) => (past.length ? { out: now["in"] === 1n && past[past.length - 1]!.in["in"] === 0n ? 1n : 0n } : {}),
        done: "Right! A circuit only knows about the past if a register remembers it.",
      },
    ],
  },
  light: {
    title: "Running light",
    answer: "code",
    top: "light",
    inputs: [{ name: "rst", w: 1 }],
    outputs: [{ name: "on", w: 4, binary: true }],
    start: `module light(input  logic       clk,
             input  logic       rst,
             output logic [3:0] on);

endmodule
`,
    parts: [
      {
        // The registers can start in a state without exactly one light on; then anything goes, for now.
        runs: 40,
        cycles: 12,
        drive: () => ({ rst: 0n }),
        expect: (_, past) => {
          const before = past[past.length - 1]?.out["on"];
          return before !== undefined && ONE_LIGHT.has(before) ? { on: moveLight(before) } : {};
        },
        also: (runs) => (runs.some((cs) => cs.some((c) => ONE_LIGHT.has(c.out["on"]!))) ? null : "There is never exactly one light on."),
        done: "Right! The light moves, as long as exactly one light is on at the start.",
      },
      {
        runs: 40,
        cycles: 12,
        drive: reset,
        expect: (now, past) => afterReset(now, past, { on: 1n }, (out) => ({ on: moveLight(out["on"]!) })),
        done: "Right! Whatever state the registers start in, rst brings the light back to a good one.",
      },
    ],
  },
  digits: {
    title: "Two digits",
    answer: "code",
    top: "two_digits",
    inputs: [{ name: "rst", w: 1 }],
    outputs: [{ name: "tens", w: 4 }, { name: "ones", w: 4 }],
    start: `module digit(input  logic       clk,
             input  logic       rst,
             output logic [3:0] count);

endmodule
`,
    parts: [
      {
        module: { top: "digit", inputs: [{ name: "rst", w: 1 }], outputs: [{ name: "count", w: 4 }] },
        runs: 20,
        cycles: 30,
        drive: reset,
        expect: (now, past) => afterReset(now, past, { count: 0n }, (out) => ({ count: (out["count"]! + 1n) % 10n })),
        done: "Right! That is our counter from before, now with a reset.",
      },
      {
        module: { top: "digit", inputs: [{ name: "rst", w: 1 }, { name: "step", w: 1 }], outputs: [{ name: "count", w: 4 }, { name: "carry", w: 1 }] },
        runs: 20,
        cycles: 60,
        drive: (run, cycle, random) => ({ rst: cycle === 0 || (run > 0 && random() < 0.03) ? 1n : 0n, step: random() < 0.7 ? 1n : 0n }),
        expect: (now, past) => {
          const step = past[past.length - 1]?.in["step"] ?? 0n;
          const { count } = afterReset(now, past, { count: 0n }, (out) => ({ count: (out["count"]! + step) % 10n }));
          return count === undefined ? {} : { count, carry: now["step"] === 1n && count === 9n ? 1n : 0n };
        },
        done: "Right! Now one digit can tell another when to move.",
      },
      {
        runs: 6,
        cycles: 110,
        drive: (run, cycle, random) => (cycle === 0 ? { rst: 1n } : { rst: run > 0 && random() < 0.03 ? 1n : 0n }),
        expect: (now, past) =>
          afterReset(now, past, { tens: 0n, ones: 0n }, (out) => {
            const n = (out["tens"]! * 10n + out["ones"]! + 1n) % 100n;
            return { tens: n / 10n, ones: n % 10n };
          }),
        also: (_, design) => {
          const used = design ? design.modules.get(design.root)!.stmts.flatMap((s) => (s.k === "inst" ? [s.module] : [])) : [];
          return new Set(used).size < used.length ? null : "It counts correctly! Now do it with one module for a digit, instantiated twice.";
        },
        done: "Right! Each instance is a circuit of its own, with its own register.",
      },
    ],
  },
};

export type Verdict =
  | { readonly k: "right"; readonly text: string }
  | { readonly k: "wrong"; readonly text: string }
  /** The outputs differ from what they should be in the last of `cycles`. */
  | { readonly k: "differs"; readonly text: string; readonly cycles: readonly Cycle[]; readonly expected: Values };

/** A repeatable source of random numbers, so that checking the same answer twice says the same. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function bits(w: number): string {
  return `${w} bit${w === 1 ? "" : "s"}`;
}

export function showPort(p: Port, v: bigint): string {
  return p.binary ? v.toString(2).padStart(p.w, "0") : v.toString();
}

function list(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]!}`;
}

/** What is wrong with the circuit's ports, if anything. */
function portProblem(shape: Shape, flat: Flat): string | null {
  const wires = flat.nodes.flatMap((n) => (n.kind === "wire" && n.group === "" && n.role !== "internal" ? [n] : []));
  for (const [role, ports] of [["input", shape.inputs], ["output", shape.outputs]] as const) {
    for (const p of ports) {
      const w = wires.find((x) => x.name === p.name && x.role === role);
      if (!w) return `There should be an ${role} called ${p.name} (${bits(p.w)}).`;
      if (w.w !== p.w) return `${p.name} should be ${bits(p.w)} wide, not ${w.w}.`;
    }
  }
  const extra = wires.find((w) => w.role === "input" && w.name !== "clk" && !shape.inputs.some((p) => p.name === w.name));
  return extra ? `${extra.name} shouldn't be an input: nothing outside gives it a value.` : null;
}

/** Why some pin of a finished cycle has no value. */
function whyUnknown(flat: Flat, run: CircuitRun): string {
  const undriven = [...new Set(run.outcome().undriven.map((k) => displayName(flat, splitPin(k)[0])))];
  return run.outcome().cycle ? "there is a combinational cycle, a loop with no register in it" : `nothing is connected to the input of ${list(undriven)}`;
}

/** Checks an answer that should be a combinational cycle: cuts the loop, and tries every value there. */
function judgeLoop(part: Loop, flat: Flat): Verdict {
  if (CircuitRun.registers(flat).length) return { k: "wrong", text: "There is no register in this code. First build exactly what it says." };
  const x = flat.nodes.flatMap((n) => (n.kind === "wire" && n.group === "" && n.name === part.loop ? [n] : []))[0]!;
  const cut = { ...x, id: `cut:${x.id}`, role: "input" as const };
  const open: Flat = {
    ...flat,
    nodes: [...flat.nodes, cut],
    edges: flat.edges.map((e) => (e.from.node === x.id ? { ...e, from: { node: cut.id, pin: "o" } } : e)),
  };
  for (let v = 0n; v < 1n << BigInt(x.w); v++) {
    const sim = new CircuitRun(open, new Map(), new Map([[cut.id, bv(x.w, v)]]));
    sim.run();
    const got = sim.pins.get(`${x.id}.o`)?.value;
    if (got === undefined) return { k: "wrong", text: `This isn't the circuit yet: ${whyUnknown(open, sim)}.` };
    if (got !== part.value(v)) {
      return { k: "wrong", text: `This isn't the circuit yet. If the output pin of ${x.name} had the value ${v}, its input pin should get ${part.value(v)}, but it gets ${got}.` };
    }
  }
  return { k: "right", text: part.done };
}

/** Checks an answer to a part, given as its circuit (and its code's design, if it was written as code). */
export function judge(ex: Exercise, part: Part, flat: Flat, design: Design | null = null): Verdict {
  const shape = shapeOf(ex, part);
  const problem = portProblem(shape, flat);
  if (problem) return { k: "wrong", text: problem };
  if ("loop" in part) return judgeLoop(part, flat);
  const regs = CircuitRun.registers(flat);
  const ins = CircuitRun.inputWires(flat);
  const outs = shape.outputs.map((p) => ({ p, pin: `${flat.nodes.find((n) => n.kind === "wire" && n.group === "" && n.name === p.name)!.id}.o` }));
  const runs: Cycle[][] = [];
  for (let run = 0; run < part.runs; run++) {
    const rand = random(run + 1);
    let state = new Map(regs.map((r) => [r.id, randomBV(r.w, rand)]));
    // Registers as wide as an output that is shown bit by bit are shown that way too.
    const like = (w: number) => shape.outputs.find((p) => p.binary && p.w === w) ?? { name: "", w };
    const started = regs.map((r) => `${displayName(flat, r.id).replace("'s register", "")} = ${showPort(like(r.w), state.get(r.id)!.value)}`);
    const cycles: Cycle[] = [];
    for (let c = 0; c < part.cycles; c++) {
      const now = part.drive(run, c, rand);
      const sim = new CircuitRun(flat, state, new Map(ins.map((w) => [w.id, bv(w.w, now[w.name] ?? 0n)])));
      sim.run();
      const out: Record<string, bigint> = {};
      for (const { p, pin } of outs) {
        const v = sim.pins.get(pin);
        if (v === undefined) return { k: "wrong", text: `${p.name} stays at ⊥: ${whyUnknown(flat, sim)}.` };
        out[p.name] = v.value;
      }
      const expected = part.expect(now, cycles);
      cycles.push({ in: now, out });
      const bad = shape.outputs.filter((p) => expected[p.name] !== undefined && expected[p.name] !== out[p.name]);
      if (bad.length) {
        const what = list(bad.map((p) => `${p.name} should be ${showPort(p, expected[p.name]!)}, but it is ${showPort(p, out[p.name]!)}`));
        const from = started.length ? ` The registers can start with any value, and here they started with ${list(started)}.` : "";
        return { k: "differs", text: `Not yet. In ${part.cycles === 1 ? "this case" : `cycle ${c}`}, ${what}.${from}`, cycles, expected };
      }
      const next = sim.nextState();
      if (!next) return { k: "wrong", text: `A register's next value stays at ⊥: ${whyUnknown(flat, sim)}.` };
      state = next;
    }
    runs.push(cycles);
  }
  const more = part.also?.(runs, design) ?? null;
  return more === null ? { k: "right", text: part.done } : { k: "wrong", text: more };
}
