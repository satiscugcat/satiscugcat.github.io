// The circuit runner: one clock cycle at a time, filling in pins as
// "Execution of Circuits" describes. The reader picks the registers' values
// (any state: the circuit doesn't choose where it starts) and the inputs,
// then steps the rules one at a time, a wave at a time, or to the end.

import { CircuitView } from "../draw.ts";
import { layout } from "../layout.ts";
import type { Rule } from "../simCircuit.ts";
import { CircuitRun, describeRule, ruleTarget, splitPin } from "../simCircuit.ts";
import type { BV } from "../values.ts";
import { bv, parseValue, randomBV, show } from "../values.ts";
import type { Flat } from "../circuit.ts";
import { displayName } from "../circuit.ts";
import { Canvas } from "./canvas.ts";
import { compile, errorView } from "./compile.ts";
import { button, h, popover } from "./dom.ts";
import { frame, group, topMenu } from "./frame.ts";
import { stepsWith } from "./keys.ts";
import type { Frame, WindowOptions } from "./frame.ts";

/** The nodes and connections these rules used. */
function used(rules: readonly Rule[]): Set<string> {
  return new Set(rules.map((r) => (r.k === "edge" ? r.edge.id : r.node.id)));
}

/** Where a run was before the clock ticked or a value was changed, to undo back to. */
interface Past {
  readonly state: Map<string, BV>;
  readonly inputs: Map<string, BV>;
  readonly cycle: number;
  readonly steps: number;
}

export interface RunnerParts {
  readonly flat: Flat;
  readonly view: CircuitView;
}

/** A circuit runner over an already-compiled flat circuit (also used by the editor). */
export function circuitRunner(f: Frame, flat: Flat, view: CircuitView, canvas: Canvas): void {
  const regs = CircuitRun.registers(flat);
  const ins = CircuitRun.inputWires(flat);
  let state = new Map<string, BV>(regs.map((r) => [r.id, bv(r.w, 0n)]));
  let inputs = new Map<string, BV>(ins.map((w) => [w.id, bv(w.w, 0n)]));
  let run = new CircuitRun(flat, state, inputs);
  let cycle = 0;
  const past: Past[] = [];
  /** Call before changing the state, the inputs or the cycle. */
  const remember = () => past.push({ state, inputs, cycle, steps: run.applied.length });
  const cycleLabel = h("span", { class: "pg-counter" });
  const name = (id: string) => displayName(flat, id);

  const legend = h("div", { class: "pg-where" });
  const refresh = (last: Rule[] = []) => {
    const fresh = new Set(last.map(ruleTarget));
    view.setValues(run.pins, fresh);
    // Everything a value has passed through this cycle; the registers and inputs have theirs from the start.
    view.progress(new Set([...regs, ...ins].map((n) => n.id).concat([...used(run.applied)])), used(last));
    cycleLabel.textContent = `cycle ${cycle}`;
    const st = regs.map((r) => `${name(r.id).replace("'s register", "")} = ${show(state.get(r.id))}`);
    const inp = ins.map((w) => `${name(w.id)} = ${show(inputs.get(w.id))}`);
    legend.textContent =
      (st.length ? `State (click a register to change it): ${st.join(", ")}` : "This circuit has no registers.") +
      (inp.length ? ` · Inputs (click to change): ${inp.join(", ")}` : "");
  };
  const restart = () => {
    run = new CircuitRun(flat, state, inputs);
    refresh();
    f.setStatus(
      `A new cycle: only the registers' outputs${ins.length ? ", the inputs," : ""} and the constants` +
        " are known; every other pin is ⊥. Step through the rules, or run to the end.",
    );
  };
  const finish = (last: Rule[]) => {
    refresh(last);
    if (!run.finished()) return;
    const out = run.outcome();
    if (out.complete) {
      f.setStatus(
        regs.length
          ? "Every pin is filled in. The registers' input pins hold the next state: press “next cycle” to clock it in."
          : "Every pin is filled in.",
        "ok",
      );
    } else {
      const parts: string[] = [];
      if (out.undriven.length) parts.push(`nothing drives ${[...new Set(out.undriven.map((k) => name(splitPin(k)[0])))].join(", ")}`);
      if (out.cycle) parts.push("there is a combinational cycle, so some pins wait for each other forever");
      f.setStatus(`No rule applies, but not every pin is filled: ${parts.join("; ")}.`, "warn");
    }
  };
  const stepOne = () => {
    const r = run.step();
    if (!r) return finish([]);
    f.setStatus(describeRule(r, run.pins, name) + ".");
    finish([r]);
  };
  const wave = () => {
    const rs = run.pass();
    if (rs.length) f.setStatus(`Applied ${rs.length} rule${rs.length === 1 ? "" : "s"} that applied at once.`);
    finish(rs);
  };
  const toEnd = () => {
    run.run();
    finish([]);
  };
  const back = () => {
    let n = run.applied.length - 1;
    if (n < 0) {
      const p = past.pop();
      if (!p) return;
      ({ state, inputs, cycle } = p);
      n = p.steps;
    }
    run = new CircuitRun(flat, state, inputs);
    for (let i = 0; i < n; i++) run.step();
    const last = run.applied[run.applied.length - 1];
    f.setStatus(last ? describeRule(last, run.pins, name) + "." : "Back at the start of the cycle.");
    finish(last ? [last] : []);
  };
  const nextCycle = () => {
    run.run();
    const next = run.nextState();
    if (!next) {
      finish([]);
      f.setStatus("Some register's input pin is still ⊥, so its next value isn't known: the clock can't tick yet.", "warn");
      return;
    }
    remember();
    state = next;
    cycle++;
    restart();
    f.setStatus(`The clock ticked: each register took the value on its input pin. This is cycle ${cycle}.`);
  };
  const randomState = () => {
    remember();
    state = new Map(regs.map((r) => [r.id, randomBV(r.w)]));
    cycle = 0;
    restart();
    f.setStatus("The registers now hold random values, as after power-up. Does your circuit still do the right thing?");
  };

  f.toolbar.append(
    group(
      stepsWith(button("step", "Apply one rule", stepOne, "pg-primary"), "ArrowRight"),
      button("wave", "Apply every rule that applies now", wave),
      button("to the end", "Apply rules until none applies", toEnd),
      stepsWith(button("undo step", "Take back the last rule, clock tick or change of a value", back), "ArrowLeft"),
    ),
    group(
      button("next cycle", "Run to the end of this cycle, then clock the registers", nextCycle),
      button("random state", "Give every register a random value", randomState),
      cycleLabel,
    ),
  );
  f.body.append(legend);

  // Click a register or an input wire to set its value.
  canvas.area.addEventListener("click", (ev) => {
    const id = CircuitView.idAt(ev.target);
    if (!id) return;
    const reg = regs.find((r) => r.id === id);
    const inp = ins.find((w) => w.id === id);
    const target = reg ?? inp;
    if (!target) return;
    const cur = (reg ? state : inputs).get(target.id);
    popover(f.root, { x: ev.clientX, y: ev.clientY }, [{ label: `${name(target.id)} (${target.w} bit${target.w === 1 ? "" : "s"})`, value: cur ? cur.value.toString() : "0" }], ([text]) => {
      const v = parseValue(text ?? "", target.w);
      if (typeof v === "string") return v;
      remember();
      if (reg) state = new Map(state).set(target.id, v);
      else inputs = new Map(inputs).set(target.id, v);
      restart();
      return null;
    });
  });
  canvas.area.classList.add("pg-clickable");
  restart();
}

export function circuitWindow(src: string, opts: WindowOptions = {}): Frame {
  const f = frame("Circuit execution", opts);
  const c = compile(src, opts.top);
  if ("message" in c) {
    f.body.append(errorView(src, c));
    f.setStatus("The code has an error, so there is no circuit to run.", "error");
    return f;
  }
  const view = new CircuitView(layout(c.construction.lib, { open: true }), { values: true });
  const canvas = new Canvas();
  f.body.append(canvas.el);
  canvas.show(view.svg);
  circuitRunner(f, c.flat, view, canvas);
  f.toolbar.append(...topMenu(c.design, opts));
  return f;
}
