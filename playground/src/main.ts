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

function start(el: HTMLElement): void {
  if (el.dataset["started"]) return;
  el.dataset["started"] = "1";
  const mode = el.dataset["mode"];
  if (!isMode(mode)) {
    el.textContent = `(unknown playground window "${mode ?? ""}")`;
    return;
  }
  const src = mode === "editor" ? "" : codeAbove(el);
  let top: string | undefined;
  const expand = () => openWorkbench(mode, src, top);
  if (window.matchMedia("(max-width: 700px)").matches) {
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
  const embeds = [...document.querySelectorAll<HTMLElement>(".pg-embed")];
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
