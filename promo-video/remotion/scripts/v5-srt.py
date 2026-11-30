#!/usr/bin/env python3
"""v5《一束光》的外挂字幕：从 src/v5/cues.ts 的 SUBS 生成 out/v5/physicsos-one-beam.srt。

    python3 scripts/v5-srt.py
"""
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = open(os.path.join(ROOT, 'src/v5/cues.ts'), encoding='utf8').read()
START = {k: float(v) for k, v in re.findall(r"^\s*(v\d\d): ([\d.]+),", src, re.M)}
DUR = json.load(open(os.path.join(ROOT, 'src/v5/voiceover-durations.json')))
subs = re.findall(r"\{ from: at\('(v\d\d)', ([\d.]+)\), to: at\('(v\d\d)', ([\d.]+)\), text: '([^']+)' \}", src)
assert subs, 'SUBS not found in cues.ts'


def stamp(t):
    ms = int(round(t * 1000))
    return f'{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}'


out = []
for i, (a, ra, b, rb, text) in enumerate(subs, 1):
    t0 = START[a] + float(ra)
    t1 = min(START[b] + float(rb), START[b] + DUR[b] + 0.35)
    out.append(f'{i}\n{stamp(t0)} --> {stamp(t1)}\n{text}\n')
path = os.path.join(ROOT, 'out/v5/physicsos-one-beam.srt')
os.makedirs(os.path.dirname(path), exist_ok=True)
open(path, 'w', encoding='utf8').write('\n'.join(out))
print(f'{len(out)} cues → {path}')
