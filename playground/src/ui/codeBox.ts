// A box to write code in, with the page's syntax colours: the text area's own
// text is transparent, and a coloured copy lies exactly behind it.

import type { Edit } from "../typing.ts";
import { eraseBracket, indent, newLine, typeBracket, typeEnd } from "../typing.ts";
import { classify } from "./code.ts";
import { MAX_SOURCE } from "./compile.ts";
import { h } from "./dom.ts";

export interface CodeBox {
  readonly el: HTMLElement;
  readonly area: HTMLTextAreaElement;
  /** Replaces all of the code. */
  set(src: string): void;
}

/** A code box called `label`; Ctrl+Enter calls `run`. */
export function codeBox(label: string, src: string, run: () => void): CodeBox {
  const area = h("textarea", {
    class: "pg-source", spellcheck: "false", autocomplete: "off", autocapitalize: "off", wrap: "off", maxlength: String(MAX_SOURCE),
    "aria-label": label, "aria-description": "Tab indents. To leave with Tab, press Escape first.",
  });
  const colours = h("code", {});
  const paint = () => {
    const text = area.value;
    const parts: (Node | string)[] = [];
    let at = 0;
    for (const t of classify(text)) {
      parts.push(text.slice(at, t.start), h("span", { class: t.cls }, text.slice(t.start, t.end)));
      at = t.end;
    }
    colours.replaceChildren(...parts, text.slice(at));
  };
  const set = (text: string) => {
    area.value = text;
    paint();
  };
  area.addEventListener("input", paint);
  area.addEventListener("scroll", () => {
    colours.style.transform = `translate(${-area.scrollLeft}px, ${-area.scrollTop}px)`;
  });
  let applying = false;
  const apply = (e: Edit) => {
    applying = true;
    if (e.from !== e.to || e.text !== "") {
      area.setSelectionRange(e.from, e.to);
      // The only way to change the text that the browser's undo knows about.
      if (!(e.text === "" ? document.execCommand("delete") : document.execCommand("insertText", false, e.text))) {
        area.setRangeText(e.text);
        area.dispatchEvent(new Event("input"));
      }
    }
    area.setSelectionRange(e.start, e.end);
    applying = false;
  };
  // Not keydown: the keyboard of a phone doesn't say there which key it was.
  area.addEventListener("beforeinput", (ev) => {
    if (applying || ev.isComposing) return;
    const [start, end] = [area.selectionStart, area.selectionEnd];
    const e = ev.inputType === "insertText" && ev.data ? typeBracket(area.value, start, end, ev.data) ?? (start === end ? typeEnd(area.value, start, ev.data) : null)
      : ev.inputType === "insertLineBreak" ? newLine(area.value, start, end)
      : ev.inputType === "deleteContentBackward" && start === end ? eraseBracket(area.value, start) : null;
    if (!e) return;
    ev.preventDefault();
    apply(e);
  });
  // Tab would otherwise be a trap for those who only use the keyboard.
  let leaving = false;
  area.addEventListener("blur", () => {
    leaving = false;
  });
  area.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      run();
    } else if (ev.key === "Tab" && !leaving && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
      ev.preventDefault();
      const e = indent(area.value, area.selectionStart, area.selectionEnd, ev.shiftKey);
      if (e) apply(e);
    }
    if (ev.key !== "Shift") leaving = ev.key === "Escape";
  });
  set(src);
  return { el: h("div", { class: "pg-source-wrap" }, h("pre", { class: "pg-source-colours", "aria-hidden": "true" }, colours), area), area, set };
}
