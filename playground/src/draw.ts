// Draws a laid-out circuit as SVG, in the style of the tutorial's figures:
// light grey lines on black, wires with open pins at both ends and an arrow
// in the middle, buses marked with a slash and their width.
//
// Every name and value is set with textContent, never parsed as markup.

import type { Node } from "./circuit.ts";
import { opLabel } from "./circuit.ts";
import type { Drawing, PlacedNode, Pt, Route } from "./layout.ts";
import { boxRows, FONT, insideAt, PAD, textWidth } from "./layout.ts";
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

/** A connection's arrow and, for a bus, its width. */
export function marks(parent: Element, points: readonly Pt[], w: number): void {
  const segs = points.slice(1).map((q, i) => [points[i]!, q] as const);
  const size = ([p, q]: readonly [Pt, Pt]) => Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
  const flat = segs.filter(([p, q]) => p.y === q.y);
  const bus = w > 1 ? flat.find((s) => size(s) >= 22) : undefined;
  // The arrow goes on the last horizontal piece long enough to hold one, unless the bus mark is in its place.
  const free = (s: readonly [Pt, Pt]) => size(s) >= 16 && !(s === bus && Math.abs(size(s) / 2 - 20) < 10);
  const seg = flat.filter(free).pop() ?? segs.filter(free).pop() ?? segs[segs.length - 1];
  // If there is only one short piece, they share it.
  const share = bus !== undefined && seg === bus && !free(bus);
  if (bus) busMark(parent, { x: bus[0].x + Math.sign(bus[1].x - bus[0].x) * (share ? size(bus) * 0.3 : 20), y: bus[0].y }, w);
  if (seg) {
    const [p, q] = seg;
    const t = share ? 0.75 : 0.5;
    arrow(parent, { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }, q.x - p.x, q.y - p.y);
  }
}

function routePath(r: Route): string {
  return r.points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
}

export type Visibility = "hidden" | "shown" | "new";

export interface ViewOptions {
  /** Show a value tag at every pin. */
  readonly values: boolean;
  /** The port wires go on outside this drawing, as in a submodule box. */
  readonly joined?: boolean;
  /** Draw the edge of the module's box around the circuit, with its ports on it. */
  readonly outline?: { readonly name: string; readonly clock: string | null };
}

/** How far a module's outline is from its circuit. */
const EDGE = 16;

function portWires(d: Drawing, role: "input" | "output"): { name: string; at: Pt }[] {
  return d.nodes.flatMap(({ node: n }) =>
    n.kind === "wire" && n.role === role ? [{ name: n.name, at: d.pins.get(`${n.id}.${role === "input" ? "i" : "o"}`)! }] : [],
  );
}

/** The space an outline takes up around its circuit, its port names included. */
function outlineRoom(d: Drawing, clock: string | null): { left: number; right: number; top: number; bottom: number } {
  const room = (names: string[]) => EDGE + 8 + Math.max(0, ...names.map((n) => textWidth(n)));
  return {
    left: room([...portWires(d, "input").map((p) => p.name), ...(clock === null ? [] : [clock])]),
    right: room(portWires(d, "output").map((p) => p.name)),
    top: EDGE + 20,
    bottom: EDGE + (clock === null ? 0 : 14),
  };
}

/** The edge of a module's box as in the tutorial's figures: dashed, its name above, its ports dots on the edge. */
function drawOutline(svg: Element, d: Drawing, name: string, clock: string | null): void {
  const g = el("g", { class: "pg-outline" }, svg);
  const [x0, x1] = [-EDGE, d.width + EDGE];
  const bottom = d.height + EDGE + (clock === null ? 0 : 14);
  el("rect", { x: x0, y: -EDGE, width: x1 - x0, height: bottom + EDGE, class: "pg-boundary" }, g);
  text(g, x0, -EDGE - 7, name, "pg-op", "start");
  const port = (label: string, at: Pt, x: number, side: "start" | "end") => {
    el("line", { x1: x, y1: at.y, x2: at.x, y2: at.y, class: "pg-line" }, g);
    el("circle", { cx: x, cy: at.y, r: 2.4, class: "pg-dot" }, g);
    text(g, x + (side === "end" ? -8 : 8), at.y + FONT * 0.35, label, "pg-name", side);
  };
  for (const p of portWires(d, "input")) port(p.name, p.at, x0, "end");
  for (const p of portWires(d, "output")) port(p.name, p.at, x1, "start");
  if (clock !== null) {
    // Not a wire here, so only the triangle, as on a box.
    const y = d.height + EDGE - 2;
    el("path", { d: `M ${x0} ${y - 6} L ${x0 + 8} ${y} L ${x0} ${y + 6}`, class: "pg-line" }, g);
    text(g, x0 - 8, y + FONT * 0.35, clock, "pg-name", "end");
  }
}

/** An SVG drawing of a circuit, with value tags and highlighting. */
export class CircuitView {
  readonly svg: SVGSVGElement;
  readonly drawing: Drawing;
  private readonly tags = new Map<string, SVGTextElement>();
  private readonly nodeEls = new Map<string, SVGGElement>();
  private readonly routeEls = new Map<string, SVGGElement>();
  private readonly groupEls: { el: SVGGElement; origin: number | undefined }[] = [];
  /** The connection snapping each driven wire's input pin onto an output pin, by the wire's id. */
  private readonly drivers = new Map<string, Route>();

  constructor(drawing: Drawing, opts: ViewOptions) {
    this.drawing = drawing;
    const pad = PAD;
    const around = opts.outline ? outlineRoom(drawing, opts.outline.clock) : { left: 0, right: 0, top: 0, bottom: 0 };
    const w = drawing.width + 2 * pad + around.left + around.right;
    const h = drawing.height + 2 * pad + around.top + around.bottom;
    this.svg = el("svg", { viewBox: `${-pad - around.left} ${-pad - around.top} ${w} ${h}`, class: "pg-svg", role: "img" });
    this.svg.dataset["w"] = String(w);
    this.svg.dataset["h"] = String(h);

    if (opts.outline) drawOutline(this.svg, drawing, opts.outline.name, opts.outline.clock);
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
      const to = this.nodeOf(r.to);
      if (to?.kind === "wire") this.drivers.set(to.id, r); // the beginning of that wire
      else marks(g, r.points, this.nodeOf(r.from)?.kind === "wire" ? 1 : r.w); // named wires show their own width
      this.routeEls.set(r.id, g);
    }
    const nodes = el("g", {}, this.svg);
    for (const p of drawing.nodes) {
      const g = el("g", { class: `pg-node pg-${p.node.kind}`, "data-id": p.node.id }, nodes);
      drawNode(g, p);
      this.nodeEls.set(p.node.id, g);
      if (p.node.kind !== "wire") continue;
      if (this.drivers.has(p.node.id)) g.classList.add("pg-snapped");
      // A port wire that goes on outside doesn't start or end here.
      if ((opts.outline || opts.joined) && p.node.role === "input") g.classList.add("pg-snapped");
      if ((opts.outline || opts.joined) && p.node.role === "output" && !drawing.routes.some((r) => r.from === `${p.node.id}.o`)) g.classList.add("pg-goes-on");
    }
    if (opts.values) {
      const tags = el("g", { class: "pg-tags" }, this.svg);
      for (const [k, p] of drawing.pins) {
        const node = this.nodeOf(k);
        // A snapped input pin is the output pin it is on, which shows the value.
        if (node && this.drivers.has(node.id) && k.endsWith(".i")) continue;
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
    for (const { node: n } of this.drawing.nodes) {
      const e = this.nodeEls.get(n.id)!;
      apply(e, n.origin);
      const driver = this.drivers.get(n.id);
      if (!driver) continue;
      // The wire has its own input pin until that is snapped onto another pin.
      const v = vis(driver.origin);
      e.classList.toggle("pg-snapped", v !== "hidden");
      if (v === "new") e.classList.add("pg-new");
    }
    for (const r of this.drawing.routes) apply(this.routeEls.get(r.id)!, r.origin);
    for (const g of this.groupEls) apply(g.el, g.origin);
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

  /** Puts a small drawing of its circuit inside a submodule box, joined to the box's pins; `fill` shows it. */
  putInside(id: string, inside: SVGSVGElement): void {
    const p = this.drawing.nodes.find((n) => n.node.id === id);
    const e = this.nodeEls.get(id);
    if (!p?.inside || !e || p.node.kind !== "inst") return;
    const { w, h, ports } = p.inside;
    const g = el("g", { class: "pg-inside pg-hidden" }, e);
    const at = insideAt(p.node);
    for (const [k, v] of Object.entries({ x: p.x + at.x, y: p.y + at.y, width: w, height: h })) inside.setAttribute(k, String(v));
    inside.removeAttribute("role");
    g.append(inside);
    // From each pin of the box to the outer pin of its port wire. Lower ones
    // bend closer to the drawing, so that they don't cross.
    const rows = boxRows(p.node, p.inside);
    const join = (list: typeof rows.ins, edge: number, near: number, inwards: 1 | -1) => {
      list.forEach((r, i) => {
        const q = ports.get(r.name);
        if (!q) return;
        const end = { x: p.x + at.x + q.x, y: p.y + at.y + q.y };
        const y = p.y + r.y;
        const bend = near - (inwards * 10 * (list.length - i)) / (list.length + 1);
        const points = Math.abs(y - end.y) < 0.01 ? [{ x: edge, y }, end] : [{ x: edge, y }, { x: bend, y }, { x: bend, y: end.y }, end];
        el("path", { d: points.map((t, k) => `${k ? "L" : "M"} ${t.x} ${t.y}`).join(" "), class: "pg-line" }, g);
      });
    };
    join(rows.ins, p.x, p.x + at.x, 1);
    join(rows.outs, p.x + p.w, p.x + at.x + w, -1);
  }

  /** Shows the insides of these submodule boxes, and hides the others'. */
  fill(ids: ReadonlySet<string>): void {
    for (const [id, e] of this.nodeEls) {
      const inside = e.querySelector(":scope > .pg-inside");
      if (!inside) continue;
      const on = ids.has(id);
      inside.classList.toggle("pg-hidden", !on);
      e.classList.toggle("pg-filled", on);
      if (on) {
        e.setAttribute("tabindex", "0");
        e.setAttribute("role", "button");
      } else {
        e.removeAttribute("tabindex");
        e.removeAttribute("role");
      }
    }
  }

  /** Whether a connection is the beginning of one of these wires. */
  private begins(r: Route, ids: ReadonlySet<string>): boolean {
    const id = r.to.slice(0, r.to.lastIndexOf("."));
    return this.drivers.has(id) && ids.has(id);
  }

  /** Marks nodes and connections (by id) as linked to what the reader points at. */
  link(ids: ReadonlySet<string>): void {
    for (const [id, e] of this.nodeEls) e.classList.toggle("pg-linked", ids.has(id));
    for (const r of this.drawing.routes) this.routeEls.get(r.id)!.classList.toggle("pg-linked", ids.has(r.id) || this.begins(r, ids));
  }

  /** Marks the nodes and connections that have passed on a value, and among them the ones that just did. */
  progress(done: ReadonlySet<string>, now: ReadonlySet<string>): void {
    for (const [cls, ids] of [["pg-done", done], ["pg-focus", now]] as const) {
      for (const [id, e] of this.nodeEls) e.classList.toggle(cls, ids.has(id));
      for (const r of this.drawing.routes) this.routeEls.get(r.id)!.classList.toggle(cls, ids.has(r.id) || this.begins(r, ids));
    }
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

function pinCircle(g: Element, x: number, y: number, cls: string): void {
  el("circle", { cx: x, cy: y, r: 2.6, class: `pg-pin ${cls}` }, g);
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
      pinCircle(g, x, ly, "pg-start");
      pinCircle(g, x + w, ly, "pg-end");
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
      if (n.name !== undefined) text(g, x + w / 2, y + h + 14, n.name, "pg-name");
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
      const rows = boxRows(n, p.inside);
      // Beside the pin, or above the line that goes on inside.
      const up = p.inside ? -5 : 3.5;
      for (const r of rows.ins) text(g, x + 5, y + r.y + up, r.name, "pg-small", "start");
      for (const r of rows.outs) text(g, x + w - 5, y + r.y + up, r.name, "pg-small", "end");
      for (const r of rows.clocks) {
        const cy = y + r.y;
        el("path", { d: `M ${x} ${cy - 6} L ${x + 8} ${cy} L ${x} ${cy + 6}`, class: "pg-line" }, g);
        text(g, x + 11, cy + 3.5, r.name, "pg-small", "start");
      }
      break;
    }
  }
}
