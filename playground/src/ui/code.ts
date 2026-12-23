// A read-only code panel: the page's own syntax colours, ranges of the code
// that can be marked (the statement being built or run), a gutter arrow, and
// hover callbacks reporting the offset under the pointer.

import type { Span } from "../ast.ts";
import { RESERVED } from "../keywords.ts";
import { h } from "./dom.ts";

/** The words that the page (Emacs's verilog-mode) colours like types; it gives the other reserved words one colour. */
const TYPES = new Set(["input", "output", "logic", "begin", "end", "or"]);
/** After these come the names being declared, up to the end of the declaration. */
const DECLARE = new Set(["input", "output", "logic"]);

interface Seg {
  start: number;
  end: number;
  el: HTMLSpanElement;
}

/** The parts of the code that have a colour, in order: the same ones as on the page. */
export function classify(src: string): { start: number; end: number; cls: string }[] {
  const out: { start: number; end: number; cls: string }[] = [];
  const re = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(\d*'[bdhBDH][0-9a-fA-F_]+|\b\d+\b)|([A-Za-z_][A-Za-z0-9_$]*)|[@;)=[\]]/g;
  let m: RegExpExecArray | null;
  let named = false; // after module, or the module of an instantiation: a name comes next
  let declaring = false;
  let inRange = false;
  while ((m = re.exec(src))) {
    const [text, comment, number, w] = m;
    const start = m.index;
    const end = start + text.length;
    const colour = (cls: string) => out.push({ start, end, cls });
    if (comment) colour("org-comment");
    else if (number) continue;
    else if (text === "@") colour("org-type");
    else if (text === "[" || text === "]") inRange = text === "[";
    else if (!w) declaring = false;
    else if (named) {
      colour("org-function-name");
      named = false;
    } else if (RESERVED.has(w)) {
      colour(TYPES.has(w) ? "org-type" : "org-keyword");
      named = w === "module";
      declaring = DECLARE.has(w);
    } else if (/(^|[^\w$])\.$/.test(src.slice(Math.max(0, start - 2), start))) colour("org-function-name");
    else if (declaring) {
      if (!inRange) colour("org-variable-name");
    } else {
      // MODULE NAME ( ...
      const name = /^\s+([A-Za-z_][A-Za-z0-9_$]*)\s*\(/.exec(src.slice(end, end + 200))?.[1];
      if (name !== undefined && !RESERVED.has(name)) {
        colour("org-type");
        named = true;
      }
    }
  }
  return out;
}

export class CodePanel {
  readonly el: HTMLElement;
  private readonly segs: Seg[] = [];
  private readonly gutter: HTMLElement;
  private readonly lineStarts: number[] = [0];
  private readonly src: string;

  constructor(src: string, cuts: readonly Span[] = []) {
    this.src = src;
    for (let i = 0; i < src.length; i++) if (src[i] === "\n") this.lineStarts.push(i + 1);
    const tokens = classify(src);
    // Cut the text wherever a token or a markable range starts or ends.
    const points = new Set<number>([0, src.length]);
    for (const t of tokens) {
      points.add(t.start);
      points.add(t.end);
    }
    for (const c of cuts) {
      points.add(c.start);
      points.add(c.end);
    }
    for (const ls of this.lineStarts) points.add(ls);
    const sorted = [...points].filter((p) => p >= 0 && p <= src.length).sort((a, b) => a - b);
    const code = h("code", {});
    let ti = 0;
    for (let i = 0; i + 1 < sorted.length; i++) {
      const start = sorted[i]!;
      const end = sorted[i + 1]!;
      while (ti < tokens.length && tokens[ti]!.end <= start) ti++;
      const tok = tokens[ti];
      const span = h("span", {});
      if (tok && tok.start <= start && end <= tok.end) span.className = tok.cls;
      span.textContent = src.slice(start, end);
      span.dataset["at"] = String(start);
      code.append(span);
      this.segs.push({ start, end, el: span });
    }
    this.gutter = h("pre", { class: "pg-gutter", "aria-hidden": "true" });
    this.gutter.textContent = this.lineStarts.map(() => " ").join("\n");
    const pre = h("pre", { class: "src src-verilog pg-pre" }, code);
    this.el = h("div", { class: "pg-code" }, this.gutter, pre);
  }

  /** Marks the code in `span` with a class (removing it from everything else). */
  mark(cls: string, spans: readonly Span[]): void {
    for (const s of this.segs) {
      const on = spans.some((r) => s.start >= r.start && s.end <= r.end && s.end > s.start && this.src.slice(s.start, s.end).trim() !== "");
      s.el.classList.toggle(cls, on);
    }
  }

  /** Puts the gutter arrow on the line where `offset` is, or clears it. */
  arrow(offset: number | null, scroll = true): void {
    const line = offset === null ? -1 : this.lineOf(offset);
    this.gutter.textContent = this.lineStarts.map((_, i) => (i === line ? "▶" : " ")).join("\n");
    if (scroll && offset !== null) {
      const seg = this.segs.find((s) => s.start >= offset);
      if (seg) this.reveal(seg.el);
    }
  }

  /** Scrolls the panel just far enough to show `e`. Unlike scrollIntoView, it never moves the page. */
  private reveal(e: Element): void {
    const box = this.el.getBoundingClientRect();
    const r = e.getBoundingClientRect();
    const by = (from: number, to: number, size: number) => (from < 0 ? from : Math.max(0, Math.min(from, to - size)));
    this.el.scrollTop += by(r.top - box.top, r.bottom - box.top, this.el.clientHeight);
    this.el.scrollLeft += by(r.left - box.left, r.right - box.left, this.el.clientWidth);
  }

  lineOf(offset: number): number {
    let line = 0;
    while (line + 1 < this.lineStarts.length && this.lineStarts[line + 1]! <= offset) line++;
    return line;
  }

  /** Calls `f` with the offset under the pointer (null when it leaves). */
  onHover(f: (offset: number | null) => void): void {
    this.el.addEventListener("pointerover", (ev) => {
      const at = (ev.target as HTMLElement).dataset?.["at"];
      f(at === undefined ? null : Number(at));
    });
    this.el.addEventListener("pointerleave", () => f(null));
  }
}
