// The full-screen workbench: the same windows with room to work, the code
// editable, and the circuit editor. Opened from any window's ⤢ button.

import { circuitWindow } from "./circuitWindow.ts";
import { codeWindow } from "./codeWindow.ts";
import { MAX_SOURCE } from "./compile.ts";
import { constructWindow } from "./constructWindow.ts";
import { button, h } from "./dom.ts";
import { editorWindow } from "./editor.ts";
import type { Frame, WindowOptions } from "./frame.ts";

export type Mode = "construct" | "circuit" | "code" | "editor";

export const MODES: Record<Mode, string> = {
  construct: "Construction",
  circuit: "Circuit execution",
  code: "SystemVerilog execution",
  editor: "Circuit editor",
};

export function makeWindow(mode: Mode, src: string, opts: WindowOptions): Frame {
  switch (mode) {
    case "construct": return constructWindow(src, opts);
    case "circuit": return circuitWindow(src, opts);
    case "code": return codeWindow(src, opts);
    case "editor": return editorWindow(opts);
  }
}

let open: HTMLElement | null = null;

export function openWorkbench(mode: Mode, src: string, startTop?: string): void {
  open?.remove();
  const previousFocus = document.activeElement as HTMLElement | null;
  const previousOverflow = document.documentElement.style.overflow;
  let code = src;
  let current: Mode = mode;
  let top = startTop;
  const overlay = h("div", { class: "pg-workbench", role: "dialog", "aria-modal": "true", "aria-label": "Playground workbench" });
  const tabs = h("div", { class: "pg-tabs", role: "tablist" });
  const slot = h("div", { class: "pg-workbench-slot" });
  const editorArea = h("textarea", { class: "pg-source", spellcheck: "false", "aria-label": "SystemVerilog code", maxlength: String(MAX_SOURCE) });
  editorArea.value = code;
  const apply = button("apply", "Use this code (Ctrl+Enter)", () => {
    code = editorArea.value;
    show();
  }, "pg-primary");
  const reset = button("reset", "Go back to the tutorial's code", () => {
    editorArea.value = src;
    code = src;
    top = undefined;
    show();
  });
  const source = h("details", { class: "pg-source-box" }, h("summary", {}, "Edit the code"), editorArea, h("div", { class: "pg-source-buttons" }, apply, reset));
  const close = () => {
    overlay.remove();
    open = null;
    document.documentElement.style.overflow = previousOverflow;
    document.removeEventListener("keydown", onKey, true);
    previousFocus?.focus?.();
  };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === "Escape" && !(ev.target as Element)?.closest?.(".pg-popover")) {
      ev.preventDefault();
      close();
    }
  };
  editorArea.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      code = editorArea.value;
      show();
    }
  });
  const show = () => {
    tabs.replaceChildren(
      ...(Object.keys(MODES) as Mode[]).map((m) => {
        const b = button(MODES[m], `Show the ${MODES[m].toLowerCase()} window`, () => {
          current = m;
          show();
        }, m === current ? "pg-tab pg-tab-on" : "pg-tab");
        b.setAttribute("role", "tab");
        b.setAttribute("aria-selected", String(m === current));
        return b;
      }),
    );
    const setTop = (name: string) => {
      top = name;
      show();
      slot.querySelector<HTMLElement>(".pg-top")?.focus();
    };
    const w = makeWindow(current, code, { close, top, setTop });
    source.hidden = current === "editor";
    slot.replaceChildren(w.root);
  };
  overlay.append(h("div", { class: "pg-workbench-head" }, tabs), source, slot);
  document.body.append(overlay);
  document.documentElement.style.overflow = "hidden";
  document.addEventListener("keydown", onKey, true);
  open = overlay;
  show();
  (tabs.querySelector(".pg-tab-on") as HTMLElement | null)?.focus();
}
