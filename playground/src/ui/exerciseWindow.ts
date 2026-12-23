// An exercise: the task from the tutorial's text, and below it the circuit
// editor or a box for code, with a button that checks the answer. Code can
// also be built and run in the usual windows before checking it.

import { arrange } from "../arrange.ts";
import { check } from "../check.ts";
import type { Library } from "../circuit.ts";
import { flatten } from "../circuit.ts";
import { construct } from "../construct.ts";
import { CircuitView } from "../draw.ts";
import type { Behaviour, Cycle, Exercise, Part, Port, Shape, Values, Verdict } from "../exercises.ts";
import { judge, shapeOf, showPort } from "../exercises.ts";
import { geometry } from "../layout.ts";
import { parse } from "../parser.ts";
import { Canvas } from "./canvas.ts";
import { circuitWindow } from "./circuitWindow.ts";
import { codeWindow } from "./codeWindow.ts";
import { codeBox } from "./codeBox.ts";
import { compile, errorView } from "./compile.ts";
import { constructWindow } from "./constructWindow.ts";
import { button, h, reducedMotion } from "./dom.ts";
import { editorWindow } from "./editor.ts";
import type { Frame, WindowOptions } from "./frame.ts";
import { frame, group } from "./frame.ts";
import { forget, load, store } from "./store.ts";

/** At most this many cycles of a wrong run are shown: the last ones. */
const SHOWN = 8;

/** The cycles of a run that went wrong in its last cycle, and what the outputs should have been there. */
function runTable(shape: Shape, part: Behaviour, cycles: readonly Cycle[], expected: Values): HTMLElement {
  const from = Math.max(0, cycles.length - SHOWN);
  const shown = cycles.slice(from);
  const last = shown.length - 1;
  const row = (p: Port, kind: string, value: (c: Cycle) => bigint, wanted?: bigint) => {
    const wrong = wanted !== undefined && wanted !== value(shown[last]!);
    return h("tr", {},
      h("td", { class: "pg-key" }, p.name, " ", h("span", { class: "pg-kind" }, kind)),
      ...shown.map((c, i) => h("td", { class: wrong && i === last ? "pg-wrong" : "" }, showPort(p, value(c)))),
      h("td", { class: "pg-known" }, wrong ? showPort(p, wanted) : ""));
  };
  return h("div", { class: "pg-table-wrap" },
    h("table", { class: "pg-table pg-run-table" },
      h("thead", {}, h("tr", {},
        h("th", {}, part.cycles === 1 ? "" : "cycle"),
        ...shown.map((_, i) => h("th", {}, part.cycles === 1 ? "value" : String(from + i))),
        h("th", {}, "should be"))),
      h("tbody", {},
        ...shape.inputs.map((p) => row(p, "input", (c) => c.in[p.name]!)),
        ...shape.outputs.map((p) => row(p, "output", (c) => c.out[p.name]!, expected[p.name])))));
}

// What is kept of an exercise between visits.
const answerKey = (id: string): string => `pg-exercise:${id}:v1`;
const partsKey = (id: string): string => `pg-exercise:${id}:parts`;

/** Where the reader is in an exercise's parts, kept between visits. */
class Progress {
  readonly parts: number;
  /** The part being done, and how many are finished. */
  at = 0;
  done = 0;
  private readonly key: string;

  constructor(id: string, ex: Exercise) {
    this.parts = ex.parts.length;
    this.key = partsKey(id);
    const kept = /^(\d+),(\d+)$/.exec(load(this.key) ?? "");
    if (kept) {
      this.done = Math.min(Number(kept[2]), this.parts);
      this.go(Number(kept[1]));
    }
  }

  /** Goes to a part, if every part before it is finished. */
  go(part: number): void {
    this.at = Math.min(part, this.done, this.parts - 1);
    store(this.key, `${this.at},${this.done}`);
  }

  /** The part being done is finished. */
  pass(): void {
    this.done = Math.max(this.done, this.at + 1);
    this.go(this.at);
  }
}

/** Shows only the text of the part being done; the rest of the task is there for every part. */
function showPart(task: HTMLElement, at: number): void {
  for (const [i, p] of [...task.querySelectorAll<HTMLElement>(":scope > .part")].entries()) p.hidden = i !== at;
}

/** The task as it should be shown while its exercise isn't open. */
export function closedTask(id: string, ex: Exercise, task: HTMLElement): HTMLElement {
  showPart(task, new Progress(id, ex).at);
  return task;
}

/** What the two kinds of answer need to know of the exercise they are in. */
interface Session {
  readonly part: () => Part;
  /** Shows a verdict in the status line, and below it the run that went wrong, or a button for the next part. */
  readonly report: (v: Verdict) => void;
  /** Goes back to how the exercise was before the reader did anything, if they are sure. */
  readonly restart: () => void;
  /** Called when the reader goes to another part. */
  moved?: () => void;
}

/** The exercise `id`, whose text is in `task`. */
export function exerciseWindow(id: string, ex: Exercise, task: HTMLElement, opts: WindowOptions): Frame {
  const result = h("div", { class: "pg-result" });
  const progress = new Progress(id, ex);
  const dots = h("span", { class: "pg-dots" });
  const show = () => {
    showPart(task, progress.at);
    if (progress.parts < 2) return;
    dots.replaceChildren(...ex.parts.map((_, i) => {
      const done = i < progress.done;
      const at = i === progress.at;
      const dot = button("", `Part ${i + 1} of ${progress.parts}${done ? ", done" : ""}`, () => {
        goTo(i);
        dots.querySelectorAll("button")[i]?.focus();
      }, `pg-dot-btn${done ? " pg-dot-done" : ""}${at ? " pg-dot-at" : ""}`);
      dot.setAttribute("aria-label", dot.title);
      if (at) dot.setAttribute("aria-current", "step");
      dot.disabled = i > progress.done;
      return dot;
    }));
  };
  const goTo = (part: number) => {
    progress.go(part);
    f.setStatus("");
    result.replaceChildren();
    show();
    session.moved?.();
  };
  /** The button for the next part, which is explained at the top of the window. */
  const nextPart = () => button(`part ${progress.at + 2} ▸`, "Go on to the next part", () => {
    goTo(progress.at + 1);
    f.root.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
    dots.querySelectorAll("button")[progress.at]?.focus({ preventScroll: true });
  }, "pg-primary");
  const session: Session = {
    part: () => ex.parts[progress.at]!,
    report: (v) => {
      const part = session.part();
      result.replaceChildren(...(v.k === "differs" && !("loop" in part) ? [runTable(shapeOf(ex, part), part, v.cycles, v.expected)] : []));
      f.setStatus(v.text, v.k === "right" ? "ok" : "warn");
      if (v.k !== "right") return;
      progress.pass();
      show();
      if (progress.at + 1 < progress.parts) result.append(nextPart());
    },
    restart: () => {
      if (!window.confirm("Start this exercise over? This removes your answer and your progress.")) return;
      forget(answerKey(id));
      forget(partsKey(id));
      const again = exerciseWindow(id, ex, task, opts);
      f.root.replaceWith(again.root);
      [...again.root.querySelectorAll("button")].find((b) => b.textContent === "start over")?.focus({ preventScroll: true });
    },
  };
  const f = ex.answer === "circuit" ? circuitAnswer(id, ex, session, result, opts) : codeAnswer(id, ex, session, result, opts);
  f.toolbar.before(task);
  f.root.querySelector(".pg-title")?.append(dots);
  show();
  f.root.append(result);
  return f;
}

function circuitAnswer(id: string, ex: Exercise, session: Session, result: HTMLElement, opts: WindowOptions): Frame {
  const f: Frame = editorWindow(opts, {
    title: `Exercise: ${ex.title}`,
    storage: answerKey(id),
    name: ex.top,
    inputs: ex.inputs,
    outputs: ex.outputs,
    changed: () => result.replaceChildren(),
    restart: session.restart,
    check: (lib: Library) => {
      try {
        session.report(judge(ex, session.part(), flatten(lib)));
      } catch (e) {
        f.setStatus(e instanceof Error ? e.message : String(e), "error");
      }
    },
  });
  return f;
}

/** A circuit with its parts in a row, their pins level. */
function figure(fig: NonNullable<Exercise["figure"]>): HTMLElement {
  const lib = construct(check(fig.code, parse(fig.code))).lib;
  const nodes = new Map(lib.modules.get(lib.root)!.nodes.map((n) => [n.id, n]));
  const pos: Record<string, { x: number; y: number }> = {};
  let x = 40;
  for (const id of fig.row) {
    const g = geometry(nodes.get(id)!);
    pos[id] = { x, y: 100 - [...g.pins.values()][0]!.y };
    x += g.w + 40;
  }
  const canvas = new Canvas();
  canvas.show(new CircuitView(arrange(lib, new Map([[lib.root, pos]])), { values: false }).svg);
  canvas.el.classList.add("pg-figure");
  return canvas.el;
}

type View = "write" | "construct" | "circuit" | "code";
const VIEWS: Record<View, string> = { write: "write", construct: "build it", circuit: "run the circuit", code: "run the code" };

function codeAnswer(id: string, ex: Exercise, session: Session, result: HTMLElement, opts: WindowOptions): Frame {
  const f = frame(`Exercise: ${ex.title}`, opts);
  const key = answerKey(id);
  const start = ex.start ?? "";
  const box = codeBox("Your SystemVerilog code", load(key) ?? start, () => checkAnswer());
  const area = box.area;
  const fitArea = () => {
    area.rows = Math.max(10, area.value.split("\n").length + 1);
  };
  const slot = h("div", {});
  let view: View = "write";
  const wanted = () => shapeOf(ex, session.part()).top;
  let top: string | undefined = wanted();

  const tabs = group();
  const show = () => {
    tabs.replaceChildren(...(Object.keys(VIEWS) as View[]).map((v) => {
      const b = button(VIEWS[v], v === "write" ? "Write your code" : `See your code in the ${v === "construct" ? "construction" : v === "circuit" ? "circuit execution" : "SystemVerilog execution"} window`, () => {
        view = v;
        clear();
        show();
      }, v === view ? "pg-tab pg-tab-on" : "pg-tab");
      b.setAttribute("aria-pressed", String(v === view));
      return b;
    }));
    if (view === "write") return slot.replaceChildren(box.el);
    const setTop = (name: string) => {
      top = name;
      show();
      slot.querySelector<HTMLElement>(".pg-top")?.focus();
    };
    const make = { construct: constructWindow, circuit: circuitWindow, code: codeWindow }[view];
    slot.replaceChildren(make(area.value, { top, setTop }).root);
  };
  const clear = () => {
    f.setStatus("");
    result.replaceChildren();
  };
  const checkAnswer = () => {
    clear();
    const c = compile(area.value, wanted());
    if ("message" in c) {
      f.setStatus("The code has an error, so it can't be checked yet.", "error");
      result.replaceChildren(errorView(area.value, c));
    } else if (c.design.root !== wanted()) f.setStatus(`There should be a module called ${wanted()}.`, "warn");
    else session.report(judge(ex, session.part(), c.flat, c.design));
  };
  area.addEventListener("input", () => {
    store(key, area.value);
    fitArea();
    clear();
  });
  session.moved = () => {
    top = wanted();
    show();
  };
  f.toolbar.append(
    group(button("check", "Check your answer (Ctrl+Enter)", checkAnswer, "pg-primary")),
    tabs,
    group(button("start over", "Start this exercise again from the beginning", session.restart)),
  );
  if (ex.figure !== undefined) {
    f.body.append(figure(ex.figure));
  }
  f.body.append(slot);
  fitArea();
  show();
  return f;
}
