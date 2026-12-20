// Draws a laid-out circuit as SVG, in the style of the tutorial's figures:
// light grey lines on black, wires with open pins at both ends and an arrow
// in the middle, buses marked with a slash and their width.
//
// Every name and value is set with textContent, never parsed as markup.

import type { Node } from "./circuit.ts";
import { opLabel } from "./circuit.ts";
import type { Drawing, PlacedNode, Pt, Route } from "./layout.ts";
import { FONT } from "./layout.ts";
import type { BV } from "./values.ts";
import { show } from "./values.ts";

const NS = "http://www.w3.org/2000/svg";

export function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (parent) parent.appendChild(e);
  return e;
}

export function text(parent: Element, x: number, y: number, s: string, cls: string, anchor: "start" | "middle" | "end" = "middle"): SVGTextElement {
  const t = el("text", { x, y, class: cls, "text-anchor": anchor }, parent);
  t.textContent = s;
  return t;
}

/** A barb arrow (two slanted strokes) at p, pointing along (dx, dy). */
export function arrow(parent: Element, p: Pt, dx: number, dy: number): void {
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const back = 5;
  const half = 4;
  const ax = p.x + 2 * ux;
  const ay = p.y + 2 * uy;
  el("path", {
    d: `M ${ax - back * ux - half * uy} ${ay - back * uy + half * ux} L ${ax} ${ay} L ${ax - back * ux + half * uy} ${ay - back * uy - half * ux}`,
    class: "pg-arrow",
  }, parent);
}

/** A bus's slash and width at p, on a horizontal line. */
export function busMark(parent: Element, p: Pt, w: number): void {
  el("line", { x1: p.x - 3, y1: p.y + 4, x2: p.x + 3, y2: p.y - 4, class: "pg-line" }, parent);
  text(parent, p.x + 5, p.y - 5, String(w), "pg-buswidth", "start");
}

function routePath(r: Route): string {
  return r.points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
}

export type Visibility = "hidden" | "shown" | "new";

export interface ViewOptions {
  /** Show a value tag at every pin. */
  readonly values: boolean;
}

/** An SVG drawing of a circuit, with value tags and highlighting. */
export class CircuitView {
  readonly svg: SVGSVGElement;
  readonly drawing: Drawing;
  private readonly tags = new Map<string, SVGTextElement>();
  private readonly nodeEls = new Map<string, SVGGElement>();
  private readonly routeEls = new Map<string, SVGGElement>();
  private readonly groupEls: { el: SVGGElement; origin: number | undefined }[] = [];
  private readonly dotEls: { el: SVGCircleElement; origin: number | undefined }[] = [];

  constructor(drawing: Drawing, opts: ViewOptions) {
    this.drawing = drawing;
    const pad = 14;
    const w = drawing.width + 2 * pad;
    const h = drawing.height + 2 * pad;
    this.svg = el("svg", { viewBox: `${-pad} ${-pad} ${w} ${h}`, class: "pg-svg", role: "img" });
    this.svg.dataset["w"] = String(w);
    this.svg.dataset["h"] = String(h);

    const groups = el("g", {}, this.svg);
    for (const g of drawing.groups) {
      const ge = el("g", { class: "pg-group" }, groups);
      el("rect", { x: g.x, y: g.y, width: g.w, height: g.h, class: "pg-boundary" }, ge);
      text(ge, g.x + 6, g.y + 14, g.label, "pg-grouplabel", "start");
      this.groupEls.push({ el: ge, origin: g.origin });
    }
    const conns = el("g", {}, this.svg);
    for (const r of drawing.routes) {
      const g = el("g", { class: "pg-conn", "data-id": r.id }, conns);
      el("path", { d: routePath(r), class: "pg-line" + (r.back ? " pg-back" : "") }, g);
      // Arrow on the last horizontal piece long enough to hold one.
      const segs = r.points.slice(1).map((q, i) => [r.points[i]!, q] as const);
      const horiz = segs.filter(([p, q]) => p.y === q.y && Math.abs(q.x - p.x) >= 16);
      const seg = horiz[horiz.length - 1] ?? segs[segs.length - 1];
      if (seg) {
        const [p, q] = seg;
        arrow(g, { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, q.x - p.x, q.y - p.y);
      }
      // Wires show their own width; a bus mark is only needed between two boxes.
      const kindOf = (pin: string) => drawing.nodes.find((n) => n.node.id === pin.slice(0, pin.lastIndexOf(".")))?.node.kind;
      if (r.w > 1 && kindOf(r.from) !== "wire" && kindOf(r.to) !== "wire") {
        const first = segs.find(([p, q]) => p.y === q.y && Math.abs(q.x - p.x) >= 22);
        if (first) {
          const [p, q] = first;
          busMark(g, { x: p.x + Math.sign(q.x - p.x) * 20, y: p.y }, r.w);
        }
      }
      this.routeEls.set(r.id, g);
    }
    const dots = el("g", {}, this.svg);
    for (const d of drawing.dots) {
      // A dot appears with the second connection through it.
      const through = drawing.routes.filter((r) => onRoute(r, d)).map((r) => r.origin ?? 0).sort((a, b) => a - b);
      const c = el("circle", { cx: d.x, cy: d.y, r: 2.4, class: "pg-dot" }, dots);
      this.dotEls.push({ el: c, origin: through[1] ?? through[0] });
    }
    const nodes = el("g", {}, this.svg);
    for (const p of drawing.nodes) {
      const g = el("g", { class: `pg-node pg-${p.node.kind}`, "data-id": p.node.id }, nodes);
      drawNode(g, p);
      this.nodeEls.set(p.node.id, g);
    }
    if (opts.values) {
      const tags = el("g", { class: "pg-tags" }, this.svg);
      for (const [k, p] of drawing.pins) {
        const node = this.nodeOf(k);
        const isWire = node?.kind === "wire";
        let x = p.x;
        let y = p.y - 5;
        let anchor: "start" | "end" = "start";
        if (p.side === "l") {
          if (isWire) x += 5;
          else {
            x -= 4;
            anchor = "end";
          }
        } else if (p.side === "r") {
          if (isWire) {
            x -= 5;
            anchor = "end";
          } else x += 4;
        } else {
          x += 5;
          y = p.y + 12;
        }
        const t = text(tags, x, y, "⊥", "pg-tag pg-unknown", anchor);
        t.dataset["pin"] = k;
        this.tags.set(k, t);
      }
    }
  }

  private nodeOf(pin: string): Node | undefined {
    const id = pin.slice(0, pin.lastIndexOf("."));
    return this.drawing.nodes.find((n) => n.node.id === id)?.node;
  }

  /** Shows the parts made up to a construction step; marks those made by it. */
  reveal(vis: (origin: number | undefined) => Visibility): void {
    const apply = (e: Element, origin: number | undefined) => {
      const v = vis(origin);
      e.classList.toggle("pg-hidden", v === "hidden");
      e.classList.toggle("pg-new", v === "new");
    };
    for (const p of this.drawing.nodes) apply(this.nodeEls.get(p.node.id)!, p.node.origin);
    for (const r of this.drawing.routes) apply(this.routeEls.get(r.id)!, r.origin);
    for (const g of this.groupEls) apply(g.el, g.origin);
    for (const d of this.dotEls) apply(d.el, d.origin);
  }

  /** Writes the value at every pin; marks the pins in `fresh`. */
  setValues(pins: ReadonlyMap<string, BV>, fresh: ReadonlySet<string> = new Set()): void {
    for (const [k, t] of this.tags) {
      const v = pins.get(k);
      t.textContent = show(v);
      t.classList.toggle("pg-unknown", v === undefined);
      t.classList.toggle("pg-fresh", fresh.has(k));
    }
  }

  /** Marks nodes and connections (by id) as linked to what the reader points at. */
  link(ids: ReadonlySet<string>): void {
    for (const [id, e] of this.nodeEls) e.classList.toggle("pg-linked", ids.has(id));
    for (const [id, e] of this.routeEls) e.classList.toggle("pg-linked", ids.has(id));
  }

  /** Marks the nodes and connections a rule just used. */
  focus(ids: ReadonlySet<string>): void {
    for (const [id, e] of this.nodeEls) e.classList.toggle("pg-focus", ids.has(id));
    for (const [id, e] of this.routeEls) e.classList.toggle("pg-focus", ids.has(id));
  }

  /** The id of the node or connection an event happened on, if any. */
  static idAt(target: EventTarget | null): string | null {
    let e = target as Element | null;
    while (e && !(e instanceof SVGSVGElement)) {
      const id = e.getAttribute?.("data-id");
      if (id) return id;
      e = e.parentElement;
    }
    return null;
  }

  /** The pin key of a value tag an event happened on, if any. */
  static pinAt(target: EventTarget | null): string | null {
    const e = target as Element | null;
    return e?.getAttribute?.("data-pin") ?? null;
  }
}

function onRoute(r: Route, d: Pt): boolean {
  for (let i = 0; i + 1 < r.points.length; i++) {
    const p = r.points[i]!;
    const q = r.points[i + 1]!;
    if (p.x === q.x && d.x === p.x && d.y >= Math.min(p.y, q.y) && d.y <= Math.max(p.y, q.y)) return true;
    if (p.y === q.y && d.y === p.y && d.x >= Math.min(p.x, q.x) && d.x <= Math.max(p.x, q.x)) return true;
  }
  return false;
}

function pinCircle(g: Element, x: number, y: number): void {
  el("circle", { cx: x, cy: y, r: 2.6, class: "pg-pin" }, g);
}

export function drawNode(g: Element, p: PlacedNode): void {
  const n = p.node;
  const { x, y, w, h } = p;
  // An invisible rectangle, so the whole node can be pointed at.
  el("rect", { x, y, width: w, height: h, class: "pg-hit" }, g);
  switch (n.kind) {
    case "wire": {
      const ly = y + 20;
      el("line", { x1: x, y1: ly, x2: x + w, y2: ly, class: "pg-line" }, g);
      arrow(g, { x: x + w / 2 + 3, y: ly }, 1, 0);
      if (n.w > 1) busMark(g, { x: x + w * 0.34, y: ly }, n.w);
      pinCircle(g, x, ly);
      pinCircle(g, x + w, ly);
      const label = n.role === "internal" ? n.name : `${n.name}`;
      text(g, x + w / 2, ly + 17, label, n.role === "internal" ? "pg-name" : "pg-name pg-port");
      break;
    }
    case "const":
      text(g, x + w / 2, y + h / 2 + FONT * 0.35, n.text, "pg-const");
      el("circle", { cx: x + w, cy: y + h / 2, r: 1.8, class: "pg-dot" }, g);
      break;
    case "reg": {
      el("rect", { x, y, width: w, height: h, class: "pg-box" }, g);
      text(g, x + w / 2, y + 17, "register", "pg-small");
      el("path", { d: `M ${x + w / 2 - 6} ${y + h} L ${x + w / 2} ${y + h - 8} L ${x + w / 2 + 6} ${y + h}`, class: "pg-line" }, g);
      break;
    }
    case "op": {
      if (n.op.t === "mux") {
        el("path", { d: `M ${x} ${y} L ${x + w} ${y + 10} L ${x + w} ${y + h - 10} L ${x} ${y + h} Z`, class: "pg-box" }, g);
        text(g, x + 7, y + 18 + 3.5, "1", "pg-small", "middle");
        text(g, x + 7, y + 38 + 3.5, "0", "pg-small", "middle");
      } else {
        el("rect", { x, y, width: w, height: h, class: "pg-box" }, g);
        text(g, x + w / 2, y + h / 2 + FONT * 0.35, opLabel(n.op), "pg-op");
      }
      break;
    }
    case "inst": {
      el("rect", { x, y, width: w, height: h, class: "pg-box" }, g);
      text(g, x + w / 2, y + 16, `${n.name}: ${n.module}`, "pg-op");
      const ins = n.ports.filter((q) => q.dir === "input" && !q.clock);
      const outs = n.ports.filter((q) => q.dir === "output");
      ins.forEach((q, i) => text(g, x + 5, y + 30 + i * 20 + 3.5, q.name, "pg-small", "start"));
      outs.forEach((q, i) => text(g, x + w - 5, y + 30 + i * 20 + 3.5, q.name, "pg-small", "end"));
      n.ports.filter((q) => q.clock).forEach((q, i) => {
        const cy = y + 30 + (ins.length + i) * 20;
        el("path", { d: `M ${x} ${cy - 6} L ${x + 8} ${cy} L ${x} ${cy + 6}`, class: "pg-line" }, g);
        text(g, x + 11, cy + 3.5, q.name, "pg-small", "start");
      });
      break;
    }
  }
}
