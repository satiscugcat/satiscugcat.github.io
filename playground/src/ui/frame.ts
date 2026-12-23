// The frame every window shares: a white rule like the page's code blocks,
// with the window's name set into the top edge, a toolbar, a body and a
// status line read out to screen readers.

import type { Design } from "../check.ts";
import { button, h } from "./dom.ts";

export interface Frame {
  readonly root: HTMLElement;
  readonly toolbar: HTMLElement;
  readonly body: HTMLElement;
  readonly status: HTMLElement;
  setStatus(text: string, kind?: "info" | "ok" | "warn" | "error"): void;
}

export interface WindowOptions {
  readonly expand?: () => void;
  readonly close?: () => void;
  /** The name of the top module, if the reader chose one, and how to choose another. */
  readonly top?: string | undefined;
  readonly setTop?: (name: string) => void;
}

export function frame(title: string, opts: WindowOptions = {}): Frame {
  const toolbar = h("div", { class: "pg-toolbar", role: "toolbar" });
  const body = h("div", { class: "pg-body" });
  const status = h("div", { class: "pg-status", role: "status", "aria-live": "polite" });
  const corner = h("div", { class: "pg-corner" });
  if (opts.expand) corner.append(button("⤢", "Open in the full-screen workbench, where you can also edit the code", opts.expand, "pg-icon"));
  if (opts.close) corner.append(button("✕", "Close the workbench (Esc)", opts.close, "pg-icon"));
  const root = h("div", { class: "pg-frame" }, h("div", { class: "pg-title" }, title), corner, toolbar, body, status);
  return {
    root, toolbar, body, status,
    setStatus(text, kind = "info") {
      status.textContent = text;
      status.className = `pg-status pg-status-${kind}`;
    },
  };
}

/** A line of buttons in the toolbar, separated from the next group. */
export function group(...items: HTMLElement[]): HTMLElement {
  return h("div", { class: "pg-group-btns" }, ...items);
}

/** A menu to choose the top module; nothing if there is only one module. */
export function topMenu(design: Design, opts: WindowOptions): HTMLElement[] {
  const { setTop } = opts;
  if (!setTop || design.modules.size < 2) return [];
  const menu = h("select", { class: "pg-top" });
  for (const m of [...design.modules.values()].sort((a, b) => a.span.start - b.span.start)) {
    const o = h("option", { value: m.name });
    o.textContent = m.name;
    o.selected = m.name === design.root;
    menu.append(o);
  }
  menu.addEventListener("change", () => setTop(menu.value));
  return [h("label", { class: "pg-group-btns", title: "The top-level module" }, "top module", menu)];
}
