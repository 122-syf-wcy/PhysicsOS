"""Check generated speech locally and keep ASR timing estimates for the next edit."""
import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from faster_whisper import WhisperModel
from pypinyin import lazy_pinyin

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'out' / 'audition-v1'
manifest = json.loads((OUT / 'manifest.json').read_text())
model_path = Path.home() / '.cache' / 'whisper-models' / 'faster-whisper-small'
model = WhisperModel(str(model_path), device='cpu', compute_type='int8', cpu_threads=4, local_files_only=True)


def normalized(text):
    return re.sub(r'[^一-鿿]', '', re.sub(r'\bA\s*I\b', '', text, flags=re.I))


def edit_distance(left, right):
    row = list(range(len(right) + 1))
    for i, a in enumerate(left, 1):
        next_row = [i]
        for j, b in enumerate(right, 1):
            next_row.append(min(next_row[-1] + 1, row[j] + 1, row[j - 1] + (a != b)))
        row = next_row
    return row[-1]


expected = lazy_pinyin(normalized(manifest['tts']))
results = []
for candidate in manifest['candidates']:
    wav = OUT / candidate['wav']
    segments, _ = model.transcribe(str(wav), language='zh', beam_size=5, word_timestamps=True, condition_on_previous_text=False)
    words, heard = [], ''
    for segment in segments:
        heard += segment.text
        for word in segment.words or []:
            words.append({'word': word.word, 'start': round(word.start, 3), 'end': round(word.end, 3)})
    audio, rate = sf.read(wav, dtype='float32')
    error_count = edit_distance(expected, lazy_pinyin(normalized(heard)))
    meter = subprocess.run(['ffmpeg', '-hide_banner', '-i', str(wav), '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'], capture_output=True, text=True, check=True)
    start = meter.stderr.rfind('{')
    loudness, _ = json.JSONDecoder().raw_decode(meter.stderr[start:])
    result = {
        'id': candidate['id'],
        'voice': candidate['voice'],
        'duration': round(len(audio) / rate, 3),
        'sampleRate': rate,
        'finiteSamples': bool(np.isfinite(audio).all()),
        'samplePeakDbFS': round(20 * np.log10(max(float(np.abs(audio).max()), 1e-12)), 2),
        'loudnessLUFS': float(loudness['input_i']),
        'truePeakDbTP': float(loudness['input_tp']),
        'phoneticMismatchCount': error_count,
        'expectedChineseSyllables': len(expected),
        'transcript': heard.strip(),
        'words': words,
        'timingNote': 'Word timestamps are offline ASR estimates; duration is measured from decoded audio. They are not manually verified forced alignment.',
    }
    results.append(result)
    print(f"{result['id']}: {result['duration']}s, {error_count} phonetic mismatches, {result['loudnessLUFS']} LUFS; {result['transcript']}", flush=True)
(OUT / 'qa.json').write_text(json.dumps(results, ensure_ascii=False, indent=2) + '\n')
if any(not result['finiteSamples'] or result['samplePeakDbFS'] > 0 for result in results):
    sys.exit('Audio data check failed')
if any(result['phoneticMismatchCount'] for result in results):
    print('ASR differences require inspection; no audio has been regenerated automatically.')
