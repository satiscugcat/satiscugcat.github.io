// Checks a parsed design against the subset's rules and gives every
// expression its width. The rules:
//
//  - Widths are strict: both sides of an assignment, both operands of an
//    arithmetic, bitwise or comparison operator, and both branches of `? :`
//    have the same width; `&&`, `||`, `!` and the condition of `? :` take
//    one-bit operands. Nothing is ever widened or cut, so every accepted
//    program means the same here as in any SystemVerilog tool.
//  - Every signal has at most one driver: one `assign`, one `<=`, or one
//    submodule output. Inputs are driven from outside.
//  - There is one clock. It is an input, used only in `@(posedge ...)` and
//    to connect submodules' clocks; it never appears in an expression.

import type { BinOp, Expr, Module, Name, Range, Span, UnOp } from "./ast.ts";
import { SvError } from "./ast.ts";
import type { BV } from "./values.ts";
import { bv } from "./values.ts";

export type TExpr =
  | { readonly k: "ref"; readonly name: string; readonly w: number; readonly span: Span }
  | { readonly k: "const"; readonly v: BV; readonly text: string; readonly w: number; readonly span: Span }
  | { readonly k: "un"; readonly op: UnOp; readonly a: TExpr; readonly w: number; readonly span: Span }
  | { readonly k: "bin"; readonly op: BinOp; readonly a: TExpr; readonly b: TExpr; readonly w: number; readonly span: Span }
  | { readonly k: "cond"; readonly c: TExpr; readonly t: TExpr; readonly e: TExpr; readonly w: number; readonly span: Span }
  | { readonly k: "cat"; readonly parts: readonly TExpr[]; readonly w: number; readonly span: Span }
  /** Bits hi..lo of a signal, counted from its lowest bit (0). */
  | { readonly k: "slice"; readonly name: string; readonly hi: number; readonly lo: number; readonly label: string; readonly w: number; readonly span: Span };

export interface Signal {
  readonly name: string;
  readonly w: number;
  readonly range: Range;
  readonly kind: "input" | "output" | "logic";
  readonly span: Span;
  /** Whether this input is the module's clock. */
  clock: boolean;
}

export interface TConn {
  readonly port: string;
  readonly dir: "input" | "output";
  readonly w: number;
  readonly clock: boolean;
  /** The expression feeding an input port; null for a clock connection. */
  readonly expr: TExpr | null;
  /** The parent's signal an output port drives. */
  readonly target: Name | null;
  readonly span: Span;
}

export type TStmt =
  | { readonly k: "assign"; readonly lhs: Name; readonly rhs: TExpr; readonly span: Span }
  | { readonly k: "nb"; readonly lhs: Name; readonly rhs: TExpr; readonly span: Span; readonly block: Span }
  | { readonly k: "inst"; readonly module: string; readonly name: Name; readonly conns: readonly TConn[]; readonly span: Span };

export type TItem =
  | { readonly k: "decl"; readonly names: readonly Name[]; readonly w: number; readonly span: Span }
  | { readonly k: "always"; readonly clock: Name; readonly body: readonly (TStmt & { k: "nb" })[]; readonly span: Span }
  | (TStmt & { k: "assign" })
  | (TStmt & { k: "inst" });

export interface TModule {
  readonly name: string;
  readonly nameSpan: Span;
  readonly header: Span;
  readonly span: Span;
  readonly ports: readonly Signal[];
  readonly signals: ReadonlyMap<string, Signal>;
  /** In source order, for building the circuit one statement at a time. */
  readonly items: readonly TItem[];
  /** assign, <= and instance statements in source order, for running the code. */
  readonly stmts: readonly TStmt[];
  /** Names assigned with <=: the module's registers. */
  readonly regs: readonly string[];
  readonly clock: string | null;
  /** Signals some expression of the module reads. */
  readonly read: ReadonlySet<string>;
}

export interface Design {
  readonly src: string;
  readonly modules: ReadonlyMap<string, TModule>;
  readonly root: string;
  readonly warnings: readonly SvError[];
}

function widthOf(r: Range): number {
  return r.msb - r.lsb + 1;
}

function bits(w: number): string {
  return `${w} bit${w === 1 ? "" : "s"}`;
}

function describe(src: string, e: Expr | TExpr): string {
  const text = src.slice(e.span.start, e.span.end).replace(/\s+/g, " ");
  return text.length > 24 ? text.slice(0, 21) + "..." : text;
}

const SAME_WIDTH: ReadonlySet<BinOp> = new Set(["*", "+", "-", "&", "^", "|"]);
const COMPARE: ReadonlySet<BinOp> = new Set(["<", "<=", ">", ">=", "==", "!="]);
const LOGICAL: ReadonlySet<BinOp> = new Set(["&&", "||"]);

interface ModuleScope {
  readonly signals: ReadonlyMap<string, Signal>;
}

class Checker {
  private readonly warnings: SvError[] = [];
  private readonly parsed = new Map<string, Module>();
  private readonly done = new Map<string, TModule>();
  private readonly inProgress = new Set<string>();

  private readonly src: string;

  constructor(src: string, mods: readonly Module[]) {
    this.src = src;
    for (const m of mods) {
      if (this.parsed.has(m.name.name)) throw new SvError(`there are two modules named ${m.name.name}`, m.name.span);
      this.parsed.set(m.name.name, m);
    }
  }

  run(top?: string): Design {
    for (const name of this.parsed.keys()) this.module(name, null);
    // The top module is the chosen one, or else a module no other module instantiates (the last one, if several).
    const used = new Set<string>();
    for (const m of this.done.values()) for (const s of m.stmts) if (s.k === "inst") used.add(s.module);
    const roots = [...this.parsed.keys()].filter((n) => !used.has(n));
    const root = top !== undefined && this.done.has(top) ? top : roots[roots.length - 1];
    if (root === undefined) throw new SvError("every module is instantiated by another one", { start: 0, end: 0 });
    return { src: this.src, modules: this.done, root, warnings: this.warnings };
  }

  private module(name: string, usedAt: Span | null): TModule {
    const ready = this.done.get(name);
    if (ready) return ready;
    const mod = this.parsed.get(name);
    if (!mod) throw new SvError(`there is no module named ${name}`, usedAt ?? { start: 0, end: 0 });
    if (this.inProgress.has(name)) {
      throw new SvError(`module ${name} contains itself, which would make an infinite circuit`, usedAt ?? mod.name.span);
    }
    this.inProgress.add(name);

    const signals = new Map<string, Signal>();
    const ports: Signal[] = [];
    const declare = (n: Name, range: Range, kind: Signal["kind"]): Signal => {
      if (signals.has(n.name)) throw new SvError(`${n.name} is declared twice`, n.span);
      const s: Signal = { name: n.name, w: widthOf(range), range, kind, span: n.span, clock: false };
      signals.set(n.name, s);
      return s;
    };
    for (const p of mod.ports) ports.push(declare(p.name, p.range, p.dir));
    for (const it of mod.items) if (it.kind === "decl") for (const n of it.names) declare(n, it.range, "logic");
    const scope: ModuleScope = { signals };

    // The clock: every @(posedge X) and every submodule clock connection must name the same input.
    let clock: string | null = null;
    const useClock = (n: Name) => {
      const s = signals.get(n.name);
      if (!s) throw new SvError(`${n.name} isn't declared`, n.span);
      if (s.kind !== "input" || s.w !== 1) {
        throw new SvError(`the clock must be a one-bit input of ${name}; ${n.name} isn't`, n.span);
      }
      if (clock !== null && clock !== n.name) {
        throw new SvError(`a module has one clock here: ${name} already uses ${clock}`, n.span);
      }
      clock = n.name;
      s.clock = true;
    };
    for (const it of mod.items) if (it.kind === "always") useClock(it.clock);

    const drivers = new Map<string, Span>();
    const drive = (n: Name) => {
      const s = signals.get(n.name);
      if (!s) throw new SvError(`${n.name} isn't declared`, n.span);
      if (s.kind === "input") throw new SvError(`${n.name} is an input: it is driven from outside ${name}`, n.span);
      if (drivers.has(n.name)) {
        throw new SvError(`${n.name} already has a driver: an input pin can only be connected to one output`, n.span);
      }
      drivers.set(n.name, n.span);
    };

    const items: TItem[] = [];
    const stmts: TStmt[] = [];
    const regs: string[] = [];
    for (const it of mod.items) {
      switch (it.kind) {
        case "decl":
          items.push({ k: "decl", names: it.names, w: widthOf(it.range), span: it.span });
          break;
        case "assign": {
          drive(it.lhs);
          const lhs = signals.get(it.lhs.name)!;
          const rhs = this.expr(scope, it.rhs);
          this.sameWidth(lhs.w, rhs, `${it.lhs.name} is ${bits(lhs.w)}`, it.rhs);
          const s = { k: "assign" as const, lhs: it.lhs, rhs, span: it.span };
          items.push(s);
          stmts.push(s);
          break;
        }
        case "always": {
          const body: (TStmt & { k: "nb" })[] = [];
          for (const nb of it.body) {
            drive(nb.lhs);
            const lhs = signals.get(nb.lhs.name)!;
            const rhs = this.expr(scope, nb.rhs);
            this.sameWidth(lhs.w, rhs, `${nb.lhs.name} is ${bits(lhs.w)}`, nb.rhs);
            const s = { k: "nb" as const, lhs: nb.lhs, rhs, span: nb.span, block: it.span };
            body.push(s);
            stmts.push(s);
            regs.push(nb.lhs.name);
          }
          items.push({ k: "always", clock: it.clock, body, span: it.span });
          break;
        }
        case "inst": {
          const sub = this.module(it.module.name, it.module.span);
          const seen = new Set<string>();
          const conns: TConn[] = [];
          for (const c of it.conns) {
            const port = sub.ports.find((p) => p.name === c.port.name);
            if (!port) throw new SvError(`${sub.name} has no port named ${c.port.name}`, c.port.span);
            if (seen.has(c.port.name)) throw new SvError(`${c.port.name} is connected twice`, c.port.span);
            seen.add(c.port.name);
            // A port that is the submodule's clock, or that it never reads and
            // that is connected to this module's clock (a clock port of a
            // module without registers), is a clock connection.
            const unusedClock =
              !port.clock && port.kind === "input" && port.w === 1 && !sub.read.has(port.name) &&
              c.expr.kind === "ref" && clock !== null && c.expr.name === clock;
            if (unusedClock) port.clock = true;
            if (port.clock) {
              if (c.expr.kind !== "ref") {
                throw new SvError(`${c.port.name} is ${sub.name}'s clock: connect it to this module's clock input`, c.expr.span);
              }
              useClock({ name: c.expr.name, span: c.expr.span });
              conns.push({ port: port.name, dir: "input", w: 1, clock: true, expr: null, target: null, span: c.span });
            } else if (port.kind === "input") {
              const e = this.expr(scope, c.expr);
              this.sameWidth(port.w, e, `port ${port.name} is ${bits(port.w)}`, c.expr);
              conns.push({ port: port.name, dir: "input", w: port.w, clock: false, expr: e, target: null, span: c.span });
            } else {
              if (c.expr.kind !== "ref") {
                throw new SvError(
                  `${port.name} is an output of ${sub.name}: connect it to a whole signal of this module, which it then drives`,
                  c.expr.span,
                );
              }
              const t: Name = { name: c.expr.name, span: c.expr.span };
              drive(t);
              const ts = signals.get(t.name)!;
              if (ts.w !== port.w) {
                throw new SvError(`port ${port.name} is ${bits(port.w)}, but ${t.name} is ${bits(ts.w)}`, c.expr.span);
              }
              conns.push({ port: port.name, dir: "output", w: port.w, clock: false, expr: null, target: t, span: c.span });
            }
          }
          const missing = sub.ports.filter((p) => !seen.has(p.name)).map((p) => p.name);
          if (missing.length > 0) {
            throw new SvError(`connect every port of ${sub.name}: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing`, it.name.span);
          }
          const s = { k: "inst" as const, module: sub.name, name: it.name, conns, span: it.span };
          if (signals.has(it.name.name)) throw new SvError(`${it.name.name} is already the name of a signal`, it.name.span);
          if (stmts.some((o) => o.k === "inst" && o.name.name === it.name.name)) {
            throw new SvError(`there are two instances named ${it.name.name}`, it.name.span);
          }
          items.push(s);
          stmts.push(s);
          break;
        }
      }
    }

    // A clock can't be used as data.
    if (clock !== null) {
      const c = clock;
      const uses = (e: TExpr): boolean => {
        switch (e.k) {
          case "ref": return e.name === c;
          case "slice": return e.name === c;
          case "const": return false;
          case "un": return uses(e.a);
          case "bin": return uses(e.a) || uses(e.b);
          case "cond": return uses(e.c) || uses(e.t) || uses(e.e);
          case "cat": return e.parts.some(uses);
        }
      };
      for (const s of stmts) {
        const es: TExpr[] = s.k === "inst" ? s.conns.flatMap((x) => (x.expr ? [x.expr] : [])) : [s.rhs];
        for (const e of es) {
          if (uses(e)) {
            throw new SvError(`${c} is the clock: it can only be used in @(posedge ${c}) and to connect submodules' clocks`, e.span);
          }
        }
      }
    }

    for (const s of signals.values()) {
      if (s.kind !== "input" && !drivers.has(s.name)) {
        this.warnings.push(new SvError(`${s.name} is never driven, so it will stay ⊥`, s.span));
      }
    }

    const t: TModule = {
      name, nameSpan: mod.name.span, header: mod.header, span: mod.span,
      ports, signals, items, stmts, regs, clock, read: readSet(stmts),
    };
    this.inProgress.delete(name);
    this.done.set(name, t);
    return t;
  }

  private sameWidth(w: number, e: TExpr, what: string, at: Expr): void {
    if (e.w !== w) {
      throw new SvError(`${what}, but \`${describe(this.src, at)}\` is ${bits(e.w)}: widths must match exactly`, at.span);
    }
  }

  expr(scope: ModuleScope, e: Expr): TExpr {
    switch (e.kind) {
      case "ref": {
        const s = scope.signals.get(e.name);
        if (!s) throw new SvError(`${e.name} isn't declared`, e.span);
        return { k: "ref", name: e.name, w: s.w, span: e.span };
      }
      case "num":
        return { k: "const", v: bv(e.width, e.value), text: e.text, w: e.width, span: e.span };
      case "select": {
        const s = scope.signals.get(e.target.name);
        if (!s) throw new SvError(`${e.target.name} isn't declared`, e.target.span);
        if (e.msb > s.range.msb || e.lsb < s.range.lsb) {
          throw new SvError(`${e.target.name} only has bits ${s.range.msb} down to ${s.range.lsb}`, e.span);
        }
        const label = e.msb === e.lsb ? `[${e.msb}]` : `[${e.msb}:${e.lsb}]`;
        return {
          k: "slice", name: s.name, hi: e.msb - s.range.lsb, lo: e.lsb - s.range.lsb, label,
          w: e.msb - e.lsb + 1, span: e.span,
        };
      }
      case "unary": {
        const a = this.expr(scope, e.arg);
        if (e.op === "!" && a.w !== 1) {
          throw new SvError(`\`!\` takes one bit, but \`${describe(this.src, e.arg)}\` is ${bits(a.w)}: use \`~\` for every bit`, e.arg.span);
        }
        return { k: "un", op: e.op, a, w: a.w, span: e.span };
      }
      case "binary": {
        const a = this.expr(scope, e.left);
        const b = this.expr(scope, e.right);
        if (LOGICAL.has(e.op)) {
          for (const [x, src] of [[a, e.left], [b, e.right]] as const) {
            if (x.w !== 1) {
              throw new SvError(`\`${e.op}\` takes one-bit operands, but \`${describe(this.src, src)}\` is ${bits(x.w)}`, src.span);
            }
          }
          return { k: "bin", op: e.op, a, b, w: 1, span: e.span };
        }
        if (e.op === "<<" || e.op === ">>") return { k: "bin", op: e.op, a, b, w: a.w, span: e.span };
        if (a.w !== b.w) {
          throw new SvError(
            `both sides of \`${e.op}\` must have the same width: \`${describe(this.src, e.left)}\` is ${bits(a.w)}, ` +
              `\`${describe(this.src, e.right)}\` is ${bits(b.w)}`,
            e.span,
          );
        }
        if (COMPARE.has(e.op)) return { k: "bin", op: e.op, a, b, w: 1, span: e.span };
        if (SAME_WIDTH.has(e.op)) return { k: "bin", op: e.op, a, b, w: a.w, span: e.span };
        throw new SvError(`unknown operator ${e.op}`, e.span);
      }
      case "cond": {
        const c = this.expr(scope, e.cond);
        if (c.w !== 1) {
          throw new SvError(`the condition of \`? :\` must be one bit, but \`${describe(this.src, e.cond)}\` is ${bits(c.w)}`, e.cond.span);
        }
        const t = this.expr(scope, e.then);
        const f = this.expr(scope, e.else);
        if (t.w !== f.w) {
          throw new SvError(
            `both branches of \`? :\` must have the same width: \`${describe(this.src, e.then)}\` is ${bits(t.w)}, ` +
              `\`${describe(this.src, e.else)}\` is ${bits(f.w)}`,
            e.span,
          );
        }
        return { k: "cond", c, t, e: f, w: t.w, span: e.span };
      }
      case "concat": {
        const parts = e.parts.map((p) => this.expr(scope, p));
        const w = parts.reduce((n, p) => n + p.w, 0);
        if (w > 64) throw new SvError("widths go up to 64 here", e.span);
        return { k: "cat", parts, w, span: e.span };
      }
    }
  }
}

function readSet(stmts: readonly TStmt[]): Set<string> {
  const out = new Set<string>();
  const visit = (e: TExpr): void => {
    switch (e.k) {
      case "ref": case "slice": out.add(e.name); break;
      case "const": break;
      case "un": visit(e.a); break;
      case "bin": visit(e.a); visit(e.b); break;
      case "cond": visit(e.c); visit(e.t); visit(e.e); break;
      case "cat": e.parts.forEach(visit); break;
    }
  };
  for (const s of stmts) {
    if (s.k === "inst") for (const c of s.conns) { if (c.expr) visit(c.expr); }
    else visit(s.rhs);
  }
  return out;
}

/** Checks a design. `top` names its top module; if there is no such module, one is picked. */
export function check(src: string, mods: readonly Module[], top?: string): Design {
  return new Checker(src, mods).run(top);
}

/** Checks one expression against a table of signal widths (for the circuit editor). */
export function checkExpr(src: string, e: Expr, widths: ReadonlyMap<string, number>): TExpr {
  const signals = new Map<string, Signal>();
  for (const [name, w] of widths) {
    signals.set(name, { name, w, range: { msb: w - 1, lsb: 0 }, kind: "logic", span: { start: 0, end: 0 }, clock: false });
  }
  return new Checker(src, []).expr({ signals }, e);
}
