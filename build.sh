#!/bin/sh
set -e
# The playground windows of the SystemVerilog tutorial (playground/ -> public/static/playground.js).
if command -v npm >/dev/null 2>&1; then
  (cd playground && { [ -d node_modules ] || npm ci; } && npm run build)
else
  echo "warning: npm not found, so the playground windows are not rebuilt" >&2
fi
emacs -Q --script build.el
