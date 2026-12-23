// The circuit editor: build circuits by hand.
//
//  - "wire" makes a named wire or bus (internal, or a port of the box being edited);
//  - "expression" turns a SystemVerilog expression into boxes, connected to
//    the wires it names; its output pin is left for you to connect;
//  - "register" makes a named register (clocked by the one implicit clock);
//  - "new box" starts a box definition of your own, whose input and output
//    wires are its ports; "insert box" puts one in the circuit being edited;
//    "make top" makes the box being edited the one that runs.
//
// Drag a part to move it (it snaps to the grid; hold Shift to move freely); drag from a pin to another pin to connect them
// (an output pin to an input pin, one driver per input pin, equal widths), or drop a part so that its pin is on another pin.
// A wire connected at its input pin starts at the output pin it is snapped onto.
// Click to select; Delete removes; double-click a box to edit its definition.
// "run" executes the circuit, as in "Execution of Circuits", arranged as you left it.

import { SvError } from "../ast.ts";
import type { TExpr } from "../check.ts";
import { checkExpr } from "../check.ts";
import type { Circuit, Edge, Library, Node, PinRef, PortInfo } from "../circuit.ts";
import { flatten, inputPins, outputPins, pinKey } from "../circuit.ts";
import { CircuitView, drawNode, el, marks } from "../draw.ts";
import type { Arrangement } from "../arrange.ts";
import { arrange, connect as connectParts } from "../arrange.ts";
import { geometry } from "../layout.ts";
import type { Routed } from "../route.ts";
import { RESERVED } from "../keywords.ts";
import { parseExpr } from "../parser.ts";
import { MAX_WIDTH } from "../values.ts";
import { Canvas } from "./canvas.ts";
import { circuitRunner } from "./circuitWindow.ts";
import { button, h, popover, narrow } from "./dom.ts";
import { frame, group } from "./frame.ts";
import type { Frame } from "./frame.ts";
import { load, store } from "./store.ts";

interface Pos {
  x: number;
  y: number;
}

interface HandModule {
  name: string;
  nodes: Node[];
  edges: Edge[];
  pos: Record<string, Pos>;
}

interface HandLib {
  version: 1;
  root: string;
  modules: HandModule[];
  next: number;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const LIMITS = { modules: 30, nodes: 400, edges: 800 };
/** Grid spacing: parts snap so their left edge and first input pin sit on it. */
const GRID = 20;
/** How near a dragged part's pin has to come to another pin to snap onto it. */
const MAGNET = 12;
let gridIds = 0;

/** The circuit an exercise is answered with, in place of the reader's own. */
export interface ExerciseCircuit {
  readonly title: string;
  readonly storage: string;
  /** The circuit's name and its ports, there from the start. */
  readonly name: string;
  readonly inputs: readonly { readonly name: string; readonly w: number }[];
  readonly outputs: readonly { readonly name: string; readonly w: number }[];
  /** Called when the drawing changes, and to check the circuit. */
  readonly changed: () => void;
  /** Called when the reader starts over. */
  readonly restart: () => void;
  readonly check: (lib: Library) => void;
}

/** What the editor starts with: nothing, or an exercise's ports. */
function startLib(ex: ExerciseCircuit | undefined): HandLib {
  if (!ex) return { version: 1, root: "main", modules: [{ name: "main", nodes: [], edges: [], pos: {} }], next: 1 };
  const nodes: Node[] = [];
  const pos: Record<string, Pos> = {};
  const add = (role: "input" | "output", ports: ExerciseCircuit["inputs"], x: number) => {
    for (const [i, p] of ports.entries()) {
      const n: Node = { kind: "wire", id: `n${nodes.length + 1}`, name: p.name, w: p.w, role };
      nodes.push(n);
      const g = geometry(n);
      pos[n.id] = { x, y: 100 + 80 * i - g.pins.get("i")!.y };
    }
  };
  add("input", ex.inputs, 40);
  // Within reach at the width of the page.
  const [beside, alone] = narrow() ? [280, 140] : [540, 240];
  add("output", ex.outputs, ex.inputs.length ? beside : alone);
  return { version: 1, root: ex.name, modules: [{ name: ex.name, nodes, edges: [], pos }], next: nodes.length + 1 };
}

// ---------------------------------------------------------------------------
// Saving and loading. What comes back from storage is checked field by field:
// it may have been written by an older version, or edited by hand.

function isObj(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}
const isName = (x: unknown): x is string => typeof x === "string" && NAME.test(x);
const isWidth = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 1 && x <= MAX_WIDTH;
const isId = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9_:#]{1,40}$/.test(x);
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && Math.abs(x) < 1e6;

function loadNode(x: unknown): Node | null {
  if (!isObj(x) || !isId(x["id"])) return null;
  const id = x["id"];
  switch (x["kind"]) {
    case "wire":
      if (!isName(x["name"]) || !isWidth(x["w"]) || !["input", "output", "internal"].includes(x["role"] as string)) return null;
      return { kind: "wire", id, name: x["name"], w: x["w"], role: x["role"] as "input" | "output" | "internal" };
    case "reg":
      if (!isWidth(x["w"]) || (x["name"] !== undefined && !isName(x["name"]))) return null;
      return { kind: "reg", id, w: x["w"], ...(isName(x["name"]) ? { name: x["name"] } : {}) };
    case "const": {
      const v = x["v"];
      if (!isObj(v) || !isWidth(v["width"]) || typeof v["value"] !== "string" || !/^\d{1,20}$/.test(v["value"])) return null;
      const value = BigInt(v["value"]);
      if (value >= 1n << BigInt(v["width"])) return null;
      return { kind: "const", id, v: { width: v["width"], value }, text: `${v["width"]}'d${value}` };
    }
    case "op": {
      const op = x["op"];
      const ins = x["ins"];
      if (!isObj(op) || !Array.isArray(ins) || !ins.every(isWidth) || ins.length > 16 || !isWidth(x["w"])) return null;
      const t = op["t"];
      const BIN = ["*", "+", "-", "<<", ">>", "<", "<=", ">", ">=", "==", "!=", "&", "^", "|", "&&", "||"];
      if (t === "bin" && BIN.includes(op["op"] as string)) return { kind: "op", id, op: { t, op: op["op"] as never }, ins, w: x["w"] };
      if (t === "un" && (op["op"] === "~" || op["op"] === "!")) return { kind: "op", id, op: { t, op: op["op"] }, ins, w: x["w"] };
      if (t === "mux") return { kind: "op", id, op: { t }, ins, w: x["w"] };
      if (t === "cat" && isNum(op["n"])) return { kind: "op", id, op: { t, n: op["n"] }, ins, w: x["w"] };
      if (t === "slice" && isNum(op["hi"]) && isNum(op["lo"]) && typeof op["label"] === "string" && /^\[\d+(:\d+)?\]$/.test(op["label"])) {
        return { kind: "op", id, op: { t, hi: op["hi"], lo: op["lo"], label: op["label"] }, ins, w: x["w"] };
      }
      return null;
    }
    case "inst":
      if (!isName(x["module"]) || !isName(x["name"])) return null;
      return { kind: "inst", id, module: x["module"], name: x["name"], ports: [] };
  }
  return null;
}

function loadLib(raw: string | null): HandLib | null {
  if (raw === null || raw.length > 2_000_000) return null;
  let x: unknown;
  try {
    x = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(x) || x["version"] !== 1 || !isName(x["root"]) || !Array.isArray(x["modules"]) || !isNum(x["next"])) return null;
  if (x["modules"].length === 0 || x["modules"].length > LIMITS.modules) return null;
  const modules: HandModule[] = [];
  for (const m of x["modules"]) {
    if (!isObj(m) || !isName(m["name"]) || !Array.isArray(m["nodes"]) || !Array.isArray(m["edges"]) || !isObj(m["pos"])) return null;
    if (m["nodes"].length > LIMITS.nodes || m["edges"].length > LIMITS.edges) return null;
    const nodes: Node[] = [];
    for (const n of m["nodes"]) {
      const ok = loadNode(n);
      if (!ok) return null;
      nodes.push(ok);
    }
    const edges: Edge[] = [];
    for (const e of m["edges"]) {
      if (!isObj(e) || !isId(e["id"]) || !isObj(e["from"]) || !isObj(e["to"]) || !isWidth(e["w"])) return null;
      const f = e["from"];
      const t = e["to"];
      if (!isId(f["node"]) || !isId(t["node"]) || typeof f["pin"] !== "string" || typeof t["pin"] !== "string") return null;
      if (f["pin"].length > 40 || t["pin"].length > 40) return null;
      edges.push({ id: e["id"], from: { node: f["node"], pin: f["pin"] }, to: { node: t["node"], pin: t["pin"] }, w: e["w"] });
    }
    const pos: Record<string, Pos> = {};
    for (const [k, p] of Object.entries(m["pos"])) {
      if (!isId(k) || !isObj(p) || !isNum(p["x"]) || !isNum(p["y"])) return null;
      pos[k] = { x: p["x"], y: p["y"] };
    }
    modules.push({ name: m["name"], nodes, edges, pos });
  }
  if (new Set(modules.map((m) => m.name)).size !== modules.length) return null;
  if (!modules.some((m) => m.name === x["root"])) return null;
  const lib: HandLib = { version: 1, root: x["root"], modules, next: Math.floor(x["next"]) };
  normalize(lib);
  return lib;
}

function saveLib(lib: HandLib): string {
  return JSON.stringify(lib, (_, v) => (typeof v === "bigint" ? v.toString() : v));
}

// ---------------------------------------------------------------------------
// Keeping a library consistent.

/** A box's ports: its input wires, then its output wires, in the order they were made. */
function portsOf(m: HandModule): PortInfo[] {
  const wires = m.nodes.filter((n): n is Node & { kind: "wire" } => n.kind === "wire" && n.role !== "internal");
  return [
    ...wires.filter((w) => w.role === "input").map((w) => ({ name: w.name, dir: "input" as const, w: w.w, clock: false })),
    ...wires.filter((w) => w.role === "output").map((w) => ({ name: w.name, dir: "output" as const, w: w.w, clock: false })),
  ];
}

/** Refreshes every box's ports from its definition; drops connections to ports that are gone or changed. */
function normalize(lib: HandLib): void {
  const byName = new Map(lib.modules.map((m) => [m.name, m]));
  for (const m of lib.modules) {
    m.nodes = m.nodes.filter((n) => n.kind !== "inst" || byName.has(n.module));
    m.nodes = m.nodes.map((n) => (n.kind === "inst" ? { ...n, ports: portsOf(byName.get(n.module)!) } : n));
    // Registers saved before they had names get one.
    for (const [i, n] of m.nodes.entries()) if (n.kind === "reg" && n.name === undefined) m.nodes[i] = { ...n, name: freeRegName(m) };
    const ids = new Map(m.nodes.map((n) => [n.id, n]));
    const pinOk = (p: PinRef, out: boolean, w: number) => {
      const n = ids.get(p.node);
      if (!n) return false;
      const pins = out ? outputPins(n) : inputPins(n);
      return pins.some((q) => q.pin === p.pin && q.w === w);
    };
    const seen = new Set<string>();
    m.edges = m.edges.filter((e) => {
      const k = pinKey(e.to);
      if (seen.has(k) || !pinOk(e.from, true, e.w) || !pinOk(e.to, false, e.w)) return false;
      seen.add(k);
      return true;
    });
    for (const k of Object.keys(m.pos)) if (!ids.has(k)) delete m.pos[k];
  }
}

function hasName(m: HandModule, name: string): boolean {
  return m.nodes.some((n) => (n.kind === "wire" || n.kind === "inst" || n.kind === "reg") && n.name === name);
}

/** The first of reg1, reg2, ... that is still free. */
function freeRegName(m: HandModule): string {
  let i = 1;
  while (hasName(m, `reg${i}`)) i++;
  return `reg${i}`;
}

/** Whether box `inner` contains box `outer`, however deeply (so `outer` can't contain `inner`). */
function contains(lib: HandLib, inner: string, outer: string): boolean {
  if (inner === outer) return true;
  const m = lib.modules.find((x) => x.name === inner);
  return !!m && m.nodes.some((n) => n.kind === "inst" && contains(lib, n.module, outer));
}

function toLibrary(lib: HandLib, root: string): Library {
  const modules = new Map<string, Circuit>();
  for (const m of lib.modules) modules.set(m.name, { name: m.name, nodes: m.nodes, edges: m.edges });
  return { modules, root };
}

/** Problems a reader should know about before running: undriven pins and combinational cycles. */
function problems(m: HandModule): { text: string; ids: string[] }[] {
  const out: { text: string; ids: string[] }[] = [];
  const driven = new Set(m.edges.map((e) => pinKey(e.to)));
  const label = (n: Node) => (n.kind === "wire" ? n.name : n.kind === "inst" ? n.name : n.kind === "reg" ? (n.name ?? "a register") : n.kind === "const" ? n.text : "a box");
  for (const n of m.nodes) {
    if (n.kind === "wire" && n.role === "input") continue;
    for (const p of inputPins(n)) {
      if (!driven.has(`${n.id}.${p.pin}`)) {
        out.push({ text: `${label(n)}'s input pin${p.label && n.kind === "inst" ? ` ${p.label}` : ""} isn't connected`, ids: [n.id] });
      }
    }
  }
  // Combinational cycles: a cycle that doesn't pass through a register.
  const next = new Map<string, string[]>();
  for (const e of m.edges) {
    const from = m.nodes.find((n) => n.id === e.from.node);
    if (from?.kind === "reg") continue;
    const l = next.get(e.from.node) ?? [];
    l.push(e.to.node);
    next.set(e.from.node, l);
  }
  const state = new Map<string, number>();
  const stack: string[] = [];
  let cycle: string[] | null = null;
  const dfs = (id: string) => {
    if (cycle) return;
    state.set(id, 1);
    stack.push(id);
    for (const t of next.get(id) ?? []) {
      if (state.get(t) === 1) {
        cycle = stack.slice(stack.indexOf(t));
        return;
      }
      if (!state.has(t)) dfs(t);
      if (cycle) return;
    }
    stack.pop();
    state.set(id, 2);
  };
  for (const n of m.nodes) if (!state.has(n.id)) dfs(n.id);
  if (cycle) out.push({ text: "a combinational cycle (a loop with no register in it)", ids: cycle });
  return out;
}

// ---------------------------------------------------------------------------

export function editorWindow(opts: { expand?: () => void; close?: () => void } = {}, exercise?: ExerciseCircuit): Frame {
  const f = frame(exercise?.title ?? "Circuit editor", opts);
  const storage = exercise?.storage ?? "pg-editor:v1";
  let lib: HandLib = loadLib(load(storage)) ?? startLib(exercise);
  let current = lib.root;
  const undo: string[] = [];
  const redo: string[] = [];
  let selected: { kind: "node" | "edge"; id: string } | null = null;
  let mode: "edit" | "run" = "edit";

  const mod = (): HandModule => lib.modules.find((m) => m.name === current)!;
  const fresh = (p: string) => `${p}${lib.next++}`;
  const save = () => store(storage, saveLib(lib));
  const change = (fn: () => string | void): void => {
    const before = saveLib(lib);
    const msg = fn();
    if (typeof msg === "string") {
      f.setStatus(msg, "warn");
      lib = loadLib(before) ?? lib;
      return;
    }
    normalize(lib);
    undo.push(before);
    if (undo.length > 100) undo.shift();
    redo.length = 0;
    save();
    render();
  };

  // --- Drawing ---------------------------------------------------------------
  const canvas = new Canvas();
  canvas.area.classList.add("pg-fixed", "pg-editor-area");
  const svg = el("svg", { class: "pg-svg pg-editor-svg", tabindex: "0", role: "application", "aria-label": "Circuit editor drawing" });
  canvas.show(svg);
  canvas.setScale(narrow() ? 0.85 : 1.25);
  const where = h("div", { class: "pg-where" });
  where.hidden = exercise !== undefined;
  const editPane = h("div", { class: "pg-edit-pane" }, where, canvas.el);
  const runPane = h("div", { class: "pg-run-pane", hidden: "" });
  f.body.append(editPane, runPane);

  const placed = (n: Node) => {
    const p = mod().pos[n.id] ?? { x: 40, y: 40 };
    const g = geometry(n);
    return { node: n, x: p.x, y: p.y, w: g.w, h: g.h, pins: g.pins };
  };
  /** The grid position nearest to `raw` for part `n`: left edge and its first
   *  pin (an input pin if it has one) on grid points. */
  const snapPos = (n: Node, raw: Pos): Pos => {
    const pins = [...geometry(n).pins.values()];
    const anchor = pins.find((q) => q.side === "l") ?? pins[0];
    const ay = anchor ? anchor.y : 0;
    const x = Math.max(0, Math.round(raw.x / GRID) * GRID);
    let y = Math.round((raw.y + ay) / GRID) * GRID - ay;
    while (y < 0) y += GRID;
    return { x, y };
  };
  const snapNode = (id: string) => {
    const n = mod().nodes.find((x) => x.id === id);
    const p = mod().pos[id];
    if (n && p) mod().pos[id] = snapPos(n, p);
  };
  const pinPos = (ref: PinRef) => {
    const n = mod().nodes.find((x) => x.id === ref.node);
    if (!n) return null;
    const p = placed(n);
    const q = p.pins.get(ref.pin);
    return q ? { x: p.x + q.x, y: p.y + q.y, side: q.side } : null;
  };
  const gridId = `pg-grid-${++gridIds}`;
  let warnIds = new Set<string>();
  const render = () => {
    exercise?.changed();
    const m = mod();
    const probs = problems(m);
    warnIds = new Set(probs.flatMap((p) => p.ids));
    svg.replaceChildren();
    const ps = m.nodes.map(placed);
    const maxX = Math.max(900, Math.floor(canvas.width()), ...ps.map((p) => p.x + p.w + 200));
    const maxY = Math.max(520, ...ps.map((p) => p.y + p.h + 160));
    svg.setAttribute("viewBox", `0 0 ${maxX} ${maxY}`);
    svg.dataset["w"] = String(maxX);
    svg.dataset["h"] = String(maxY);
    el("rect", { x: 0, y: 0, width: maxX, height: maxY, class: "pg-editor-bg" }, svg);
    const defs = el("defs", {}, svg);
    const pat = el("pattern", { id: gridId, x: -1, y: -1, width: GRID, height: GRID, patternUnits: "userSpaceOnUse" }, defs);
    el("circle", { cx: 1, cy: 1, r: 1, class: "pg-grid-dot" }, pat);
    el("rect", { x: 0, y: 0, width: maxX, height: maxY, fill: `url(#${gridId})`, "pointer-events": "none" }, svg);
    const conns = el("g", {}, svg);
    const routed: Routed = connectParts(ps, m.edges);
    const kindOf = new Map(m.nodes.map((n) => [n.id, n.kind]));
    // Wires whose input pin is snapped onto an output pin.
    const snapped = new Set(m.edges.filter((e) => kindOf.get(e.to.node) === "wire").map((e) => e.to.node));
    for (const e of m.edges) {
      const pts = routed.get(e.id);
      if (!pts || pts.length < 2) continue;
      const g = el("g", { class: "pg-conn" + (selected && (selected.id === e.id || (selected.id === e.to.node && snapped.has(e.to.node))) ? " pg-selected" : ""), "data-id": e.id }, conns);
      const d = pts.map((p, i) => `${i ? "L" : "M"} ${p.x} ${p.y}`).join(" ");
      el("path", { d, class: "pg-hitline" }, g);
      el("path", { d, class: "pg-line" }, g);
      // The beginning of a named wire is part of it, and needs no arrow of its own.
      if (!snapped.has(e.to.node)) marks(g, pts, kindOf.get(e.from.node) === "wire" ? 1 : e.w);
    }
    const nodes = el("g", {}, svg);
    for (const p of ps) {
      const cls = ["pg-node", `pg-${p.node.kind}`];
      if (selected?.kind === "node" && selected.id === p.node.id) cls.push("pg-selected");
      if (warnIds.has(p.node.id)) cls.push("pg-warned");
      if (snapped.has(p.node.id)) cls.push("pg-snapped");
      const g = el("g", { class: cls.join(" "), "data-id": p.node.id }, nodes);
      drawNode(g, p);
      if (p.node.kind === "wire" && p.node.role !== "internal") {
        el("text", { x: p.x + p.w / 2, y: p.y + 4, class: "pg-small", "text-anchor": "middle" }, g).textContent = p.node.role;
      }
    }
    // Pin handles, on top, for connecting.
    const handles = el("g", {}, svg);
    for (const p of ps) {
      for (const [pin, q] of p.pins) {
        const isOut = outputPins(p.node).some((o) => o.pin === pin);
        if (!isOut && snapped.has(p.node.id)) continue;
        el("circle", { cx: p.x + q.x, cy: p.y + q.y, r: 7, class: `pg-handle ${isOut ? "pg-out" : "pg-in"}`, "data-pin": `${p.node.id}.${pin}` }, handles);
      }
    }
    canvas.resized();
    // The definitions, for switching between them.
    where.replaceChildren(
      h("span", {}, "Editing "),
      (() => {
        const s = h("select", { "aria-label": "Box being edited" });
        for (const x of lib.modules) {
          const o = h("option", { value: x.name });
          o.textContent = x.name === lib.root ? `${x.name} (top)` : `box ${x.name}`;
          o.selected = x.name === current;
          s.append(o);
        }
        s.addEventListener("change", () => {
          current = s.value;
          selected = null;
          render();
        });
        return s;
      })(),
    );
    if (mode === "edit") {
      if (m.nodes.length === 0) {
        f.setStatus("An empty circuit. Add wires, expressions and registers with the buttons above, then connect them by dragging from pin to pin, or by dropping one pin onto another. Parts snap to the grid; hold Shift while dragging to place one freely.");
      } else if (probs.length) {
        f.setStatus(`${probs.length} thing${probs.length === 1 ? "" : "s"} to fix before every pin can get a value: ${probs.slice(0, 3).map((p) => p.text).join("; ")}${probs.length > 3 ? "; ..." : ""}.`, "warn");
      } else f.setStatus("Every input pin is connected and there is no combinational cycle. Press “run” to execute it.", "ok");
    }
  };

  // --- Making things -----------------------------------------------------------
  /** Whether a rectangle overlaps any part already placed (except those in `skip`). */
  const overlaps = (x: number, y: number, w: number, hh: number, skip: ReadonlySet<string> = new Set()) =>
    mod().nodes.some((n) => {
      if (skip.has(n.id) || !mod().pos[n.id]) return false;
      const p = placed(n);
      return x < p.x + p.w + 44 && p.x < x + w + 44 && y < p.y + p.h + 28 && p.y < y + hh + 28;
    });
  /** A free place for a new part of size w×h, near the middle of the visible area. */
  const spot = (w = 80, hh = 40): Pos => {
    const r = canvas.area.getBoundingClientRect();
    const c = canvas.toDrawing(r.left + r.width / 2, r.top + r.height / 3);
    const cx = Math.max(10, Math.round(c.x - w / 2));
    const cy = Math.max(10, Math.round(c.y - hh / 2));
    for (let ring = 0; ring < 30; ring++) {
      for (let dx = -ring; dx <= ring; dx++) {
        for (const dy of ring === 0 ? [0] : [-ring, ring]) {
          const x = cx + dx * GRID;
          const y = cy + dy * GRID;
          if (x >= 4 && y >= 4 && !overlaps(x, y, w, hh)) return { x, y };
        }
      }
    }
    return { x: cx, y: cy };
  };
  const spotFor = (n: Node): Pos => {
    const g = geometry(n);
    return spot(g.w, g.h);
  };
  const checkName = (name: string): string | null => {
    if (!NAME.test(name)) return "a name is a letter or _, then letters, digits or _ (at most 32)";
    if (RESERVED.has(name)) return `${name} is a reserved word in SystemVerilog`;
    if (hasName(mod(), name)) return `there is already something named ${name} here`;
    return null;
  };
  const anchor = (b: HTMLElement) => {
    const r = b.getBoundingClientRect();
    return { x: r.left, y: r.bottom };
  };

  const addWire = (b: HTMLElement) =>
    popover(f.root, anchor(b), [
      { label: "name", value: "", placeholder: "e.g. wrap" },
      { label: "width (bits)", value: "1" },
      { label: "kind", value: "internal", options: ["internal", "input", "output"] },
    ], ([name = "", width = "1", role = "internal"]) => {
      const bad = checkName(name.trim());
      if (bad) return bad;
      const w = Number(width);
      if (!Number.isInteger(w) || w < 1 || w > MAX_WIDTH) return `the width is a whole number from 1 to ${MAX_WIDTH}`;
      change(() => {
        const id = fresh("n");
        const n: Node = { kind: "wire", id, name: name.trim(), w, role: role as "internal" | "input" | "output" };
        mod().pos[id] = snapPos(n, spotFor(n));
        mod().nodes.push(n);
        selected = { kind: "node", id };
      });
      return null;
    });

  const addRegister = (b: HTMLElement) =>
    popover(f.root, anchor(b), [{ label: "name", value: freeRegName(mod()) }, { label: "width (bits)", value: "1" }], ([name = "", width = "1"]) => {
      const bad = checkName(name.trim());
      if (bad) return bad;
      const w = Number(width);
      if (!Number.isInteger(w) || w < 1 || w > MAX_WIDTH) return `the width is a whole number from 1 to ${MAX_WIDTH}`;
      change(() => {
        const id = fresh("n");
        const n: Node = { kind: "reg", id, w, name: name.trim() };
        mod().pos[id] = snapPos(n, spotFor(n));
        mod().nodes.push(n);
        selected = { kind: "node", id };
      });
      return null;
    });

  const addExpression = (b: HTMLElement) =>
    popover(f.root, anchor(b), [{ label: "expression", value: "", placeholder: "e.g. counter_q == last" }], ([text = ""]) => {
      const widths = new Map<string, number>();
      for (const n of mod().nodes) if (n.kind === "wire") widths.set(n.name, n.w);
      let e: TExpr;
      try {
        e = checkExpr(text, parseExpr(text), widths);
      } catch (err) {
        const reg = mod().nodes.find((n) => n.kind === "reg" && n.name !== undefined && new RegExp(`\\b${n.name}\\b`).test(text));
        if (reg?.kind === "reg") return `${reg.name} is a register: connect its output pin to a wire, and use that wire here`;
        if (err instanceof SvError) return err.message.replace("isn't declared", "isn't a wire here: make it first with “wire”");
        return String(err);
      }
      if (e.k === "ref") return "that's just the wire itself: connect its output pin where you need it";
      change(() => buildExpression(e));
      return null;
    });

  /** Boxes for an expression, laid out as a tree ending at the spot. */
  const buildExpression = (e: TExpr): void => {
    const m = mod();
    // Start to the right of the wires the expression reads.
    const used = new Set<string>();
    const collect = (x: TExpr): void => {
      if (x.k === "ref" || x.k === "slice") used.add(x.name);
      else if (x.k === "un") collect(x.a);
      else if (x.k === "bin") { collect(x.a); collect(x.b); }
      else if (x.k === "cond") { collect(x.c); collect(x.t); collect(x.e); }
      else if (x.k === "cat") x.parts.forEach(collect);
    };
    collect(e);
    const readers = m.nodes.filter((n) => n.kind === "wire" && used.has(n.name) && m.pos[n.id]).map(placed);
    const base = readers.length
      ? { x: Math.max(...readers.map((p) => p.x + p.w)) + 60, y: Math.round(readers.reduce((s, p) => s + p.y, 0) / readers.length) }
      : spot(160, 80);
    const firstNew = m.nodes.length;
    const depthOf = (x: TExpr): number =>
      x.k === "un" ? 1 + depthOf(x.a) : x.k === "bin" ? 1 + Math.max(depthOf(x.a), depthOf(x.b)) :
      x.k === "cond" ? 1 + Math.max(depthOf(x.c), depthOf(x.t), depthOf(x.e)) : x.k === "cat" ? 1 + Math.max(...x.parts.map(depthOf)) : 1;
    const maxDepth = depthOf(e);
    let row = 0;
    const wireOf = (name: string) => m.nodes.find((n) => n.kind === "wire" && n.name === name)!.id;
    const place = (id: string, depth: number, y?: number) => {
      m.pos[id] = { x: base.x + (maxDepth - depth) * 80 - 80 * (maxDepth - 1), y: y ?? base.y + row++ * 60 };
    };
    const connect = (from: PinRef, to: PinRef, w: number) => m.edges.push({ id: fresh("e"), from, to, w });
    const build = (x: TExpr, depth: number): PinRef => {
      const op = (opk: Extract<Node, { kind: "op" }>["op"], ins: number[], kids: TExpr[], pins: string[]): PinRef => {
        const id = fresh("n");
        const startRow = row;
        const srcs = kids.map((k) => build(k, depth + 1));
        m.nodes.push({ kind: "op", id, op: opk, ins, w: x.w });
        place(id, depth, base.y + ((startRow + Math.max(startRow, row - 1)) / 2) * 46);
        srcs.forEach((s, i) => connect(s, { node: id, pin: pins[i]! }, kids[i]!.w));
        return { node: id, pin: "o" };
      };
      switch (x.k) {
        case "ref":
          row++;
          return { node: wireOf(x.name), pin: "o" };
        case "const": {
          const id = fresh("n");
          m.nodes.push({ kind: "const", id, v: x.v, text: x.text });
          place(id, depth);
          return { node: id, pin: "o" };
        }
        case "slice": {
          const id = fresh("n");
          const w = m.nodes.find((n) => n.kind === "wire" && n.name === x.name) as Node & { kind: "wire" };
          m.nodes.push({ kind: "op", id, op: { t: "slice", hi: x.hi, lo: x.lo, label: x.label }, ins: [w.w], w: x.w });
          place(id, depth);
          connect({ node: w.id, pin: "o" }, { node: id, pin: "in0" }, w.w);
          return { node: id, pin: "o" };
        }
        case "un": return op({ t: "un", op: x.op }, [x.a.w], [x.a], ["in0"]);
        case "bin": return op({ t: "bin", op: x.op }, [x.a.w, x.b.w], [x.a, x.b], ["in0", "in1"]);
        case "cond": return op({ t: "mux" }, [x.w, x.w, 1], [x.t, x.e, x.c], ["t", "f", "s"]);
        case "cat": return op({ t: "cat", n: x.parts.length }, x.parts.map((p) => p.w), [...x.parts], x.parts.map((_, i) => `in${i}`));
      }
    };
    const out = build(e, 1);
    // Shift the new boxes right until they don't sit on anything.
    const made = new Set(m.nodes.slice(firstNew).map((n) => n.id));
    for (const id of made) snapNode(id);
    let minX = Infinity;
    for (const id of made) minX = Math.min(minX, m.pos[id]!.x);
    if (minX < GRID) for (const id of made) m.pos[id]!.x += Math.ceil((GRID - minX) / GRID) * GRID;
    for (let tries = 0; tries < 40; tries++) {
      const clash = [...made].some((id) => {
        const n = m.nodes.find((x) => x.id === id)!;
        const p = placed(n);
        return overlaps(p.x, p.y, p.w, p.h, made);
      });
      if (!clash) break;
      for (const id of made) m.pos[id]!.y += GRID;
    }
    selected = { kind: "node", id: out.node };
  };

  const newBox = (b: HTMLElement) =>
    popover(f.root, anchor(b), [{ label: "box name", value: "", placeholder: "e.g. counter" }], ([name = ""]) => {
      const n = name.trim();
      if (!NAME.test(n)) return "a name is a letter or _, then letters, digits or _ (at most 32)";
      if (RESERVED.has(n)) return `${n} is a reserved word in SystemVerilog`;
      if (lib.modules.some((m) => m.name === n)) return `there is already a box named ${n}`;
      if (lib.modules.length >= LIMITS.modules) return "that's as many boxes as the editor holds";
      change(() => {
        lib.modules.push({ name: n, nodes: [], edges: [], pos: {} });
        current = n;
        selected = null;
      });
      f.setStatus(`Editing box ${n}. Its “input” and “output” wires are its ports. Go back with the menu above the drawing, or press “make top” to run this box itself.`);
      return null;
    });

  const insertBox = (b: HTMLElement) => {
    const choices = lib.modules.filter((m) => m.name !== current && !contains(lib, m.name, current) && m.name !== lib.root).map((m) => m.name);
    if (choices.length === 0) {
      f.setStatus("There is no box to insert yet: make one with “new box” first (a box can't contain itself).", "warn");
      return;
    }
    popover(f.root, anchor(b), [{ label: "box", value: choices[0]!, options: choices }, { label: "instance name", value: "" , placeholder: "e.g. C1" }], ([which = "", name = ""]) => {
      const n = name.trim();
      const bad = checkName(n);
      if (bad) return bad;
      change(() => {
        const id = fresh("n");
        const def = lib.modules.find((x) => x.name === which)!;
        const node: Node = { kind: "inst", id, module: which, name: n, ports: portsOf(def) };
        mod().pos[id] = snapPos(node, spotFor(node));
        mod().nodes.push(node);
        selected = { kind: "node", id };
      });
      return null;
    });
  };

  const rename = (b: HTMLElement) => {
    const n = selected?.kind === "node" ? mod().nodes.find((x) => x.id === selected!.id) : undefined;
    if (!n || (n.kind !== "wire" && n.kind !== "inst" && n.kind !== "reg")) {
      f.setStatus("Select a wire, a register or a box first, then rename it.", "warn");
      return;
    }
    popover(f.root, anchor(b), [{ label: "new name", value: n.name ?? "" }], ([name = ""]) => {
      const nn = name.trim();
      if (nn === n.name) return null;
      const bad = checkName(nn);
      if (bad) return bad;
      change(() => {
        mod().nodes = mod().nodes.map((x) => (x.id === n.id ? { ...x, name: nn } as Node : x));
      });
      return null;
    });
  };

  const remove = () => {
    if (!selected) {
      f.setStatus("Select something first (click it), then delete it.", "warn");
      return;
    }
    const s = selected;
    change(() => {
      const m = mod();
      if (s.kind === "edge") m.edges = m.edges.filter((e) => e.id !== s.id);
      else {
        m.nodes = m.nodes.filter((n) => n.id !== s.id);
        m.edges = m.edges.filter((e) => e.from.node !== s.id && e.to.node !== s.id);
      }
      selected = null;
    });
  };

  const deleteBox = () => {
    if (current === lib.root) {
      f.setStatus(`${current} is the top circuit, so it can't be deleted: make another box the top one first, or use “clear”.`, "warn");
      return;
    }
    const gone = current;
    if (!window.confirm(`Delete box ${gone}, and every use of it?`)) return;
    change(() => {
      lib.modules = lib.modules.filter((m) => m.name !== gone);
      current = lib.root;
      selected = null;
    });
  };

  const makeTop = () => {
    if (current === lib.root) {
      f.setStatus(`${current} is already the top circuit.`);
      return;
    }
    change(() => {
      lib.root = current;
    });
    f.setStatus(`${current} is now the top circuit: “run” runs it, with its inputs for you to set.`);
  };

  const clear = () => {
    if (!window.confirm("Remove everything from the editor, including your boxes? (Undo can bring it back.)")) return;
    change(() => {
      const fresh = startLib(undefined);
      lib.modules = fresh.modules;
      lib.root = fresh.root;
      current = lib.root;
      selected = null;
    });
  };

  const doUndo = () => {
    const prev = undo.pop();
    if (prev === undefined) return;
    redo.push(saveLib(lib));
    lib = loadLib(prev) ?? lib;
    if (!lib.modules.some((m) => m.name === current)) current = lib.root;
    selected = null;
    save();
    render();
  };
  const doRedo = () => {
    const nxt = redo.pop();
    if (nxt === undefined) return;
    undo.push(saveLib(lib));
    lib = loadLib(nxt) ?? lib;
    if (!lib.modules.some((m) => m.name === current)) current = lib.root;
    selected = null;
    save();
    render();
  };

  // --- Connecting ---------------------------------------------------------------
  const connect = (a: string, b: string): string | null => {
    const m = mod();
    const parse = (k: string) => {
      const i = k.lastIndexOf(".");
      const node = m.nodes.find((n) => n.id === k.slice(0, i))!;
      const pin = k.slice(i + 1);
      const out = outputPins(node).find((p) => p.pin === pin);
      const inp = inputPins(node).find((p) => p.pin === pin);
      return { node, pin, out, inp };
    };
    let s = parse(a);
    let t = parse(b);
    if (s.inp && t.out) [s, t] = [t, s];
    if (!s.out || !t.inp) return "connect an output pin (on the right) to an input pin (on the left)";
    if (s.node.id === t.node.id && s.node.kind !== "wire") return "that would connect a box to itself";
    if (t.node.kind === "wire" && t.node.role === "input") {
      return `${t.node.name} is an input of ${current}: its value comes from outside`;
    }
    if (s.out.w !== t.inp.w) return `widths must match: that output is ${s.out.w} bit${s.out.w === 1 ? "" : "s"}, the input ${t.inp.w}`;
    if (m.edges.some((e) => e.to.node === t.node.id && e.to.pin === t.pin)) {
      return "that input pin already has a driver: an input pin can only be connected to one output (delete the old connection first)";
    }
    change(() => {
      m.edges.push({ id: fresh("e"), from: { node: s.node.id, pin: s.pin }, to: { node: t.node.id, pin: t.pin }, w: s.out!.w });
    });
    return null;
  };

  /** Pairs of an output pin and an input pin with no driver, one on part `id` and the other not, at most `reach` apart. */
  const pinsNear = (id: string, reach: number): { mine: string; other: string; dx: number; dy: number }[] => {
    const pinsOf = (n: Node, out: boolean) =>
      (out ? outputPins(n) : inputPins(n)).map((p) => ({ key: `${n.id}.${p.pin}`, at: pinPos({ node: n.id, pin: p.pin })! }));
    const driven = new Set(mod().edges.map((e) => pinKey(e.to)));
    // Nothing in this circuit can drive its input wires.
    for (const n of mod().nodes) if (n.kind === "wire" && n.role === "input") driven.add(`${n.id}.i`);
    const part = mod().nodes.find((n) => n.id === id)!;
    const others = mod().nodes.filter((n) => n.id !== id);
    const pairs = [false, true].flatMap((out) =>
      pinsOf(part, out).flatMap((p) =>
        others.flatMap((n) => pinsOf(n, !out)).flatMap((q) => {
          const [dx, dy] = [q.at.x - p.at.x, q.at.y - p.at.y];
          return driven.has(out ? q.key : p.key) || Math.hypot(dx, dy) > reach ? [] : [{ mine: p.key, other: q.key, dx, dy }];
        }),
      ),
    );
    return pairs.sort((a, b) => Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy));
  };
  /** Connects the pins of a part that was just dropped onto other parts' pins. */
  const snapPins = (id: string, before: string): void => {
    const used = new Set<string>();
    for (const { mine, other } of pinsNear(id, 0.5)) {
      const input = mod().nodes.some((n) => inputPins(n).some((p) => `${n.id}.${p.pin}` === mine)) ? mine : other;
      if (used.has(input)) continue;
      used.add(input);
      const msg = connect(mine, other);
      undo.pop(); // one undo takes back the move and the connection
      if (msg) {
        // They can't be connected, so they shouldn't look as if they were.
        lib = loadLib(before) ?? lib;
        save();
        render();
        f.setStatus(msg, "warn");
        return;
      }
    }
  };

  let drag:
    | { kind: "move"; id: string; dx: number; dy: number; moved: boolean; before: string }
    | { kind: "wire"; pin: string; line: SVGLineElement }
    | null = null;
  svg.addEventListener("pointerdown", (ev) => {
    if (mode !== "edit" || ev.button !== 0) return;
    const t = ev.target as Element;
    const pin = t.getAttribute("data-pin");
    const p = canvas.toDrawing(ev.clientX, ev.clientY);
    if (pin) {
      const [node, name] = [pin.slice(0, pin.lastIndexOf(".")), pin.slice(pin.lastIndexOf(".") + 1)];
      const pos = pinPos({ node, pin: name })!;
      const line = el("line", { x1: pos.x, y1: pos.y, x2: p.x, y2: p.y, class: "pg-dragline" }, svg);
      drag = { kind: "wire", pin, line };
      svg.setPointerCapture(ev.pointerId);
      ev.preventDefault();
      return;
    }
    const id = CircuitView.idAt(t);
    if (!id) {
      selected = null;
      render();
      return;
    }
    const isNode = mod().nodes.some((n) => n.id === id);
    selected = { kind: isNode ? "node" : "edge", id };
    if (isNode) {
      const pos = mod().pos[id] ?? { x: 0, y: 0 };
      drag = { kind: "move", id, dx: p.x - pos.x, dy: p.y - pos.y, moved: false, before: saveLib(lib) };
      svg.setPointerCapture(ev.pointerId);
    }
    render();
    if (!isNode) f.setStatus("Press Delete to disconnect the two pins.");
    svg.focus({ preventScroll: true });
    ev.preventDefault();
  });
  svg.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    const p = canvas.toDrawing(ev.clientX, ev.clientY);
    if (drag.kind === "wire") {
      drag.line.setAttribute("x2", String(p.x));
      drag.line.setAttribute("y2", String(p.y));
    } else {
      const raw = { x: p.x - drag.dx, y: p.y - drag.dy };
      const moving = drag.id;
      const node = mod().nodes.find((n) => n.id === moving)!;
      // Shift moves freely (Alt-drag moves windows on many desktops); otherwise the part snaps, to a pin or to the grid.
      const cur = mod().pos[drag.id];
      let to = { x: Math.max(0, Math.round(raw.x)), y: Math.max(0, Math.round(raw.y)) };
      if (!ev.shiftKey) {
        // Onto a pin it could be connected to, if one is near; otherwise onto the grid.
        mod().pos[drag.id] = raw;
        const near = pinsNear(drag.id, MAGNET)[0];
        to = near ? { x: raw.x + near.dx, y: raw.y + near.dy } : snapPos(node, raw);
        if (cur) mod().pos[drag.id] = cur;
      }
      const { x, y } = to;
      if (!cur || cur.x !== x || cur.y !== y) {
        mod().pos[drag.id] = { x, y };
        drag.moved = true;
        render();
      }
    }
  });
  svg.addEventListener("pointerup", (ev) => {
    const d = drag;
    drag = null;
    if (!d) return;
    if (d.kind === "wire") {
      d.line.remove();
      // The pin under the pointer (pointer capture hides it from the event's target).
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const pin = under?.getAttribute("data-pin");
      if (pin && pin !== d.pin) {
        const msg = connect(d.pin, pin);
        if (msg) f.setStatus(msg, "warn");
      }
    } else if (d.moved) {
      undo.push(d.before);
      redo.length = 0;
      save();
      snapPins(d.id, d.before);
    }
  });
  // The browser took over, to scroll or zoom: a part stays where it got to.
  svg.addEventListener("pointercancel", () => {
    const d = drag;
    drag = null;
    if (d?.kind === "wire") d.line.remove();
    else if (d?.moved) {
      undo.push(d.before);
      redo.length = 0;
      save();
    }
  });
  svg.addEventListener("dblclick", (ev) => {
    const id = CircuitView.idAt(ev.target);
    const n = id ? mod().nodes.find((x) => x.id === id) : undefined;
    if (n?.kind === "inst") {
      current = n.module;
      selected = null;
      render();
      f.setStatus(`Editing box ${n.module}. Changes apply to every ${n.module} box. Use the menu above the drawing to go back.`);
    }
  });
  svg.addEventListener("keydown", (ev) => {
    if (mode !== "edit") return;
    if (ev.key === "Delete" || ev.key === "Backspace") {
      ev.preventDefault();
      remove();
    } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") {
      ev.preventDefault();
      if (ev.shiftKey) doRedo();
      else doUndo();
    } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "y") {
      ev.preventDefault();
      doRedo();
    }
  });

  // --- Running -----------------------------------------------------------------
  const runToolbar = h("div", { class: "pg-toolbar pg-sub-toolbar", role: "toolbar" });
  const runBody = h("div", {});
  const runFrame: Frame = { root: f.root, toolbar: runToolbar, body: runBody, status: f.status, setStatus: f.setStatus };
  const startRun = () => {
    normalize(lib);
    const probs = lib.modules.filter((m) => contains(lib, lib.root, m.name)).flatMap((m) => problems(m).map((p) => `${m.name === lib.root ? "" : `in box ${m.name}: `}${p.text}`));
    let flat;
    let drawing;
    try {
      const library = toLibrary(lib, lib.root);
      flat = flatten(library);
      const pos: Arrangement = new Map(lib.modules.map((m) => [m.name, m.pos]));
      drawing = arrange(library, pos);
    } catch (err) {
      f.setStatus(String(err instanceof Error ? err.message : err), "error");
      return;
    }
    if (flat.nodes.length === 0) {
      f.setStatus(`${lib.root} is empty: there is nothing to run.`, "warn");
      return;
    }
    mode = "run";
    editPane.hidden = true;
    runPane.hidden = false;
    editTools.hidden = true;
    runBtn.textContent = "back to editing";
    runToolbar.replaceChildren();
    runBody.replaceChildren();
    const view = new CircuitView(drawing, { values: true });
    const c2 = new Canvas();
    c2.area.classList.add("pg-fixed");
    runPane.replaceChildren(runToolbar, runBody, c2.el);
    c2.show(view.svg);
    circuitRunner(runFrame, flat, view, c2);
    if (probs.length) f.setStatus(`Running, but watch out: ${probs.slice(0, 2).join("; ")}.`, "warn");
  };
  const stopRun = () => {
    mode = "edit";
    editPane.hidden = false;
    runPane.hidden = true;
    editTools.hidden = false;
    runBtn.textContent = "run ▸";
    render();
  };

  // --- Toolbar -----------------------------------------------------------------
  const btn = (label: string, title: string, fn: (b: HTMLElement) => void, cls = "") => {
    const b: HTMLButtonElement = button(label, title, () => fn(b), cls);
    return b;
  };
  const runBtn = button("run ▸", "Run the top circuit, as in “Execution of Circuits”", () => (mode === "edit" ? startRun() : stopRun()), exercise ? "" : "pg-primary");
  const editTools = h(
    "div",
    { class: "pg-edit-tools" },
    group(
      btn("+ wire", "Make a named wire or bus", addWire),
      btn("+ expression", "Turn an expression into boxes", addExpression),
      btn("+ register", "Make a register", addRegister),
    ),
    // An exercise's circuit is a single one.
    !exercise && group(
      btn("new box", "Define a box of your own", newBox),
      btn("insert box", "Put one of your boxes into this circuit", insertBox),
      btn("make top", "Make the box being edited the top circuit: the one that runs", makeTop),
      btn("delete box", "Delete the box being edited", deleteBox),
    ),
    group(
      btn("rename", "Rename the selected wire, register or box", rename),
      btn("delete", "Delete what is selected (Delete key)", remove),
      btn("undo", "Undo (Ctrl+Z)", doUndo),
      btn("redo", "Redo (Ctrl+Shift+Z)", doRedo),
      exercise ? btn("start over", "Start this exercise again from the beginning", exercise.restart) : btn("clear", "Start again with an empty editor", clear),
    ),
  );
  const checkBtn = exercise && button("check", "Check your circuit", () => {
    normalize(lib);
    exercise.check(toLibrary(lib, lib.root));
  }, "pg-primary");
  f.toolbar.append(group(...(checkBtn ? [checkBtn] : []), runBtn), editTools);
  render();
  return f;
}
