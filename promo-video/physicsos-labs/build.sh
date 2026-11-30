#!/bin/sh
# One command: 《不用想象》 — PhysicsOS promo film, second cut. The product's own experiments (engine + 3D renderer) and
# its own pages (React components + stylesheets) are compiled from this repository and filmed by the Lemo-Opuscar pipeline.
#   sh build.sh            compile the product code, cue sheet, sound, picture, master, subtitles, poster, checks
#   sh build.sh voice      first make the narration again with Xiaomi MiMo (online; key in promo-video/.env.local),
#                          then listen to it with Whisper. New line lengths move the cut: see vo/schedule.json.
#   sh build.sh quick      skip the product compile (js/runtime.js, js/ui.js are already there)
# Needs: the Lemo-Opuscar library (core + music tier, its VCSL / Salamander / Karoryfer instrument packs), ffmpeg 7+,
#        node, and the repository's vendor/deepseek-harness with its dependencies installed (the compile uses its Rolldown).
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
LIB=${LIB:-$HOME/lemo-opuscar}; export LEMO_LIB="$LIB"
[ -f "$LIB/core/render/video.mjs" ] || { echo "set LIB to the Lemo-Opuscar library folder" >&2; exit 1; }
PY="$LIB/.venv/bin/python"; NAME=physicsos-labs; FPS=30
VPY=${VPY:-$HERE/../physicsos-chalk/.venv-voice/bin/python}      # any Python with faster-whisper, for the two listening checks

# the film's face (OFL; not in git)
[ -f "$HERE/fonts/NotoSansSC-VF.ttf" ] || curl -sfL -o "$HERE/fonts/NotoSansSC-VF.ttf" \
  "https://github.com/google/fonts/raw/main/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf"

if [ "$1" != quick ]; then
  node "$HERE/tools/compile-runtime.mjs" --browser    # js/runtime.js  : the experiment engines and their workspace runtimes
  node "$HERE/tools/compile-runtime.mjs"              # out/runtime.mjs: the same for Node (tools/probe.mjs)
  node "$HERE/tools/compile-ui.mjs"                   # js/ui.js + css/product-*.css + css/lab-stage.css + css/katex/
fi

if [ "$1" = voice ]; then
  node "$HERE/tools/tts_mimo.mjs"                     # vo/<id>.wav (in this cut five lines were chosen from several takes: tools/pick_take.py)
  mkdir -p "$HERE/vo/raw"; for f in v01 v02 v09; do cp "$HERE/vo/$f.wav" "$HERE/vo/raw/$f.wav"; done
  echo "new readings pause in new places: measure them (ffmpeg silencedetect) and set CUTS in tools/vo_trim.py before trimming" >&2
  "$PY" "$HERE/tools/vo_trim.py"                      # shorten three over-long pauses (CUTS there belong to the readings in this cut)
  (cd "$LIB" && HF_HUB_OFFLINE=${HF_HUB_OFFLINE:-0} "$VPY" core/tts/asr_check.py "$HERE/lines.json" "$HERE/vo" --lang zh --model "${WHISPER_MODEL:-small}") || true
  echo "line lengths:"; cat "$HERE/vo/dur.json"; echo "→ put them into vo/schedule.json (dur) and move starts (t) if a line no longer fits its shot"
fi

cd "$LIB"
node core/render/events.mjs "$HERE"                   # events.json: clicks, the collision, cuts … straight from the film page
"$PY" "$HERE/sound.py"                                # out/mix.wav: narration + original score (sampled instruments) + effects
node core/render/video.mjs "$HERE" --fps $FPS --workers "${WORKERS:-4}" --out "$HERE/out/video.mp4"
sh core/render/mux.sh "$HERE/out/video.mp4" "$HERE/out/mix.wav" "$HERE/$NAME.mp4" $FPS 0      # -14 LUFS, no grain (interface text stays crisp)
sh core/render/mux.sh "$HERE/out/video.mp4" "$HERE/out/mix_novoice.wav" "$HERE/$NAME-novoice.mp4" $FPS 0   # score and effects only, for a different voice or language

"$PY" "$HERE/tools/srt.py"                            # physicsos-labs.srt
node core/render/still.mjs "$HERE" 7.40 --out "$HERE/out" --prefix poster_ >/dev/null && cp "$HERE/out/poster_7.40.jpg" "$HERE/poster.jpg"

# checks
node core/render/readcheck.mjs "$HERE" || true        # how long each caption stays (the three one-bar keywords are spoken as they appear)
ffmpeg -hide_banner -nostats -i "$HERE/$NAME.mp4" -vf blackdetect=d=0.1:pix_th=0.06 -af ebur128=peak=true -f null - 2>&1 | grep -E "black_start|I:|Peak:" | tail -4 || true
echo "$HERE/$NAME.mp4"
