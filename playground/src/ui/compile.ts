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
