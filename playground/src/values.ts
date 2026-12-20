// Bit-vector values. A value is a width and an unsigned bigint below 2^width.
// "Unknown" (the tutorial's ⊥) is represented by the absence of a value
// (undefined), never by a special bit-vector.

export interface BV {
  readonly width: number;
  readonly value: bigint;
}

export const MAX_WIDTH = 64;

export function mask(width: number): bigint {
  return (1n << BigInt(width)) - 1n;
}

export function bv(width: number, value: bigint): BV {
  return { width, value: value & mask(width) };
}

export function bvEqual(a: BV | undefined, b: BV | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.width === b.width && a.value === b.value;
}

/** How a value is shown on a wire: ⊥ for unknown, 0/1 for one wire, decimal for a bus. */
export function show(v: BV | undefined): string {
  if (v === undefined) return "⊥";
  return v.value.toString(10);
}

/** A value as a SystemVerilog literal, e.g. 4'd9. */
export function literal(v: BV): string {
  return `${v.width}'d${v.value.toString(10)}`;
}

export function randomBV(width: number, rand: () => number = Math.random): BV {
  let value = 0n;
  for (let i = 0; i < width; i += 16) {
    value = (value << 16n) | BigInt(Math.floor(rand() * 0x10000));
  }
  return bv(width, value);
}

/**
 * Reads a value typed by the reader: a decimal number, or a SystemVerilog
 * literal such as 4'd9, 4'b1001 or 4'h9 (whose width must then match).
 */
export function parseValue(text: string, width: number): BV | string {
  const t = text.trim().replace(/_/g, "");
  let value: bigint;
  const m = /^(\d+)?'([bdhBDH])([0-9a-fA-F]+)$/.exec(t);
  try {
    if (m) {
      if (m[1] !== undefined && Number(m[1]) !== width) {
        return `this wire is ${width} bit${width === 1 ? "" : "s"} wide`;
      }
      const base = m[2]!.toLowerCase();
      const digits = m[3]!;
      const prefix = base === "b" ? "0b" : base === "h" ? "0x" : "";
      if (base === "b" && !/^[01]+$/.test(digits)) return "not a binary number";
      if (base === "d" && !/^\d+$/.test(digits)) return "not a decimal number";
      value = BigInt(prefix + digits);
    } else if (/^\d+$/.test(t)) {
      value = BigInt(t);
    } else {
      return "type a number, such as 9 or 4'd9";
    }
  } catch {
    return "not a number";
  }
  if (value > mask(width)) return `too large for ${width} bit${width === 1 ? "" : "s"} (at most ${mask(width)})`;
  return bv(width, value);
}
