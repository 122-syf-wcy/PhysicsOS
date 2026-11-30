"""Subtitles for the finished film, from where each narration line sits (vo/schedule.json).
   python tools/srt.py  ->  physicsos-labs.srt"""
import json, os
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
lines = json.load(open(os.path.join(root, 'vo/schedule.json')))
SPLIT = {'v08': (3.0, ['从力学到近代物理，十二个领域，', '七十六个实验，打开网页就能做。'])}   # the long line reads as two cards, cut at its pause
stamp = lambda t: '%02d:%02d:%02d,%03d' % (t // 3600, t % 3600 // 60, t % 60, round(t % 1 * 1000) % 1000)
cards = []
for l in lines:
    a, b = l['t'], l['t'] + l['dur'] + 0.25
    if l['id'] in SPLIT:
        cut, parts = SPLIT[l['id']]; cards += [(a, a + cut, parts[0]), (a + cut, b, parts[1])]
    else: cards.append((a, b, l['text']))
cards = [(a, min(b, cards[i + 1][0] - 0.02) if i + 1 < len(cards) else b, text) for i, (a, b, text) in enumerate(cards)]
with open(os.path.join(root, 'physicsos-labs.srt'), 'w', encoding='utf-8') as f:
    for i, (a, b, text) in enumerate(cards, 1): f.write(f'{i}\n{stamp(a)} --> {stamp(b)}\n{text}\n\n')
print(len(cards), 'cards')
