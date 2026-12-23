# Playground

The interactive windows of the SystemVerilog tutorial
(`org-content/edu/verilog.org`), in TypeScript. `build.sh` bundles them into
`public/static/playground.js`.

    npm ci          # once
    npm run check   # type-check (strict)
    npm test        # tests; the Verilator comparison runs if verilator is installed
    npm run build   # bundle
    npm run watch   # bundle on every change

A window is put in the tutorial with

    #+begin_export html
    <div class="pg-embed" data-mode="construct"></div>
    #+end_export

where `data-mode` is `construct`, `circuit`, `code` or `editor`. It runs the
code of the nearest SystemVerilog block above it.

An exercise is an Org block with the task's text:

    #+ATTR_HTML: :data-exercise swap
    #+begin_exercise
    ...
    #+end_exercise

An exercise with several parts has a `#+begin_part` block for the text of each;
the window shows one at a time. What an answer has to do is in
`src/exercises.ts`, under the same name, part by part; a part can ask for a
module of its own. Why these exercises: `notes/verilog-exercises.org`.

- `src/parser.ts`, `src/check.ts`: the subset and its strict width rules.
- `src/construct.ts`: code to circuit, one statement at a time.
- `src/simCircuit.ts`, `src/simSV.ts`: the two ways of executing, as the
  tutorial describes them.
- `src/layout.ts`, `src/draw.ts`: laying out circuits built from code, and drawing.
- `src/arrange.ts`, `src/route.ts`: circuits arranged by hand: placing opened
  boxes, and routing the connections around the parts.
- `src/typing.ts`: what Tab, Enter and brackets do in a box for code.
- `src/exercises.ts`: the exercises, and the check of an answer.
- `src/ui/`: the windows, the workbench, the exercises and the circuit editor;
  `keys.ts` lets the left and right arrow keys step through a window.
