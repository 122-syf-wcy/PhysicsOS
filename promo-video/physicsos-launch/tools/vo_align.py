"""Choose a reading for each paragraph, then find every sentence and every character of the script inside it and cut it into lines.

    VPY tools/vo_align.py --pick [--only a,b]     listen to vo/para/takes/<id>-<k>.wav, report them, copy the best to vo/para/<id>.wav
    VPY tools/vo_align.py [--only a,b]            vo/para/<id>.wav → vo/<line>.wav, vo/words.json, vo/dur.json, vo/gaps.json
    (VPY = a Python with faster-whisper and pypinyin)

--pick. A reading is better when, in this order: nothing is misread, added or dropped (compared by sound, tools/vo_lib.py;
both Whisper small and base must hear a mistake for it to count as one); the brand name is heard as written; the pace
inside the sentences is that of talk (4.3–5.8 characters a second; slower or faster costs); the pitch moves more.
The choice and what was heard go to vo/takes.json.

Cutting. Each paragraph was read in one breath (the article: "按完整的自然段生成音频"), so its sentences share one mood; the
film places the sentences one by one, so the take is cut at the quietest instant of the pause between two sentences.
A pause INSIDE a sentence longer than --pause (0.5 s) is shortened to that (silence is removed; nothing is sped up).
  vo/<line>.wav    one file per sentence
  vo/words.json    { line: [[character, start, end], …] } seconds from the start of that line's file
  vo/dur.json      { line: seconds }
  vo/gaps.json     { line: seconds of pause that followed it in the take }  (the paragraph's own rhythm)
"""
import argparse, glob, json, os, shutil, sys
import numpy as np
import soundfile as sf
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vo_lib as L

HERE = L.HERE
ap = argparse.ArgumentParser(); ap.add_argument('--dir', default=os.path.join(HERE, 'vo')); ap.add_argument('--only'); ap.add_argument('--pick', action='store_true')
ap.add_argument('--pause', type=float, default=0.5)
A = ap.parse_args()
script = json.load(open(os.path.join(HERE, 'lines.json')))
paragraphs = [P for P in script['paragraphs'] if not A.only or P['id'] in A.only.split(',')]
load = lambda p: json.load(open(p)) if os.path.exists(p) else {}


def measure(path, P):
    x, sr = sf.read(path, dtype='float32')
    texts = [l['text'] for l in P['lines']]
    words = L.listen(path); lines, heard = L.align(texts, words)
    hard, near = L.compare(''.join(texts), heard)
    if hard:                                               # a second opinion: only what both models hear wrongly is a mistake
        hard2, _ = L.compare(''.join(texts), ''.join(w for w, _, _ in L.listen(path, 'base')))
        both = [h for h in hard if h.split('→')[0] in {g.split('→')[0] for g in hard2}]
        near += [h + '?' for h in hard if h not in both]; hard = both
    pace = [L.syllables(t) / max(0.2, ln[-1][2] - ln[0][1]) for t, ln in zip(texts, lines)]
    f0, move = L.pitch(x, sr)
    return dict(x=x, sr=sr, dur=len(x) / sr, lines=lines, heard=heard, hard=hard, near=near, pace=pace, f0=f0, move=move)


if A.pick:
    chosen = load(os.path.join(A.dir, 'takes.json'))
    for P in paragraphs:
        best = None
        for f in sorted(glob.glob(os.path.join(A.dir, 'para/takes', f"{P['id']}-*.wav"))):
            m = measure(f, P)
            off = sum(max(0, 4.3 - p) + max(0, p - 5.8) for p in m['pace'])
            score = (len(m['hard']), round(off, 1), -m['move'])
            print(f"{os.path.basename(f)[:-4]:5s} {m['dur']:5.2f}s  pace {' '.join(f'{p:.1f}' for p in m['pace'])}  pitch {m['f0']:.0f} Hz ±{m['move']:.1f} st  "
                  f"wrong {m['hard'] or '-'}  unsure {m['near'] or '-'}\n        {m['heard']}")
            if best is None or score < best[0]: best = (score, f, m)
        score, f, m = best
        shutil.copyfile(f, os.path.join(A.dir, 'para', P['id'] + '.wav'))
        chosen[P['id']] = {'take': os.path.basename(f)[:-4], 'seconds': round(m['dur'], 2), 'heard': m['heard'], 'wrong': m['hard'], 'unsure': m['near'],
                           'pace': [round(p, 2) for p in m['pace']], 'pitchHz': round(m['f0']), 'pitchMoves': round(m['move'], 1)}
        print(f"→ {P['id']}: {os.path.basename(f)[:-4]}\n")
    json.dump(chosen, open(os.path.join(A.dir, 'takes.json'), 'w'), ensure_ascii=False, indent=1)
    sys.exit(0)


def quietest(x, sr, a, b):
    """The quietest instant between a and b (seconds)."""
    if b - a < 0.05: return (a + b) / 2
    hop = int(0.005 * sr); i0, i1 = int(a * sr), int(b * sr)
    e = [np.sqrt(np.mean(x[i:i + 4 * hop] ** 2) + 1e-12) for i in range(i0, max(i0 + 1, i1 - 4 * hop), hop)]
    return (i0 + int(np.argmin(e)) * hop + 2 * hop) / sr


def bounds(x, sr, thr=10 ** (-42 / 20)):
    env = np.abs(x); k = int(0.01 * sr); env = np.convolve(env, np.ones(k) / k, 'same')
    on = np.flatnonzero(env > thr)
    return (on[0], on[-1]) if len(on) else (0, len(x) - 1)


wj, dj, gj = [os.path.join(A.dir, n) for n in ('words.json', 'dur.json', 'gaps.json')]
W, D, G = load(wj), load(dj), load(gj)
for P in paragraphs:
    m = measure(os.path.join(A.dir, 'para', P['id'] + '.wav'), P)
    x, sr, lines = m['x'], m['sr'], m['lines']
    print(f"── {P['id']}  {m['dur']:.2f}s  wrong {m['hard'] or '-'}  unsure {m['near'] or '-'}\n   heard: {m['heard']}")
    cuts = [0.0] + [quietest(x, sr, lines[i][-1][2], lines[i + 1][0][1]) for i in range(len(lines) - 1)] + [len(x) / sr]
    for i, ln in enumerate(P['lines']):
        seg = x[int(cuts[i] * sr):int(cuts[i + 1] * sr)]
        a, b = bounds(seg, sr)
        # a breath before the first word, with a pause after it: the line starts at the word (the film places lines by their first sound)
        first = L.silences(seg[a:b], sr, longer=0.25)[:1]
        if first and first[0][0] < 0.35:
            head = seg[a:a + int(first[0][0] * sr)]; k = int(0.04 * sr)
            loud = max((np.sqrt(np.mean(head[i:i + k] ** 2)) for i in range(0, max(1, len(head) - k), k // 2)), default=0)
            if loud < 10 ** (-26 / 20): a += int((first[0][0] + first[0][1]) * sr)      # a spoken syllable is 5–10 dB above this
        a = max(0, a - int(0.02 * sr)); b = min(len(seg), b + int(0.07 * sr))
        y = seg[a:b].copy(); off = cuts[i] + a / sr
        chars = [[c, t0 - off, t1 - off] for c, t0, t1 in lines[i]]
        # pauses inside the sentence that run long: take the middle out, down to --pause
        took = []
        for s0, length in reversed(L.silences(y, sr)):
            if length <= A.pause: continue
            cut = length - A.pause; i0 = int((s0 + (length - cut) / 2) * sr); i1 = i0 + int(cut * sr); f = int(0.012 * sr)
            left, right = y[:i0].copy(), y[i1:].copy(); left[-f:] *= np.linspace(1, 0, f); right[:f] *= np.linspace(0, 1, f)
            y = np.concatenate([left, right]); took.append((round(float(s0), 2), round(float(length), 2)))
            for ch in chars:
                for k in (1, 2):
                    if ch[k] >= i1 / sr: ch[k] -= cut
                    elif ch[k] > i0 / sr: ch[k] = i0 / sr
        fade = int(0.006 * sr); y[:fade] *= np.linspace(0, 1, fade); y[-fade:] *= np.linspace(1, 0, fade)
        sf.write(os.path.join(A.dir, ln['id'] + '.wav'), y, sr, subtype='PCM_16')
        W[ln['id']] = [[c, round(max(0, t0), 3), round(max(0, t1), 3)] for c, t0, t1 in chars]
        D[ln['id']] = round(len(y) / sr, 3)
        if i + 1 < len(lines): G[ln['id']] = round(lines[i + 1][0][1] - lines[i][-1][2], 3)
        print(f"   {ln['id']} {D[ln['id']]:5.2f}s  {m['pace'][i]:.1f} 字/秒" + (f"  pause after {G[ln['id']]:.2f}s" if i + 1 < len(lines) else '') + (f"  shortened pauses {took}" if took else '') + f"  {ln['text']}")
for p, v in ((wj, W), (dj, D), (gj, G)): json.dump(v, open(p, 'w'), ensure_ascii=False, indent=0)
