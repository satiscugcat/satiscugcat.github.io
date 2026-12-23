// One clock cycle of SystemVerilog code, run the way the tutorial's
// "Execution of SystemVerilog" describes. A table holds what is known: at
// first the inputs and every register (indexed by instance). Then we go
// through the body statement by statement:
//
//  - assign: if the right-hand side can be evaluated, write the left-hand
//    side's value in the table;
//  - <=: if the right-hand side can be evaluated, note the register's update;
//  - an instance: write down the value of every input port we can evaluate,
//    then go through the submodule's body, with the instance name added to
//    the environment; on the way back out, write down every output port the
//    submodule now knows, under the parent's name it is connected to.
//
// One pass through the body is an iteration. Iterations repeat until one
// teaches us nothing new: the fixed point. An expression with a single
// unknown name can't be evaluated (the tutorial's strict ⊥).

import type { Design, TExpr, TModule, TStmt } from "./check.ts";
import type { Span } from "./ast.ts";
import { binary, choose, concat, slice, unary } from "./ops.ts";
import type { BV } from "./values.ts";

/** A name in the table: its instance path and its name, e.g. "C1/" and "counter_q". */
export function key(path: string, name: string): string {
  return path + name;
}

/** A table key as a SystemVerilog hierarchical name: C1.counter_q. */
export function displayKey(k: string): string {
  return k.replace(/\//g, ".");
}

export function evaluate(e: TExpr, get: (name: string) => BV | undefined): BV | undefined {
  switch (e.k) {
    case "ref": return get(e.name);
    case "const": return e.v;
    case "slice": {
      const a = get(e.name);
      return a && slice(a, e.hi, e.lo);
    }
    case "un": {
      const a = evaluate(e.a, get);
      return a && unary(e.op, a);
    }
    case "bin": {
      const a = evaluate(e.a, get);
      const b = evaluate(e.b, get);
      return a && b && binary(e.op, a, b);
    }
    case "cond": {
      const c = evaluate(e.c, get);
      const t = evaluate(e.t, get);
      const f = evaluate(e.e, get);
      return c && t && f && choose(c, t, f);
    }
    case "cat": {
      const parts = e.parts.map((p) => evaluate(p, get));
      return parts.every((p) => p !== undefined) ? concat(parts as BV[]) : undefined;
    }
  }
}

/** The names an expression reads. */
export function reads(e: TExpr, out: Set<string> = new Set()): Set<string> {
  switch (e.k) {
    case "ref": case "slice": out.add(e.name); break;
    case "const": break;
    case "un": reads(e.a, out); break;
    case "bin": reads(e.a, out); reads(e.b, out); break;
    case "cond": reads(e.c, out); reads(e.t, out); reads(e.e, out); break;
    case "cat": for (const p of e.parts) reads(p, out); break;
  }
  return out;
}

interface Frame {
  readonly module: TModule;
  readonly path: string;
  pc: number;
  /** The instance statement in the parent that entered this frame. */
  readonly via: (TStmt & { k: "inst" }) | null;
}

export type Event =
  | { readonly k: "assign" | "nb"; readonly path: string; readonly span: Span; readonly name: string; readonly result: "wrote" | "known" | "unknown"; readonly value?: BV; readonly missing: readonly string[] }
  | { readonly k: "enter"; readonly path: string; readonly span: Span; readonly instance: string; readonly wrote: readonly string[]; readonly missing: readonly string[] }
  | { readonly k: "leave"; readonly path: string; readonly span: Span; readonly instance: string; readonly wrote: readonly string[]; readonly missing: readonly string[] }
  | { readonly k: "iteration"; readonly path: string; readonly span: Span; readonly iteration: number; readonly learned: boolean };

/** Every register of the design, by table key, with its width. */
export function registerKeys(d: Design): Map<string, number> {
  const out = new Map<string, number>();
  const visit = (m: TModule, path: string) => {
    for (const r of m.regs) out.set(key(path, r), m.signals.get(r)!.w);
    for (const s of m.stmts) if (s.k === "inst") visit(d.modules.get(s.module)!, `${path}${s.name.name}/`);
  };
  visit(d.modules.get(d.root)!, "");
  return out;
}

/** The root's inputs that take values (every input but the clock), with widths. */
export function inputKeys(d: Design): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of d.modules.get(d.root)!.ports) if (p.kind === "input" && !p.clock) out.set(p.name, p.w);
  return out;
}

/** A cycle of code, run one statement at a time. */
export class CodeRun {
  readonly table = new Map<string, BV>();
  /** Register updates noted so far, by table key. */
  readonly pending = new Map<string, BV>();
  readonly stack: Frame[] = [];
  iteration = 1;
  private learned = false;
  done = false;
  readonly events: Event[] = [];

  readonly design: Design;
  readonly state: ReadonlyMap<string, BV>;
  readonly inputs: ReadonlyMap<string, BV>;

  constructor(design: Design, state: ReadonlyMap<string, BV>, inputs: ReadonlyMap<string, BV>) {
    this.design = design;
    this.state = state;
    this.inputs = inputs;
    for (const [k, v] of inputs) this.table.set(k, v);
    for (const [k, v] of state) this.table.set(k, v);
    this.stack.push({ module: design.modules.get(design.root)!, path: "", pc: 0, via: null });
  }

  /** Where the next step will be: the frame on top and the statement it is at. */
  get frame(): Frame {
    return this.stack[this.stack.length - 1]!;
  }

  private write(k: string, v: BV): boolean {
    if (this.table.has(k)) return false;
    this.table.set(k, v);
    this.learned = true;
    return true;
  }

  /** Executes one statement (or one entry, exit or end of iteration). */
  step(): Event | null {
    if (this.done) return null;
    const f = this.frame;
    const get = (name: string) => this.table.get(key(f.path, name));
    let ev: Event;
    if (f.pc < f.module.stmts.length) {
      const s = f.module.stmts[f.pc]!;
      f.pc++;
      switch (s.k) {
        case "assign":
        case "nb": {
          const k = key(f.path, s.lhs.name);
          const known = s.k === "assign" ? this.table.get(k) : this.pending.get(k);
          const v = evaluate(s.rhs, get);
          const missing = [...reads(s.rhs)].filter((n) => get(n) === undefined);
          let result: "wrote" | "known" | "unknown";
          if (known !== undefined) result = "known";
          else if (v === undefined) result = "unknown";
          else {
            result = "wrote";
            if (s.k === "assign") this.write(k, v);
            else {
              this.pending.set(k, v);
              this.learned = true;
            }
          }
          ev = { k: s.k, path: f.path, span: s.span, name: s.lhs.name, result, missing, ...(v ? { value: v } : known ? { value: known } : {}) };
          break;
        }
        case "inst": {
          const sub = `${f.path}${s.name.name}/`;
          const wrote: string[] = [];
          const missing: string[] = [];
          for (const c of s.conns) {
            if (c.dir !== "input" || c.clock) continue;
            const v = evaluate(c.expr!, get);
            if (v === undefined) missing.push(c.port);
            else if (this.write(key(sub, c.port), v)) wrote.push(c.port);
          }
          this.stack.push({ module: this.design.modules.get(s.module)!, path: sub, pc: 0, via: s });
          ev = { k: "enter", path: f.path, span: s.span, instance: s.name.name, wrote, missing };
          break;
        }
      }
    } else if (f.via) {
      // Leaving a submodule: copy what it knows of its outputs to the parent.
      this.stack.pop();
      const parent = this.frame;
      const wrote: string[] = [];
      const missing: string[] = [];
      for (const c of f.via.conns) {
        if (c.dir !== "output") continue;
        const v = this.table.get(key(f.path, c.port));
        if (v === undefined) missing.push(c.port);
        else if (this.write(key(parent.path, c.target!.name), v)) wrote.push(c.target!.name);
      }
      ev = { k: "leave", path: parent.path, span: f.via.span, instance: f.via.name.name, wrote, missing };
    } else {
      // The end of the root's body: one iteration done.
      const learned = this.learned;
      ev = { k: "iteration", path: "", span: f.module.span, iteration: this.iteration, learned };
      if (learned) {
        this.iteration++;
        this.learned = false;
        f.pc = 0;
      } else {
        this.done = true;
      }
    }
    this.events.push(ev);
    return ev;
  }

  /** Runs to the end of the current iteration. */
  finishIteration(): void {
    for (;;) {
      const e = this.step();
      if (!e || e.k === "iteration") return;
    }
  }

  run(): void {
    while (this.step()) { /* until the fixed point */ }
  }

  /** Every signal of the design that is still unknown, by table key. */
  unknown(): string[] {
    const out: string[] = [];
    const visit = (m: TModule, path: string) => {
      for (const s of m.signals.values()) {
        if (s.clock) continue;
        if (!this.table.has(key(path, s.name))) out.push(key(path, s.name));
      }
      for (const s of m.stmts) if (s.k === "inst") visit(this.design.modules.get(s.module)!, `${path}${s.name.name}/`);
    };
    visit(this.design.modules.get(this.design.root)!, "");
    return out;
  }

  /** The registers' values next cycle, if every update is known. */
  nextState(): Map<string, BV> | null {
    const next = new Map<string, BV>();
    for (const k of registerKeys(this.design).keys()) {
      const v = this.pending.get(k);
      if (!v) return null;
      next.set(k, v);
    }
    return next;
  }
}
