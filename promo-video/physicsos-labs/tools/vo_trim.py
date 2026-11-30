"""Shorten over-long pauses inside a narration line (the words are untouched).
   python tools/vo_trim.py           reads vo/raw/<id>.wav, writes vo/<id>.wav, updates vo/dur.json
   CUTS: line id -> [(start, end)] seconds of silence to remove (each cut sits inside a measured pause)."""
import json, os, numpy as np, soundfile as sf
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CUTS = {
    'v01': [(1.75, 1.87)],            # 0.32 s comma pause -> 0.20 s
    'v02': [(1.08, 1.22)],            # 0.33 s -> 0.19 s
    'v09': [(3.70, 4.48)],            # 1.32 s before 被看见 -> 0.54 s
}
dur = json.load(open(os.path.join(root, 'vo/dur.json')))
for k, cuts in CUTS.items():
    x, sr = sf.read(os.path.join(root, f'vo/raw/{k}.wav'))
    fade = int(0.008 * sr)
    for a, b in sorted(cuts, reverse=True):
        i, j = int(a * sr), int(b * sr)
        left, right = x[:i].copy(), x[j:].copy()
        left[-fade:] *= np.linspace(1, 0, fade); right[:fade] *= np.linspace(0, 1, fade)
        x = np.concatenate([left, right])
    sf.write(os.path.join(root, f'vo/{k}.wav'), x, sr, subtype='PCM_16')
    dur[k] = round(len(x) / sr, 3)
    print(k, dur[k])
json.dump(dur, open(os.path.join(root, 'vo/dur.json'), 'w'), indent=1)
