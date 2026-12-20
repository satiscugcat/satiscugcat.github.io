// Runs random programs through the code runner, the circuit runner and
// Verilator, and checks that all three agree on every signal in every cycle.
// Also checks that Verilator never warns about widths: the strict width rules
// should leave nothing to widen or cut. Skipped if Verilator isn't installed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "../src/parser.ts";
import { check } from "../src/check.ts";
import { construct } from "../src/construct.ts";
import { flatten } from "../src/circuit.ts";
import { CodeRun, inputKeys } from "../src/simSV.ts";
import { CircuitRun } from "../src/simCircuit.ts";
import { bv } from "../src/values.ts";
import type { BV } from "../src/values.ts";
import { randomProgram, rng } from "./random.ts";

const PROGRAMS = 40;
const CYCLES = 8;

function haveVerilator(): boolean {
  try {
    execFileSync("verilator", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function nodeFor(k: string, prefix: "w:" | "r:"): string {
  const i = k.lastIndexOf("/");
  return k.slice(0, i + 1) + prefix + k.slice(i + 1);
}

test("random programs: code runner, circuit runner and Verilator agree", { skip: !haveVerilator() }, () => {
  const programs = Array.from({ length: PROGRAMS }, (_, i) => randomProgram(1000 + i * 7919, `p${i}`));
  const r = rng(42);
  // inputs[p][cycle] = map from input name to value
  const inputs = programs.map((p) =>
    Array.from({ length: CYCLES }, () => new Map(p.inputs.map((s) => [s.name, bv(s.w, BigInt(r.int(1 << s.w)))] as const))),
  );

  // Our engines.
  const ours: Map<string, bigint>[][] = programs.map((p, pi) => {
    const d = check(p.src, parse(p.src));
    const flat = flatten(construct(d).lib);
    let state = new Map<string, BV>(p.regs.map((x) => [x.key, bv(x.w, x.value)]));
    const cycles: Map<string, bigint>[] = [];
    for (let c = 0; c < CYCLES; c++) {
      // An input the program never uses as a clock (no registers) still needs a value.
      const ins = new Map(inputs[pi]![c]!);
      for (const [k, w] of inputKeys(d)) if (!ins.has(k)) ins.set(k, bv(w, 0n));
      const code = new CodeRun(d, state, ins);
      code.run();
      assert.deepEqual(code.unknown(), [], `${p.top} cycle ${c}`);
      const circ = new CircuitRun(
        flat,
        new Map([...state].map(([k, v]) => [nodeFor(k, "r:"), v])),
        new Map([...ins].map(([k, v]) => [nodeFor(k, "w:"), v])),
      );
      circ.run();
      assert.ok(circ.outcome().complete, `${p.top} cycle ${c}: circuit incomplete`);
      const values = new Map<string, bigint>();
      for (const s of p.signals) {
        const v = code.table.get(s.key);
        assert.ok(v, `${p.top} cycle ${c}: ${s.key} unknown`);
        assert.deepEqual(circ.pins.get(`${nodeFor(s.key, "w:")}.o`), v, `${p.top} cycle ${c}: engines disagree on ${s.key}`);
        values.set(s.key, v.value);
      }
      cycles.push(values);
      state = code.nextState()!;
    }
    return cycles;
  });

  // Verilator, all programs in one testbench.
  const dir = mkdtempSync(join(tmpdir(), "pg-verilator-"));
  try {
    const lines: string[] = ["module tb;", "  logic clk = 1'b0;"];
    programs.forEach((p, pi) => {
      for (const s of p.inputs) lines.push(`  logic [${s.w - 1}:0] p${pi}_${s.name};`);
      const outs = p.signals.filter((s) => s.key === "out");
      lines.push(`  logic [${outs[0]!.w - 1}:0] p${pi}_out;`);
      const conns = [".clk(clk)", ...p.inputs.map((s) => `.${s.name}(p${pi}_${s.name})`), `.out(p${pi}_out)`];
      lines.push(`  ${p.top} P${pi}(${conns.join(", ")});`);
    });
    lines.push("  initial begin");
    for (let c = 0; c < CYCLES; c++) {
      programs.forEach((p, pi) => {
        for (const s of p.inputs) lines.push(`    p${pi}_${s.name} = ${s.w}'d${inputs[pi]![c]!.get(s.name)!.value};`);
      });
      lines.push("    #1;");
      programs.forEach((p, pi) => {
        for (const s of p.signals) {
          const ref = `P${pi}.${s.key.replace("/", ".")}`;
          lines.push(`    $display("${pi} ${c} ${s.key} %0d", ${ref});`);
        }
      });
      lines.push("    clk = 1'b1;", "    #1;", "    clk = 1'b0;");
    }
    lines.push("    $finish;", "  end", "endmodule");
    const files = programs.map((p, i) => {
      const f = join(dir, `p${i}.sv`);
      writeFileSync(f, p.verilatorSrc);
      return f;
    });
    const tb = join(dir, "tb.sv");
    writeFileSync(tb, lines.join("\n") + "\n");
    // Width warnings would mean something was silently widened or cut.
    for (const f of files) {
      const lint = (() => {
        try {
          return execFileSync("verilator", ["--lint-only", "-Wall", "-Wno-DECLFILENAME", "-Wno-UNUSEDSIGNAL", "-Wno-MULTITOP", f], { encoding: "utf8", stdio: "pipe" });
        } catch (e) {
          return String((e as { stderr?: string }).stderr ?? e);
        }
      })();
      assert.doesNotMatch(lint, /WIDTH/, `width warning in ${f}:\n${lint}`);
    }
    execFileSync(
      "verilator",
      ["--binary", "--timing", "-Wno-fatal", "-Wno-lint", "-Wno-style", "--top-module", "tb", "-Mdir", join(dir, "obj"), tb, ...files],
      { stdio: "pipe" },
    );
    const out = execFileSync(join(dir, "obj", "Vtb"), { encoding: "utf8" });
    let compared = 0;
    for (const line of out.split("\n")) {
      const m = /^(\d+) (\d+) (\S+) (\d+)$/.exec(line.trim());
      if (!m) continue;
      const [, pi, c, k, v] = m;
      const mine = ours[Number(pi)]![Number(c)]!.get(k!);
      assert.equal(mine, BigInt(v!), `program p${pi} cycle ${c}: ${k} is ${v} in Verilator, ${mine} here\n${programs[Number(pi)]!.src}`);
      compared++;
    }
    assert.equal(compared, programs.reduce((n, p) => n + p.signals.length * CYCLES, 0));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
