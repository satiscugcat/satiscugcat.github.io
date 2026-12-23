// Routes connections between parts that are already in place (circuits
// arranged by hand). Every connection leaves an output pin to the right and
// enters an input pin from the left, or from below for a multiplexer's
// select. In between, a shortest-path search over a grid of lines goes
// around the parts, keeps different wires off each other's lines, and avoids
// bends and crossings. Lines never branch: connections from the same output pin
// fan out from it, and are kept apart like any others.
//
// Nothing is forbidden, only expensive, so there is always a route, however
// crowded the drawing.

import type { Pt } from "./layout.ts";
import { fan, FAN, simplify } from "./layout.ts";

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface Wanted {
  readonly id: string;
  /** Pin keys. */
  readonly from: string;
  readonly to: string;
  readonly a: Pt;
  readonly b: Pt;
  /** For a pin entered from below: how far down its part reaches. */
  readonly under?: number;
}

/** An area that connections should stay out of, unless they have business there. */
export interface Zone extends Rect {
  readonly has: (id: string) => boolean;
}

const STEP = 10;
/** How far a connection goes straight from a pin before it may bend: past the value written there. */
const STUB = 14;
/** How far around a part its space reaches. */
const CLEAR = 4;
/** Lines closer than this read as one. */
const NEAR = 7;
const COST = { block: 60, zone: 3, outline: 4, overlap: 40, bend: 14, cross: 24, touch: 200 };

const R = 0;
const L = 1;
const D = 2;
const U = 3;

/** A binary heap of (cost, state) pairs. */
class Heap {
  private readonly cost: number[] = [];
  private readonly item: number[] = [];
  get size(): number {
    return this.item.length;
  }
  clear(): void {
    this.cost.length = 0;
    this.item.length = 0;
  }
  push(c: number, s: number): void {
    let i = this.item.length;
    this.cost.push(c);
    this.item.push(s);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.cost[p]! <= c) break;
      this.cost[i] = this.cost[p]!;
      this.item[i] = this.item[p]!;
      i = p;
    }
    this.cost[i] = c;
    this.item[i] = s;
  }
  pop(): number {
    const top = this.item[0]!;
    const c = this.cost.pop()!;
    const s = this.item.pop()!;
    const n = this.item.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let k = 2 * i + 1;
        if (k >= n) break;
        if (k + 1 < n && this.cost[k + 1]! < this.cost[k]!) k++;
        if (this.cost[k]! >= c) break;
        this.cost[i] = this.cost[k]!;
        this.item[i] = this.item[k]!;
        i = k;
      }
      this.cost[i] = c;
      this.item[i] = s;
    }
    return top;
  }
}

/** Where a connection's free part starts and ends, just off its two pins. */
function stubs(e: Wanted, k: number): { s: Pt; t: Pt } {
  const s = { x: Math.ceil((e.a.x + STUB) / STEP) * STEP, y: e.a.y + k * FAN };
  const t = e.under !== undefined
    ? { x: e.b.x, y: Math.ceil((e.under + 6) / STEP) * STEP }
    : { x: Math.floor((e.b.x - STUB) / STEP) * STEP, y: e.b.y };
  return { s, t };
}

/** Whether a pin is on the other one, or so close before it that a straight line joins them. */
function touching(e: Wanted): boolean {
  const dx = e.b.x - e.a.x;
  return e.under === undefined && Math.abs(e.a.y - e.b.y) < 0.5 && dx > -0.5 && dx < 2 * STUB + STEP;
}

/** Each connection's path, by its id. */
export type Routed = ReadonlyMap<string, readonly Pt[]>;

export function routeAll(all: readonly Wanted[], parts: readonly Rect[], zones: readonly Zone[] = []): Routed {
  const paths = new Map<string, readonly Pt[]>();
  for (const e of all) if (touching(e)) paths.set(e.id, [e.a, e.b]);
  const wanted = all.filter((e) => !paths.has(e.id));
  if (wanted.length === 0) return paths;

  // Which way each one leaves its pin.
  const bySource = new Map<string, Wanted[]>();
  for (const e of all) bySource.set(e.from, [...(bySource.get(e.from) ?? []), e]);
  const fans = new Map<string, number>();
  for (const es of bySource.values()) {
    const heading = (e: Wanted) => (paths.has(e.id) ? 0 : (e.under ?? e.b.y) - e.a.y || (e.b.x < e.a.x ? -1 : 0));
    for (const [id, k] of fan(es.map((e) => ({ id: e.id, dy: heading(e) })))) fans.set(id, k);
  }

  // The lines routes may run along: a grid, and the pins' own positions.
  const ends = new Map(wanted.map((e) => [e.id, stubs(e, fans.get(e.id)!)]));
  const px: number[] = [];
  const py: number[] = [];
  for (const { s, t } of ends.values()) {
    px.push(s.x, t.x);
    py.push(s.y, t.y);
  }
  const lines = (own: number[], lo: number, hi: number): number[] => {
    const set = new Set(own);
    for (let v = Math.max(STEP, Math.floor(lo / STEP) * STEP - 6 * STEP); v <= hi + 6 * STEP; v += STEP) set.add(v);
    return [...set].sort((a, b) => a - b);
  };
  const xs = lines(px, Math.min(...px, ...parts.map((p) => p.x)), Math.max(...px, ...parts.map((p) => p.x + p.w)));
  const ys = lines(py, Math.min(...py, ...parts.map((p) => p.y)), Math.max(...py, ...parts.map((p) => p.y + p.h)));
  const nx = xs.length;
  const ny = ys.length;
  const xi = new Map(xs.map((v, i) => [v, i]));
  const yi = new Map(ys.map((v, i) => [v, i]));
  const at = (p: Pt) => yi.get(p.y)! * nx + xi.get(p.x)!;

  // Cost per pixel of each piece of line: h[v] from v to its right
  // neighbour, v[v] from v to the one below.
  const paint = (h: Float32Array, v: Float32Array, r: Rect, clear: number, add: number) => {
    const [x0, x1, y0, y1] = [r.x - clear, r.x + r.w + clear, r.y - clear, r.y + r.h + clear];
    for (let j = 0; j < ny; j++) {
      const y = ys[j]!;
      for (let i = 0; i < nx; i++) {
        const x = xs[i]!;
        if (y > y0 && y < y1 && i + 1 < nx && x < x1 && xs[i + 1]! > x0) h[j * nx + i]! += add;
        if (x > x0 && x < x1 && j + 1 < ny && y < y1 && ys[j + 1]! > y0) v[j * nx + i]! += add;
      }
    }
  };
  const baseH = new Float32Array(nx * ny).fill(1);
  const baseV = new Float32Array(nx * ny).fill(1);
  for (const p of parts) paint(baseH, baseV, p, CLEAR, COST.block);
  // A wire may cross a box's outline, but following it would hide one of the two.
  for (const z of zones) {
    for (const x of [z.x, z.x + z.w]) paint(baseH, baseV, { x, y: z.y, w: 0, h: z.h }, NEAR, COST.outline);
    for (const y of [z.y, z.y + z.h]) paint(baseH, baseV, { x: z.x, y, w: z.w, h: 0 }, NEAR, COST.outline);
  }

  // What the wires routed so far use: pieces of line, and which way they pass each point.
  const usedH = new Int16Array(nx * ny);
  const usedV = new Int16Array(nx * ny);
  const passH = new Int16Array(nx * ny);
  const passV = new Int16Array(nx * ny);
  const mark = (pts: readonly Pt[], d: 1 | -1) => {
    for (let k = 0; k + 1 < pts.length; k++) {
      const p = pts[k]!;
      const q = pts[k + 1]!;
      const flat = p.y === q.y;
      if (!flat && p.x !== q.x) continue; // fanning out from a pin
      const [lo, hi] = flat ? [Math.min(p.x, q.x), Math.max(p.x, q.x)] : [Math.min(p.y, q.y), Math.max(p.y, q.y)];
      const [along, across, on] = flat ? [xs, ys, p.y] : [ys, xs, p.x];
      const [used, pass] = flat ? [usedH, passH] : [usedV, passV];
      for (let c = 0; c < across.length; c++) {
        const off = Math.abs(across[c]! - on);
        if (off >= NEAR) continue;
        for (let l = 0; l < along.length; l++) {
          const v = flat ? c * nx + l : l * nx + c;
          if (l + 1 < along.length && along[l]! < hi && along[l + 1]! > lo) used[v]! += d;
          if (off === 0 && along[l]! >= lo && along[l]! <= hi) pass[v]! += d;
        }
      }
    }
  };

  // The search, over (point, direction of arrival).
  const best = new Float64Array(nx * ny * 4);
  const prev = new Int32Array(nx * ny * 4);
  const heap = new Heap();
  const search = (from: number, goal: number, goalDir: number, h: Float32Array, v: Float32Array): number[] => {
    best.fill(Infinity);
    heap.clear();
    const gx = xs[goal % nx]!;
    const gy = ys[Math.floor(goal / nx)]!;
    const rest = (p: number) => Math.abs(xs[p % nx]! - gx) + Math.abs(ys[Math.floor(p / nx)]! - gy);
    best[from * 4 + R] = 0;
    prev[from * 4 + R] = -1;
    heap.push(rest(from), from * 4 + R);
    const done = new Uint8Array(nx * ny * 4);
    while (heap.size) {
      const st = heap.pop();
      if (done[st]) continue;
      done[st] = 1;
      const p = st >> 2;
      const dir = st & 3;
      if (p === goal && dir !== (goalDir ^ 1)) {
        const path: number[] = [];
        for (let s = st; s >= 0; s = prev[s]!) path.push(s >> 2);
        return path.reverse();
      }
      const i = p % nx;
      const j = Math.floor(p / nx);
      for (let d = 0; d < 4; d++) {
        if (d === (dir ^ 1)) continue;
        let q: number;
        let cost: number;
        if (d === R) {
          if (i + 1 >= nx) continue;
          q = p + 1;
          cost = (xs[i + 1]! - xs[i]!) * (h[p]! + (usedH[p]! > 0 ? COST.overlap : 0));
        } else if (d === L) {
          if (i === 0) continue;
          q = p - 1;
          cost = (xs[i]! - xs[i - 1]!) * (h[q]! + (usedH[q]! > 0 ? COST.overlap : 0));
        } else if (d === D) {
          if (j + 1 >= ny) continue;
          q = p + nx;
          cost = (ys[j + 1]! - ys[j]!) * (v[p]! + (usedV[p]! > 0 ? COST.overlap : 0));
        } else {
          if (j === 0) continue;
          q = p - nx;
          cost = (ys[j]! - ys[j - 1]!) * (v[q]! + (usedV[q]! > 0 ? COST.overlap : 0));
        }
        if (d !== dir) {
          cost += COST.bend;
          // A bend on another wire's line would look like a connection to it.
          if (passH[p]! > 0 || passV[p]! > 0) cost += COST.touch;
        }
        if ((d < 2 ? passV[q]! : passH[q]!) > 0) cost += COST.cross;
        // The last piece, into the pin, has a direction of its own.
        if (q === goal && d !== goalDir) {
          cost += COST.bend;
          if (passH[q]! > 0 || passV[q]! > 0) cost += COST.touch;
        }
        const n = q * 4 + d;
        const c = best[st]! + cost;
        if (c < best[n]!) {
          best[n] = c;
          prev[n] = st;
          heap.push(c + rest(q), n);
        }
      }
    }
    return [];
  };

  // One at a time, the shortest first.
  const reach = (e: Wanted) => Math.abs(e.b.x - e.a.x) + Math.abs(e.b.y - e.a.y);
  const order = [...wanted].sort((p, q) => reach(p) - reach(q));
  const routeOne = (e: Wanted) => {
    let h = baseH;
    let v = baseV;
    const away = zones.filter((z) => !z.has(e.id));
    if (away.length) {
      h = baseH.slice();
      v = baseV.slice();
      for (const z of away) paint(h, v, z, 0, COST.zone);
    }
    const { s, t } = ends.get(e.id)!;
    const path = search(at(s), at(t), e.under !== undefined ? U : R, h, v);
    const pts = path.map((p) => ({ x: xs[p % nx]!, y: ys[Math.floor(p / nx)]! }));
    const out = s.y === e.a.y ? [] : [{ x: e.a.x + FAN, y: s.y }];
    paths.set(e.id, simplify([e.a, ...out, ...pts, e.b]));
  };
  for (const e of all) if (paths.has(e.id)) mark(paths.get(e.id)!, 1);
  for (const e of order) {
    routeOne(e);
    mark(paths.get(e.id)!, 1);
  }
  // Again, now that every wire's place is known: early ones can make way for later ones.
  for (const e of order) {
    mark(paths.get(e.id)!, -1);
    routeOne(e);
    mark(paths.get(e.id)!, 1);
  }
  return paths;
}
