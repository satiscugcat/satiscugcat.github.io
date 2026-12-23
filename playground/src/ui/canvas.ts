// A scrolling, zoomable area holding an SVG drawing. Zoom with the buttons or
// Ctrl + the wheel (a plain wheel scrolls the page, as usual); drag the
// background to move around when the drawing is bigger than the area.

import { button, h } from "./dom.ts";

export class Canvas {
  readonly el: HTMLElement;
  readonly area: HTMLElement;
  private svg: SVGSVGElement | null = null;
  private scale = 1;
  private natural = { w: 1, h: 1 };
  private fitted = true;

  constructor() {
    this.area = h("div", { class: "pg-canvas-area" });
    const zoom = h(
      "div",
      { class: "pg-zoom" },
      button("−", "Zoom out", () => this.zoom(1 / 1.25)),
      button("fit", "Fit the circuit to the window", () => this.fit()),
      button("+", "Zoom in", () => this.zoom(1.25)),
    );
    this.el = h("div", { class: "pg-canvas" }, this.area, zoom);
    this.area.addEventListener(
      "wheel",
      (ev) => {
        if (!ev.ctrlKey) return;
        ev.preventDefault();
        this.zoom(ev.deltaY < 0 ? 1.1 : 1 / 1.1);
      },
      { passive: false },
    );
    // Drag the background to pan.
    let drag: { x: number; y: number; sl: number; st: number } | null = null;
    this.area.addEventListener("pointerdown", (ev) => {
      const t = ev.target as Element;
      if (ev.button !== 0 || t.closest("[data-id]") || t.closest("[data-pin]") || t.closest(".pg-handle")) return;
      if (this.area.scrollWidth <= this.area.clientWidth && this.area.scrollHeight <= this.area.clientHeight) return;
      drag = { x: ev.clientX, y: ev.clientY, sl: this.area.scrollLeft, st: this.area.scrollTop };
      this.area.setPointerCapture(ev.pointerId);
      this.area.classList.add("pg-panning");
    });
    this.area.addEventListener("pointermove", (ev) => {
      if (!drag) return;
      this.area.scrollLeft = drag.sl - (ev.clientX - drag.x);
      this.area.scrollTop = drag.st - (ev.clientY - drag.y);
    });
    const stop = () => {
      drag = null;
      this.area.classList.remove("pg-panning");
    };
    this.area.addEventListener("pointerup", stop);
    this.area.addEventListener("pointercancel", stop);
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(() => {
        if (this.fitted) this.fit();
      }).observe(this.area);
    }
  }

  show(svg: SVGSVGElement): void {
    this.area.replaceChildren(svg);
    this.svg = svg;
    this.natural = { w: Number(svg.dataset["w"] ?? 400), h: Number(svg.dataset["h"] ?? 200) };
    if (this.fitted) this.fit();
    else this.apply();
  }

  /** Re-reads the drawing's size after it changed, keeping the zoom. */
  resized(): void {
    if (!this.svg) return;
    this.natural = { w: Number(this.svg.dataset["w"] ?? 400), h: Number(this.svg.dataset["h"] ?? 200) };
    this.apply();
  }

  /** Sets the zoom (1 = the drawing's own size). */
  setScale(s: number): void {
    this.fitted = false;
    this.scale = s;
    this.apply();
  }

  /** How wide the area is, in the drawing's own units. */
  width(): number {
    return (this.area.clientWidth || 0) / this.scale;
  }

  fit(): void {
    this.fitted = true;
    const avail = this.area.clientWidth || 600;
    const availH = this.area.clientHeight || 0;
    let s = Math.min(1.4, (avail - 4) / this.natural.w);
    // When the area has a fixed height (the workbench), fit that too.
    if (availH > 80 && this.area.classList.contains("pg-fixed")) s = Math.min(s, (availH - 4) / this.natural.h);
    // On a phone, keep the drawing legible and let the reader pan instead.
    const phone = window.matchMedia("(max-width: 700px)").matches;
    this.scale = Math.max(phone ? 0.85 : 0.5, s);
    this.apply();
  }

  zoom(f: number): void {
    this.fitted = false;
    this.scale = Math.max(0.25, Math.min(4, this.scale * f));
    this.apply();
  }

  /** The drawing's own coordinates of a point on the screen. */
  toDrawing(clientX: number, clientY: number): { x: number; y: number } {
    if (!this.svg) return { x: 0, y: 0 };
    const pt = this.svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const m = this.svg.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = pt.matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  }

  private apply(): void {
    if (!this.svg) return;
    this.svg.setAttribute("width", String(Math.round(this.natural.w * this.scale)));
    this.svg.setAttribute("height", String(Math.round(this.natural.h * this.scale)));
  }
}
