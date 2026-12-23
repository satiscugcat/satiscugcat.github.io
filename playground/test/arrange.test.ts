import { test } from "node:test";
import assert from "node:assert/strict";
import { arrange, footprint } from "../src/arrange.ts";
import type { Circuit, Edge, Library, Node } from "../src/circuit.ts";
import type { Drawing, Pt } from "../src/layout.ts";
import { FAN } from "../src/layout.ts";
import { bv } from "../src/values.ts";

const wire = (id: string, w: number, role: "input" | "output" | "internal" = "internal"): Node => ({ kind: "wire", id, name: id, w, role });
const edge = (from: string, to: string, w: number): Edge => {
  const ref = (s: string) => ({ node: s.split(".")[0]!, pin: s.split(".")[1]! });
  return { id: `${from}>${to}`, from: ref(from), to: ref(to), w };
};

// The counter, with its parts scattered the way a reader might leave them.
const COUNTER: Circuit = {
  name: "counter",
  nodes: [
    wire("limit", 4, "input"), wire("q", 4), wire("wrap", 1), wire("n", 4),
    { kind: "op", id: "eq", op: { t: "bin", op: "==" }, ins: [4, 4], w: 1 },
    { kind: "op", id: "add", op: { t: "bin", op: "+" }, ins: [4, 4], w: 4 },
    { kind: "op", id: "mux", op: { t: "mux" }, ins: [4, 4, 1], w: 4 },
    { kind: "const", id: "zero", v: bv(4, 0n), text: "4'd0" },
    { kind: "const", id: "one", v: bv(4, 1n), text: "4'd1" },
    { kind: "reg", id: "r", w: 4, name: "counter" },
  ],
  edges: [
    edge("q.o", "eq.in0", 4), edge("limit.o", "eq.in1", 4), edge("eq.o", "wrap.i", 1),
    edge("q.o", "add.in0", 4), edge("one.o", "add.in1", 4), edge("zero.o", "mux.t", 4),
    edge("add.o", "mux.f", 4), edge("wrap.o", "mux.s", 1), edge("mux.o", "n.i", 4),
    edge("n.o", "r.d", 4), edge("r.q", "q.i", 4),
  ],
};
const COUNTER_POS: Record<string, Pt> = {
  limit: { x: 440, y: 140 }, q: { x: 360, y: 60 }, wrap: { x: 360, y: 220 }, n: { x: 500, y: 220 },
  eq: { x: 580, y: 125 }, add: { x: 440, y: 345 }, mux: { x: 520, y: 342 },
  zero: { x: 440, y: 290 }, one: { x: 360, y: 410 }, r: { x: 520, y: 40 },
};

const pieces = (pts: readonly Pt[]) => pts.slice(1).map((q, i) => [pts[i]!, q] as const);

/** What a reader could misread: diagonals, wires through parts, wires on top of other wires. */
function flaws(d: Drawing): string[] {
  const out: string[] = [];
  const all = d.routes.flatMap((r) => pieces(r.points).map(([p, q]) => ({ r, p, q })));
  for (const { r, p, q } of all) {
    // Only the short pieces where wires from one pin fan out are slanted.
    if (p.x !== q.x && p.y !== q.y && !(p === r.points[0] && q.x - p.x === FAN)) out.push(`${r.id} is diagonal`);
    for (const n of d.nodes) {
      if (r.from.startsWith(`${n.node.id}.`) || r.to.startsWith(`${n.node.id}.`)) continue;
      const b = footprint(n.node, n);
      if (Math.max(p.x, q.x) > b.x && Math.min(p.x, q.x) < b.x + b.w && Math.max(p.y, q.y) > b.y && Math.min(p.y, q.y) < b.y + b.h) {
        out.push(`${r.id} goes through ${n.node.id}`);
      }
    }
  }
  for (const [i, a] of all.entries()) {
    for (const b of all.slice(i + 1)) {
      const shared = (k: "x" | "y", on: "x" | "y") =>
        a.p[on] === a.q[on] && b.p[on] === b.q[on] && a.p[on] === b.p[on] &&
        Math.min(Math.max(a.p[k], a.q[k]), Math.max(b.p[k], b.q[k])) > Math.max(Math.min(a.p[k], a.q[k]), Math.min(b.p[k], b.q[k]));
      if (shared("x", "y") || shared("y", "x")) out.push(`${a.r.id} runs along ${b.r.id}`);
    }
  }
  return out;
}

test("arranging by hand: parts stay put, and wires stay off parts and off each other", () => {
  const lib: Library = { modules: new Map([["counter", COUNTER]]), root: "counter" };
  const d = arrange(lib, new Map([["counter", COUNTER_POS]]));
  assert.equal(d.routes.length, COUNTER.edges.length);
  const at = new Map(d.nodes.map((n) => [n.node.id, n]));
  const [q, r] = [at.get("q")!, at.get("r")!];
  assert.deepEqual([r.x - q.x, r.y - q.y], [160, -20]);
  assert.deepEqual(flaws(d), []);
  for (const route of d.routes) {
    const [a, b] = [d.pins.get(route.from)!, d.pins.get(route.to)!];
    assert.deepEqual([route.points[0], route.points.at(-1)], [{ x: a.x, y: a.y }, { x: b.x, y: b.y }]);
  }
});

test("arranging by hand: boxes open in place, and their neighbours make room", () => {
  const box = (id: string): Node => ({
    kind: "inst", id, module: "counter", name: id, ports: [{ name: "limit", dir: "input", w: 4, clock: false }],
  });
  const top: Circuit = {
    name: "top",
    nodes: [wire("a", 4, "input"), box("C1"), box("C2"), wire("b", 4, "input")],
    edges: [edge("a.o", "C1.limit", 4), edge("b.o", "C2.limit", 4)],
  };
  const lib: Library = { modules: new Map([["top", top], ["counter", COUNTER]]), root: "top" };
  const d = arrange(lib, new Map([
    ["counter", COUNTER_POS],
    ["top", { a: { x: 40, y: 40 }, C1: { x: 200, y: 40 }, b: { x: 40, y: 160 }, C2: { x: 200, y: 160 } }],
  ]));
  assert.equal(d.groups.length, 2);
  const [g, k] = d.groups as [Drawing["groups"][number], Drawing["groups"][number]];
  assert.ok(g.y + g.h <= k.y || k.y + k.h <= g.y, "the two boxes don't overlap");
  for (const n of d.nodes) {
    for (const z of d.groups) {
      const inside = n.x >= z.x && n.x + n.w <= z.x + z.w && n.y >= z.y && n.y + n.h <= z.y + z.h;
      assert.equal(inside, n.node.id.startsWith(z.path), `${n.node.id} and ${z.label}`);
    }
  }
  assert.deepEqual(flaws(d), []);
  for (const r of d.routes) {
    for (const [p, q] of pieces(r.points)) {
      for (const z of d.groups) {
        const along = p.x === q.x ? [z.x, z.x + z.w].includes(p.x) : [z.y, z.y + z.h].includes(p.y);
        assert.ok(!along, `${r.id} runs along the outline of ${z.label}`);
      }
    }
  }
});
