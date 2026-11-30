#!/bin/bash
# Try an experiment on the film's stage and lay the stills out on one sheet.
#   tools/probe-sheet.sh <name> '<query after probe=>' <t> <t> ...     -> out/probe/sheet_<name>.jpg
set -e
LIB=${LEMO_LIB:-$HOME/lemo-opuscar}
P=$(cd "$(dirname "$0")/.." && pwd); O=$P/out/probe; mkdir -p "$O"
name=$1; q=$2; shift 2
(cd "$LIB" && node core/render/still.mjs "$P" "$@" --q "probe=$q" --out "$O" --prefix "${name}_" 2>&1 | grep -v sigmaRadians | grep -v '\.jpg ' || true)
files=(); for t in "$@"; do files+=("$O/${name}_$t.jpg"); done
(cd "$LIB" && .venv/bin/python core/render/sheet.py "$O/sheet_$name.jpg" "${files[@]}" --cols ${COLS:-3} --w ${W:-640} >/dev/null)
echo "$O/sheet_$name.jpg"
