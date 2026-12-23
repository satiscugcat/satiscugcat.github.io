// One clock cycle of a circuit, run the way the tutorial's "Execution of
// Circuits" describes: every pin starts at ⊥ except the output pins of the
// registers (the current state), and the pins of input wires (the inputs)
// and of constants. Then rules fill in pins until none applies:
//
//   wire: input pin known, output pin ⊥   -> copy the value across
//   box:  every input pin known, output ⊥ -> compute the output
//
// Pins are the vertices of the circuit and wires its edges. A connection to a
// named wire is its input pin snapped onto an output pin: the two are one pin,
// and get their value together. A connection to a box or a register is an edge
// of its own: the box's input wire, from the pin it reads to the box.
//
// Boxes are strict: one ⊥ input keeps the output ⊥. Registers never pass a
// value through within a cycle: their input pins hold the next state.

import type { Edge, Flat, Node } from "./circuit.ts";
import { inputPins, pinKey } from "./circuit.ts";
import { binary, choose, concat, slice, unary } from "./ops.ts";
import type { BV } from "./values.ts";

type FlatNode = Flat["nodes"][number];

export type Rule =
  | { readonly k: "wire"; readonly node: FlatNode & { kind: "wire" } }
  | { readonly k: "edge"; readonly edge: Edge }
  | { readonly k: "box"; readonly node: FlatNode & { kind: "op" } };

export function ruleTarget(r: Rule): string {
  switch (r.k) {
    case "wire": return `${r.node.id}.o`;
    case "edge": return pinKey(r.edge.to);
    case "box": return `${r.node.id}.o`;
  }
}

/** The output of a box whose inputs are all known. */
export function compute(n: Node & { kind: "op" | "const" }, pins: ReadonlyMap<string, BV>): BV {
  if (n.kind === "const") return n.v;
  const get = (p: string) => pins.get(`${n.id}.${p}`)!;
  switch (n.op.t) {
    case "bin": return binary(n.op.op, get("in0"), get("in1"));
    case "un": return unary(n.op.op, get("in0"));
    case "mux": return choose(get("s"), get("t"), get("f"));
    case "cat": return concat(n.ins.map((_, i) => get(`in${i}`)));
    case "slice": return slice(get("in0"), n.op.hi, n.op.lo);
  }
}

export interface Outcome {
  /** Every pin has a value. */
  readonly complete: boolean;
  /** Input pins nothing is connected to (undriven wires). */
  readonly undriven: readonly string[];
  /** Other pins left ⊥: they come after an undriven one, or after (or on) a combinational cycle. */
  readonly stuck: readonly string[];
  /** Whether there is a combinational cycle: some pins would stay ⊥ even if every pin were driven. */
  readonly cycle: boolean;
}

/** A cycle of a circuit, run one rule at a time. */
export class CircuitRun {
  readonly pins = new Map<string, BV>();
  /** Rules applied so far, in order. */
  readonly applied: Rule[] = [];
  private wave: Rule[] = [];
  private nextWave: Rule[] = [];
  private readonly byId = new Map<string, FlatNode>();
  private readonly edgesFrom = new Map<string, Edge[]>();
  private readonly driven = new Set<string>();

  readonly flat: Flat;
  /** Current value of each register, by node id. */
  readonly state: ReadonlyMap<string, BV>;
  /** Value of each input wire of the root circuit, by node id. */
  readonly inputs: ReadonlyMap<string, BV>;

  constructor(flat: Flat, state: ReadonlyMap<string, BV>, inputs: ReadonlyMap<string, BV>) {
    this.flat = flat;
    this.state = state;
    this.inputs = inputs;
    for (const n of flat.nodes) this.byId.set(n.id, n);
    for (const e of flat.edges) {
      const k = pinKey(e.from);
      const l = this.edgesFrom.get(k);
      if (l) l.push(e);
      else this.edgesFrom.set(k, [e]);
      this.driven.add(pinKey(e.to));
    }
    for (const n of flat.nodes) {
      if (n.kind === "reg") {
        const v = state.get(n.id);
        if (v) this.set(`${n.id}.q`, v);
      }
      if (n.kind === "const") this.set(`${n.id}.o`, n.v);
      if (n.kind === "wire" && n.role === "input" && n.group === "") {
        const v = inputs.get(n.id);
        if (v) {
          // The input pin is outside the circuit; its value is the input's.
          this.pins.set(`${n.id}.i`, v);
          this.set(`${n.id}.o`, v);
        }
      }
    }
    // The first wave: every rule that applies to the starting pins, in circuit order.
    for (const n of flat.nodes) this.consider(this.nodeRule(n), this.wave);
    for (const e of flat.edges) this.consider({ k: "edge", edge: e }, this.wave);
  }

  /** The input wires of the root circuit, which the reader gives values. */
  static inputWires(flat: Flat): (FlatNode & { kind: "wire" })[] {
    return flat.nodes.filter((n): n is FlatNode & { kind: "wire" } => n.kind === "wire" && n.role === "input" && n.group === "");
  }

  static registers(flat: Flat): (FlatNode & { kind: "reg" })[] {
    return flat.nodes.filter((n): n is FlatNode & { kind: "reg" } => n.kind === "reg");
  }

  private nodeRule(n: FlatNode): Rule | null {
    if (n.kind === "wire") return { k: "wire", node: n };
    if (n.kind === "op") return { k: "box", node: n };
    return null;
  }

  applies(r: Rule): boolean {
    if (this.pins.has(ruleTarget(r))) return false;
    switch (r.k) {
      case "wire": return this.pins.has(`${r.node.id}.i`);
      case "edge": return this.pins.has(pinKey(r.edge.from));
      case "box": return inputPins(r.node).every((p) => this.pins.has(`${r.node.id}.${p.pin}`));
    }
  }

  private consider(r: Rule | null, into: Rule[]): void {
    if (r && this.applies(r)) into.push(r);
  }

  /** Gives a pin its value, and the wires' input pins snapped onto it. */
  private set(pin: string, v: BV): void {
    this.pins.set(pin, v);
    for (const e of this.edgesFrom.get(pin) ?? []) if (this.byId.get(e.to.node)!.kind === "wire") this.pins.set(pinKey(e.to), v);
  }

  private fire(r: Rule): void {
    let v: BV;
    switch (r.k) {
      case "wire": v = this.pins.get(`${r.node.id}.i`)!; break;
      case "edge": v = this.pins.get(pinKey(r.edge.from))!; break;
      case "box": v = compute(r.node, this.pins); break;
    }
    const target = ruleTarget(r);
    this.set(target, v);
    this.applied.push(r);
    // What the new value may enable: the wires that start at an output pin,
    // or the box an input pin belongs to.
    const [node, pin] = splitPin(target);
    const n = this.byId.get(node)!;
    const isOutput = (n.kind === "wire" && pin === "o") || ((n.kind === "op" || n.kind === "const") && pin === "o");
    if (isOutput) {
      for (const e of this.edgesFrom.get(target) ?? []) {
        const to = this.byId.get(e.to.node)!;
        this.consider(to.kind === "wire" ? this.nodeRule(to) : { k: "edge", edge: e }, this.nextWave);
      }
    } else {
      this.consider(this.nodeRule(n), this.nextWave);
    }
  }

  private refill(): void {
    this.wave = this.wave.filter((r) => this.applies(r));
    if (this.wave.length === 0) {
      this.wave = this.nextWave.filter((r) => this.applies(r));
      this.nextWave = [];
    }
  }

  /** Applies one rule; returns it, or null at the fixed point. */
  step(): Rule | null {
    this.refill();
    const r = this.wave.shift();
    if (!r) return null;
    this.fire(r);
    return r;
  }

  /** Applies every rule that applies now (one "repeat" of the tutorial's step 2). */
  pass(): Rule[] {
    this.refill();
    const now = this.wave;
    this.wave = [];
    const done: Rule[] = [];
    for (const r of now) {
      if (this.applies(r)) {
        this.fire(r);
        done.push(r);
      }
    }
    return done;
  }

  finished(): boolean {
    this.refill();
    return this.wave.length === 0;
  }

  run(): void {
    while (this.step()) { /* until the fixed point */ }
  }

  /** Every pin of the circuit (except the clock, which has no pins here). */
  allPins(): string[] {
    const out: string[] = [];
    for (const n of this.flat.nodes) {
      for (const p of inputPins(n)) out.push(`${n.id}.${p.pin}`);
      if (n.kind !== "inst") out.push(`${n.id}.${n.kind === "reg" ? "q" : "o"}`);
    }
    return out;
  }

  outcome(): Outcome {
    const undriven: string[] = [];
    const stuck: string[] = [];
    for (const k of this.allPins()) {
      if (this.pins.has(k)) continue;
      const [node, pin] = splitPin(k);
      const n = this.byId.get(node)!;
      const isInputPin = pin !== "o" && pin !== "q";
      if (isInputPin && !this.driven.has(k) && !(n.kind === "wire" && n.role === "input" && n.group === "")) undriven.push(k);
      // A snapped pin is the same pin as the one it is snapped onto.
      else if (!(n.kind === "wire" && pin === "i")) stuck.push(k);
    }
    return { complete: undriven.length === 0 && stuck.length === 0, undriven, stuck, cycle: stuck.length > 0 && this.hasCycle() };
  }

  /** Whether some ⊥ pins wait for each other: peel off the parts that don't wait for any other part that is left. */
  private hasCycle(): boolean {
    const left = new Set(this.flat.nodes.filter((n) => n.kind === "wire" || n.kind === "op").filter((n) => !this.pins.has(`${n.id}.o`)).map((n) => n.id));
    const waits = new Map<string, string[]>();
    for (const e of this.flat.edges) {
      if (left.has(e.to.node) && left.has(e.from.node)) waits.set(e.to.node, [...(waits.get(e.to.node) ?? []), e.from.node]);
    }
    for (let before = -1; before !== left.size;) {
      before = left.size;
      for (const id of [...left]) if (!(waits.get(id) ?? []).some((x) => left.has(x))) left.delete(id);
    }
    return left.size > 0;
  }

  /** The registers' values next cycle, if all are known. */
  nextState(): Map<string, BV> | null {
    const next = new Map<string, BV>();
    for (const r of CircuitRun.registers(this.flat)) {
      const v = this.pins.get(`${r.id}.d`);
      if (!v) return null;
      next.set(r.id, v);
    }
    return next;
  }
}

export function splitPin(key: string): [string, string] {
  const i = key.lastIndexOf(".");
  return [key.slice(0, i), key.slice(i + 1)];
}

/** Explains a rule in words, for the window's status line. */
export function describeRule(r: Rule, pins: ReadonlyMap<string, BV>, name: (node: string) => string): string {
  const v = pins.get(ruleTarget(r));
  const val = v === undefined ? "⊥" : v.value.toString();
  switch (r.k) {
    case "wire":
      return `wire ${name(r.node.id)}: copy ${val} from its input pin to its output pin`;
    case "edge":
      return `wire from ${name(r.edge.from.node)} to ${name(r.edge.to.node)}: copy ${val} from its input pin to its output pin`;
    case "box":
      return `every input of ${name(r.node.id)} is known, so its output is ${val}`;
  }
}
