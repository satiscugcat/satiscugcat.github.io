// Layout must cope with any program the checker accepts: no exceptions, no
// NaN coordinates, a route for every connection, every pin placed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser.ts";
import { check } from "../src/check.ts";
import { construct } from "../src/construct.ts";
import { flatten } from "../src/circuit.ts";
import { FAN, layout } from "../src/layout.ts";
import { randomProgram } from "./random.ts";
import { COUNTER, FEEDBACK, COMB_CYCLE, TOGGLE } from "./examples.ts";

function checkLayout(src: string) {
  const c = construct(check(src, parse(src)));
  for (const open of [true, false]) {
    const d = layout(c.lib, { open });
    assert.ok(Number.isFinite(d.width) && Number.isFinite(d.height));
    for (const n of d.nodes) assert.ok([n.x, n.y, n.w, n.h].every(Number.isFinite), `node ${n.node.id}`);
    for (const r of d.routes) {
      assert.ok(r.points.length >= 2, `route ${r.id}`);
      for (const p of r.points) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `route ${r.id}`);
      // Routes are made of horizontal and vertical pieces, but may fan out from their pin.
      for (let i = 0; i + 1 < r.points.length; i++) {
        const a = r.points[i]!;
        const b = r.points[i + 1]!;
        assert.ok(a.x === b.x || a.y === b.y || (i === 0 && Math.abs(b.x - a.x - FAN) < 1e-6), `route ${r.id} has a slanted piece`);
      }
    }
    if (open) {
      const flat = flatten(c.lib);
      assert.equal(d.routes.length, flat.edges.length);
      assert.equal(d.nodes.length, flat.nodes.length);
      for (const e of flat.edges) {
        assert.ok(d.pins.has(`${e.from.node}.${e.from.pin}`), `pin ${e.from.node}.${e.from.pin}`);
        assert.ok(d.pins.has(`${e.to.node}.${e.to.pin}`), `pin ${e.to.node}.${e.to.pin}`);
      }
    }
  }
}

test("layout of the examples", () => {
  for (const src of [COUNTER, FEEDBACK, COMB_CYCLE, TOGGLE]) checkLayout(src);
});

test("layout of 200 random programs", () => {
  for (let i = 0; i < 200; i++) checkLayout(randomProgram(5000 + i * 104729, `q${i}`).src);
});

const DIGIT = `module digit(input logic clk, input logic rst, input logic step, output logic [3:0] count, output logic carry);
  logic [3:0] count_q, count_n;
  assign carry = step && count_q == 4'd9;
  assign count_n = rst || carry ? 4'd0 : step ? count_q + 4'd1 : count_q;
  always_ff @(posedge clk) count_q <= count_n;
  assign count = count_q;
endmodule
`;
const SWAP = `module swap(input logic clk, output logic [3:0] a, output logic [3:0] b);
  always_ff @(posedge clk) begin a <= b; b <= a; end
endmodule
`;

test("drawings have no big gaps, and no two wires on top of each other", () => {
  for (const src of [COUNTER, FEEDBACK, COMB_CYCLE, TOGGLE, DIGIT, SWAP]) {
    const d = layout(construct(check(src, parse(src))).lib, { open: true });
    let bottom = Infinity;
    for (const n of [...d.nodes].sort((a, b) => a.y - b.y)) {
      assert.ok(n.y - bottom <= 80, `a gap of ${n.y - bottom} above ${n.node.id}`);
      bottom = Math.max(bottom === Infinity ? 0 : bottom, n.y + n.h);
    }
    const flat = d.routes.flatMap((r) => r.points.slice(1).map((q, i) => ({ from: r.from, p: r.points[i]!, q }))).filter((s) => s.p.y === s.q.y);
    for (const s of flat) {
      for (const t of flat) {
        if (s.from === t.from || Math.abs(s.p.y - t.p.y) > 1) continue;
        const shared = Math.min(Math.max(s.p.x, s.q.x), Math.max(t.p.x, t.q.x)) - Math.max(Math.min(s.p.x, s.q.x), Math.min(t.p.x, t.q.x));
        assert.ok(shared <= 2, `${s.from} and ${t.from} share ${shared} at y = ${s.p.y}`);
      }
    }
  }
});

test("an output is to the right of the register that drives it", () => {
  const d = layout(construct(check(SWAP, parse(SWAP))).lib, { open: true });
  const x = (id: string) => d.nodes.find((n) => n.node.id === id)!.x;
  for (const name of ["a", "b"]) assert.ok(x(`w:${name}`) > x(`r:${name}`));
});
