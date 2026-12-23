// A dialog that covers the page: the workbench, or an exercise with room to
// work. Esc closes it.

import { h } from "./dom.ts";

let closeOpen: (() => void) | null = null;

/** Opens the overlay with what `fill` puts in it; `closed` is called after it closes. */
export function openOverlay(label: string, fill: (overlay: HTMLElement, close: () => void) => void, closed?: () => void): void {
  closeOpen?.();
  const previousFocus = document.activeElement as HTMLElement | null;
  const previousOverflow = document.documentElement.style.overflow;
  const overlay = h("div", { class: "pg-workbench", role: "dialog", "aria-modal": "true", "aria-label": label });
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === "Escape" && !(ev.target as Element)?.closest?.(".pg-popover")) {
      ev.preventDefault();
      close();
    }
  };
  const close = () => {
    overlay.remove();
    closeOpen = null;
    document.documentElement.style.overflow = previousOverflow;
    document.removeEventListener("keydown", onKey, true);
    closed?.();
    previousFocus?.focus?.();
  };
  document.body.append(overlay);
  document.documentElement.style.overflow = "hidden";
  document.addEventListener("keydown", onKey, true);
  closeOpen = close;
  fill(overlay, close);
}
