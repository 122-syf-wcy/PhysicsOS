"""v5《一束光》旁白校对、选条与收紧停顿。

    .venv-v5/bin/python scripts/v5-asr.py            # public/v5/vo/<id>.t<n>.wav → 每句挑一条、收紧句内停顿 → <id>.wav
                                                     #   + takes.json（选了哪条、听写结果）+ words.json（逐词时间）+ durations.json
    .venv-v5/bin/python scripts/v5-asr.py --check <dir>   # 只听写校对 <dir>/<id>.wav（例如从成片混音里切出来的段落）

选条：听写结果与台词按拼音（不计声调）逐字比对，同音字不算错；错字最少者胜，其次取最短的一条
（MiMo 偶尔会在句尾多念一段，时长异常的那条自然落选）。
收紧：句内静音超过 maxPause（默认 0.5 s，可在 voiceover.json 每句单独给）的部分剪到 maxPause，接缝 12 ms 交叉淡化。
模型：本机 ~/.cache/whisper-models/faster-whisper-small（离线）。
"""
import glob
import json
import os
import re
import sys

import numpy as np
import soundfile as sf
from faster_whisper import WhisperModel
from pypinyin import lazy_pinyin

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(HERE)
VO = os.path.join(PROJ, 'public/v5/vo')
SCRIPT = json.load(open(os.path.join(PROJ, 'src/v5/voiceover.json'), encoding='utf8'))
CHECK = sys.argv[sys.argv.index('--check') + 1] if '--check' in sys.argv else None

model = WhisperModel(os.path.expanduser('~/.cache/whisper-models/faster-whisper-small'), device='cpu', compute_type='int8')
CN_NUM = dict(zip('0123456789', '零一二三四五六七八九'))


def norm(s: str) -> str:
    s = re.sub(r'physics\s*os', '', s, flags=re.I)          # 英文品牌名听写不稳定，比对时跳过
    s = s.replace('七十六', '76')                           # 数字按数值比
    s = ''.join(CN_NUM.get(ch, ch) for ch in s).replace('〇', '零')
    return re.sub(r'[^\u4e00-\u9fff]', '', s)


def edit_distance(a, b):
    dp = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        prev, dp[0] = dp[0], i
        for j in range(1, len(b) + 1):
            cur = dp[j]
            dp[j] = min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] != b[j - 1]))
            prev = cur
    return dp[-1]


def silences(y, sr, min_len=0.25):
    """[(start_s, end_s)]: runs where the 20 ms RMS stays under 4 % of the line's peak RMS."""
    hop = int(sr * 0.01)
    rms = np.sqrt(np.convolve(y ** 2, np.ones(hop * 2) / (hop * 2), mode='same'))[::hop]
    sil = rms < rms.max() * 0.04
    out, start = [], None
    for i, s in enumerate(np.append(sil, False)):
        if s and start is None:
            start = i
        elif not s and start is not None:
            if (i - start) * 0.01 >= min_len and start > 0 and i < len(sil):
                out.append((start * 0.01, i * 0.01))
            start = None
    return out


def tighten(y, sr, max_pause):
    """Cut the middle out of every inner silence longer than max_pause, with a 12 ms crossfade."""
    xf = int(sr * 0.012)
    pieces, pos = [], 0
    for s0, s1 in silences(y, sr):
        if s1 - s0 <= max_pause:
            continue
        cut0 = int((s0 + max_pause / 2) * sr)
        cut1 = int((s1 - max_pause / 2) * sr)
        pieces.append(y[pos:cut0]); pos = cut1
    pieces.append(y[pos:])
    out = pieces[0]
    for p in pieces[1:]:
        fade = np.linspace(0, 1, xf, dtype=np.float32)
        out = np.concatenate([out[:-xf], out[-xf:] * (1 - fade) + p[:xf] * fade, p[xf:]])
    return out


def hear(path, text):
    y, sr = sf.read(path, dtype='float32')
    if y.ndim > 1:
        y = y.mean(axis=1)
    segs, _ = model.transcribe(path, language='zh', beam_size=5, word_timestamps=True)
    words, heard = [], ''
    for s in segs:
        heard += s.text
        for w in s.words or []:
            words.append({'w': w.word.strip(), 't0': round(float(w.start), 3), 't1': round(float(w.end), 3)})
    want, got = lazy_pinyin(norm(text)), lazy_pinyin(norm(heard))
    pauses = [round(b - a, 2) for a, b in silences(y, sr)]
    return {'dur': round(len(y) / sr, 3), 'err': edit_distance(want, got), 'n': len(want), 'pauses': pauses, 'heard': heard.strip(), 'words': words}


if CHECK:
    bad = 0
    for L in SCRIPT['lines']:
        p = os.path.join(CHECK, f"{L['id']}.wav")
        r = hear(p, L.get('tts') or L['text'])
        bad += r['err'] > 0
        print(f"{L['id']} {r['dur']:5.2f}s err={r['err']}/{r['n']} heard={r['heard']}")
    print(f"\nlines-with-mismatch={bad}")
    sys.exit(1 if bad else 0)

takes, words, durs, bad = {}, {}, {}, 0
for L in SCRIPT['lines']:
    text = L.get('tts') or L['text']
    cands = sorted(glob.glob(os.path.join(VO, f"{L['id']}.t*.wav")))
    res = sorted(((p, hear(p, text)) for p in cands), key=lambda pr: (pr[1]['err'], pr[1]['dur']))
    best_p, best = res[0]
    for p, r in res:
        print(f"{'→' if p == best_p else ' '} {os.path.basename(p):11s} {r['dur']:5.2f}s err={r['err']}/{r['n']} pauses={r['pauses']} heard={r['heard']}")
    y, sr = sf.read(best_p, dtype='float32')
    out = os.path.join(VO, f"{L['id']}.wav")
    sf.write(out, tighten(y, sr, float(L.get('maxPause', 0.5))), sr, subtype='PCM_16')
    final = hear(out, text)
    bad += final['err'] > 0
    print(f"    tightened {best['dur']:.2f}s → {final['dur']:.2f}s pauses={final['pauses']} err={final['err']}")
    takes[L['id']] = {'take': os.path.basename(best_p), 'rawDur': best['dur'], 'dur': final['dur'], 'err': final['err'], 'heard': final['heard'], 'pauses': final['pauses']}
    words[L['id']] = final['words']
    durs[L['id']] = final['dur']

for name, obj in (('takes.json', takes), ('words.json', words)):
    json.dump(obj, open(os.path.join(VO, name), 'w', encoding='utf8'), ensure_ascii=False, indent=1)
json.dump(durs, open(os.path.join(PROJ, 'src/v5/voiceover-durations.json'), 'w', encoding='utf8'), indent=1)
print(f"\nlines={len(takes)} speech={sum(durs.values()):.1f}s lines-with-mismatch={bad}")
