// The arrow keys step through the window the reader is at: right is its
// button to step on, left the one to step back.

export type StepKey = "ArrowLeft" | "ArrowRight";

/** Makes an arrow key press `b`, and says so in its tooltip. */
export function stepsWith(b: HTMLButtonElement, key: StepKey): HTMLButtonElement {
  b.setAttribute("aria-keyshortcuts", key);
  b.title += key === "ArrowRight" ? " (→)" : " (←)";
  return b;
}

/** How much of a window is on the screen, in pixels; 0 if that is less than half of what could be. */
function inView(frame: Element): number {
  const r = frame.getBoundingClientRect();
  const seen = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
  return seen >= Math.min(r.height, window.innerHeight) / 2 ? seen : 0;
}

let lastUsed: Element | null = null;

/** The button that `key` should press now, if any. */
function buttonFor(key: string): HTMLElement | null {
  // The window the reader last used. It may have nothing to step through,
  // like the circuit editor; then the key isn't meant for another one.
  const own = lastUsed?.isConnected && inView(lastUsed) ? lastUsed : null;
  // Nothing behind an open full-screen window.
  const scope = own ?? document.querySelector(".pg-workbench") ?? document;
  let best: HTMLElement | null = null;
  let most = 0;
  for (const b of scope.querySelectorAll<HTMLElement>(`[aria-keyshortcuts="${key}"]`)) {
    const seen = b.getClientRects().length ? inView(b.closest(".pg-frame")!) : 0;
    if (seen > most) [best, most] = [b, seen];
  }
  return best;
}

export function listenForKeys(): void {
  const use = (ev: Event) => {
    if (ev.target instanceof Element) lastUsed = ev.target.closest(".pg-frame");
  };
  document.addEventListener("pointerdown", use, true);
  document.addEventListener("focusin", use, true);
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
    if (ev.defaultPrevented || ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey) return;
    // There, the arrows move the cursor or change the choice.
    if (ev.target instanceof Element && ev.target.closest("input, textarea, select, [contenteditable], .pg-popover")) return;
    const button = buttonFor(ev.key);
    if (!button) return;
    ev.preventDefault();
    button.click();
  });
}
