// Random programs in the tutorial's subset, for checking the engines against
// Verilator. Each program has a submodule and a top module; signals are
// assigned in a random order, and only read signals defined "earlier" in a
// hidden order, so there are no combinational cycles.

export interface Rng {
  int(n: number): number;
  pick<T>(xs: readonly T[]): T;
}

export function rng(seed: number): Rng {
  let s = seed >>> 0 || 1;
  const next = () => {
    // xorshift32
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 0x100000000;
  };
  return {
    int: (n) => Math.floor(next() * n),
    pick: (xs) => xs[Math.floor(next() * xs.length)]!,
  };
}

interface Sig {
  name: string;
  w: number;
}

function lit(r: Rng, w: number): string {
  const v = BigInt(r.int(0x7fffffff)) & ((1n << BigInt(w)) - 1n);
  return r.int(2) === 0 ? `${w}'d${v}` : `${w}'b${v.toString(2)}`;
}

function expr(r: Rng, w: number, avail: readonly Sig[], depth: number): string {
  const same = avail.filter((s) => s.w === w);
  const wider = avail.filter((s) => s.w > w);
  const leaf = (): string => {
    if (same.length > 0 && r.int(3) > 0) return r.pick(same).name;
    if (wider.length > 0 && r.int(2) === 0) {
      const s = r.pick(wider);
      const lo = r.int(s.w - w + 1);
      return w === 1 && r.int(2) === 0 ? `${s.name}[${lo}]` : `${s.name}[${lo + w - 1}:${lo}]`;
    }
    return lit(r, w);
  };
  if (depth <= 0) return leaf();
  const d = depth - 1;
  const choice = r.int(10);
  if (choice < 2) return leaf();
  if (choice < 4) {
    const op = r.pick(["+", "-", "*", "&", "|", "^"]);
    return `(${expr(r, w, avail, d)} ${op} ${expr(r, w, avail, d)})`;
  }
  if (choice < 5) {
    const op = r.pick(["<<", ">>"]);
    return `(${expr(r, w, avail, d)} ${op} ${expr(r, 1 + r.int(3), avail, d)})`;
  }
  if (choice < 6) return `(${expr(r, 1, avail, d)} ? ${expr(r, w, avail, d)} : ${expr(r, w, avail, d)})`;
  if (choice < 7) return `(~${expr(r, w, avail, d)})`;
  if (choice < 8 && w >= 2) {
    const a = 1 + r.int(w - 1);
    return `{${expr(r, a, avail, d)}, ${expr(r, w - a, avail, d)}}`;
  }
  if (w === 1) {
    if (r.int(2) === 0) {
      const v = 1 + r.int(5);
      const op = r.pick(["==", "!=", "<", "<=", ">", ">="]);
      return `(${expr(r, v, avail, d)} ${op} ${expr(r, v, avail, d)})`;
    }
    const op = r.pick(["&&", "||"]);
    return r.int(3) === 0 ? `(!${expr(r, 1, avail, d)})` : `(${expr(r, 1, avail, d)} ${op} ${expr(r, 1, avail, d)})`;
  }
  return leaf();
}

function shuffle<T>(r: Rng, xs: T[]): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = r.int(i + 1);
    [xs[i], xs[j]] = [xs[j]!, xs[i]!];
  }
  return xs;
}

const range = (w: number) => (w === 1 ? "" : `[${w - 1}:0] `);

export interface Program {
  /** The program in the subset (no initial values). */
  src: string;
  /** The same program with registers given initial values, for Verilator. */
  verilatorSrc: string;
  top: string;
  sub: string;
  inputs: Sig[];
  /** Register table keys ("x" or "U/x") and initial values. */
  regs: { key: string; w: number; value: bigint }[];
  /** Every signal's table key and width, for comparing. */
  signals: { key: string; w: number }[];
}

function moduleText(
  r: Rng,
  name: string,
  inputs: Sig[],
  outputs: Sig[],
  internals: number,
  inst: { module: string; name: string; inputs: Sig[]; outputs: Sig[] } | null,
  path: string,
  regs: Program["regs"],
  signals: Program["signals"],
  inits: Map<string, string>,
): string {
  // A hidden order: inputs first, then internal signals and outputs, each
  // defined from things before it.
  const avail: Sig[] = [...inputs];
  const decls: string[] = [];
  const stmts: string[] = [];
  let k = 0;
  const fresh = (w: number): Sig => ({ name: `s${k++}`, w });
  for (let i = 0; i < internals; i++) {
    const s = fresh(1 + r.int(6));
    decls.push(`logic ${range(s.w)}${s.name};`);
    signals.push({ key: path + s.name, w: s.w });
    if (r.int(3) === 0) {
      // A register: readable by everything (it holds last cycle's value), so
      // it joins the available signals before its own definition.
      const v = BigInt(r.int(1 << s.w));
      regs.push({ key: path + s.name, w: s.w, value: v });
      inits.set(`${name}:${s.name}`, `${s.w}'d${v}`);
      avail.unshift(s);
      stmts.push(`always_ff @(posedge clk) ${s.name} <= ${expr(r, s.w, avail, 3)};`);
    } else {
      stmts.push(`assign ${s.name} = ${expr(r, s.w, avail, 3)};`);
      avail.push(s);
    }
    if (inst && i === Math.floor(internals / 2)) {
      const conns = [".clk(clk)"];
      for (const p of inst.inputs) conns.push(`.${p.name}(${expr(r, p.w, avail, 2)})`);
      for (const p of inst.outputs) {
        const t = fresh(p.w);
        decls.push(`logic ${range(t.w)}${t.name};`);
        signals.push({ key: path + t.name, w: t.w });
        conns.push(`.${p.name}(${t.name})`);
        avail.push(t);
      }
      stmts.push(`${inst.module} ${inst.name}(${conns.join(", ")});`);
    }
  }
  for (const o of outputs) {
    stmts.push(`assign ${o.name} = ${expr(r, o.w, avail, 3)};`);
    signals.push({ key: path + o.name, w: o.w });
  }
  for (const i of inputs) signals.push({ key: path + i.name, w: i.w });
  const ports = [
    "input logic clk",
    ...inputs.map((i) => `input logic ${range(i.w)}${i.name}`),
    ...outputs.map((o) => `output logic ${range(o.w)}${o.name}`),
  ];
  return `module ${name}(${ports.join(", ")});\n  ${[...decls, ...shuffle(r, stmts)].join("\n  ")}\nendmodule\n`;
}

export function randomProgram(seed: number, prefix: string): Program {
  const r = rng(seed);
  const regs: Program["regs"] = [];
  const signals: Program["signals"] = [];
  const inits = new Map<string, string>();
  const sub = `${prefix}_sub`;
  const top = `${prefix}_top`;
  const subIn: Sig[] = [{ name: "a", w: 1 + r.int(6) }, { name: "b", w: 1 + r.int(6) }];
  const subOut: Sig[] = [{ name: "y", w: 1 + r.int(6) }];
  const topIn: Sig[] = [{ name: "x", w: 1 + r.int(8) }, { name: "e", w: 1 }];
  const topOut: Sig[] = [{ name: "out", w: 1 + r.int(8) }];
  const subText = moduleText(r, sub, subIn, subOut, 2 + r.int(4), null, "U/", regs, signals, inits);
  const topText = moduleText(r, top, topIn, topOut, 3 + r.int(6), { module: sub, name: "U", inputs: subIn, outputs: subOut }, "", regs, signals, inits);
  const src = subText + "\n" + topText;
  // Verilator gets initial values on the registers' declarations.
  let verilatorSrc = src;
  for (const [where, init] of inits) {
    const [mod, name] = where.split(":") as [string, string];
    const start = verilatorSrc.indexOf(`module ${mod}(`);
    const end = verilatorSrc.indexOf("endmodule", start);
    const body = verilatorSrc.slice(start, end).replace(new RegExp(`(logic (\\[[0-9]+:0\\] )?${name});`), `$1 = ${init};`);
    verilatorSrc = verilatorSrc.slice(0, start) + body + verilatorSrc.slice(end);
  }
  return { src, verilatorSrc, top, sub, inputs: topIn, regs, signals };
}
