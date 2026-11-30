#!/bin/sh
# Offline v3 build; reuse the existing runtime, UI, lab assets and fonts.
#   sh build.sh [all|quick]          new timestamped batch (quick is an alias)
#   FILM_OUT=/absolute/new/batch sh build.sh prepare
#   FILM_OUT=/absolute/new/batch sh build.sh render
#   FILM_OUT=/absolute/new/batch sh build.sh finalize
# Use the SAME FILM_OUT for separate stages. No compile, fetch, TTS or ASR.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
STAGE=${1:-all}
die() { printf 'build.sh: %s\n' "$*" >&2; exit 1; }
[ "$#" -le 1 ] || die 'usage: sh build.sh [prepare|render|finalize|all|quick]'
case "$STAGE" in prepare|render|finalize|all|quick) ;; *) die "unknown stage: $STAGE" ;; esac

LIB=${LIB:-$HOME/lemo-opuscar}
[ -d "$LIB" ] || die 'set LIB to the existing Lemo-Opuscar library'
LIB=$(cd "$LIB" && pwd)
PY=${PY:-$LIB/.venv/bin/python}
command -v "$PY" >/dev/null 2>&1 || die "Python not found: $PY (no dependencies will be installed)"
LEMO_LIB=$LIB
LEMO_FETCH=0
LC_ALL=C
export LEMO_LIB LEMO_FETCH LC_ALL
NAME=physicsos-launch
FPS=30

if [ -z "${FILM_OUT:-}" ]; then
  mkdir -p "$HERE/out/v3"
  FILM_OUT=$(mktemp -d "$HERE/out/v3/$(date '+%Y%m%d-%H%M%S')-XXXXXX")
else
  mkdir -p "$FILM_OUT"
fi
FILM_OUT=$(cd "$FILM_OUT" && pwd)
export FILM_OUT
printf 'Stage: %s\nFILM_OUT=%s\n' "$STAGE" "$FILM_OUT"

# Prevent concurrent stages from writing into the same batch. A stale lock is
# deliberately not removed automatically; first ensure its build has stopped.
LOCK=$FILM_OUT/.build.lock
mkdir "$LOCK" 2>/dev/null || die "batch locked: $LOCK; use a new FILM_OUT, or remove a stale lock after checking its owner"
trap 'rmdir "$LOCK"' 0
trap 'exit 130' INT
trap 'exit 143' TERM
for final in "$FILM_OUT/$NAME.mp4" "$FILM_OUT/$NAME-novoice.mp4"; do
  if [ -e "$final" ] || [ -L "$final" ]; then
    die "refusing to overwrite an existing final: $final; choose a new FILM_OUT"
  fi
done

need_file() { [ -s "$1" ] || die "missing or empty file: $1"; }
assets() {
  command -v node >/dev/null 2>&1 || die 'node is not on PATH'
  for asset in js/runtime.js js/ui.js fonts/NotoSansSC-VF.ttf; do
    need_file "$HERE/$asset"
  done
  for asset in lab fonts; do
    [ -d "$HERE/$asset" ] || die "missing offline assets: $HERE/$asset"
  done
}
prepared() {
  for input in inputs/schedule.json inputs/events.json mix.wav mix_novoice.wav "$NAME.srt"; do
    need_file "$FILM_OUT/$input"
  done
}

prepare() {
  assets
  need_file "$LIB/core/render/events.mjs"
  [ ! -e "$FILM_OUT/inputs/schedule.json" ] || die 'batch already prepared; use a new FILM_OUT'
  [ ! -e "$FILM_OUT/video.mp4" ] || die 'batch already contains video.mp4; use a new FILM_OUT'
  "$PY" "$HERE/tools/schedule.py"
  mkdir -p "$FILM_OUT/inputs"
  cp "$HERE/vo/schedule.json" "$FILM_OUT/inputs/schedule.json"
  node core/render/events.mjs "$HERE" --size 1920x1080
  cp "$HERE/events.json" "$FILM_OUT/inputs/events.json"
  "$PY" "$HERE/sound.py"
  "$PY" "$HERE/tools/srt.py" --schedule "$FILM_OUT/inputs/schedule.json"
  prepared
}

render() {
  assets
  prepared
  need_file "$LIB/core/render/video.mjs"
  cmp -s "$HERE/vo/schedule.json" "$FILM_OUT/inputs/schedule.json" || die 'schedule changed since prepare; prepare a new FILM_OUT'
  [ ! -e "$FILM_OUT/video.mp4" ] || die 'refusing to replace this batch video.mp4; use a new FILM_OUT'
  node core/render/video.mjs "$HERE" --fps "$FPS" --workers "${WORKERS:-2}" --size 1920x1080 --out "$FILM_OUT/video.mp4"
}

finalize() {
  prepared
  need_file "$FILM_OUT/video.mp4"
  need_file "$LIB/core/render/mux.sh"
  command -v ffmpeg >/dev/null 2>&1 || die 'ffmpeg is not on PATH'
  command -v ffprobe >/dev/null 2>&1 || die 'ffprobe is not on PATH'
  # Both editions use exactly the same silent picture. The library's documented
  # bt709 mode ensures standard yuv420p rather than full-range yuvj420p tags.
  LEMO_COLOR=bt709 sh core/render/mux.sh "$FILM_OUT/video.mp4" "$FILM_OUT/mix.wav" "$FILM_OUT/$NAME.mp4" "$FPS" 0
  LEMO_COLOR=bt709 sh core/render/mux.sh "$FILM_OUT/video.mp4" "$FILM_OUT/mix_novoice.wav" "$FILM_OUT/$NAME-novoice.mp4" "$FPS" 0
  "$PY" "$HERE/tools/master.py" "$FILM_OUT/$NAME.mp4"
  "$PY" "$HERE/tools/master.py" "$FILM_OUT/$NAME-novoice.mp4"
  POSTER=$("$PY" - "$FILM_OUT/inputs/schedule.json" <<'PY'
import json
import math
import sys
with open(sys.argv[1], encoding='utf-8') as source:
    schedule = json.load(source)
t = float(schedule['poster'])
if not math.isfinite(t) or not 0 <= t < schedule['duration']:
    sys.exit('invalid schedule.poster')
if abs(t * schedule['fps'] - round(t * schedule['fps'])) > 1e-4:
    sys.exit('schedule.poster must be frame-aligned')
print(format(t, '.6f'))
PY
  )
  # Extract the chosen frame from this batch, not from a possibly changed page.
  ffmpeg -hide_banner -nostdin -loglevel error -n -ss "$POSTER" -i "$FILM_OUT/video.mp4" \
    -map 0:v:0 -frames:v 1 -q:v 2 -update 1 "$FILM_OUT/poster.jpg"
  "$PY" "$HERE/tools/verify.py"
}

cd "$LIB"
case "$STAGE" in
  prepare) prepare ;;
  render) render ;;
  finalize) finalize ;;
  all|quick) prepare; render; finalize ;;
esac
printf 'Completed %s: %s\n' "$STAGE" "$FILM_OUT"
