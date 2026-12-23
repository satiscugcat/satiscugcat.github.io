import { test } from "node:test";
import assert from "node:assert/strict";
import { check } from "../src/check.ts";
import { flatten } from "../src/circuit.ts";
import { construct } from "../src/construct.ts";
import { EXERCISES, judge, shapeOf } from "../src/exercises.ts";
import type { Verdict } from "../src/exercises.ts";
import { parse } from "../src/parser.ts";

/** Checks `src` as the answer to a part (the last one, unless told otherwise). */
function answer(id: string, src: string, part = EXERCISES[id]!.parts.length - 1): Verdict {
  const ex = EXERCISES[id]!;
  const { top } = shapeOf(ex, ex.parts[part]!);
  const d = check(src, parse(src), top);
  assert.equal(d.root, top);
  return judge(ex, ex.parts[part]!, flatten(construct(d).lib), d);
}

const DIGIT = `module digit(input logic clk, input logic rst, input logic step, output logic [3:0] count, output logic carry);
  logic [3:0] count_q, count_n;
  assign carry = step && count_q == 4'd9;
  assign count_n = rst || carry ? 4'd0 : step ? count_q + 4'd1 : count_q;
  always_ff @(posedge clk) count_q <= count_n;
  assign count = count_q;
endmodule
`;
const TWO = `module two_digits(input logic clk, input logic rst, output logic [3:0] tens, output logic [3:0] ones);`;
const LIGHT = `module light(input logic clk, input logic rst, output logic [3:0] on);`;
const SWAP = `module swap(input logic clk, output logic [3:0] a, output logic [3:0] b);`;
const RISING = `module rising(input logic clk, input logic in, output logic out);`;
const ADDSUB = `module addsub(input logic [3:0] a, input logic [3:0] b, input logic sub, output logic [3:0] y);`;
const INC = `module increment(input logic clk, output logic [3:0] x);`;

const RIGHT: [string, string][] = [
  ["addsub", `${ADDSUB} logic [3:0] sum, diff; assign y = sub ? diff : sum; assign diff = a - b; assign sum = a + b; endmodule`],
  // Another way to do it is as good.
  ["addsub", `${ADDSUB} assign y = sub ? a + ~b + 4'd1 : a + b; endmodule`],
  ["increment", `${INC} always_ff @(posedge clk) x <= x + 4'd1; endmodule`],
  ["swap", EXERCISES["swap"]!.figure!.code],
  ["swap", `${SWAP} logic [3:0] p, q; assign a = p; assign b = q; always_ff @(posedge clk) begin q <= p; p <= q; end endmodule`],
  ["rising", `${RISING} logic in_q; always_ff @(posedge clk) in_q <= in; assign out = in & ~in_q; endmodule`],
  ["light", `${LIGHT} logic [3:0] q; always_ff @(posedge clk) q <= rst ? 4'b0001 : {q[2:0], q[3]}; assign on = q; endmodule`],
  // Counting which light is on, with the reset also hiding the light right away.
  ["light", `${LIGHT} logic [1:0] n; always_ff @(posedge clk) n <= rst ? 2'd0 : n + 2'd1; assign on = rst ? 4'd0 : 4'd1 << n; endmodule`],
  ["digits", `${DIGIT}${TWO} logic c1, c2; digit D0(.clk(clk), .rst(rst), .step(1'b1), .count(ones), .carry(c1));
     digit D1(.clk(clk), .rst(rst), .step(c1), .count(tens), .carry(c2)); endmodule`],
];

const WRONG: [string, string, RegExp][] = [
  ["addsub", `${ADDSUB} assign y = a + b; endmodule`, /y should be/],
  ["addsub", `${ADDSUB} assign y = sub ? a + b : a - b; endmodule`, /y should be/],
  ["addsub", `${ADDSUB} logic [3:0] sum; assign y = sub ? a - b : sum; endmodule`, /y stays at ⊥: nothing is connected to the input of sum/],
  ["addsub", `module addsub(input logic [3:0] a, input logic [3:0] b, output logic [3:0] y); assign y = a + b; endmodule`, /an input called sub/],
  ["increment", `module increment(output logic [3:0] x); assign x = x + 4'd1; endmodule`, /x stays at ⊥: there is a combinational cycle/],
  ["increment", `${INC} always_ff @(posedge clk) x <= x + 4'd2; endmodule`, /x should be/],
  ["swap", `${SWAP} assign a = 4'd3; assign b = 4'd3; endmodule`, /nothing to swap/],
  ["swap", `${SWAP} assign a = 4'd3; assign b = 4'd4; endmodule`, /should be/],
  ["swap", `${SWAP} always_ff @(posedge clk) begin a <= b; b <= b; end endmodule`, /should be/],
  ["swap", EXERCISES["swap"]!.start!, /a stays at ⊥: nothing is connected to the input of a/],
  ["rising", `${RISING} assign out = in; endmodule`, /out should be/],
  ["rising", `${RISING} logic q; always_ff @(posedge clk) q <= in; assign out = in ^ q; endmodule`, /out should be 0, but it is 1/],
  // Without the reset, the light only works from some states.
  ["light", `${LIGHT} logic [3:0] q; always_ff @(posedge clk) q <= {q[2:0], q[3]}; assign on = q; endmodule`, /on should be 0001.*started with q = /],
  ["light", `${LIGHT} logic [3:0] q; always_ff @(posedge clk) q <= rst ? 4'b0001 : q; assign on = q; endmodule`, /on should be 0010/],
  ["digits", `${DIGIT}${TWO} logic c1, c2; digit D0(.clk(clk), .rst(rst), .step(1'b1), .count(ones), .carry(c1));
     digit D1(.clk(clk), .rst(rst), .step(1'b1), .count(tens), .carry(c2)); endmodule`, /tens should be 0/],
  // Forgetting to wrap after 99 only shows after a hundred cycles.
  ["digits", `${DIGIT}${TWO} logic c1; digit D0(.clk(clk), .rst(rst), .step(1'b1), .count(ones), .carry(c1));
     logic [3:0] t; always_ff @(posedge clk) t <= rst ? 4'd0 : c1 ? t + 4'd1 : t; assign tens = t; endmodule`, /tens should be 0, but it is 10/],
  ["digits", `${TWO} logic [3:0] t, o; always_ff @(posedge clk) begin o <= rst || o == 4'd9 ? 4'd0 : o + 4'd1;
     t <= rst || t == 4'd9 && o == 4'd9 ? 4'd0 : o == 4'd9 ? t + 4'd1 : t; end assign tens = t; assign ones = o; endmodule`, /instantiated twice/],
];

test("the exercises accept right answers, however they are written", () => {
  for (const [id, src] of RIGHT) {
    const v = answer(id, src);
    assert.equal(v.k, "right", `${id}: ${v.text}\n${src}`);
  }
  assert.deepEqual([...new Set(RIGHT.map(([id]) => id))].sort(), Object.keys(EXERCISES).sort());
});

test("the exercises reject wrong answers, and say what is wrong", () => {
  for (const [id, src, why] of WRONG) {
    const v = answer(id, src);
    assert.notEqual(v.k, "right", `${id} accepted\n${src}`);
    assert.match(v.text, why);
  }
});

test("checking is fast enough for a button", () => {
  for (const [id, src] of RIGHT) {
    const t = performance.now();
    answer(id, src);
    assert.ok(performance.now() - t < 1000, id);
  }
});

test("x = x + 1 is first built as it is written, and only then fixed", () => {
  const first = (src: string) => answer("increment", src, 0);
  const NO_CLOCK = `module increment(output logic [3:0] x);`;
  for (const body of ["assign x = x + 4'd1;", "assign x = 4'd1 + x;", "logic [3:0] y; assign y = x + 4'd1; assign x = y;"]) {
    assert.equal(first(`${NO_CLOCK} ${body} endmodule`).k, "right", body);
    assert.equal(answer("increment", `${NO_CLOCK} ${body} endmodule`).k, "wrong", body);
  }
  const wrong: [string, RegExp][] = [
    [`${INC} always_ff @(posedge clk) x <= x + 4'd1; endmodule`, /no register in this code/],
    [`${NO_CLOCK} endmodule`, /nothing is connected to the input of x/],
    [`${NO_CLOCK} assign x = 4'd1; endmodule`, /had the value 1, its input pin should get 2, but it gets 1/],
    [`${NO_CLOCK} assign x = x + 4'd2; endmodule`, /should get 1, but it gets 2/],
    [`${NO_CLOCK} logic [3:0] y; assign y = y; assign x = y + 4'd1; endmodule`, /combinational cycle/],
  ];
  for (const [src, why] of wrong) {
    const v = first(src);
    assert.equal(v.k, "wrong", src);
    assert.match(v.text, why);
  }
});

test("every part accepts its right answers, and not the usual wrong ones", () => {
  const DIGIT0 = `module digit(input logic clk, input logic rst, output logic [3:0] count);`;
  const right: [string, number, string][] = [
    ["rising", 0, `${RISING} always_ff @(posedge clk) out <= in; endmodule`],
    ["light", 0, `${LIGHT} always_ff @(posedge clk) on <= on == 4'b1000 ? 4'b0001 : on << 4'd1; endmodule`],
    ["light", 0, `${LIGHT} always_ff @(posedge clk) on <= {on[2:0], on[3]}; endmodule`],
    ["light", 0, `${LIGHT} logic [1:0] n; always_ff @(posedge clk) n <= n + 2'd1; assign on = 4'd1 << n; endmodule`],
    // The answer to the next part is one to this part too.
    ["light", 0, `${LIGHT} always_ff @(posedge clk) on <= rst || on == 4'b1000 ? 4'b0001 : on << 4'd1; endmodule`],
    ["light", 1, `${LIGHT} always_ff @(posedge clk) on <= rst || on == 4'b1000 ? 4'b0001 : on << 4'd1; endmodule`],
    ["digits", 0, `${DIGIT0} always_ff @(posedge clk) count <= rst || count == 4'd9 ? 4'd0 : count + 4'd1; endmodule`],
    ["digits", 1, DIGIT],
  ];
  for (const [id, part, src] of right) {
    const v = answer(id, src, part);
    assert.equal(v.k, "right", `${id} ${part}: ${v.text}\n${src}`);
  }
  const wrong: [string, number, string, RegExp][] = [
    ["rising", 0, `${RISING} assign out = in; endmodule`, /out should be/],
    ["rising", 0, `${RISING} logic q; always_ff @(posedge clk) begin q <= in; out <= q; end endmodule`, /out should be/],
    ["light", 0, `${LIGHT} always_ff @(posedge clk) on <= on << 4'd1; endmodule`, /on should be 0001, but it is 0000/],
    ["light", 0, `${LIGHT} assign on = 4'b1111; endmodule`, /never exactly one light on/],
    ["light", 1, `${LIGHT} always_ff @(posedge clk) on <= on == 4'b1000 ? 4'b0001 : on << 4'd1; endmodule`, /on should be 0001/],
    ["digits", 0, `${DIGIT0} always_ff @(posedge clk) count <= count == 4'd9 ? 4'd0 : count + 4'd1; endmodule`, /count should be 0/],
    ["digits", 0, `${DIGIT0} always_ff @(posedge clk) count <= rst ? 4'd0 : count + 4'd1; endmodule`, /count should be 0, but it is 10/],
    ["digits", 1, `${DIGIT0} always_ff @(posedge clk) count <= rst || count == 4'd9 ? 4'd0 : count + 4'd1; endmodule`, /an input called step/],
    ["digits", 1, DIGIT.replace("step && ", ""), /should be/],
  ];
  for (const [id, part, src, why] of wrong) {
    const v = answer(id, src, part);
    assert.notEqual(v.k, "right", `${id} ${part} accepted\n${src}`);
    assert.match(v.text, why);
  }
});
