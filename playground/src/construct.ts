// Builds the circuit of a checked design one statement at a time, as the
// tutorial's "Sequential Circuit Construction" describes: a declaration makes
// wires, an `assign` makes the expression's boxes and connects their output to
// the input pin of the assigned wire, a `<=` puts a register in between, and
// an instance makes a box whose pins connect to the parent's wires.

import type { Span } from "./ast.ts";
import type { Circuit, Edge, Library, Node, PinRef } from "./circuit.ts";
import type { Design, TExpr, TModule } from "./check.ts";

export interface Step {
  readonly module: string;
  /** The code this step reads. */
  readonly span: Span;
  readonly title: string;
  readonly nodes: readonly string[];
  readonly edges: readonly string[];
}

export interface Construction {
  readonly lib: Library;
  readonly steps: readonly Step[];
}

/** The id of the wire for a signal, in its module's circuit. */
export function wireId(name: string): string {
  return `w:${name}`;
}

class Builder {
  readonly nodes: Node[] = [];
  readonly edges: Edge[] = [];
  private stepNodes: string[] = [];
  private stepEdges: string[] = [];
  private count = 0;

  private readonly step: () => number;

  constructor(step: () => number) {
    this.step = step;
  }

  begin(): void {
    this.stepNodes = [];
    this.stepEdges = [];
  }

  end(): { nodes: string[]; edges: string[] } {
    return { nodes: this.stepNodes, edges: this.stepEdges };
  }

  add(n: Node): void {
    this.nodes.push(n);
    this.stepNodes.push(n.id);
  }

  connect(from: PinRef, to: PinRef, w: number, span: Span): void {
    const e: Edge = { id: `e${this.count++}`, from, to, w, origin: this.step(), span };
    this.edges.push(e);
    this.stepEdges.push(e.id);
  }

  fresh(prefix: string): string {
    return `${prefix}${this.count++}`;
  }

  /** Builds the boxes of an expression and returns the output pin carrying its value. */
  expr(e: TExpr): PinRef {
    const origin = this.step();
    const span = e.span;
    switch (e.k) {
      case "ref":
        return { node: wireId(e.name), pin: "o" };
      case "const": {
        const id = this.fresh("k");
        this.add({ kind: "const", id, v: e.v, text: e.text, origin, span });
        return { node: id, pin: "o" };
      }
      case "slice": {
        const id = this.fresh("op");
        this.add({ kind: "op", id, op: { t: "slice", hi: e.hi, lo: e.lo, label: e.label }, ins: [this.width(e.name)], w: e.w, origin, span });
        this.connect({ node: wireId(e.name), pin: "o" }, { node: id, pin: "in0" }, this.width(e.name), span);
        return { node: id, pin: "o" };
      }
      case "un": {
        const a = this.expr(e.a);
        const id = this.fresh("op");
        this.add({ kind: "op", id, op: { t: "un", op: e.op }, ins: [e.a.w], w: e.w, origin, span });
        this.connect(a, { node: id, pin: "in0" }, e.a.w, span);
        return { node: id, pin: "o" };
      }
      case "bin": {
        const a = this.expr(e.a);
        const b = this.expr(e.b);
        const id = this.fresh("op");
        this.add({ kind: "op", id, op: { t: "bin", op: e.op }, ins: [e.a.w, e.b.w], w: e.w, origin, span });
        this.connect(a, { node: id, pin: "in0" }, e.a.w, span);
        this.connect(b, { node: id, pin: "in1" }, e.b.w, span);
        return { node: id, pin: "o" };
      }
      case "cond": {
        const c = this.expr(e.c);
        const t = this.expr(e.t);
        const f = this.expr(e.e);
        const id = this.fresh("op");
        this.add({ kind: "op", id, op: { t: "mux" }, ins: [e.w, e.w, 1], w: e.w, origin, span });
        this.connect(t, { node: id, pin: "t" }, e.w, span);
        this.connect(f, { node: id, pin: "f" }, e.w, span);
        this.connect(c, { node: id, pin: "s" }, 1, span);
        return { node: id, pin: "o" };
      }
      case "cat": {
        const parts = e.parts.map((p) => this.expr(p));
        const id = this.fresh("op");
        this.add({ kind: "op", id, op: { t: "cat", n: parts.length }, ins: e.parts.map((p) => p.w), w: e.w, origin, span });
        parts.forEach((p, i) => this.connect(p, { node: id, pin: `in${i}` }, e.parts[i]!.w, span));
        return { node: id, pin: "o" };
      }
    }
  }

  widths = new Map<string, number>();
  private width(name: string): number {
    return this.widths.get(name)!;
  }
}

export function construct(design: Design): Construction {
  const steps: Step[] = [];
  const modules = new Map<string, Circuit>();
  // Modules in the order they appear in the code.
  const order = [...design.modules.values()].sort((a, b) => a.span.start - b.span.start);
  for (const m of order) modules.set(m.name, constructModule(design, m, steps));
  return { lib: { modules, root: design.root }, steps };
}

function constructModule(design: Design, m: TModule, steps: Step[]): Circuit {
  const b = new Builder(() => steps.length);
  for (const s of m.signals.values()) b.widths.set(s.name, s.w);
  const push = (span: Span, title: string) => {
    const made = b.end();
    steps.push({ module: m.name, span, title, ...made });
  };

  // The header: a wire for every port, except the clock, which is drawn as the
  // triangle on each register.
  b.begin();
  for (const p of m.ports) {
    if (p.clock) continue;
    b.add({ kind: "wire", id: wireId(p.name), name: p.name, w: p.w, role: p.kind === "input" ? "input" : "output", origin: steps.length, span: p.span });
  }
  const clock = m.ports.find((p) => p.clock);
  push(
    m.header,
    `module ${m.name}: a wire for each port` + (clock ? ` (${clock.name} is the clock, drawn as the triangle on registers)` : ""),
  );

  for (const it of m.items) {
    b.begin();
    switch (it.k) {
      case "decl":
        for (const n of it.names) {
          b.add({ kind: "wire", id: wireId(n.name), name: n.name, w: it.w, role: "internal", origin: steps.length, span: n.span });
        }
        push(it.span, `declare ${it.names.map((n) => n.name).join(", ")}: new wires, connected to nothing`);
        break;
      case "assign": {
        const src = b.expr(it.rhs);
        b.connect(src, { node: wireId(it.lhs.name), pin: "i" }, it.rhs.w, it.span);
        push(it.span, `assign ${it.lhs.name}: build the right-hand side, connect it to ${it.lhs.name}'s input pin`);
        break;
      }
      case "always":
        for (const nb of it.body) {
          b.begin();
          const src = b.expr(nb.rhs);
          const id = `r:${nb.lhs.name}`;
          b.add({ kind: "reg", id, w: nb.rhs.w, origin: steps.length, span: nb.span });
          b.connect(src, { node: id, pin: "d" }, nb.rhs.w, nb.span);
          b.connect({ node: id, pin: "q" }, { node: wireId(nb.lhs.name), pin: "i" }, nb.rhs.w, nb.span);
          push(nb.span, `${nb.lhs.name} <= ...: like assign, but with a register in between`);
        }
        break;
      case "inst": {
        const sub = design.modules.get(it.module)!;
        const id = `i:${it.name.name}`;
        b.add({
          kind: "inst", id, module: sub.name, name: it.name.name,
          ports: sub.ports.map((p) => ({ name: p.name, dir: p.kind === "input" ? "input" : "output", w: p.w, clock: p.clock })),
          origin: steps.length, span: it.span,
        });
        for (const c of it.conns) {
          if (c.clock) continue;
          if (c.dir === "input") {
            const src = b.expr(c.expr!);
            b.connect(src, { node: id, pin: c.port }, c.w, c.span);
          } else {
            b.connect({ node: id, pin: c.port }, { node: wireId(c.target!.name), pin: "i" }, c.w, c.span);
          }
        }
        push(it.span, `${it.name.name}: a ${sub.name} box, its pins connected to this module's wires`);
        break;
      }
    }
  }
  return { name: m.name, nodes: b.nodes, edges: b.edges };
}
