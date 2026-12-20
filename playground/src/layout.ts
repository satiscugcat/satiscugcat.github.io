// Lays out a circuit left to right, the way the tutorial's figures do: data
// flows rightwards in columns, and connections that go back (out of a
// register, or around a combinational cycle) loop over the top.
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
  /** Junction dots, where a connection branches. */
  readonly dots: readonly Pt[];
  readonly width: number;
  readonly height: number;
}

export function textWidth(s: string, size = FONT): number {
  return [...s].length * size * 0.6;
}

/** A node's size and where its pins are, relative to its top-left corner. */
export function geometry(n: Node): { w: number; h: number; pins: Map<string, Pt & { side: "l" | "r" | "b" }> } {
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
        h = Math.max(30, ins.length * 18 + 10);
        ins.forEach((p, i) => pins.set(p.pin, { x: 0, y: (h * (i + 1)) / (ins.length + 1), side: "l" }));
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
      h = 26 + rows * 20;
      ins.forEach((p, i) => pins.set(p.pin, { x: 0, y: 30 + i * 20, side: "l" }));
      outs.forEach((p, i) => pins.set(p.pin, { x: w, y: 30 + i * 20, side: "r" }));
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
      const geo = geometry(n);
      const pins = new Map<string, Pt & { side: "l" | "r" | "b" }>();
      for (const [p, pos] of geo.pins) pins.set(`${id}.${p}`, pos);
      nodes.set(id, { id, kind: "node", node: { ...n, id }, w: geo.w, h: geo.h, pins, layer: 0, order: 0, x: 0, y: 0 });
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

  // 1. Break cycles: connections out of registers go back; then a depth-first
  //    search turns any remaining cycle's closing connection back too.
  const out = new Map<string, LEdge[]>();
  for (const id of order) out.set(id, []);
  for (const e of edges) {
    const n = nodes.get(e.fromNode)!;
    if (n.node?.kind === "reg") e.back = true;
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
      sources.get(ch)!.add(e.from + (e.back ? "~back" : ""));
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
  const place = (l: LNode[], desired: Map<string, number>) => {
    let bottom = -Infinity;
    for (const n of l) {
      const want = desired.get(n.id) ?? (bottom === -Infinity ? 0 : bottom + NODE_GAP);
      const gap = n.kind === "dummy" ? NODE_GAP / 2 : NODE_GAP;
      n.y = bottom === -Infinity ? want : Math.max(want, bottom + gap);
      bottom = n.y + n.h;
    }
  };
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? (s[Math.floor((s.length - 1) / 2)]! + s[Math.floor(s.length / 2)]!) / 2 : undefined;
  };
  for (let pass = 0; pass < 3; pass++) {
    for (let li = 0; li <= maxLayer; li++) {
      const desired = new Map<string, number>();
      for (const n of layers[li]!) {
        const ys = links.filter((k) => k.b === n).map((k) => pinY(k.a, k.ak) - pinOffset(n, k.bk));
        const m = median(ys);
        if (m !== undefined) desired.set(n.id, m);
        else if (pass > 0) {
          const ys2 = links.filter((k) => k.a === n).map((k) => pinY(k.b, k.bk) - pinOffset(n, k.ak));
          const m2 = median(ys2);
          if (m2 !== undefined) desired.set(n.id, m2);
          else desired.set(n.id, n.y);
        }
      }
      place(layers[li]!, desired);
    }
  }

  // 7. Back connections run in lanes above everything.
  const backs = edges.filter((e) => e.back);
  const backSources = [...new Set(backs.map((e) => e.from))];
  const lanes = backSources.length;
  const minY = Math.min(0, ...all.map((n) => n.y));
  const top = 4 + lanes * LANE + (lanes ? 8 : 0);
  for (const n of all) n.y += top - minY;
  const height = Math.max(...all.map((n) => n.y + n.h), top) + 6;

  // 8. Routes. Each column gap has tracks; connections from one pin share a track.
  const trackX = new Map<string, number>();
  const used = new Map<number, number>();
  const track = (ch: number, src: string): number => {
    const k = `${ch}|${src}`;
    const got = trackX.get(k);
    if (got !== undefined) return got;
    const i = used.get(ch) ?? 0;
    used.set(ch, i + 1);
    const start = ch === 0 ? 4 : layerX[ch - 1]! + layerW[ch - 1]! + LAYER_GAP / 2;
    const xx = start + i * TRACK;
    trackX.set(k, xx);
    return xx;
  };
  const absPin = (key: string): Pt => {
    const n = nodes.get(pinOwner.get(key)!)!;
    const p = n.pins.get(key)!;
    return { x: n.x + p.x, y: n.y + p.y };
  };
  const routes: Route[] = [];
  const orderedEdges = [...edges].sort((a, b) => absPin(a.from).y - absPin(b.from).y);
  for (const e of orderedEdges) {
    const a = absPin(e.from);
    const b = absPin(e.to);
    const toNode = nodes.get(e.toNode)!;
    const toSide = toNode.pins.get(e.to)!.side;
    const pts: Pt[] = [a];
    if (e.back) {
      const lane = 4 + backSources.indexOf(e.from) * LANE;
      const x1 = track(nodes.get(e.fromNode)!.layer + 1, e.from + "~back");
      const x2 = track(toNode.layer, e.from + "~back");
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
          const tx = track(nodes.get(chain[i - 1]!)!.layer + 1, e.from);
          pts.push({ x: tx, y: cur.y }, { x: tx, y: ty });
        }
        if (last) {
          if (toSide === "b") {
            // Into a pin underneath (a multiplexer's select): along, then up.
            const below = n.y + n.h + 8;
            const tx = track(nodes.get(chain[i - 1]!)!.layer + 1, e.from);
            if (pts[pts.length - 1]!.x !== tx) pts.push({ x: tx, y: cur.y });
            pts.push({ x: tx, y: below }, { x: b.x, y: below }, b);
          } else pts.push(b);
        } else {
          cur = { x: n.x + n.w, y: ty };
          pts.push({ x: n.x, y: ty }, cur);
        }
      }
    }
    routes.push({ id: e.id, from: e.from, to: e.to, w: e.w, points: simplify(pts), back: e.back, ...(e.origin !== undefined ? { origin: e.origin } : {}) });
  }

  // Everything, with opened submodules' contents moved into place.
  const placed: PlacedNode[] = [];
  const groups: PlacedGroup[] = [];
  const pins = new Map<string, Pt & { side: "l" | "r" | "b" }>();
  const allRoutes: Route[] = [...routes];
  const dots: Pt[] = [];
  for (const n of all) {
    if (n.kind === "node") {
      placed.push({ node: n.node!, x: n.x, y: n.y, w: n.w, h: n.h });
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
      for (const d of sub.dots) dots.push({ x: d.x + dx, y: d.y + dy });
    }
  }
  dots.push(...junctions(routes));
  return { nodes: placed, routes: allRoutes, groups, pins, dots, width, height };
}

function simplify(pts: Pt[]): Pt[] {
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

/** Points where connections from the same pin part ways. */
function junctions(routes: readonly Route[]): Pt[] {
  const bySource = new Map<string, Route[]>();
  for (const r of routes) {
    const l = bySource.get(r.from);
    if (l) l.push(r);
    else bySource.set(r.from, [r]);
  }
  const dots: Pt[] = [];
  for (const rs of bySource.values()) {
    if (rs.length < 2) continue;
    // Split every route into unit pieces between the points any of them bends at.
    const pts = new Set<string>();
    for (const r of rs) for (const p of r.points) pts.add(`${p.x},${p.y}`);
    const coords = [...pts].map((s) => s.split(",").map(Number) as [number, number]);
    const degree = new Map<string, Set<string>>();
    const link = (a: string, b: string) => {
      if (!degree.has(a)) degree.set(a, new Set());
      if (!degree.has(b)) degree.set(b, new Set());
      degree.get(a)!.add(b);
      degree.get(b)!.add(a);
    };
    for (const r of rs) {
      for (let i = 0; i + 1 < r.points.length; i++) {
        const p = r.points[i]!;
        const q = r.points[i + 1]!;
        const on = coords
          .filter(([x, y]) =>
            (p.x === q.x && x === p.x && y >= Math.min(p.y, q.y) && y <= Math.max(p.y, q.y)) ||
            (p.y === q.y && y === p.y && x >= Math.min(p.x, q.x) && x <= Math.max(p.x, q.x)))
          .sort((u, v) => (p.x === q.x ? (u[1] - v[1]) * Math.sign(q.y - p.y) : (u[0] - v[0]) * Math.sign(q.x - p.x)));
        for (let j = 0; j + 1 < on.length; j++) link(on[j]!.join(","), on[j + 1]!.join(","));
      }
    }
    for (const [k, ns] of degree) {
      if (ns.size >= 3) {
        const [x, y] = k.split(",").map(Number) as [number, number];
        dots.push({ x, y });
      }
    }
  }
  return dots;
}

export { pinKey };
