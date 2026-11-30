"""Compare readings of one paragraph in different voices: what Whisper hears, pace of each sentence, pauses, pitch.

    VPY tools/audition.py <paragraph id> <wav> [<wav> ...]

A tool cannot hear whether a voice is likeable; it can tell whether every word is understood, whether the pace is that of
talk (about 4.5–5.5 characters a second inside sentences), how long the pauses are, and how much the pitch moves
(a reading that moves little sounds read out; one that moves a lot sounds performed). The clips stay in vo/audition/
for a person to listen to.
"""
import json, os, sys
import soundfile as sf
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vo_lib as L

script = json.load(open(os.path.join(L.HERE, 'lines.json')))
pid, files = sys.argv[1], sys.argv[2:]
P = next(p for p in script['paragraphs'] if p['id'] == pid)
texts = [l['text'] for l in P['lines']]
for f in files:
    x, sr = sf.read(f, dtype='float32')
    lines, heard = L.align(texts, L.listen(f))
    hard, near = L.compare(''.join(texts), heard)
    f0, move = L.pitch(x, sr)
    runs = [(round(a, 2), round(d, 2)) for a, d in L.silences(x, sr)]
    print(f"\n{os.path.relpath(f, L.HERE)}  {len(x) / sr:.2f}s  pitch {f0:.0f} Hz, moves {move:.1f} semitones  wrong {hard or '-'}  unsure {near or '-'}")
    print(f"   heard: {heard}")
    for ln, text, l in zip(lines, texts, P['lines']): print(f"   {l['id']} {ln[0][1]:5.2f}–{ln[-1][2]:5.2f}  {ln[-1][2] - ln[0][1]:4.2f}s  {L.syllables(text) / (ln[-1][2] - ln[0][1]):.1f} 字/秒  {text}")
    print(f"   pauses (at, length): {runs}   silence in all: {sum(r[1] for r in runs):.2f}s")
