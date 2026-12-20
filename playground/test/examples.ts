// Example programs shared by the tests.

/** The tutorial's running example (org-content/edu/verilog.org, Abstraction). */
export const COUNTER = `module counter(input  logic       clk,
               input  logic [3:0] limit,
               output logic [3:0] counter);
   logic wrap;
   logic [3:0] last, counter_q, counter_n;
   assign last = limit;
   assign wrap = counter_q == last;
   assign counter_n = wrap ? 4'd0 : counter_q + 4'd1;
   always_ff @(posedge clk) begin
      counter_q <= counter_n;
   end
   assign counter = counter_q;
endmodule

module top(input logic clock); // the top level module can have any name
   logic [3:0] digit;
   counter C1(.clk(clock), .limit(4'd9), .counter(digit)); // C1 is the name of the specific instantiation
endmodule
`;

/** A parent that feeds a submodule's output back into its input (no combinational cycle). */
export const FEEDBACK = COUNTER.replace(
  "counter C1(.clk(clock), .limit(4'd9), .counter(digit));",
  "counter C1(.clk(clock), .limit(digit == 4'd0 ? 4'd9 : 4'd5), .counter(digit));",
);

export const COMB_CYCLE = `module top(input logic [3:0] a, output logic [3:0] y);
   logic [3:0] p, q;
   assign p = q + a;
   assign q = p;
   assign y = q;
endmodule
`;

export const TOGGLE = `module toggle(input logic clk, input logic rst, output logic out);
   logic q, q_n;
   assign q_n = rst ? 1'b0 : ~q;
   always_ff @(posedge clk) q <= q_n;
   assign out = q;
endmodule
`;
