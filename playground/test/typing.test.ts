import { test } from "node:test";
import assert from "node:assert/strict";
import { eraseBracket, indent, newLine, typeBracket, typeEnd } from "../src/typing.ts";
import { classify } from "../src/ui/code.ts";

test("Tab indents by three spaces, and Shift+Tab takes them back", () => {
  // The selection is between the bars; one bar is just the cursor.
  const go = (marked: string, back = false): string => {
    const start = marked.indexOf("|");
    const src = marked.split("|").join("");
    const end = Math.max(start, marked.lastIndexOf("|") - 1);
    const e = indent(src, start, marked.lastIndexOf("|") === start ? start : end, back);
    if (!e) return marked;
    const out = src.slice(0, e.from) + e.text + src.slice(e.to);
    return e.start === e.end ? `${out.slice(0, e.start)}|${out.slice(e.start)}` : `${out.slice(0, e.start)}|${out.slice(e.start, e.end)}|${out.slice(e.end)}`;
  };
  assert.equal(go("a\n|b"), "a\n   |b");
  assert.equal(go("a\n |b"), "a\n   |b");
  assert.equal(go("logic|"), "logic |");
  assert.equal(go("a |bc| d"), "a  | d");
  assert.equal(go("|a\n\nb|\nc"), "   |a\n\n   b|\nc");
  assert.equal(go("|a\n|b"), "   |a\n|b");
  assert.equal(go("a\n   b|", true), "a\nb|");
  assert.equal(go("a\n | b", true), "a\n|b");
  assert.equal(go("   |a\n    b|", true), "|a\n b|");
  assert.equal(go("a|b", true), "a|b");
});

test("brackets come in pairs", () => {
  // The bar is the cursor; two are a selection.
  const go = (marked: string, key: string): string => {
    const [a = "", b = "", c] = marked.split("|");
    const [src, start, end] = c === undefined ? [a + b, a.length, a.length] : [a + b + c, a.length, a.length + b.length];
    const e = key === "back" ? eraseBracket(src, start) : typeBracket(src, start, end, key);
    if (!e) return "as usual";
    const out = src.slice(0, e.from) + e.text + src.slice(e.to);
    return e.start === e.end ? `${out.slice(0, e.start)}|${out.slice(e.start)}` : `${out.slice(0, e.start)}|${out.slice(e.start, e.end)}|${out.slice(e.end)}`;
  };
  assert.equal(go("a|", "("), "a(|)");
  assert.equal(go("logic |;", "["), "logic [|];");
  assert.equal(go("(|)", "{"), "({|})");
  assert.equal(go("a|\nb", "("), "a(|)\nb");
  assert.equal(go("x = |a + b|;", "("), "x = (|a + b|);");
  assert.equal(go("|a + b", "("), "as usual");
  assert.equal(go("(a|)", ")"), "(a)|");
  assert.equal(go("(a|]", ")"), "as usual");
  assert.equal(go("a|", ")"), "as usual");
  assert.equal(go("a|", "b"), "as usual");
  assert.equal(go("a(|)b", "back"), "a|b");
  assert.equal(go("(a|)", "back"), "as usual");
  assert.equal(go("(|]", "back"), "as usual");
  assert.equal(go("|)", "back"), "as usual");
});

test("Enter keeps the code lined up, and gives a begin its end", () => {
  const go = (marked: string): string => {
    const [a = "", b = ""] = marked.split("|");
    const e = newLine(a + b, a.length, a.length);
    const out = (a + b).slice(0, e.from) + e.text + (a + b).slice(e.to);
    return `${out.slice(0, e.start)}|${out.slice(e.start)}`;
  };
  assert.equal(go("a|"), "a\n|");
  assert.equal(go("   a;| b;"), "   a;\n   |b;");
  assert.equal(go("|   a;"), "\n   |a;");
  // A module's ports are lined up with the first one, and its body is indented.
  assert.equal(go("module m(input  logic clk,|)"), "module m(input  logic clk,\n         |)");
  assert.equal(go("module m(input  logic clk,\n         output logic y);|"), "module m(input  logic clk,\n         output logic y);\n   |");
  assert.equal(go("module m(|"), "module m(\n   |");
  assert.equal(go("module m;|\nendmodule"), "module m;\n   |\nendmodule");
  assert.equal(go("   counter C1(.clk(clk),\n              .count(x));|"), "   counter C1(.clk(clk),\n              .count(x));\n   |");
  assert.equal(go("   always_ff @(posedge clk) begin|"), "   always_ff @(posedge clk) begin\n      |\n   end");
  assert.equal(go("   always_ff @(posedge clk) begin|\n   end"), "   always_ff @(posedge clk) begin\n      |\n   end");
  assert.equal(go("begin|\nend // begin"), "begin\n   |\nend // begin");
  assert.equal(go("   a; // (begin|"), "   a; // (begin\n   |");
  assert.equal(go("   x = (a;\n   y;|"), "   x = (a;\n   y;\n   |");
});

test("a typed end goes back to its begin, and an endmodule to its module", () => {
  const go = (src: string, key: string): string => {
    const e = typeEnd(src, src.length, key);
    return e ? src.slice(0, e.from) + e.text : "as usual";
  };
  assert.equal(go("   f begin\n      a;\n      en", "d"), "   f begin\n      a;\n   end");
  assert.equal(go("module m;\n   a;\n   endmodul", "e"), "module m;\n   a;\nendmodule");
  assert.equal(go("module m;\n   a;\n   en", "d"), "as usual");
  assert.equal(go("   f begin\n   en", "d"), "as usual");
  assert.equal(go("   f begin\n      x_en", "d"), "as usual");
});

test("code has the colours it has on the page", () => {
  const colours = (src: string) => classify(src).map((t) => `${src.slice(t.start, t.end)}:${t.cls.replace("org-", "")}`).join(" ");
  assert.equal(colours("counter C1(.clk(clock), .n(4'd9));"), "counter:type C1:function-name clk:function-name n:function-name");
  assert.equal(colours("module counter (input logic clk);"), "module:keyword counter:function-name input:type logic:type clk:variable-name");
  assert.equal(colours("logic [n-1:0] a, b; assign a = b;"), "logic:type a:variable-name b:variable-name assign:keyword");
  assert.equal(colours("assign y = a & (b);"), "assign:keyword");
  assert.equal(colours("always_ff @(posedge clk) x <= y; // counter C1("), "always_ff:keyword @:type posedge:keyword // counter C1(:comment");
});
