// Draws a circuit the way it was arranged by hand: every part where the
// reader put it, and the connections routed around them. To run it, boxes are
// opened up in place, each with its own arrangement inside; what is to the
// right of a box, or below it, moves over to make room.

import type { Edge, Library, Node } from "./circuit.ts";
import { flatten, pinKey } from "./circuit.ts";
import type { Drawing, PlacedGroup, PlacedNode, Pt, Route } from "./layout.ts";
import { geometry, textWidth } from "./layout.ts";
import type { Rect, Routed, Wanted, Zone } from "./route.ts";
import { routeAll } from "./route.ts";

const PAD = 30;
const HEAD = 20;

/** The positions of each circuit's parts, by circuit and node id. */
export type Arrangement = ReadonlyMap<string, Readonly<Record<string, Pt>>>;

/** The space a part takes up, its name included. */
export function footprint(n: Node, p: Pt): Rect {
  const g = geometry(n);
  // Above an internal wire there is only its width and its values; above a port, "input" or "output".
  if (n.kind === "wire") {
    const up = n.role === "internal" ? 6 : -4;
    return { x: p.x, y: p.y + up, w: g.w, h: g.h - up };
  }
  if (n.kind === "reg" && n.name !== undefined) {
    const w = Math.max(g.w, textWidth(n.name));
    return { x: p.x + (g.w - w) / 2, y: p.y, w, h: g.h + 18 };
  }
  return { x: p.x, y: p.y, w: g.w, h: g.h };
}

/** Routes the connections between parts in place. */
export function connect(nodes: readonly PlacedNode[], edges: readonly Edge[], zones: readonly Zone[] = []): Routed {
  const pins = new Map<string, Pt & { side: "l" | "r" | "b"; bottom: number }>();
  for (const p of nodes) {
    for (const [k, q] of geometry(p.node).pins) pins.set(`${p.node.id}.${k}`, { x: p.x + q.x, y: p.y + q.y, side: q.side, bottom: p.y + p.h });
  }
  const wanted: Wanted[] = [];
  for (const e of edges) {
    const a = pins.get(pinKey(e.from));
    const b = pins.get(pinKey(e.to));
    if (!a || !b) continue;
    wanted.push({
      id: e.id, from: pinKey(e.from), to: pinKey(e.to), a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y },
      ...(b.side === "b" ? { under: b.bottom } : {}),
    });
  }
  return routeAll(wanted, nodes.map((p) => footprint(p.node, p)), zones);
}

interface Inside {
  readonly nodes: PlacedNode[];
  readonly groups: PlacedGroup[];
  readonly w: number;
  readonly h: number;
}

/** A circuit's parts in place, boxes opened, with ids as in the flattened circuit. */
function open(lib: Library, name: string, path: string, pos: Arrangement, depth: number): Inside {
  if (depth > 16) throw new Error("submodules nest too deeply");
  const c = lib.modules.get(name);
  if (!c) throw new Error(`there is no box named ${name}`);
  const own = pos.get(name) ?? {};
  const items = c.nodes.map((n) => {
    const p = own[n.id] ?? { x: 0, y: 0 };
    const r = footprint(n, p);
    const sub = n.kind === "inst" ? open(lib, n.module, `${path}${n.name}/`, pos, depth + 1) : null;
    return { n, p, r, sub, w: sub ? Math.max(sub.w, r.w) : r.w, h: sub ? Math.max(sub.h, r.h) : r.h };
  });
  if (items.length === 0) return { nodes: [], groups: [], w: 2 * PAD, h: 2 * PAD + HEAD };
  const boxes = items.filter((i) => i.sub);
  const nodes: PlacedNode[] = [];
  const groups: PlacedGroup[] = [];
  const left = Math.min(...items.map((i) => i.r.x)) - PAD;
  const top = Math.min(...items.map((i) => i.r.y)) - PAD - (path ? HEAD : 0);
  let w = 0;
  let h = 0;
  for (const i of items) {
    let dx = -left;
    let dy = -top;
    for (const b of boxes) {
      if (b === i) continue;
      if (b.r.x + b.r.w <= i.r.x) dx += b.w - b.r.w;
      if (b.r.y + b.r.h <= i.r.y) dy += b.h - b.r.h;
    }
    const x = i.p.x + dx;
    const y = i.p.y + dy;
    w = Math.max(w, i.r.x + dx + i.w + PAD);
    h = Math.max(h, i.r.y + dy + i.h + PAD);
    if (i.sub && i.n.kind === "inst") {
      groups.push({ path: `${path}${i.n.name}/`, label: `${i.n.name}: ${i.n.module}`, x, y, w: i.w, h: i.h });
      for (const s of i.sub.nodes) nodes.push({ ...s, x: s.x + x, y: s.y + y });
      for (const s of i.sub.groups) groups.push({ ...s, x: s.x + x, y: s.y + y });
    } else {
      const g = geometry(i.n);
      nodes.push({ node: { ...i.n, id: path + i.n.id }, x, y, w: g.w, h: g.h });
    }
  }
  return { nodes, groups, w, h };
}

export function arrange(lib: Library, pos: Arrangement): Drawing {
  const inside = open(lib, lib.root, "", pos, 0);
  const flat = flatten(lib);
  const zones = inside.groups.map((g) => {
    const ids = new Set(flat.edges.filter((e) => e.group.startsWith(g.path) || e.from.node.startsWith(g.path) || e.to.node.startsWith(g.path)).map((e) => e.id));
    return { x: g.x, y: g.y, w: g.w, h: g.h, has: (id: string) => ids.has(id) };
  });
  const paths = connect(inside.nodes, flat.edges, zones);
  const routes: Route[] = [];
  for (const e of flat.edges) {
    const points = paths.get(e.id);
    if (points) routes.push({ id: e.id, from: pinKey(e.from), to: pinKey(e.to), w: e.w, points, back: false });
  }
  const pins = new Map<string, Pt & { side: "l" | "r" | "b" }>();
  for (const p of inside.nodes) {
    for (const [k, q] of geometry(p.node).pins) pins.set(`${p.node.id}.${k}`, { x: p.x + q.x, y: p.y + q.y, side: q.side });
  }
  const ends = routes.flatMap((r) => r.points);
  return {
    nodes: inside.nodes, routes, groups: inside.groups, pins,
    width: Math.max(inside.w, ...ends.map((p) => p.x + 8)),
    height: Math.max(inside.h, ...ends.map((p) => p.y + 8)),
  };
}
