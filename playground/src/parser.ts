// Lexer and parser for the tutorial's subset of SystemVerilog:
//
//   module NAME [( ports )] ;  items  endmodule
//   port:  input|output [logic] [[msb:lsb]] NAME   (direction and range carry
//          over to following ports that leave them out, as in SystemVerilog)
//   item:  logic [[msb:lsb]] NAME {, NAME} ;
//          assign NAME = expr ;
//          always_ff @(posedge NAME) begin {NAME <= expr ;} end
//          always_ff @(posedge NAME) NAME <= expr ;
//          MODULE NAME ( .PORT(expr) {, .PORT(expr)} ) ;
//
// Anything else gets an error naming the construct, so readers learn where
// the subset ends rather than meeting a generic syntax error.

import type { BinOp, Connection, Expr, Item, Module, Name, NonBlocking, Port, Range, Span, UnOp } from "./ast.ts";
import { SvError } from "./ast.ts";
import { RESERVED } from "./keywords.ts";
import { MAX_WIDTH, mask } from "./values.ts";

type TokKind = "id" | "kw" | "int" | "lit" | "op" | "eof";

interface Token {
  readonly kind: TokKind;
  readonly text: string;
  readonly span: Span;
  /** For "lit": the width and value of a sized literal. For "int": the value. */
  readonly width?: number;
  readonly value?: bigint;
}

const KEYWORDS = new Set([
  "module", "endmodule", "input", "output", "logic", "assign", "always_ff", "posedge", "begin", "end",
]);

/** What to use instead of some keywords outside the subset. */
const HINTS: ReadonlyMap<string, string> = new Map([
  ["wire", "use `logic` instead"],
  ["reg", "use `logic` instead"],
  ["bit", "use `logic` instead"],
  ["int", "use `logic [31:0]` instead"],
  ["always", "use `always_ff @(posedge clk)` instead"],
  ["always_comb", "use `assign` instead"],
  ["initial", "registers start from whatever state you give them"],
  ["if", "use the `? :` operator instead"],
  ["else", "use the `? :` operator instead"],
  ["case", "use the `? :` operator instead"],
]);

function unsupported(word: string, span: Span): SvError {
  const hint = HINTS.get(word);
  return new SvError(`\`${word}\` isn't part of the tutorial's subset` + (hint ? `: ${hint}` : ""), span);
}

/** A reserved word where a name should be. */
function reservedName(word: string, span: Span): SvError {
  return HINTS.has(word) ? unsupported(word, span) : new SvError(`\`${word}\` is a reserved word in SystemVerilog, so it can't be a name`, span);
}

const OPS3 = ["===", "!=="];
const OPS2 = ["<<", ">>", "<=", ">=", "==", "!=", "&&", "||", "**", "->"];
const OPS1 = "()[]{},;:.@=<>+-*/%&|^~!?#";

export function lex(src: string): Token[] {
  const toks: Token[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i]!;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }
    if (src.startsWith("//", i)) {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (src.startsWith("/*", i)) {
      const close = src.indexOf("*/", i + 2);
      if (close < 0) throw new SvError("this comment is never closed", { start: i, end: i + 2 });
      i = close + 2;
      continue;
    }
    const start = i;
    if (/[A-Za-z_]/.test(c)) {
      while (i < n && /[A-Za-z0-9_$]/.test(src[i]!)) i++;
      const text = src.slice(start, i);
      toks.push({ kind: KEYWORDS.has(text) ? "kw" : "id", text, span: { start, end: i } });
      continue;
    }
    if (/[0-9']/.test(c)) {
      // A decimal number, perhaps followed by 'b/'d/'h and digits: a sized literal.
      while (i < n && /[0-9_]/.test(src[i]!)) i++;
      const sizeText = src.slice(start, i).replace(/_/g, "");
      if (src[i] === "'") {
        const tick = i;
        i++;
        if (src[i] === "s" || src[i] === "S") {
          throw new SvError("signed literals aren't part of the tutorial's subset", { start, end: i + 1 });
        }
        const base = (src[i] ?? "").toLowerCase();
        if (base !== "b" && base !== "d" && base !== "h") {
          throw new SvError("a literal needs a base after the ': b, d or h, as in 4'd9", { start, end: i });
        }
        i++;
        const digitsStart = i;
        while (i < n && /[0-9a-zA-Z_?]/.test(src[i]!)) i++;
        const digits = src.slice(digitsStart, i).replace(/_/g, "");
        const span = { start, end: i };
        if (sizeText === "") {
          throw new SvError(`give this literal a width, as in 4'${base}${digits || "0"}`, span);
        }
        if (/[xXzZ?]/.test(digits)) {
          throw new SvError("x and z digits aren't part of the tutorial's subset: every bit is 0 or 1", span);
        }
        const ok = base === "b" ? /^[01]+$/ : base === "d" ? /^[0-9]+$/ : /^[0-9a-fA-F]+$/;
        if (!ok.test(digits)) {
          const what = base === "b" ? "binary" : base === "d" ? "decimal" : "hexadecimal";
          throw new SvError(`\`${digits || "(nothing)"}\` isn't a ${what} number`, { start: tick, end: i });
        }
        const width = Number(sizeText);
        if (width < 1 || width > MAX_WIDTH) {
          throw new SvError(`widths go from 1 to ${MAX_WIDTH} here`, span);
        }
        const value = BigInt((base === "b" ? "0b" : base === "h" ? "0x" : "") + digits);
        if (value > mask(width)) {
          throw new SvError(`${digits} doesn't fit in ${width} bit${width === 1 ? "" : "s"}`, span);
        }
        toks.push({ kind: "lit", text: src.slice(start, i), span, width, value });
        continue;
      }
      if (sizeText === "") throw new SvError("unexpected '", { start, end: start + 1 });
      toks.push({ kind: "int", text: sizeText, span: { start, end: i }, value: BigInt(sizeText) });
      continue;
    }
    const three = src.slice(i, i + 3);
    if (OPS3.includes(three)) {
      throw new SvError(`\`${three}\` isn't part of the tutorial's subset: use \`${three.slice(0, 2)}\``, { start, end: i + 3 });
    }
    const two = src.slice(i, i + 2);
    if (OPS2.includes(two)) {
      i += 2;
      toks.push({ kind: "op", text: two, span: { start, end: i } });
      continue;
    }
    if (OPS1.includes(c)) {
      i++;
      toks.push({ kind: "op", text: c, span: { start, end: i } });
      continue;
    }
    throw new SvError(`unexpected character \`${c}\``, { start, end: i + 1 });
  }
  toks.push({ kind: "eof", text: "end of input", span: { start: n, end: n } });
  return toks;
}

// Binary operators, loosest first, as in SystemVerilog.
const LEVELS: readonly (readonly BinOp[])[] = [
  ["||"],
  ["&&"],
  ["|"],
  ["^"],
  ["&"],
  ["==", "!="],
  ["<", "<=", ">", ">="],
  ["<<", ">>"],
  ["+", "-"],
  ["*"],
];

const NOT_IN_SUBSET_OPS: Record<string, string> = {
  "/": "division", "%": "remainder", "**": "powers", "->": "implication",
};

class Parser {
  private pos = 0;
  private readonly toks: Token[];

  constructor(toks: Token[]) {
    this.toks = toks;
  }

  private peek(k = 0): Token {
    return this.toks[Math.min(this.pos + k, this.toks.length - 1)]!;
  }

  private next(): Token {
    const t = this.peek();
    if (t.kind !== "eof") this.pos++;
    return t;
  }

  private is(text: string): boolean {
    const t = this.peek();
    return (t.kind === "op" || t.kind === "kw") && t.text === text;
  }

  private eat(text: string): boolean {
    if (this.is(text)) {
      this.pos++;
      return true;
    }
    return false;
  }

  private fail(what: string, t: Token = this.peek()): never {
    if (t.kind === "id" && RESERVED.has(t.text)) throw unsupported(t.text, t.span);
    const found = t.kind === "eof" ? "the end of the code" : `\`${t.text}\``;
    throw new SvError(`expected ${what}, found ${found}`, t.span);
  }

  private expect(text: string, what = `\`${text}\``): Token {
    if (!this.is(text)) this.fail(what);
    return this.next();
  }

  private name(what = "a name"): Name {
    const t = this.peek();
    if (t.kind !== "id") this.fail(what);
    if (RESERVED.has(t.text)) throw reservedName(t.text, t.span);
    this.pos++;
    return { name: t.text, span: t.span };
  }

  private int(what: string): number {
    const t = this.peek();
    if (t.kind !== "int") this.fail(what);
    this.pos++;
    return Number(t.value);
  }

  private from(start: Span): Span {
    const prev = this.toks[this.pos - 1]!;
    return { start: start.start, end: prev.span.end };
  }

  parseFile(): Module[] {
    const mods: Module[] = [];
    while (this.peek().kind !== "eof") {
      if (!this.is("module")) this.fail("`module`");
      mods.push(this.module());
    }
    if (mods.length === 0) throw new SvError("there is no module here", this.peek().span);
    return mods;
  }

  private range(): Range {
    if (!this.is("[")) return { msb: 0, lsb: 0 };
    const open = this.next();
    const msb = this.int("a number");
    this.expect(":");
    const lsb = this.int("a number");
    this.expect("]");
    const span = this.from(open.span);
    if (msb < lsb) throw new SvError("write ranges high bit first, as in [3:0]", span);
    if (msb - lsb + 1 > MAX_WIDTH) throw new SvError(`widths go from 1 to ${MAX_WIDTH} here`, span);
    return { msb, lsb };
  }

  private module(): Module {
    const kw = this.expect("module");
    const name = this.name("the module's name");
    const ports: Port[] = [];
    if (this.eat("(")) {
      if (!this.is(")")) {
        let dir: "input" | "output" | undefined;
        let range: Range = { msb: 0, lsb: 0 };
        do {
          const start = this.peek().span;
          if (this.is("input") || this.is("output")) {
            dir = this.next().text as "input" | "output";
            this.eat("logic");
            range = this.range();
          } else if (this.is("logic")) {
            if (dir === undefined) this.fail("`input` or `output`");
            this.next();
            range = this.range();
          } else if (dir === undefined) {
            if (this.peek().text === "inout") throw unsupported("inout", this.peek().span);
            this.fail("`input` or `output`");
          }
          const pname = this.name("a port name");
          if (this.is("=")) throw new SvError("initial values aren't part of the tutorial's subset", this.peek().span);
          ports.push({ dir, name: pname, range, span: this.from(start) });
        } while (this.eat(","));
      }
      this.expect(")", "`,` or `)`");
    }
    this.expect(";");
    const header = this.from(kw.span);
    const items: Item[] = [];
    while (!this.is("endmodule")) {
      if (this.peek().kind === "eof") this.fail("`endmodule`");
      items.push(this.item());
    }
    this.next();
    return { name, ports, items, header, span: this.from(kw.span) };
  }

  private item(): Item {
    const t = this.peek();
    if (this.is("logic")) {
      this.next();
      const range = this.range();
      const names: Name[] = [];
      do {
        names.push(this.name());
        if (this.is("=")) throw new SvError("initial values aren't part of the tutorial's subset", this.peek().span);
        if (this.is("[")) throw new SvError("arrays aren't part of the tutorial's subset", this.peek().span);
      } while (this.eat(","));
      this.expect(";", "`,` or `;`");
      return { kind: "decl", range, names, span: this.from(t.span) };
    }
    if (this.is("assign")) {
      this.next();
      const lhs = this.lvalue();
      this.expect("=");
      const rhs = this.expr();
      this.expect(";");
      return { kind: "assign", lhs, rhs, span: this.from(t.span) };
    }
    if (this.is("always_ff")) {
      this.next();
      this.expect("@");
      this.expect("(");
      if (this.peek().text === "negedge") throw unsupported("negedge", this.peek().span);
      this.expect("posedge");
      const clock = this.name("the clock's name");
      if (this.is("or") || this.is(",")) {
        throw new SvError("only one clock edge is part of the tutorial's subset: no resets in the sensitivity list", this.peek().span);
      }
      this.expect(")");
      const body: NonBlocking[] = [];
      if (this.eat("begin")) {
        if (this.eat(":")) this.name("a block name");
        while (!this.is("end")) {
          if (this.peek().kind === "eof") this.fail("`end`");
          body.push(this.nonBlocking());
        }
        this.next();
        if (this.eat(":")) this.name("a block name");
      } else {
        body.push(this.nonBlocking());
      }
      return { kind: "always", clock, body, span: this.from(t.span) };
    }
    if (t.kind === "id") {
      if (RESERVED.has(t.text)) throw reservedName(t.text, t.span);
      const module = this.name();
      if (this.is("#")) throw new SvError("parameters aren't part of the tutorial's subset", this.peek().span);
      if (this.is("=") || this.is("<=")) {
        throw new SvError("an assignment outside `always_ff` needs `assign`", this.peek().span);
      }
      const name = this.name("an instance name");
      this.expect("(");
      const conns: Connection[] = [];
      if (!this.is(")")) {
        do {
          const start = this.peek().span;
          if (this.is(".")) {
            this.next();
            if (this.is("*")) throw new SvError("`.*` isn't part of the tutorial's subset: connect each port by name", this.peek().span);
            const port = this.name("a port name");
            this.expect("(");
            if (this.is(")")) throw new SvError("connect every port to something", this.peek().span);
            const expr = this.expr();
            this.expect(")");
            conns.push({ port, expr, span: this.from(start) });
          } else {
            throw new SvError("connect ports by name, as in .clk(clock)", this.peek().span);
          }
        } while (this.eat(","));
      }
      this.expect(")", "`,` or `)`");
      this.expect(";");
      return { kind: "inst", module, name, conns, span: this.from(t.span) };
    }
    if (t.kind === "kw" && (t.text === "input" || t.text === "output")) {
      throw new SvError("declare ports in the module header, as in module m(input logic a);", t.span);
    }
    return this.fail("`logic`, `assign`, `always_ff`, a module instance or `endmodule`");
  }

  private lvalue(): Name {
    const n = this.name("the name of the signal being assigned");
    if (this.is("[")) {
      throw new SvError("assign whole signals: assigning to some of a bus's bits isn't part of the tutorial's subset", this.peek().span);
    }
    return n;
  }

  private nonBlocking(): NonBlocking {
    const start = this.peek().span;
    const lhs = this.lvalue();
    if (this.is("=")) {
      throw new SvError("blocking assignments aren't part of the tutorial's subset: use `<=`", this.peek().span);
    }
    this.expect("<=");
    const rhs = this.expr();
    this.expect(";");
    return { lhs, rhs, span: this.from(start) };
  }

  expectEnd(): void {
    const t = this.peek();
    if (t.kind !== "eof") throw new SvError(`unexpected \`${t.text}\` after the expression`, t.span);
  }

  expr(): Expr {
    const cond = this.binary(0);
    if (this.eat("?")) {
      const then = this.expr();
      this.expect(":");
      const els = this.expr();
      return { kind: "cond", cond, then, else: els, span: { start: cond.span.start, end: els.span.end } };
    }
    return cond;
  }

  private binary(level: number): Expr {
    if (level >= LEVELS.length) return this.unary();
    let left = this.binary(level + 1);
    for (;;) {
      const t = this.peek();
      if (t.kind === "op" && t.text in NOT_IN_SUBSET_OPS) {
        throw new SvError(`${NOT_IN_SUBSET_OPS[t.text]} isn't part of the tutorial's subset`, t.span);
      }
      const ops = LEVELS[level]!;
      if (t.kind !== "op" || !(ops as readonly string[]).includes(t.text)) return left;
      this.next();
      const right = this.binary(level + 1);
      left = { kind: "binary", op: t.text as BinOp, left, right, span: { start: left.span.start, end: right.span.end } };
    }
  }

  private unary(): Expr {
    const t = this.peek();
    if (this.is("~") || this.is("!")) {
      this.next();
      const arg = this.unary();
      return { kind: "unary", op: t.text as UnOp, arg, span: { start: t.span.start, end: arg.span.end } };
    }
    if (this.is("-") || this.is("+")) {
      throw new SvError(`unary \`${t.text}\` isn't part of the tutorial's subset`, t.span);
    }
    if (this.is("&") || this.is("|") || this.is("^")) {
      throw new SvError("reduction operators aren't part of the tutorial's subset", t.span);
    }
    return this.primary();
  }

  private primary(): Expr {
    const t = this.peek();
    if (t.kind === "lit") {
      this.next();
      return { kind: "num", width: t.width!, value: t.value!, text: t.text, span: t.span };
    }
    if (t.kind === "int") {
      throw new SvError(`give this number a width, as in 4'd${t.text}: numbers without one are 32 bits wide`, t.span);
    }
    if (this.is("(")) {
      this.next();
      const e = this.expr();
      this.expect(")");
      return e;
    }
    if (this.is("{")) {
      this.next();
      const parts: Expr[] = [];
      do {
        parts.push(this.expr());
        if (this.is("{")) throw new SvError("replication isn't part of the tutorial's subset", this.peek().span);
      } while (this.eat(","));
      this.expect("}", "`,` or `}`");
      return { kind: "concat", parts, span: this.from(t.span) };
    }
    if (t.kind === "id") {
      const target = this.name();
      if (this.is("(")) throw new SvError("function calls aren't part of the tutorial's subset", this.peek().span);
      if (this.eat("[")) {
        const msb = this.selectIndex();
        let lsb = msb;
        if (this.eat(":")) lsb = this.selectIndex();
        this.expect("]");
        const span = this.from(t.span);
        if (msb < lsb) throw new SvError("write ranges high bit first, as in a[3:1]", span);
        return { kind: "select", target, msb, lsb, span };
      }
      return { kind: "ref", name: target.name, span: target.span };
    }
    return this.fail("an expression");
  }

  private selectIndex(): number {
    const t = this.peek();
    if (t.kind !== "int") {
      if (t.kind === "id" || t.kind === "lit") {
        throw new SvError("bit selects must use plain numbers, as in a[2]", t.span);
      }
      this.fail("a bit number");
    }
    this.next();
    return Number(t.value);
  }
}

export function parse(src: string): Module[] {
  return new Parser(lex(src)).parseFile();
}

/** Parses one expression (used by the circuit editor's expression button). */
export function parseExpr(src: string): Expr {
  const p = new Parser(lex(src));
  const e = p.expr();
  p.expectEnd();
  return e;
}
