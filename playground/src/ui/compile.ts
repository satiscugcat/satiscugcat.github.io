// Turns code into everything the windows need, or a readable error.

import { lineCol, SvError } from "../ast.ts";
import type { Design } from "../check.ts";
import { check } from "../check.ts";
import type { Flat } from "../circuit.ts";
import { flatten } from "../circuit.ts";
import type { Construction } from "../construct.ts";
import { construct } from "../construct.ts";
import { parse } from "../parser.ts";
import { CodePanel } from "./code.ts";
import { h } from "./dom.ts";

export interface Compiled {
  readonly design: Design;
  readonly construction: Construction;
  readonly flat: Flat;
}

export const MAX_SOURCE = 20000;

export function compile(src: string, top?: string): Compiled | SvError {
  if (src.length > MAX_SOURCE) return new SvError(`the code is too long for the playground (over ${MAX_SOURCE} characters)`, { start: 0, end: 0 });
  try {
    const design = check(src, parse(src), top);
    const construction = construct(design);
    const flat = flatten(construction.lib);
    if (flat.nodes.length > 2000) return new SvError("this circuit is too big for the playground", { start: 0, end: 0 });
    return { design, construction, flat };
  } catch (e) {
    if (e instanceof SvError) return e;
    return new SvError(e instanceof Error ? e.message : String(e), { start: 0, end: 0 });
  }
}

/** The error, where it is, and the code with the place marked. */
export function errorView(src: string, err: SvError): HTMLElement {
  const { line, col } = lineCol(src, err.span.start);
  const code = new CodePanel(src, [err.span]);
  code.mark("pg-mark-error", [err.span.end > err.span.start ? err.span : { start: err.span.start, end: err.span.start + 1 }]);
  code.arrow(err.span.start, false);
  return h(
    "div",
    { class: "pg-error" },
    h("p", { class: "pg-error-msg", role: "alert" }, `Line ${line}, column ${col}: ${err.message}.`),
    code.el,
  );
}

/** A readable name for a node of a flattened circuit. */
export function displayName(flat: Flat, id: string): string {
  const n = flat.nodes.find((x) => x.id === id);
  const path = id.includes("/") ? id.slice(0, id.lastIndexOf("/") + 1).replace(/\//g, ".") : "";
  if (!n) return id;
  const inside = path ? ` in ${path.slice(0, -1)}` : "";
  switch (n.kind) {
    case "wire": return path + n.name;
    case "reg": {
      // Registers built from code are named after the signal they hold.
      if (n.name !== undefined) return path + n.name;
      const local = n.id.slice(path.length);
      return local.startsWith("r:") ? `${path}${local.slice(2)}'s register` : `a register${inside}`;
    }
    case "const": return `the constant ${n.text}${inside}`;
    case "op": {
      const lab = n.op.t === "bin" || n.op.t === "un" ? n.op.op : n.op.t === "mux" ? "?:" : n.op.t === "cat" ? "{ }" : n.op.label;
      return `the ${lab} box${inside}`;
    }
    case "inst": return path + n.name;
  }
}
