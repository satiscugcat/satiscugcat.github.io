// Lays out a circuit left to right, the way the tutorial's figures do: data
// flows rightwards in columns, and connections that go back (out of a
// register, or around a combinational cycle) loop over the top.
//
// Pins are vertices and wires are edges, so lines never branch: the wires that
// start at the same pin fan out from it, each on its own.
//
// The steps are the usual layered ones: break cycles, give every node a
// column, put a waypoint in each column a long connection crosses, order each
// column to cut crossings, place the nodes, then route the connections
// through the gaps between columns. A submodule box can be drawn opened up:
// its own layout becomes one big node of the parent's.

import type { Circuit, Library, Node } from "./circuit.ts";
import { inputPins, opLabel, outputPins, pinKey } from "./circuit.ts";

export const FONT = 14;
export const CHAR = FONT * 0.6;
const LAYER_GAP = 30;
const TRACK = 9;
const NODE_GAP = 20;
const LANE = 12;
/** How far apart wires leave a pin that several of them start at. */
export const FAN = 10;
const GROUP_PAD = 16;
const GROUP_HEAD = 20;

export interface Pt {
  readonly x: number;
  readonly y: number;
}

export interface PlacedNode {
  /** The node, with its id as in the flattened circuit. */
  readonly node: Node;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** For a submodule box: the small drawing it has room for. */
  readonly inside?: Inside;
}

export interface Route {
  /** The connection's id, as in the flattened circuit. */
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly w: number;
  readonly points: readonly Pt[];
  readonly back: boolean;
  readonly origin?: number;
}

export interface PlacedGroup {
  readonly path: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly origin?: number;
}

export interface Drawing {
  readonly nodes: readonly PlacedNode[];
  readonly routes: readonly Route[];
  readonly groups: readonly PlacedGroup[];
  /** Pin positions, by pin key ("node.pin"). */
  readonly pins: ReadonlyMap<string, Pt & { readonly side: "l" | "r" | "b" }>;
  readonly width: number;
  readonly height: number;
}

export function textWidth(s: string, size = FONT): number {
  return [...s].length * size * 0.6;
}

/** The space left empty around a drawing. */
export const PAD = 14;

/** The small drawing of a module's circuit that goes in a submodule box. */
export interface Inside {
  /** Its size in the box, and how much smaller than itself it is drawn. */
  readonly w: number;
  readonly h: number;
  readonly scale: number;
  /** Where its port wires' outer pins are, relative to its top-left corner. */
  readonly ports: ReadonlyMap<string, Pt>;
}

const BOX_HEAD = 26;
const ROW = 20;

export interface BoxRow {
  readonly name: string;
  /** Relative to the top of the box. */
  readonly y: number;
}

/** The heights of a submodule box's pins: level with the port wires of the
 *  drawing inside, if there is one, but never too close to read their names. */
export function boxRows(n: Node & { kind: "inst" }, inside?: Inside): { ins: BoxRow[]; outs: BoxRow[]; clocks: BoxRow[] } {
  const names = (dir: "input" | "output", clock: boolean) => n.ports.filter((p) => p.dir === dir && p.clock === clock).map((p) => p.name);
  const level = (name: string) => BOX_HEAD + (inside?.ports.get(name)?.y ?? 0);
  const rows = (list: string[]): BoxRow[] => {
    if (!inside) return list.map((name, i) => ({ name, y: BOX_HEAD + 4 + i * ROW }));
    let y = BOX_HEAD + 12 - ROW;
    return [...list].sort((a, b) => level(a) - level(b)).map((name) => ({ name, y: (y = Math.max(level(name), y + ROW)) }));
  };
  const ins = rows(names("input", false));
  const last = ins[ins.length - 1]?.y ?? BOX_HEAD + 4 - ROW;
  return { ins, outs: rows(names("output", false)), clocks: names("input", true).map((name, i) => ({ name, y: last + (i + 1) * ROW })) };
}

/** How far a submodule box's port names reach in from its left and right edges. */
function portNames(n: Node & { kind: "inst" }): { left: number; right: number } {
  const reach = (names: string[], extra: number) => Math.max(0, ...names.map((s) => textWidth(s, 12) + extra));
  return {
    left: Math.max(reach(inputPins(n).map((p) => p.label), 5), reach(n.ports.filter((p) => p.clock).map((p) => p.name), 11)),
    right: reach(outputPins(n).map((p) => p.label), 5),
  };
}

/** Where the small drawing goes in its box, relative to the box's top-left corner. */
export function insideAt(n: Node & { kind: "inst" }): Pt {
  return { x: portNames(n).left + 12, y: BOX_HEAD };
}

/** A node's size and where its pins are, relative to its top-left corner.
 *  A submodule box can have room for a small drawing of its `inside`. */
export function geometry(n: Node, inside?: Inside): { w: number; h: number; pins: Map<string, Pt & { side: "l" | "r" | "b" }> } {
  const pins = new Map<string, Pt & { side: "l" | "r" | "b" }>();
  let w: number;
  let h: number;
  switch (n.kind) {
    case "wire": {
      w = Math.max(84, textWidth(n.name) + 30);
      h = 40;
      pins.set("i", { x: 0, y: 20, side: "l" });
      pins.set("o", { x: w, y: 20, side: "r" });
      break;
    }
    case "const": {
      w = textWidth(n.text) + 12;
      h = 20;
      pins.set("o", { x: w, y: 10, side: "r" });
      break;
    }
    case "reg": {
      w = 72;
      h = 44;
      pins.set("d", { x: 0, y: 20, side: "l" });
      pins.set("q", { x: w, y: 20, side: "r" });
      break;
    }
    case "op": {
      if (n.op.t === "mux") {
        w = 30;
        h = 56;
        pins.set("t", { x: 0, y: 18, side: "l" });
        pins.set("f", { x: 0, y: 38, side: "l" });
        pins.set("s", { x: w / 2, y: h - 7, side: "b" });
        pins.set("o", { x: w, y: 28, side: "r" });
      } else {
        const ins = inputPins(n);
        w = Math.max(34, textWidth(opLabel(n.op)) + 18);
        h = Math.max(30, ins.length * 20 + 10);
        ins.forEach((p, i) => pins.set(p.pin, { x: 0, y: 15 + i * 20, side: "l" }));
        pins.set("o", { x: w, y: h / 2, side: "r" });
      }
      break;
    }
    case "inst": {
      const ins = inputPins(n);
      const outs = outputPins(n);
      const clock = n.ports.filter((p) => p.clock);
      const left = [...ins.map((p) => p.label), ...clock.map((p) => p.name)];
      const lw = Math.max(0, ...left.map((s) => textWidth(s, 10)));
      const rw = Math.max(0, ...outs.map((p) => textWidth(p.label, 10)));
      const title = `${n.name}: ${n.module}`;
      w = Math.max(textWidth(title) + 20, lw + rw + 36);
      const rows = Math.max(left.length, outs.length, 1);
      h = BOX_HEAD + rows * 20;
      if (inside) {
        const names = portNames(n);
        w = Math.max(textWidth(title) + 20, names.left + inside.w + names.right + 24);
        h = Math.max(h, BOX_HEAD + inside.h + 10);
      }
      const at = boxRows(n, inside);
      for (const r of at.ins) pins.set(r.name, { x: 0, y: r.y, side: "l" });
      for (const r of at.outs) pins.set(r.name, { x: w, y: r.y, side: "r" });
      h = Math.max(h, ...[...at.ins, ...at.outs, ...at.clocks].map((r) => r.y + 12));
      break;
    }
  }
  return { w, h, pins };
}

interface LNode {
  id: string;
  /** A real node, an opened submodule (a sub-drawing), or a waypoint. */
  kind: "node" | "group" | "dummy";
  node?: Node;
  sub?: Drawing;
  inside?: Inside;
  group?: { path: string; label: string; origin?: number };
  w: number;
  h: number;
  /** Pin offsets from the top-left, by pin key. */
  pins: Map<string, Pt & { side: "l" | "r" | "b" }>;
  layer: number;
  order: number;
  x: number;
  y: number;
}

interface LEdge {
  id: string;
  from: string; // pin key
  to: string; // pin key
  fromNode: string;
  toNode: string;
  w: number;
  back: boolean;
  origin?: number;
}

export interface LayoutOptions {
  /** Draw submodules opened up (true) or as closed boxes (false). */
  readonly open: boolean;
  /** The small drawing to leave room for in a closed box, if any. */
  readonly inside?: (module: string) => Inside;
}

export function layout(lib: Library, opts: LayoutOptions): Drawing {
  return layoutModule(lib, lib.root, "", opts, 0);
}

function portWireId(c: Circuit, port: string): string {
  const w = c.nodes.find((n) => n.kind === "wire" && n.role !== "internal" && n.name === port);
  if (!w) throw new Error(`module ${c.name} has no port wire ${port}`);
  return w.id;
}

function layoutModule(lib: Library, name: string, prefix: string, opts: LayoutOptions, depth: number): Drawing {
  const c = lib.modules.get(name);
  if (!c) throw new Error(`there is no box named ${name}`);
  if (depth > 16) throw new Error("submodules nest too deeply");

  // Nodes, with flat ids. An opened submodule is one node holding its drawing;
  // its pins are the pins of the port wires inside it.
  const nodes = new Map<string, LNode>();
  const pinOwner = new Map<string, string>();
  const order: string[] = [];
  const instOf = new Map<string, Node & { kind: "inst" }>();
  for (const n of c.nodes) {
    const id = prefix + n.id;
    if (n.kind === "inst" && opts.open) {
      instOf.set(n.id, n);
      const path = `${prefix}${n.name}/`;
      const sub = layoutModule(lib, n.module, path, opts, depth + 1);
      const pins = new Map<string, Pt & { side: "l" | "r" | "b" }>();
      for (const [k, p] of sub.pins) pins.set(k, { x: p.x + GROUP_PAD, y: p.y + GROUP_PAD + GROUP_HEAD, side: p.side });
      const g: LNode = {
        id, kind: "group", sub, group: { path, label: `${n.name}: ${n.module}`, ...(n.origin !== undefined ? { origin: n.origin } : {}) },
        w: sub.width + 2 * GROUP_PAD, h: sub.height + 2 * GROUP_PAD + GROUP_HEAD, pins, layer: 0, order: 0, x: 0, y: 0,
      };
      nodes.set(id, g);
      for (const k of pins.keys()) pinOwner.set(k, id);
    } else {
      const inside = n.kind === "inst" ? opts.inside?.(n.module) : undefined;
      const geo = geometry(n, inside);
      const pins = new Map<string, Pt & { side: "l" | "r" | "b" }>();
      for (const [p, pos] of geo.pins) pins.set(`${id}.${p}`, pos);
      nodes.set(id, { id, kind: "node", node: { ...n, id }, ...(inside ? { inside } : {}), w: geo.w, h: geo.h, pins, layer: 0, order: 0, x: 0, y: 0 });
      for (const k of pins.keys()) pinOwner.set(k, id);
    }
    order.push(id);
  }

  // Connections, as pin keys of the flat circuit.
  const end = (node: string, pin: string, side: "from" | "to"): string => {
    const inst = instOf.get(node);
    if (!inst) return `${prefix}${node}.${pin}`;
    const sub = lib.modules.get(inst.module)!;
    return `${prefix}${inst.name}/${portWireId(sub, pin)}.${side === "to" ? "i" : "o"}`;
  };
  const edges: LEdge[] = c.edges.map((e) => {
    const from = end(e.from.node, e.from.pin, "from");
    const to = end(e.to.node, e.to.pin, "to");
    return {
      id: prefix + e.id, from, to, fromNode: pinOwner.get(from)!, toNode: pinOwner.get(to)!, w: e.w, back: false,
      ...(e.origin !== undefined ? { origin: e.origin } : {}),
    };
  });

  // 1. Break cycles: connections out of registers go back, or if they lead to an
  //    output port, which is to the right of everything, the ones out of that
  //    do. Then a depth-first search turns any remaining cycle's closing
  //    connection back too.
  const isOutput = (n: LNode): boolean => n.node?.kind === "wire" && n.node.role === "output";
  const out = new Map<string, LEdge[]>();
  for (const id of order) out.set(id, []);
  for (const e of edges) {
    const n = nodes.get(e.fromNode)!;
    if (n.node?.kind === "reg" ? !isOutput(nodes.get(e.toNode)!) : isOutput(n)) e.back = true;
    else out.get(e.fromNode)!.push(e);
  }
  const state = new Map<string, 1 | 2>();
  const dfs = (id: string) => {
    state.set(id, 1);
    for (const e of out.get(id)!) {
      const s = state.get(e.toNode);
      if (s === 1) e.back = true;
      else if (s === undefined) dfs(e.toNode);
    }
    state.set(id, 2);
  };
  for (const id of order) if (!state.has(id)) dfs(id);

  // 2. Columns: the longest path from a node with nothing coming in.
  const preds = new Map<string, string[]>();
  for (const id of order) preds.set(id, []);
  for (const e of edges) if (!e.back) preds.get(e.toNode)!.push(e.fromNode);
  const layerOf = new Map<string, number>();
  const layerFn = (id: string): number => {
    const known = layerOf.get(id);
    if (known !== undefined) return known;
    layerOf.set(id, 0);
    const l = Math.max(-1, ...preds.get(id)!.map(layerFn)) + 1;
    layerOf.set(id, l);
    return l;
  };
  for (const id of order) nodes.get(id)!.layer = layerFn(id);
  // Output ports go in the last column, input ports in the first.
  let maxLayer = Math.max(0, ...[...nodes.values()].map((n) => n.layer));
  for (const n of nodes.values()) {
    if (n.node?.kind === "wire" && n.node.role === "output") n.layer = Math.max(maxLayer, n.layer);
    if (n.node?.kind === "wire" && n.node.role === "input") n.layer = 0;
  }
  // Nodes with nothing coming in sit just before their first user.
  const succs = new Map<string, string[]>();
  for (const id of order) succs.set(id, []);
  for (const e of edges) if (!e.back) succs.get(e.fromNode)!.push(e.toNode);
  for (const id of order) {
    const n = nodes.get(id)!;
    if (preds.get(id)!.length === 0 && !(n.node?.kind === "wire" && n.node.role === "input")) {
      const users = succs.get(id)!.map((s) => nodes.get(s)!.layer);
      if (users.length > 0) n.layer = Math.max(n.layer, Math.min(...users) - 1);
    }
  }
  maxLayer = Math.max(0, ...[...nodes.values()].map((n) => n.layer));
  // Moving ports to the edges can turn a connection backwards (an output
  // port that is also read inside the module): route those over the top.
  for (const e of edges) {
    if (!e.back && nodes.get(e.toNode)!.layer <= nodes.get(e.fromNode)!.layer) e.back = true;
  }

  // 3. Waypoints where a forward connection crosses a column.
  const chains = new Map<string, string[]>(); // edge id -> node ids along it, ends included
  for (const e of edges) {
    const a = nodes.get(e.fromNode)!;
    const b = nodes.get(e.toNode)!;
    const chain = [a.id];
    if (!e.back) {
      for (let l = a.layer + 1; l < b.layer; l++) {
        const id = `~${e.id}~${l}`;
        nodes.set(id, { id, kind: "dummy", w: 0, h: 0, pins: new Map(), layer: l, order: 0, x: 0, y: 0 });
        chain.push(id);
      }
    }
    chain.push(b.id);
    chains.set(e.id, chain);
  }

  // 4. Order each column, moving nodes towards their neighbours' average position.
  const layers: LNode[][] = Array.from({ length: maxLayer + 1 }, () => []);
  const all = [...nodes.values()];
  for (const n of all) layers[n.layer]!.push(n);
  layers.forEach((l) => l.forEach((n, i) => (n.order = i)));
  const neighbours = new Map<string, { left: LNode[]; right: LNode[] }>();
  for (const n of all) neighbours.set(n.id, { left: [], right: [] });
  for (const e of edges) {
    if (e.back) continue;
    const chain = chains.get(e.id)!;
    for (let i = 0; i + 1 < chain.length; i++) {
      const a = nodes.get(chain[i]!)!;
      const b = nodes.get(chain[i + 1]!)!;
      neighbours.get(a.id)!.right.push(b);
      neighbours.get(b.id)!.left.push(a);
    }
  }
  const sweep = (side: "left" | "right", range: number[]) => {
    for (const li of range) {
      const l = layers[li]!;
      const score = new Map<string, number>();
      for (const n of l) {
        const ns = neighbours.get(n.id)![side];
        score.set(n.id, ns.length ? ns.reduce((s, m) => s + m.order, 0) / ns.length : n.order);
      }
      l.sort((a, b) => score.get(a.id)! - score.get(b.id)! || a.order - b.order);
      l.forEach((n, i) => (n.order = i));
    }
  };
  const up = Array.from({ length: maxLayer + 1 }, (_, i) => i);
  for (let it = 0; it < 6; it++) {
    sweep("left", up.slice(1));
    sweep("right", up.slice(0, -1).reverse());
  }

  // 5. Columns' x: each as wide as its widest node, gaps sized for the tracks they hold.
  const channelTracks: number[] = Array.from({ length: maxLayer + 2 }, () => 0);
  const sources = new Map<number, Set<string>>();
  for (const e of edges) {
    const chain = chains.get(e.id)!;
    const add = (ch: number) => {
      if (!sources.has(ch)) sources.set(ch, new Set());
      sources.get(ch)!.add(e.id);
    };
    if (e.back) {
      add(nodes.get(e.fromNode)!.layer + 1);
      add(nodes.get(e.toNode)!.layer);
    } else {
      for (let i = 0; i + 1 < chain.length; i++) add(nodes.get(chain[i]!)!.layer + 1);
    }
  }
  for (const [ch, s] of sources) channelTracks[ch] = s.size;
  const layerX: number[] = [];
  const layerW: number[] = [];
  let x = 4 + (channelTracks[0] ?? 0) * TRACK + 8;
  for (let l = 0; l <= maxLayer; l++) {
    layerX.push(x);
    const w = Math.max(0, ...layers[l]!.map((n) => n.w));
    layerW.push(w);
    x += w + LAYER_GAP + (channelTracks[l + 1] ?? 0) * TRACK;
  }
  const width = x - LAYER_GAP + 4;
  for (const n of all) n.x = layerX[n.layer]! + (layerW[n.layer]! - n.w) / 2;
  // Port wires hug the edges.
  for (const n of all) {
    if (n.node?.kind === "wire" && n.node.role === "input") n.x = layerX[n.layer]!;
    if (n.node?.kind === "wire" && n.node.role === "output") n.x = layerX[n.layer]! + layerW[n.layer]! - n.w;
  }

  // 6. y: each node lines its pins up with its neighbours' where it can.
  const pinY = (n: LNode, key: string | null): number => {
    if (n.kind === "dummy" || key === null) return n.y;
    return n.y + (n.pins.get(key)?.y ?? n.h / 2);
  };
  const pinOffset = (n: LNode, key: string | null): number => {
    if (n.kind === "dummy" || key === null) return 0;
    return n.pins.get(key)?.y ?? n.h / 2;
  };
  // For each pair of neighbouring nodes, which pins join them.
  const links: { a: LNode; ak: string | null; b: LNode; bk: string | null }[] = [];
  for (const e of edges) {
    if (e.back) continue;
    const chain = chains.get(e.id)!;
    for (let i = 0; i + 1 < chain.length; i++) {
      const a = nodes.get(chain[i]!)!;
      const b = nodes.get(chain[i + 1]!)!;
      links.push({ a, ak: i === 0 ? e.from : null, b, bk: i + 2 === chain.length ? e.to : null });
    }
  }
  // Puts a column's nodes as near to where they want to be as they fit, in
  // order. Nodes that would overlap form a block, which goes where its median
  // node wants it: so they make room for each other both up and down.
  const place = (l: LNode[], desired: Map<string, number>) => {
    const blocks: { nodes: LNode[]; offsets: number[]; h: number; wants: number[]; y: number }[] = [];
    for (const n of l) {
      const want = desired.get(n.id);
      let b = { nodes: [n], offsets: [0], h: n.h, wants: want === undefined ? [] : [want], y: want ?? 0 };
      for (let a = blocks[blocks.length - 1]; a; a = blocks[blocks.length - 1]) {
        const gap = b.nodes[0]!.kind === "dummy" ? NODE_GAP / 2 : NODE_GAP;
        if (a.wants.length && b.wants.length && a.y + a.h + gap <= b.y) break;
        blocks.pop();
        const shift = a.h + gap;
        const wants = [...a.wants, ...b.wants.map((w) => w - shift)].sort((p, q) => p - q);
        b = { nodes: [...a.nodes, ...b.nodes], offsets: [...a.offsets, ...b.offsets.map((o) => o + shift)], h: shift + b.h, wants, y: wants[(wants.length - 1) >> 1] ?? 0 };
      }
      blocks.push(b);
    }
    for (const b of blocks) b.nodes.forEach((n, i) => (n.y = b.y + b.offsets[i]!));
  };
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? (s[Math.floor((s.length - 1) / 2)]! + s[Math.floor(s.length / 2)]!) / 2 : undefined;
  };
  /** Where a node's neighbours in the columns to one side would like it to be. */
  const wanted = (n: LNode, side: "left" | "right"): number | undefined =>
    median(side === "left"
      ? links.filter((k) => k.b === n).map((k) => pinY(k.a, k.ak) - pinOffset(n, k.bk))
      : links.filter((k) => k.a === n).map((k) => pinY(k.b, k.bk) - pinOffset(n, k.ak)));
  const settle = (li: number, side: "left" | "right", first: boolean) => {
    const desired = new Map<string, number>();
    for (const n of layers[li]!) {
      const y = wanted(n, side) ?? (first ? undefined : wanted(n, side === "left" ? "right" : "left") ?? n.y);
      if (y !== undefined) desired.set(n.id, y);
    }
    place(layers[li]!, desired);
  };
  for (let pass = 0; pass < 8; pass++) {
    for (let li = 0; li <= maxLayer; li++) settle(li, "left", pass === 0);
    if (pass < 7) for (let li = maxLayer; li >= 0; li--) settle(li, "right", false);
  }
  // Close up stretches with nothing in them at all.
  let bottom = -Infinity;
  let closed = 0;
  for (const n of [...all].sort((a, b) => a.y - b.y)) {
    if (bottom > -Infinity) closed += Math.max(0, n.y - bottom - 2 * NODE_GAP);
    bottom = Math.max(bottom, n.y + n.h);
    n.y -= closed;
  }

  // 7. Back connections run in lanes above everything.
  const backs = edges.filter((e) => e.back);
  const lanes = backs.length;
  const minY = Math.min(0, ...all.map((n) => n.y));
  const top = 4 + lanes * LANE + (lanes ? 8 : 0);
  for (const n of all) n.y += top - minY;
  const height = Math.max(...all.map((n) => n.y + n.h), top) + 6;

  // 8. Routes. Each column gap has a track for each connection that bends there.
  // Each bend goes from one height to another: the first pass over the
  // connections collects them, and the second has their places.
  const bends = new Map<number, Map<string, { left: number; right: number }>>();
  const trackX = new Map<string, number>();
  const track = (ch: number, id: string, left = NaN, right = NaN): number => {
    const inGap = bends.get(ch) ?? new Map<string, { left: number; right: number }>();
    bends.set(ch, inGap);
    if (!inGap.has(id)) inGap.set(id, { left, right });
    return trackX.get(`${ch}|${id}`) ?? 0;
  };
  const placeTracks = () => {
    for (const [ch, inGap] of bends) {
      const start = ch === 0 ? 4 : layerX[ch - 1]! + layerW[ch - 1]! + LAYER_GAP / 2;
      const left = [...inGap];
      for (let i = 0; left.length; i++) {
        // A wire that comes in at the height where another goes on has to
        // bend before that one does, or they would lie on top of each other.
        const free = left.findIndex(([id, b]) => !left.some(([other, o]) => other !== id && Math.abs(o.left - b.right) < 3));
        const [[id]] = left.splice(Math.max(0, free), 1) as [[string, unknown]];
        trackX.set(`${ch}|${id}`, start + i * TRACK);
      }
    }
  };
  const absPin = (key: string): Pt => {
    const n = nodes.get(pinOwner.get(key)!)!;
    const p = n.pins.get(key)!;
    return { x: n.x + p.x, y: n.y + p.y };
  };
  const siblings = new Map<string, LEdge[]>();
  for (const e of edges) siblings.set(e.from, [...(siblings.get(e.from) ?? []), e]);
  const fans = new Map<string, number>();
  for (const es of siblings.values()) {
    const heading = (e: LEdge): number => {
      if (e.back) return -Infinity;
      const next = nodes.get(chains.get(e.id)![1]!)!;
      if (next.kind === "dummy") return next.y;
      return next.pins.get(e.to)!.side === "b" ? next.y + next.h + 8 : absPin(e.to).y;
    };
    for (const [id, k] of fan(es.map((e) => ({ id: e.id, dy: heading(e) - absPin(e.from).y })))) fans.set(id, k);
  }
  // Of the wires from one pin, the outer ones bend first, so that they don't cross.
  const orderedEdges = [...edges].sort(
    (a, b) => absPin(a.from).y - absPin(b.from).y || Math.abs(fans.get(b.id)!) - Math.abs(fans.get(a.id)!),
  );
  const connect = (e: LEdge): Route => {
    const pin = absPin(e.from);
    const k = fans.get(e.id)!;
    const a = k === 0 ? pin : { x: pin.x + FAN, y: pin.y + k * FAN };
    const b = absPin(e.to);
    const toNode = nodes.get(e.toNode)!;
    const toSide = toNode.pins.get(e.to)!.side;
    const pts: Pt[] = [pin, a];
    if (e.back) {
      const lane = 4 + backs.indexOf(e) * LANE;
      const x1 = track(nodes.get(e.fromNode)!.layer + 1, `${e.id}~out`, a.y);
      const x2 = track(toNode.layer, `${e.id}~in`, NaN, toSide === "b" ? height : b.y);
      pts.push({ x: x1, y: a.y }, { x: x1, y: lane }, { x: x2, y: lane });
      if (toSide === "b") pts.push({ x: x2, y: height }, { x: b.x, y: height }, b);
      else pts.push({ x: x2, y: b.y }, b);
    } else {
      const chain = chains.get(e.id)!;
      let cur = a;
      for (let i = 1; i < chain.length; i++) {
        const n = nodes.get(chain[i]!)!;
        const last = i + 1 === chain.length;
        const ty = last ? (toSide === "b" ? cur.y : b.y) : n.y;
        if (ty !== cur.y) {
          const tx = track(nodes.get(chain[i - 1]!)!.layer + 1, e.id, cur.y, ty);
          pts.push({ x: tx, y: cur.y }, { x: tx, y: ty });
        }
        if (last) {
          if (toSide === "b") {
            // Into a pin underneath (a multiplexer's select): along, then up.
            const below = n.y + n.h + 8;
            const tx = track(nodes.get(chain[i - 1]!)!.layer + 1, e.id, cur.y, below);
            if (pts[pts.length - 1]!.x !== tx) pts.push({ x: tx, y: cur.y });
            pts.push({ x: tx, y: below }, { x: b.x, y: below }, b);
          } else pts.push(b);
        } else {
          cur = { x: n.x + n.w, y: ty };
          pts.push({ x: n.x, y: ty }, cur);
        }
      }
    }
    return { id: e.id, from: e.from, to: e.to, w: e.w, points: simplify(pts), back: e.back, ...(e.origin !== undefined ? { origin: e.origin } : {}) };
  };
  orderedEdges.forEach(connect);
  placeTracks();
  const routes = orderedEdges.map(connect);

  // Everything, with opened submodules' contents moved into place.
  const placed: PlacedNode[] = [];
  const groups: PlacedGroup[] = [];
  const pins = new Map<string, Pt & { side: "l" | "r" | "b" }>();
  const allRoutes: Route[] = [...routes];
  for (const n of all) {
    if (n.kind === "node") {
      placed.push({ node: n.node!, x: n.x, y: n.y, w: n.w, h: n.h, ...(n.inside ? { inside: n.inside } : {}) });
      for (const [k, p] of n.pins) pins.set(k, { x: n.x + p.x, y: n.y + p.y, side: p.side });
    } else if (n.kind === "group") {
      const dx = n.x + GROUP_PAD;
      const dy = n.y + GROUP_PAD + GROUP_HEAD;
      const g = n.group!;
      groups.push({ path: g.path, label: g.label, x: n.x, y: n.y, w: n.w, h: n.h, ...(g.origin !== undefined ? { origin: g.origin } : {}) });
      const sub = n.sub!;
      for (const s of sub.nodes) placed.push({ ...s, x: s.x + dx, y: s.y + dy });
      for (const s of sub.groups) groups.push({ ...s, x: s.x + dx, y: s.y + dy });
      for (const [k, p] of sub.pins) pins.set(k, { x: p.x + dx, y: p.y + dy, side: p.side });
      for (const r of sub.routes) allRoutes.push({ ...r, points: r.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) });
    }
  }
  return { nodes: placed, routes: allRoutes, groups, pins, width, height };
}

export function simplify(pts: readonly Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && last.x === p.x && last.y === p.y) continue;
    const prev = out[out.length - 2];
    if (prev && last && ((prev.x === last.x && last.x === p.x) || (prev.y === last.y && last.y === p.y))) {
      out[out.length - 1] = p;
      continue;
    }
    out.push(p);
  }
  return out;
}

/** How the wires that start at one pin fan out: for each, how many steps up (-)
 *  or down (+) it leaves, given how far up or down it is heading. */
export function fan(wires: readonly { readonly id: string; readonly dy: number }[]): Map<string, number> {
  const out = new Map<string, number>();
  if (wires.length === 1) return out.set(wires[0]!.id, 0);
  const sorted = [...wires].sort((a, b) => a.dy - b.dy);
  const up = sorted.filter((w) => w.dy < -0.5);
  const down = sorted.filter((w) => w.dy >= -0.5);
  // One can go straight on.
  if (down[0] && down[0].dy <= 0.5) out.set(down.shift()!.id, 0);
  up.forEach((w, i) => out.set(w.id, i - up.length));
  down.forEach((w, i) => out.set(w.id, i + 1));
  return out;
}

export { pinKey };
