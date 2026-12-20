// What each operator computes. Operands are known values; the width rules
// in check.ts guarantee their widths.

import type { BinOp, UnOp } from "./ast.ts";
import type { BV } from "./values.ts";
import { bv, mask } from "./values.ts";

export function unary(op: UnOp, a: BV): BV {
  switch (op) {
    case "~": return bv(a.width, ~a.value);
    case "!": return bv(1, a.value === 0n ? 1n : 0n);
  }
}

export function binary(op: BinOp, a: BV, b: BV): BV {
  const w = a.width;
  const flag = (x: boolean) => bv(1, x ? 1n : 0n);
  switch (op) {
    case "+": return bv(w, a.value + b.value);
    case "-": return bv(w, a.value - b.value);
    case "*": return bv(w, a.value * b.value);
    case "&": return bv(w, a.value & b.value);
    case "|": return bv(w, a.value | b.value);
    case "^": return bv(w, a.value ^ b.value);
    case "<<": return b.value >= BigInt(w) ? bv(w, 0n) : bv(w, a.value << b.value);
    case ">>": return b.value >= BigInt(w) ? bv(w, 0n) : bv(w, a.value >> b.value);
    case "==": return flag(a.value === b.value);
    case "!=": return flag(a.value !== b.value);
    case "<": return flag(a.value < b.value);
    case "<=": return flag(a.value <= b.value);
    case ">": return flag(a.value > b.value);
    case ">=": return flag(a.value >= b.value);
    case "&&": return flag(a.value !== 0n && b.value !== 0n);
    case "||": return flag(a.value !== 0n || b.value !== 0n);
  }
}

export function choose(c: BV, t: BV, e: BV): BV {
  return c.value !== 0n ? t : e;
}

/** {a, b, c}: the first part ends up in the highest bits. */
export function concat(parts: readonly BV[]): BV {
  let w = 0;
  let v = 0n;
  for (const p of parts) {
    v = (v << BigInt(p.width)) | p.value;
    w += p.width;
  }
  return bv(w, v);
}

export function slice(a: BV, hi: number, lo: number): BV {
  return bv(hi - lo + 1, (a.value >> BigInt(lo)) & mask(hi - lo + 1));
}
