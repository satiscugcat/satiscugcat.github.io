// What some keys do in a box for code: Tab indents, Enter keeps the code
// lined up, and brackets and begin/end come in pairs. Each gives an edit of the text, as the range to replace, what to put
// there, and the selection afterwards.

/** The tutorial's code is indented by three spaces. */
const STEP = 3;

export interface Edit {
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/** Tab, or Shift+Tab if `back`, with the text from `start` to `end` selected; null if it changes nothing. */
export function indent(src: string, start: number, end: number, back: boolean): Edit | null {
  const from = src.lastIndexOf("\n", start - 1) + 1;
  if (!back && !src.slice(start, end).includes("\n")) {
    const text = " ".repeat(STEP - ((start - from) % STEP));
    return { from: start, to: end, text, start: start + text.length, end: start + text.length };
  }
  // Whole lines; one that is selected only up to its first character isn't meant.
  const last = end > start && src[end - 1] === "\n" ? end - 1 : end;
  const eol = src.indexOf("\n", last);
  const to = eol < 0 ? src.length : eol;
  const lines = src.slice(from, to).split("\n");
  const moved = lines.map((l) => (back ? l.replace(/^(\t| {1,3})/, "") : l === "" ? l : " ".repeat(STEP) + l));
  const text = moved.join("\n");
  if (text === src.slice(from, to)) return null;
  const first = moved[0]!.length - lines[0]!.length;
  const newStart = Math.max(from, start + first);
  return { from, to, text, start: newStart, end: Math.max(newStart, end + text.length - (to - from)) };
}

const PAIRS: ReadonlyMap<string, string> = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);
const CLOSING: ReadonlySet<string> = new Set(PAIRS.values());

/** Typing `key` with the text from `start` to `end` selected; null if it does nothing special. */
export function typeBracket(src: string, start: number, end: number, key: string): Edit | null {
  const next = src[end] ?? "";
  // Over a closing bracket that is already there.
  if (CLOSING.has(key) && start === end && next === key) return { from: end, to: end, text: "", start: end + 1, end: end + 1 };
  const close = PAIRS.get(key);
  // Right before a word, the bracket is probably meant to go around it.
  if (close === undefined || (start === end && !/^[\s)\]},;:]?$/.test(next))) return null;
  return { from: start, to: end, text: key + src.slice(start, end) + close, start: start + 1, end: end + 1 };
}

/** Backspace at `at`: an empty pair of brackets goes as a whole. */
export function eraseBracket(src: string, at: number): Edit | null {
  const close = PAIRS.get(src[at - 1] ?? "");
  return close !== undefined && src[at] === close ? { from: at - 1, to: at + 1, text: "", start: at - 1, end: at - 1 } : null;
}

/** The code with its comments blanked out, everything else where it was. */
const bare = (src: string): string => src.replace(/\/\/[^\n]*|\/\*[\s\S]*?(\*\/|$)/g, (c) => c.replace(/[^\n]/g, " "));
const lineStart = (src: string, at: number): number => src.lastIndexOf("\n", at - 1) + 1;
/** The width of the indentation of the line that `at` is on. */
const indentAt = (src: string, at: number): number => /^[ \t]*/.exec(src.slice(lineStart(src, at)))![0].length;
const count = (src: string, word: RegExp): number => src.match(word)?.length ?? 0;

/** Enter, with the text from `start` to `end` selected. */
export function newLine(src: string, start: number, end: number): Edit {
  const before = bare(src.slice(0, start));
  const open: number[] = [];
  const pairs: { open: number; close: number }[] = [];
  for (const [i, c] of [...before.matchAll(/[()[\]{};]/g)].map((m) => [m.index, m[0]] as const)) {
    // No bracket is open past the end of a statement.
    if (c === ";") open.length = 0;
    else if (PAIRS.has(c)) open.push(i);
    else if (open.length) pairs.push({ open: open.pop()!, close: i });
  }
  let width: number;
  let tail = "";
  const inside = open[open.length - 1];
  if (inside !== undefined) {
    // Lined up with what follows the bracket, if anything does.
    const rest = before.slice(inside + 1).split("\n")[0]!;
    width = rest.trim() === "" ? indentAt(src, inside) + STEP : inside + 1 - lineStart(src, inside) + rest.search(/\S/);
  } else {
    // The line where this one's brackets began: a module's ports are further to the right than its body.
    let first = lineStart(src, start);
    for (const p of pairs.reverse()) if (p.close >= first) first = Math.min(first, lineStart(src, p.open));
    width = indentAt(src, first);
    if (/^\s*module\b/.test(before.slice(first)) && /;\s*$/.test(before)) width += STEP;
    if (/\bbegin\s*$/.test(before.slice(lineStart(src, start)))) {
      const all = bare(src);
      if (/^[ \t]*(\n|$)/.test(src.slice(end)) && count(all, /\bbegin\b/g) > count(all, /\bend\b/g)) tail = `\n${" ".repeat(width)}end`;
      width += STEP;
    }
  }
  const to = end + /^[ \t]*/.exec(src.slice(end))![0].length;
  const at = start + 1 + width;
  return { from: start, to, text: `\n${" ".repeat(width)}${tail}`, start: at, end: at };
}

/** Typing the last letter of an end or endmodule that is alone on its line: back to where its begin or module is. */
export function typeEnd(src: string, at: number, key: string): Edit | null {
  const from = lineStart(src, at);
  const m = /^([ \t]+)(end|endmodule)$/.exec(src.slice(from, at) + key);
  if (!m || /^\w/.test(src.slice(at))) return null;
  const before = bare(src.slice(0, from));
  const starts: number[] = [];
  for (const w of before.matchAll(m[2] === "end" ? /\b(begin|end)\b/g : /\b(module|endmodule)\b/g)) {
    if (w[0].startsWith("end")) starts.pop();
    else starts.push(w.index);
  }
  const match = starts.pop();
  if (match === undefined || indentAt(src, match) >= m[1]!.length) return null;
  const text = " ".repeat(indentAt(src, match)) + m[2]!;
  return { from, to: at, text, start: from + text.length, end: from + text.length };
}
