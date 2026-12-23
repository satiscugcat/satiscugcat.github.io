// Circuits, as the tutorial draws them: wires with an input pin and an output
// pin, operator boxes, constants, registers and submodule boxes, joined by
// connections from an output pin to an input pin. Built from code (construct.ts)
// or by hand (editor.ts); run by simCircuit.ts.

import type { BinOp, Span, UnOp } from "./ast.ts";
import type { BV } from "./values.ts";

export type OpKind =
  | { readonly t: "bin"; readonly op: BinOp }
  | { readonly t: "un"; readonly op: UnOp }
  | { readonly t: "mux" }
  | { readonly t: "cat"; readonly n: number }
  | { readonly t: "slice"; readonly hi: number; readonly lo: number; readonly label: string };

export interface PortInfo {
  readonly name: string;
  readonly dir: "input" | "output";
  readonly w: number;
  readonly clock: boolean;
}

interface NodeBase {
  readonly id: string;
  /** The construction step that made it (circuits built from code). */
  readonly origin?: number;
  /** The code that made it (circuits built from code). */
  readonly span?: Span;
}

export type Node =
  | (NodeBase & { readonly kind: "wire"; readonly name: string; readonly w: number; readonly role: "input" | "output" | "internal" })
  | (NodeBase & { readonly kind: "op"; readonly op: OpKind; readonly ins: readonly number[]; readonly w: number })
  | (NodeBase & { readonly kind: "const"; readonly v: BV; readonly text: string })
  /** Registers built from code have no name of their own: they are called after the signal they hold. */
  | (NodeBase & { readonly kind: "reg"; readonly w: number; readonly name?: string })
  | (NodeBase & { readonly kind: "inst"; readonly module: string; readonly name: string; readonly ports: readonly PortInfo[] });

export interface PinRef {
  readonly node: string;
  readonly pin: string;
}

export interface Edge {
  readonly id: string;
  /** An output pin. */
  readonly from: PinRef;
  /** An input pin. */
  readonly to: PinRef;
  readonly w: number;
  readonly origin?: number;
  readonly span?: Span;
}

export interface Circuit {
  readonly name: string;
  readonly nodes: readonly Node[];
  readonly edges: readonly Edge[];
}

/** A circuit and the definitions of the boxes it uses. */
export interface Library {
  readonly modules: ReadonlyMap<string, Circuit>;
  readonly root: string;
}

export interface PinInfo {
  readonly pin: string;
  readonly w: number;
  /** A short label drawn by the pin, if any. */
  readonly label: string;
}

export function opLabel(op: OpKind): string {
  switch (op.t) {
    case "bin": return op.op;
    case "un": return op.op;
    case "mux": return "?:";
    case "cat": return "{ }";
    case "slice": return op.label;
  }
}

/** The input pins of a node, top to bottom. */
export function inputPins(n: Node): PinInfo[] {
  switch (n.kind) {
    case "wire": return [{ pin: "i", w: n.w, label: "" }];
    case "const": return [];
    case "reg": return [{ pin: "d", w: n.w, label: "" }];
    case "op":
      if (n.op.t === "mux") {
        return [
          { pin: "t", w: n.w, label: "1" },
          { pin: "f", w: n.w, label: "0" },
          { pin: "s", w: 1, label: "" },
        ];
      }
      return n.ins.map((w, i) => ({ pin: `in${i}`, w, label: "" }));
    case "inst":
      return n.ports.filter((p) => p.dir === "input" && !p.clock).map((p) => ({ pin: p.name, w: p.w, label: p.name }));
  }
}

/** The output pins of a node, top to bottom. */
export function outputPins(n: Node): PinInfo[] {
  switch (n.kind) {
    case "wire": return [{ pin: "o", w: n.w, label: "" }];
    case "const": return [{ pin: "o", w: n.v.width, label: "" }];
    case "reg": return [{ pin: "q", w: n.w, label: "" }];
    case "op": return [{ pin: "o", w: n.w, label: "" }];
    case "inst":
      return n.ports.filter((p) => p.dir === "output").map((p) => ({ pin: p.name, w: p.w, label: p.name }));
  }
}

export function pinKey(p: PinRef): string {
  return `${p.node}.${p.pin}`;
}

export interface Group {
  /** The instance path, e.g. "C1/" (the root's is ""). */
  readonly path: string;
  readonly module: string;
  readonly name: string;
  readonly parent: string;
}

/** A circuit with every submodule box opened up: what the tutorial executes. */
export interface Flat {
  readonly nodes: readonly (Node & { readonly group: string })[];
  readonly edges: readonly (Edge & { readonly group: string })[];
  readonly groups: readonly Group[];
}

function prefixed<T extends { id: string }>(x: T, p: string): T {
  return { ...x, id: p + x.id };
}

/**
 * Opens every submodule box: each instance's nodes get the instance path as a
 * prefix ("C1/w:counter_q"), and connections to a box's pins go to the input
 * or output pin of the port wire inside it.
 */
export function flatten(lib: Library): Flat {
  const nodes: (Node & { group: string })[] = [];
  const edges: (Edge & { group: string })[] = [];
  const groups: Group[] = [];
  const portWire = (mod: string, port: string): string => {
    const c = lib.modules.get(mod)!;
    const w = c.nodes.find((n) => n.kind === "wire" && n.role !== "internal" && n.name === port);
    if (!w) throw new Error(`module ${mod} has no port wire ${port}`);
    return w.id;
  };
  const visit = (mod: string, path: string, depth: number) => {
    if (depth > 32) throw new Error("submodules nest too deeply (does a box contain itself?)");
    const c = lib.modules.get(mod);
    if (!c) throw new Error(`there is no box named ${mod}`);
    const insts = new Map<string, Node & { kind: "inst" }>();
    for (const n of c.nodes) {
      if (n.kind === "inst") {
        insts.set(n.id, n);
        const sub = `${path}${n.name}/`;
        groups.push({ path: sub, module: n.module, name: n.name, parent: path });
        visit(n.module, sub, depth + 1);
      } else {
        nodes.push({ ...prefixed(n, path), group: path });
      }
    }
    const end = (p: PinRef, side: "from" | "to"): PinRef => {
      const inst = insts.get(p.node);
      if (!inst) return { node: path + p.node, pin: p.pin };
      const sub = `${path}${inst.name}/`;
      return { node: sub + portWire(inst.module, p.pin), pin: side === "to" ? "i" : "o" };
    };
    for (const e of c.edges) {
      edges.push({ ...e, id: path + e.id, from: end(e.from, "from"), to: end(e.to, "to"), group: path });
    }
  };
  visit(lib.root, "", 0);
  return { nodes, edges, groups };
}

/** A readable name for a node of a flattened circuit. */
export function displayName(flat: Flat, id: string): string {
  const n = flat.nodes.find((x) => x.id === id);
  const path = id.includes("/") ? id.slice(0, id.lastIndexOf("/") + 1).replace(/\//g, ".") : "";
  if (!n) return id;
  const inside = path ? ` in ${path.slice(0, -1)}` : "";
  switch (n.kind) {
    case "wire": return path + n.name;
    case "reg": {
      // Registers built from code are named after the signal they hold.
      if (n.name !== undefined) return path + n.name;
      const local = n.id.slice(path.length);
      return local.startsWith("r:") ? `${path}${local.slice(2)}'s register` : `a register${inside}`;
    }
    case "const": return `the constant ${n.text}${inside}`;
    case "op": {
      const lab = n.op.t === "bin" || n.op.t === "un" ? n.op.op : n.op.t === "mux" ? "?:" : n.op.t === "cat" ? "{ }" : n.op.label;
      return `the ${lab} box${inside}`;
    }
    case "inst": return path + n.name;
  }
}
