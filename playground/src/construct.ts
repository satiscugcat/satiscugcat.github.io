// Builds the circuit of a checked design one statement at a time, as the
// tutorial's "Sequential Circuit Construction" describes: a declaration makes
// wires, an `assign` makes the expression's boxes and connects their output to
// the input pin of the assigned wire, a `<=` puts a register in between, and
// an instance makes a box whose pins connect to the parent's wires.

import type { Span } from "./ast.ts";
import { SvError } from "./ast.ts";
import type { Circuit, Edge, Library, Node, PinRef } from "./circuit.ts";
import type { Design, TExpr, TModule } from "./check.ts";

/** What one statement adds to its module's circuit. */
interface Part {
  /** The code this step reads. */
  readonly span: Span;
  readonly title: string;
  readonly nodes: readonly string[];
  readonly edges: readonly string[];
  /** The instance this statement makes, if it makes one. */
  readonly inst?: { readonly module: string; readonly name: string };
}

/** One press of the button: a statement of a module, read while building one instance of it. */
export interface Step extends Part {
  readonly module: string;
  /** The instance being built, e.g. "C1/" (the top module's is ""). */
  readonly path: string;
  /** The statement's place in its module: the origin of the parts it made. */
  readonly at: number;
  /** Whether this is the `endmodule`, which finishes the instance. */
  readonly ends: boolean;
}

export interface Construction {
  readonly lib: Library;
  /**
   * The steps in the order a debugger would take them: an instance makes the
   * outside of a box, then come the steps of the module inside it, up to its
   * `endmodule`, and then the parent goes on.
   */
  readonly steps: readonly Step[];
}

const MAX_STEPS = 5000;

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
  const modules = new Map<string, Circuit>();
  const parts = new Map<string, Part[]>();
  const steps: Step[] = [];
  const visit = (name: string, path: string) => {
    const m = design.modules.get(name)!;
    let own = parts.get(name);
    if (!own) {
      own = [];
      modules.set(name, constructModule(design, m, own));
      parts.set(name, own);
    }
    own.forEach((p, at) => {
      steps.push({ ...p, module: name, path, at, ends: false });
      if (p.inst) visit(p.inst.module, `${path}${p.inst.name}/`);
    });
    const span = { start: m.span.end - "endmodule".length, end: m.span.end };
    const title = path ? `endmodule: ${path.split("/").at(-2)} is built, so go back to where it was made` : `endmodule: ${name} is built`;
    steps.push({ span, title, nodes: [], edges: [], module: name, path, at: own.length, ends: true });
    if (steps.length > MAX_STEPS) throw new SvError("this circuit is too big for the playground", m.nameSpan);
  };
  visit(design.root, "");
  return { lib: { modules, root: design.root }, steps };
}

function constructModule(design: Design, m: TModule, steps: Part[]): Circuit {
  const b = new Builder(() => steps.length);
  for (const s of m.signals.values()) b.widths.set(s.name, s.w);
  const push = (span: Span, title: string, inst?: { module: string; name: string }) => {
    const made = b.end();
    steps.push({ span, title, ...made, ...(inst ? { inst } : {}) });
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
        push(it.span, `assign ${it.lhs.name}: build the right-hand side, and snap ${it.lhs.name}'s input pin onto its output pin`);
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
        push(it.span, `${it.name.name}: the outside of a ${sub.name} box, its pins connected to this module's wires`, { module: sub.name, name: it.name.name });
        break;
      }
    }
  }
  return { name: m.name, nodes: b.nodes, edges: b.edges };
}
