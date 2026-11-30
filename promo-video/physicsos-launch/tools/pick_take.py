"""Listen to every take with Whisper and say which ones it hears word for word.
   python tools/pick_take.py            (reads lines.json and vo/takes/<id>-<k>.wav; prints text heard, duration, pauses)"""
import json, glob, os, re, sys, wave
from faster_whisper import WhisperModel
here = os.path.dirname(os.path.abspath(__file__)); root = os.path.dirname(here)
lines = {l['id']: l for l in json.load(open(os.path.join(root, 'lines.json')))}
model = WhisperModel(os.environ.get('WHISPER_MODEL', os.path.expanduser('~/.cache/whisper-models/faster-whisper-small')), device='cpu', compute_type='int8')
norm = lambda s: re.sub(r'[\W_]+', '', s).lower()
num = {'12': '十二', '76': '七十六'}
for f in sorted(glob.glob(os.path.join(root, 'vo', 'takes', '*.wav'))):
    tid = os.path.basename(f)[:-4]; lid = tid.rsplit('-', 1)[0]
    if lid not in lines: continue
    segs, _ = model.transcribe(f, language='zh', initial_prompt='以下是普通话的句子。PhysicsOS。', word_timestamps=False)
    heard = ''.join(s.text for s in segs)
    for k, v in num.items(): heard = heard.replace(k, v)
    want = lines[lid].get('asr', lines[lid]['text'])
    with wave.open(f) as w: dur = w.getnframes() / w.getframerate()
    print(f"{'OK  ' if norm(heard) == norm(want) else 'DIFF'} {tid:8s} {dur:5.2f}s  {heard.strip()}")
