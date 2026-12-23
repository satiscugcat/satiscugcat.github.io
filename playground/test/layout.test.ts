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
