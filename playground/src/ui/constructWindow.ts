// The construction runner: steps through the code one statement at a time
// and shows the circuit each statement adds, as in "Sequential Circuit
// Construction". Pointing at code lights up the parts it made, and the other
// way round.

import type { Span } from "../ast.ts";
import { layout } from "../layout.ts";
import { CircuitView } from "../draw.ts";
import { Canvas } from "./canvas.ts";
import { CodePanel } from "./code.ts";
import { compile, errorView } from "./compile.ts";
import { button, h } from "./dom.ts";
import { frame, group } from "./frame.ts";
import type { Frame } from "./frame.ts";

export function constructWindow(src: string, opts: { expand?: () => void; close?: () => void } = {}): Frame {
  const f = frame("Construction", opts);
  const c = compile(src);
  if ("message" in c) {
    f.body.append(errorView(src, c));
    f.setStatus("The code has an error, so there is nothing to build.", "error");
    return f;
  }
  const { construction } = c;
  const steps = construction.steps;
  const code = new CodePanel(src, steps.map((s) => s.span));
  const canvas = new Canvas();
  // One drawing per module, each with its submodules as closed boxes.
  const views = new Map<string, CircuitView>();
  const viewOf = (mod: string): CircuitView => {
    let v = views.get(mod);
    if (!v) {
      v = new CircuitView(layout({ modules: construction.lib.modules, root: mod }, { open: false }), { values: false });
      views.set(mod, v);
    }
    return v;
  };
  const where = h("div", { class: "pg-where" });
  f.body.append(h("div", { class: "pg-stack" }, code.el, h("div", { class: "pg-side" }, where, canvas.el)));

  let cur = -1;
  let shown = "";
  const counter = h("span", { class: "pg-counter" });
  const show = () => {
    const step = steps[cur];
    const mod = step?.module ?? steps[0]!.module;
    const view = viewOf(mod);
    if (shown !== mod) {
      canvas.show(view.svg);
      shown = mod;
    }
    view.reveal((o) => (o === undefined || o > cur ? "hidden" : o === cur ? "new" : "shown"));
    where.textContent = `module ${mod}`;
    code.mark("pg-mark-current", step ? [step.span] : []);
    code.mark("pg-mark-done", steps.slice(0, Math.max(0, cur)).map((s) => s.span));
    code.arrow(step ? step.span.start : null);
    counter.textContent = `${cur + 1} / ${steps.length}`;
    if (!step) f.setStatus("Nothing is built yet. Press ▶ to read the first statement.");
    else f.setStatus(`Step ${cur + 1}: ${step.title}.` + (cur === steps.length - 1 ? " That's the whole circuit." : ""), cur === steps.length - 1 ? "ok" : "info");
  };
  const go = (n: number) => {
    cur = Math.max(-1, Math.min(steps.length - 1, n));
    show();
  };
  f.toolbar.append(
    group(
      button("⏮", "Back to the start", () => go(-1)),
      button("◀", "One statement back", () => go(cur - 1)),
      button("▶", "Read the next statement", () => go(cur + 1), "pg-primary"),
      button("⏭", "Build everything", () => go(steps.length - 1)),
      counter,
    ),
  );

  // Pointing at code lights up what it built; pointing at a part lights up its code.
  const stepAt = (offset: number) => {
    let best = -1;
    steps.forEach((s, i) => {
      if (offset >= s.span.start && offset < s.span.end && i <= cur) best = i;
    });
    return best;
  };
  code.onHover((offset) => {
    const view = viewOf(shown || steps[0]!.module);
    if (offset === null) return view.link(new Set());
    const i = stepAt(offset);
    const s = steps[i];
    view.link(new Set(s && s.module === shown ? [...s.nodes, ...s.edges] : []));
  });
  canvas.area.addEventListener("pointerover", (ev) => {
    const id = CircuitView.idAt(ev.target);
    const s = id === null ? undefined : steps.find((st, i) => i <= cur && st.module === shown && (st.nodes.includes(id) || st.edges.includes(id)));
    code.mark("pg-mark-linked", s ? [s.span as Span] : []);
    viewOf(shown).link(new Set(s ? [...s.nodes, ...s.edges] : []));
  });
  canvas.area.addEventListener("pointerleave", () => {
    code.mark("pg-mark-linked", []);
    viewOf(shown).link(new Set());
  });
  // Double-click a submodule box to look inside; the step buttons bring you back.
  canvas.area.addEventListener("dblclick", (ev) => {
    const id = CircuitView.idAt(ev.target);
    const n = id === null ? undefined : construction.lib.modules.get(shown)?.nodes.find((x) => x.id === id);
    if (n?.kind === "inst") {
      const view = viewOf(n.module);
      view.reveal(() => "shown");
      canvas.show(view.svg);
      shown = n.module;
      where.textContent = `module ${n.module} (inside ${n.name}; press a step button to go back)`;
    }
  });
  show();
  return f;
}
