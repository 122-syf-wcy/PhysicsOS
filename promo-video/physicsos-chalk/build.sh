#!/bin/sh
# One command: 《谁先落地？》 Which lands first? — a PhysicsOS film in the Chalkboard style (Lemo-Opuscar library).
#   sh build.sh          picture, sound, master, checks, subtitles, poster (uses the voice lines already in vo/)
#   sh build.sh voice    make the voice lines again first (edge-tts: online) and check them by speech recognition;
#                        new lengths go into VO in js/film.js by hand (the picture is timed to the voice)
# Needs the library with its core and music tiers (setup.sh deps music: numba for core/audio/pluck.py), ffmpeg 7+, uv.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
LIB=${LIB:-$HOME/lemo-opuscar}                      # the Lemo-Opuscar library (skill mode: the path setup.sh printed)
export LIB
[ -f "$LIB/core/render/video.mjs" ] || { echo "set LIB to the Lemo-Opuscar library folder"; exit 1; }
PY="$LIB/.venv/bin/python"; VPY="$HERE/.venv-voice/bin/python"
NAME=physicsos-chalk; FPS=30
"$PY" -c 'import numba' 2>/dev/null || { echo "the score needs the library's music tier (numba): sh <skill>/scripts/setup.sh deps music" >&2; exit 1; }

# the film's own Python (font subsetting, and the voice tools): never the library's venv
[ -x "$VPY" ] || { uv venv --quiet --python 3.12 "$HERE/.venv-voice" && uv pip install --quiet --python "$VPY" fonttools brotli edge-tts faster-whisper "av<19" soundfile numpy soxr; }

# fonts (OFL, not in git; licence texts in fonts/): single-line EMS for the Latin chalk, LXGW WenKai for the subtitles
EMS=https://gitlab.com/oskay/svg-fonts/-/raw/master/fonts/EMS
for f in EMSDelight EMSCasualHand; do [ -f "$HERE/fonts/$f.svg" ] || curl -sfL -o "$HERE/fonts/$f.svg" "$EMS/$f.svg"; done
[ -f "$HERE/fonts/LXGWWenKai-Regular.ttf" ] || curl -sfL -o "$HERE/fonts/LXGWWenKai-Regular.ttf" \
  https://github.com/lxgw/LxgwWenKai/releases/download/v1.530/LXGWWenKai-Regular.ttf
"$VPY" "$HERE/tools/subset.py"                      # fonts/wenkai-sub.woff2: only the characters the subtitles use

cd "$LIB"
if [ "$1" = voice ]; then                            # WHISPER_MODEL = a faster-whisper model name or a local folder (Chinese wants "small" or larger)
  "$VPY" core/tts/tts_zh.py "$HERE/lines.json" "$HERE/vo" --voice zh-CN-XiaoxiaoNeural --rate +4%
  "$VPY" core/tts/asr_check.py "$HERE/lines.json" "$HERE/vo" --lang zh --model "${WHISPER_MODEL:-small}"
  echo "voice lengths:"; cat "$HERE/vo/dur.json"
fi

# events from the picture (every stroke, the knocks, the beats, voice starts, subtitle cues), then the sound placed on them
node core/render/events.mjs "$HERE"
"$PY" "$HERE/sound.py"                               # out/mix.wav: chalk, knocks and score are synthesised; only the voice is a file

# picture and master (mux.sh brings the mix to -14 LUFS and adds a light grain); subtitles are drawn by the page
node core/render/video.mjs "$HERE" --fps $FPS --workers "${WORKERS:-4}" --out "$HERE/out/video.mp4"
sh core/render/mux.sh "$HERE/out/video.mp4" "$HERE/out/mix.wav" "$HERE/$NAME.mp4" $FPS 1

# the same film without the narration (everything in it is then computed): the subtitles carry the words
"$PY" "$HERE/sound.py" novoice
sh core/render/mux.sh "$HERE/out/video.mp4" "$HERE/out/mix_novoice.wav" "$HERE/$NAME-novoice.mp4" $FPS 1

# reading time of every word on the board (window.TEXTS)
node core/render/readcheck.mjs "$HERE" > "$HERE/out/readcheck.txt" && echo "readcheck ok" || { tail -20 "$HERE/out/readcheck.txt"; exit 1; }

# subtitles and poster (the closing board, picture only)
"$PY" "$HERE/tools/srt.py" "$HERE/$NAME.srt"
FRAME=$(node -e "const e=require('$HERE/events.json');const T=e.ev.find(x=>x.type==='T').T;console.log((T.card+1.2).toFixed(1))")
node core/render/still.mjs "$HERE" "$FRAME" --q nosubs --out "$HERE/out" --prefix poster_
cp "$HERE/out/poster_$FRAME.jpg" "$HERE/poster.jpg"
echo "done: $HERE/$NAME.mp4"
