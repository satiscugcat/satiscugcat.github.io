// The syntax of the tutorial's subset of SystemVerilog, as parsed.

/** A range of the source text, as character offsets [start, end). */
export interface Span {
  readonly start: number;
  readonly end: number;
}

export interface Name {
  readonly name: string;
  readonly span: Span;
}

export type BinOp =
  | "*" | "+" | "-"
  | "<<" | ">>"
  | "<" | "<=" | ">" | ">="
  | "==" | "!="
  | "&" | "^" | "|"
  | "&&" | "||";

export type UnOp = "~" | "!";

export type Expr =
  | { readonly kind: "ref"; readonly name: string; readonly span: Span }
  | { readonly kind: "num"; readonly width: number; readonly value: bigint; readonly text: string; readonly span: Span }
  | { readonly kind: "unary"; readonly op: UnOp; readonly arg: Expr; readonly span: Span }
  | { readonly kind: "binary"; readonly op: BinOp; readonly left: Expr; readonly right: Expr; readonly span: Span }
  | { readonly kind: "cond"; readonly cond: Expr; readonly then: Expr; readonly else: Expr; readonly span: Span }
  | { readonly kind: "concat"; readonly parts: readonly Expr[]; readonly span: Span }
  /** a[i] (msb = lsb = i) or a[msb:lsb], in the declared numbering of a. */
  | { readonly kind: "select"; readonly target: Name; readonly msb: number; readonly lsb: number; readonly span: Span };

/** A declared range [msb:lsb]; a missing range is [0:0]. */
export interface Range {
  readonly msb: number;
  readonly lsb: number;
}

export interface Port {
  readonly dir: "input" | "output";
  readonly name: Name;
  readonly range: Range;
  readonly span: Span;
}

export interface Decl {
  readonly kind: "decl";
  readonly range: Range;
  readonly names: readonly Name[];
  readonly span: Span;
}

export interface Assign {
  readonly kind: "assign";
  readonly lhs: Name;
  readonly rhs: Expr;
  readonly span: Span;
}

export interface NonBlocking {
  readonly lhs: Name;
  readonly rhs: Expr;
  readonly span: Span;
}

export interface AlwaysFF {
  readonly kind: "always";
  readonly clock: Name;
  readonly body: readonly NonBlocking[];
  readonly span: Span;
}

export interface Connection {
  readonly port: Name;
  readonly expr: Expr;
  readonly span: Span;
}

export interface Instance {
  readonly kind: "inst";
  readonly module: Name;
  readonly name: Name;
  readonly conns: readonly Connection[];
  readonly span: Span;
}

export type Item = Decl | Assign | AlwaysFF | Instance;

export interface Module {
  readonly name: Name;
  readonly ports: readonly Port[];
  readonly items: readonly Item[];
  /** From `module` to the `;` ending the header. */
  readonly header: Span;
  readonly span: Span;
}

export class SvError extends Error {
  readonly span: Span;
  constructor(message: string, span: Span) {
    super(message);
    this.span = span;
  }
}

/** 1-based line and column of an offset, for messages. */
export function lineCol(src: string, offset: number): { line: number; col: number } {
  let line = 1;
  let col = 1;
  for (let i = 0; i < offset && i < src.length; i++) {
    if (src[i] === "\n") {
      line++;
      col = 1;
    } else {
      col++;
    }
  }
  return { line, col };
}
