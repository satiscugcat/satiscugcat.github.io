// The code runner: "Execution of SystemVerilog", made visible. An arrow walks
// through the statements; a table holds what is known, by instance; the
// arrow jumps into a submodule's body at an instance, and back out. Beside
// it, the circuit shows the same knowledge.

import type { Design, TModule } from "../check.ts";
import type { Flat } from "../circuit.ts";
import { CircuitView } from "../draw.ts";
import { layout } from "../layout.ts";
import { compute } from "../simCircuit.ts";
import { inputPins, pinKey } from "../circuit.ts";
import type { Event } from "../simSV.ts";
import { CodeRun, displayKey, inputKeys, key, registerKeys } from "../simSV.ts";
import type { BV } from "../values.ts";
import { bv, literal, parseValue, randomBV, show } from "../values.ts";
import { Canvas } from "./canvas.ts";
import { CodePanel } from "./code.ts";
import { compile, errorView } from "./compile.ts";
import { button, h, popover } from "./dom.ts";
import { frame, group, topMenu } from "./frame.ts";
import { stepsWith } from "./keys.ts";
import type { Frame, WindowOptions } from "./frame.ts";

/** The ports of an instance that have no value yet, as a sentence (or nothing). */
function still(missing: readonly string[]): string {
  return missing.length ? ` Still ⊥: ${missing.join(", ")}.` : "";
}

function describe(e: Event): string {
  const where = e.path ? ` (in ${displayKey(e.path).slice(0, -1)})` : "";
  switch (e.k) {
    case "assign":
    case "nb": {
      const what = e.k === "assign" ? `assign ${e.name}` : `${e.name} <= ...`;
      if (e.result === "known") return `${what}${where}: already done.`;
      if (e.result === "unknown") {
        return `${what}${where}: ${e.missing.join(", ")} ${e.missing.length === 1 ? "is" : "are"} still ⊥, so we can't evaluate the right-hand side yet. Move on.`;
      }
      return e.k === "assign"
        ? `${what}${where}: the right-hand side is ${literal(e.value!)}; write it in the table.`
        : `${what}${where}: the right-hand side is ${literal(e.value!)}; note it as ${e.name}'s next value.`;
    }
    case "enter":
      return `${e.instance}: enter the submodule${where}` + (e.wrote.length ? `, writing down ${e.wrote.join(", ")}.` : ".") + still(e.missing);
    case "leave":
      return `Back out of ${e.instance}` + (e.wrote.length ? `: copy ${e.wrote.join(", ")} from its outputs.` : ".") + still(e.missing);
    case "iteration":
      return e.learned
        ? `End of iteration ${e.iteration}: we learned something, so go through the body again.`
        : `End of iteration ${e.iteration}: nothing new. This is the fixed point.`;
  }
}

/** What the circuit shows of the table's knowledge. */
interface Shown {
  readonly pins: ReadonlyMap<string, BV>;
  /** The nodes and connections that carry those values. */
  readonly done: ReadonlySet<string>;
}

/**
 * The part of the circuit the code has evaluated so far. A named wire has its
 * value from the table. The boxes of a right-hand side get theirs when its
 * statement is evaluated, all at once: until then the table knows nothing of
 * them, even if their inputs are known.
 */
function circuitSoFar(flat: Flat, run: CodeRun): Shown {
  const pins = new Map<string, BV>();
  const done = new Set<string>();
  const byId = new Map(flat.nodes.map((n) => [n.id, n]));
  const driver = new Map(flat.edges.map((e) => [pinKey(e.to), e]));
  const local = (id: string): [string, string] => {
    const i = id.lastIndexOf("/") + 1;
    return [id.slice(0, i), id.slice(i)];
  };
  for (const n of flat.nodes) {
    const [path, id] = local(n.id);
    if (n.kind === "const") pins.set(`${n.id}.o`, n.v);
    const v = n.kind === "wire" ? run.table.get(key(path, n.name)) : n.kind === "reg" ? run.state.get(key(path, id.slice(id.indexOf(":") + 1))) : undefined;
    if (!v) continue;
    pins.set(`${n.id}.${n.kind === "reg" ? "q" : "o"}`, v);
    if (n.kind === "wire") pins.set(`${n.id}.i`, v);
    done.add(n.id);
  }
  // The boxes an evaluated right-hand side went through, from its end back to the wires it reads.
  const evaluated = (pin: string): void => {
    const e = driver.get(pin);
    if (!e) return;
    const from = byId.get(e.from.node)!;
    const out = pinKey(e.from);
    if (from.kind === "op" && !pins.has(out)) {
      for (const p of inputPins(from)) evaluated(`${from.id}.${p.pin}`);
      if (inputPins(from).every((p) => pins.has(`${from.id}.${p.pin}`))) {
        pins.set(out, compute(from, pins));
        done.add(from.id);
      }
    }
    const v = pins.get(out);
    if (!v || byId.get(e.to.node)!.kind === "wire") return;
    pins.set(pin, v);
    done.add(e.id);
  };
  for (const n of flat.nodes) {
    const [path, id] = local(n.id);
    if (n.kind === "wire" && done.has(n.id)) evaluated(`${n.id}.i`);
    if (n.kind === "reg" && run.pending.has(key(path, id.slice(id.indexOf(":") + 1)))) evaluated(`${n.id}.d`);
  }
  return { pins, done };
}

/** Where a run was before the clock ticked or a value was changed, to undo back to. */
interface Past {
  readonly state: Map<string, BV>;
  readonly inputs: Map<string, BV>;
  readonly cycle: number;
  readonly steps: number;
}

interface Row {
  key: string;
  name: string;
  w: number;
  reg: boolean;
  input: boolean;
}

/** The table's rows, one group for each instance. */
function rows(d: Design): Row[][] {
  const out: Row[][] = [];
  const regs = registerKeys(d);
  const ins = inputKeys(d);
  const visit = (m: TModule, path: string) => {
    const rs: Row[] = [];
    for (const s of m.signals.values()) {
      if (s.clock) continue;
      const k = key(path, s.name);
      rs.push({ key: k, name: s.name, w: s.w, reg: regs.has(k), input: path === "" && ins.has(s.name) });
    }
    out.push(rs);
    for (const s of m.stmts) if (s.k === "inst") visit(d.modules.get(s.module)!, `${path}${s.name.name}/`);
  };
  visit(d.modules.get(d.root)!, "");
  return out;
}

export function codeWindow(src: string, opts: WindowOptions = {}): Frame {
  const f = frame("SystemVerilog execution", opts);
  const c = compile(src, opts.top);
  if ("message" in c) {
    f.body.append(errorView(src, c));
    f.setStatus("The code has an error, so it can't run.", "error");
    return f;
  }
  const { design, flat } = c;
  const stmtSpans = [...design.modules.values()].flatMap((m) => m.stmts.map((s) => s.span));
  const { end } = design.modules.get(design.root)!.span;
  const rootEnd = { start: end - "endmodule".length, end };
  const code = new CodePanel(src, [...stmtSpans, rootEnd]);
  const regs = registerKeys(design);
  const ins = inputKeys(design);
  let state = new Map<string, BV>([...regs].map(([k, w]) => [k, bv(w, 0n)]));
  let inputs = new Map<string, BV>([...ins].map(([k, w]) => [k, bv(w, 0n)]));
  let run = new CodeRun(design, state, inputs);
  let cycle = 0;
  const past: Past[] = [];
  /** Call before changing the state, the inputs or the cycle. */
  const remember = () => past.push({ state, inputs, cycle, steps: run.events.length });

  const tableEl = h("div", { class: "pg-table-wrap" });
  const view = new CircuitView(layout(c.construction.lib, { open: true }), { values: true });
  const canvas = new Canvas();
  canvas.show(view.svg);
  const envEl = h("div", { class: "pg-where" });
  const cycleLabel = h("span", { class: "pg-counter" });
  f.body.append(h("div", { class: "pg-split" }, code.el, h("div", { class: "pg-side" }, envEl, tableEl)), canvas.el);

  const groups = rows(design);
  let shown: Shown = { pins: new Map(), done: new Set() };
  /** Shows where the run is; what the circuit has that `before` didn't is marked as new. */
  const refresh = (fresh: ReadonlySet<string> = new Set(), before: Shown | null = null) => {
    // The table.
    const table = h("table", { class: "pg-table" });
    table.append(h("thead", {}, h("tr", {}, h("th", {}, "name"), h("th", {}, "value"), h("th", {}, "next"))));
    for (const g of groups) {
      const body = h("tbody", {});
      for (const r of g) {
        const v = run.table.get(r.key);
        const val = h("td", { class: v ? "pg-known" : "pg-unknown" }, show(v));
        if (fresh.has(r.key)) val.classList.add("pg-fresh");
        const next = h("td", { class: "pg-next" }, r.reg ? show(run.pending.get(r.key)) : "");
        if (r.reg && fresh.has(`next:${r.key}`)) next.classList.add("pg-fresh");
        const nameCell = h("td", { class: "pg-key" }, displayKey(r.key));
        if (r.reg || r.input) nameCell.append(" ", h("span", { class: "pg-kind" }, r.reg ? "reg" : "input"));
        const tr = h("tr", {}, nameCell, val, next);
        if (r.reg || r.input) {
          tr.classList.add("pg-editable");
          tr.title = "Click to change its value";
          tr.addEventListener("click", (ev) => {
            const cur = (r.reg ? state : inputs).get(r.reg ? r.key : r.name);
            popover(f.root, { x: ev.clientX, y: ev.clientY }, [{ label: `${displayKey(r.key)} (${r.w} bit${r.w === 1 ? "" : "s"})`, value: cur ? cur.value.toString() : "0" }], ([t]) => {
              const nv = parseValue(t ?? "", r.w);
              if (typeof nv === "string") return nv;
              remember();
              if (r.reg) state = new Map(state).set(r.key, nv);
              else inputs = new Map(inputs).set(r.name, nv);
              restart();
              return null;
            });
          });
        }
        body.append(tr);
      }
      table.append(body);
    }
    tableEl.replaceChildren(table);
    // The step just taken, which the status line describes, and the environment.
    const fr = run.frame;
    const last = run.events[run.events.length - 1];
    const at = last && (last.k === "iteration" ? rootEnd : last.span);
    code.mark("pg-mark-current", at ? [at] : []);
    code.arrow(at ? at.start : null);
    // A line each, so that the table doesn't move as the environment changes.
    envEl.replaceChildren(h("div", {}, `Iteration ${run.iteration}`), h("div", {}, `Environment: ${fr.path ? displayKey(fr.path).slice(0, -1) : "(empty)"}`));
    cycleLabel.textContent = `cycle ${cycle}`;
    shown = circuitSoFar(flat, run);
    const since = before ?? shown;
    view.setValues(shown.pins, new Set([...shown.pins.keys()].filter((k) => !since.pins.has(k))));
    view.progress(shown.done, new Set([...shown.done].filter((id) => !since.done.has(id))));
  };
  const restart = () => {
    run = new CodeRun(design, state, inputs);
    refresh();
    f.setStatus(`A new cycle: the table starts with ${ins.size ? "the inputs and " : ""}the registers. Step through the statements.`);
  };
  const after = (e: Event | null, before: Shown | null = shown) => {
    if (!e) {
      f.setStatus("This cycle is done: the fixed point was reached.", "ok");
      return refresh();
    }
    const fresh = new Set<string>();
    if ((e.k === "assign") && e.result === "wrote") fresh.add(key(e.path, e.name));
    if (e.k === "nb" && e.result === "wrote") fresh.add(`next:${key(e.path, e.name)}`);
    if (e.k === "enter") for (const p of e.wrote) fresh.add(key(`${e.path}${e.instance}/`, p));
    if (e.k === "leave") for (const p of e.wrote) fresh.add(key(e.path, p));
    refresh(fresh, before);
    if (e.k === "iteration" && !e.learned) {
      const unknown = run.unknown();
      f.setStatus(
        describe(e) + (unknown.length ? ` Still ⊥: ${unknown.map(displayKey).join(", ")}. As in the circuit, that means an undriven signal or a combinational cycle.` : " Everything is known."),
        unknown.length ? "warn" : "ok",
      );
    } else f.setStatus(describe(e));
  };
  const back = () => {
    let n = run.events.length - 1;
    if (n < 0) {
      const p = past.pop();
      if (!p) return;
      ({ state, inputs, cycle } = p);
      n = p.steps;
    }
    run = new CodeRun(design, state, inputs);
    for (let i = 0; i < n - 1; i++) run.step();
    const before = circuitSoFar(flat, run);
    if (n > 0) run.step();
    const last = run.events[run.events.length - 1];
    if (last) after(last, before);
    else restart();
  };
  const nextCycle = () => {
    run.run();
    const next = run.nextState();
    if (!next) {
      refresh();
      f.setStatus("Some register's next value is still unknown, so the clock can't tick yet.", "warn");
      return;
    }
    remember();
    state = next;
    cycle++;
    restart();
    f.setStatus(`The clock ticked: every register took its noted next value. This is cycle ${cycle}.`);
  };
  f.toolbar.append(
    group(
      stepsWith(button("step", "Execute one statement", () => after(run.step()), "pg-primary"), "ArrowRight"),
      button("iteration", "Run to the end of this iteration", () => {
        run.finishIteration();
        after(run.events[run.events.length - 1] ?? null);
      }),
      button("to the end", "Iterate until nothing new is learned", () => {
        run.run();
        after(run.events[run.events.length - 1] ?? null, null);
      }),
      stepsWith(button("undo step", "Take back the last step, clock tick or change of a value", back), "ArrowLeft"),
    ),
    group(
      button("next cycle", "Run to the fixed point, then clock the registers", nextCycle),
      button("random state", "Give every register a random value", () => {
        remember();
        state = new Map([...regs].map(([k, w]) => [k, randomBV(w)]));
        cycle = 0;
        restart();
      }),
      cycleLabel,
    ),
    ...topMenu(design, opts),
  );
  restart();
  return f;
}
