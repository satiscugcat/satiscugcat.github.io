// Puts playground windows into the page. A window is written in the Org
// source as
//
//   #+begin_export html
//   <div class="pg-embed" data-mode="construct"></div>
//   #+end_export
//
// with data-mode one of construct, circuit, code or editor. It runs the code
// of the nearest SystemVerilog block above it, so the window and the text
// always show the same program. Windows start when they scroll into view;
// on a narrow screen, a window is a button that opens the workbench.
//
// An exercise is written as
//
//   #+ATTR_HTML: :data-exercise swap
//   #+begin_exercise
//   ...the task, as ordinary Org text...
//   #+end_exercise
//
// with data-exercise one of the names in exercises.ts. The text of an exercise
// with several parts has a "part" block for each, shown one at a time.

import type { Exercise } from "./exercises.ts";
import { EXERCISES } from "./exercises.ts";
import { closedTask, exerciseWindow } from "./ui/exerciseWindow.ts";
import { openOverlay } from "./ui/overlay.ts";
import type { Mode } from "./ui/workbench.ts";
import { makeWindow, MODES, openWorkbench } from "./ui/workbench.ts";
import { button, h } from "./ui/dom.ts";

function codeAbove(el: Element): string {
  const blocks = [...document.querySelectorAll("pre.src-verilog")];
  let found: Element | undefined;
  for (const b of blocks) {
    if (b.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) found = b;
  }
  return found?.textContent ?? "";
}

function isMode(x: string | undefined): x is Mode {
  return x !== undefined && x in MODES;
}

const narrow = (): boolean => window.matchMedia("(max-width: 700px)").matches;

function startExercise(el: HTMLElement, id: string, ex: Exercise): void {
  const task = h("div", { class: "pg-task" });
  task.append(...el.childNodes);
  const show = () => {
    if (narrow()) {
      el.replaceChildren(h("div", { class: "pg-frame pg-closed" },
        h("div", { class: "pg-title" }, `Exercise: ${ex.title}`), closedTask(id, ex, task), button("open", "Open this exercise full screen", expand, "pg-primary")));
    } else el.replaceChildren(exerciseWindow(id, ex, task, { expand }).root);
  };
  const expand = () => openOverlay(`Exercise: ${ex.title}`, (overlay, close) => {
    overlay.append(exerciseWindow(id, ex, task.cloneNode(true) as HTMLElement, { close }).root);
  }, show); // the answer may have changed there
  show();
}

function start(el: HTMLElement): void {
  if (el.dataset["started"]) return;
  el.dataset["started"] = "1";
  const id = el.dataset["exercise"];
  if (id !== undefined) {
    const ex = Object.prototype.hasOwnProperty.call(EXERCISES, id) ? EXERCISES[id] : undefined;
    if (ex) startExercise(el, id, ex);
    else el.prepend(`(unknown exercise "${id}")`);
    return;
  }
  const mode = el.dataset["mode"];
  if (!isMode(mode)) {
    el.textContent = `(unknown playground window "${mode ?? ""}")`;
    return;
  }
  const src = mode === "editor" ? "" : codeAbove(el);
  let top: string | undefined;
  const expand = () => openWorkbench(mode, src, top);
  if (narrow()) {
    el.replaceChildren(
      h("div", { class: "pg-frame pg-closed" },
        h("div", { class: "pg-title" }, MODES[mode]),
        h("p", {}, "An interactive window: on a small screen it opens full screen."),
        button("open", `Open the ${MODES[mode].toLowerCase()} window`, expand, "pg-primary")),
    );
    return;
  }
  const show = () => el.replaceChildren(makeWindow(mode, src, { expand, top, setTop }).root);
  const setTop = (name: string) => {
    top = name;
    show();
    el.querySelector<HTMLElement>(".pg-top")?.focus();
  };
  show();
}

function init(): void {
  const embeds = [...document.querySelectorAll<HTMLElement>(".pg-embed, .exercise[data-exercise]")];
  if (typeof IntersectionObserver === "undefined") {
    embeds.forEach(start);
    return;
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          io.unobserve(e.target);
          start(e.target as HTMLElement);
        }
      }
    },
    { rootMargin: "400px 0px" },
  );
  embeds.forEach((e) => io.observe(e));
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
