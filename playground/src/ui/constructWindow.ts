// The construction runner: steps through the code one statement at a time
// and shows the circuit each statement adds, as in "Sequential Circuit
// Construction". Submodules work like function calls in a debugger: an
// instance makes the outside of a box, the arrow goes into the module's body
// and builds the inside, and its `endmodule` leads back to the parent, where
// the box now holds a small drawing of what was built. Pointing at code
// lights up the parts it made, and the other way round.

import type { Step } from "../construct.ts";
import { CircuitView } from "../draw.ts";
import type { Drawing, Inside } from "../layout.ts";
import { layout, PAD } from "../layout.ts";
import { Canvas } from "./canvas.ts";
import { CodePanel } from "./code.ts";
import { compile, errorView } from "./compile.ts";
import { button, h } from "./dom.ts";
import { frame, group, topMenu } from "./frame.ts";
import { stepsWith } from "./keys.ts";
import type { Frame, WindowOptions } from "./frame.ts";

/** The most room a small drawing takes up in its box. */
const ROOM = { w: 340, h: 200, scale: 0.6 };

export function constructWindow(src: string, opts: WindowOptions = {}): Frame {
  const f = frame("Construction", opts);
  const c = compile(src, opts.top);
  if ("message" in c) {
    f.body.append(errorView(src, c));
    f.setStatus("The code has an error, so there is nothing to build.", "error");
    return f;
  }
  const { construction, design } = c;
  const { lib, steps } = construction;
  const code = new CodePanel(src, steps.map((s) => s.span));
  const canvas = new Canvas();

  // One drawing per module, its submodules as boxes with room for their insides.
  const drawings = new Map<string, Drawing>();
  const drawingOf = (mod: string): Drawing => {
    let d = drawings.get(mod);
    if (!d) drawings.set(mod, (d = layout({ modules: lib.modules, root: mod }, { open: false, inside: insideOf })));
    return d;
  };
  const insideOf = (mod: string): Inside => {
    const d = drawingOf(mod);
    const [w, h] = [d.width + 2 * PAD, d.height + 2 * PAD];
    const scale = Math.min(ROOM.w / w, ROOM.h / h, ROOM.scale);
    const ports = new Map(
      d.nodes.flatMap(({ node: n }) => {
        if (n.kind !== "wire" || n.role === "internal") return [];
        const p = d.pins.get(`${n.id}.${n.role === "input" ? "i" : "o"}`)!;
        return [[n.name, { x: (p.x + PAD) * scale, y: (p.y + PAD) * scale }] as const];
      }),
    );
    return { w: w * scale, h: h * scale, scale, ports };
  };
  const insts = (mod: string) => lib.modules.get(mod)!.nodes.flatMap((n) => (n.kind === "inst" ? [n] : []));
  const makeView = (mod: string, outline: boolean, joined = false): CircuitView => {
    const v = new CircuitView(drawingOf(mod), {
      values: false,
      joined,
      ...(outline ? { outline: { name: mod, clock: design.modules.get(mod)!.clock } } : {}),
    });
    for (const n of insts(mod)) {
      const inside = makeView(n.module, false, true);
      inside.fill(new Set(insts(n.module).map((x) => x.id)));
      v.putInside(n.id, inside.svg);
    }
    return v;
  };
  const views = new Map<string, CircuitView>();
  const viewOf = (mod: string): CircuitView => {
    let v = views.get(mod);
    // A submodule is seen from inside its box; the top module has no box.
    if (!v) views.set(mod, (v = makeView(mod, mod !== design.root)));
    return v;
  };

  const moduleAt = new Map(steps.map((s) => [s.path, s.module]));
  const endAt = new Map(steps.flatMap((s, i) => (s.ends ? [[s.path, i] as const] : [])));
  const where = h("div", { class: "pg-where" });
  f.body.append(h("div", { class: "pg-stack" }, code.el, h("div", { class: "pg-side" }, where, canvas.el)));

  let cur = -1;
  /** The instance on show: the one being built, unless the reader looks at another. */
  let shown = "";
  let onCanvas: CircuitView | null = null;
  const counter = h("span", { class: "pg-counter" });
  const shownModule = () => moduleAt.get(shown)!;

  /** How many of the shown instance's statements have been read. */
  const read = (): number => {
    for (let i = cur; i >= 0; i--) if (steps[i]!.path === shown) return steps[i]!.at + 1;
    return 0;
  };
  /** The way from the top module to the shown instance; click a name to look there. */
  const crumbs = () => {
    const names = shown.split("/").slice(0, -1);
    const parts: (HTMLElement | string)[] = [];
    for (let i = 0; i <= names.length; i++) {
      const path = names.slice(0, i).map((n) => `${n}/`).join("");
      const label = i === 0 ? design.root : `${names[i - 1]!}: ${moduleAt.get(path)!}`;
      if (i > 0) parts.push(" › ");
      if (path === shown) parts.push(label);
      else {
        const b = h("button", { type: "button", class: "pg-crumb", title: `Look at ${label}` }, label);
        b.addEventListener("click", () => look(path));
        parts.push(b);
      }
    }
    where.replaceChildren(...parts);
  };
  const draw = () => {
    const view = viewOf(shownModule());
    if (onCanvas !== view) {
      canvas.show(view.svg);
      onCanvas = view;
    }
    const upTo = read();
    const step = steps[cur];
    const fresh = step?.path === shown ? step.at : -1;
    view.link(new Set());
    view.reveal((o) => (o === undefined || o >= upTo ? "hidden" : o === fresh ? "new" : "shown"));
    view.fill(new Set(insts(shownModule()).filter((n) => endAt.get(`${shown}${n.name}/`)! <= cur).map((n) => n.id)));
    crumbs();
  };
  const look = (path: string) => {
    shown = path;
    draw();
  };
  const show = () => {
    const step = steps[cur];
    shown = step?.path ?? "";
    draw();
    code.mark("pg-mark-current", step ? [step.span] : []);
    // What is read so far; a module's marks start again with each instance of it.
    const done = new Map<string, Step["span"][]>();
    for (const s of steps.slice(0, Math.max(0, cur + 1))) {
      if (s.at === 0) done.set(s.module, []);
      if (s !== step) done.get(s.module)!.push(s.span);
    }
    code.mark("pg-mark-done", [...done.values()].flat());
    code.arrow(step ? step.span.start : null);
    counter.textContent = `${cur + 1} / ${steps.length}`;
    if (!step) f.setStatus("Nothing is built yet. Press ▶ to read the first statement.");
    else f.setStatus(`Step ${cur + 1}: ${step.title}.` + (cur === steps.length - 1 ? " That's the whole circuit." : ""), step.ends ? "ok" : "info");
  };
  const go = (n: number) => {
    cur = Math.max(-1, Math.min(steps.length - 1, n));
    show();
  };
  /** Finishes the box just made, or else the one being built; outside a box, reads the next statement. */
  const stepOver = () => {
    const step = steps[cur];
    if (!step) return go(cur + 1);
    const box = step.inst ? `${step.path}${step.inst.name}/` : step.path;
    go(box === "" ? cur + 1 : endAt.get(box)! + 1);
  };
  f.toolbar.append(
    group(
      button("⏮", "Back to the start", () => go(-1)),
      stepsWith(button("◀", "One statement back", () => go(cur - 1)), "ArrowLeft"),
      stepsWith(button("▶", "Read the next statement", () => go(cur + 1), "pg-primary"), "ArrowRight"),
      button("step over", "Finish the box being built, and go back to where it was made", stepOver),
      button("⏭", "Build everything", () => go(steps.length - 1)),
      counter,
    ),
    ...topMenu(design, opts),
  );

  // Pointing at code lights up what it built; pointing at a part lights up its code.
  const built = () => steps.filter((s, i) => i <= cur && s.path === shown);
  code.onHover((offset) => {
    const s = offset === null ? undefined : built().find((x) => offset >= x.span.start && offset < x.span.end);
    viewOf(shownModule()).link(new Set(s ? [...s.nodes, ...s.edges] : []));
  });
  canvas.area.addEventListener("pointerover", (ev) => {
    const id = CircuitView.idAt(ev.target);
    const s = id === null ? undefined : built().find((x) => x.nodes.includes(id) || x.edges.includes(id));
    code.mark("pg-mark-linked", s ? [s.span] : []);
    viewOf(shownModule()).link(new Set(s ? [...s.nodes, ...s.edges] : []));
  });
  canvas.area.addEventListener("pointerleave", () => {
    code.mark("pg-mark-linked", []);
    viewOf(shownModule()).link(new Set());
  });
  // Click a finished submodule to look inside.
  const enter = (target: EventTarget | null): boolean => {
    const id = CircuitView.idAt(target);
    const n = insts(shownModule()).find((x) => x.id === id);
    if (!n || endAt.get(`${shown}${n.name}/`)! > cur) return false;
    look(`${shown}${n.name}/`);
    return true;
  };
  canvas.area.addEventListener("click", (ev) => void enter(ev.target));
  canvas.area.addEventListener("keydown", (ev) => {
    if ((ev.key === "Enter" || ev.key === " ") && enter(ev.target)) ev.preventDefault();
  });
  show();
  return f;
}
