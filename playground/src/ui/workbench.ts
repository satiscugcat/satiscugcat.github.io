// The full-screen workbench: the same windows with room to work, the code
// editable, and the circuit editor. Opened from any window's ⤢ button.

import { circuitWindow } from "./circuitWindow.ts";
import { codeWindow } from "./codeWindow.ts";
import { codeBox } from "./codeBox.ts";
import { constructWindow } from "./constructWindow.ts";
import { button, h } from "./dom.ts";
import { editorWindow } from "./editor.ts";
import type { Frame, WindowOptions } from "./frame.ts";
import { openOverlay } from "./overlay.ts";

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

export function openWorkbench(mode: Mode, src: string, startTop?: string): void {
  openOverlay("Playground workbench", (overlay, close) => {
    let code = src;
    let current: Mode = mode;
    let top = startTop;
    const tabs = h("div", { class: "pg-tabs", role: "tablist" });
    const slot = h("div", { class: "pg-workbench-slot" });
    const useCode = () => {
      code = box.area.value;
      show();
    };
    const box = codeBox("SystemVerilog code", code, useCode);
    const apply = button("apply", "Use this code (Ctrl+Enter)", useCode, "pg-primary");
    const reset = button("reset", "Go back to the tutorial's code", () => {
      box.set(src);
      code = src;
      top = undefined;
      show();
    });
    const source = h("details", { class: "pg-source-box" }, h("summary", {}, "Edit the code"), box.el, h("div", { class: "pg-source-buttons" }, apply, reset));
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
    show();
    (tabs.querySelector(".pg-tab-on") as HTMLElement | null)?.focus();
  });
}
