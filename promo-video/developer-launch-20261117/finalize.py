"""Mix measured narration and licensed music, preserving the same picture in both exports."""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent
OUT = ROOT / (sys.argv[1] if len(sys.argv) > 1 else 'out/v1')
CONFIG = json.loads((ROOT / 'timeline.json').read_text())
SR = 48000
N = round(CONFIG['duration'] * SR)


def measure(path):
    result = subprocess.run(['ffmpeg', '-hide_banner', '-i', str(path), '-af', 'loudnorm=I=-16:TP=-1.8:LRA=11:print_format=json', '-f', 'null', '-'], check=True, capture_output=True, text=True)
    return json.JSONDecoder().raw_decode(result.stderr[result.stderr.rfind('{'):])[0]


def normalize(source, destination):
    data = measure(source)
    settings = f"loudnorm=I=-16:TP=-1.8:LRA=11:measured_I={data['input_i']}:measured_TP={data['input_tp']}:measured_LRA={data['input_lra']}:measured_thresh={data['input_thresh']}:offset={data['target_offset']}:linear=true"
    subprocess.run(['ffmpeg', '-v', 'error', '-n', '-i', str(source), '-af', settings, '-ar', str(SR), '-ac', '2', str(destination)], check=True)


def stereo(path):
    audio, rate = sf.read(path, dtype='float32', always_2d=True)
    if rate != SR:
        raise ValueError('Unexpected sample rate')
    return np.repeat(audio, 2, axis=1) if audio.shape[1] == 1 else audio


for filename in ['sample.mp4', 'sample-nobgm.mp4', 'master.wav', 'master-nobgm.wav']:
    if (OUT / filename).exists():
        raise FileExistsError(f'Existing export must be preserved: {filename}')
voice = stereo(ROOT / 'public' / 'voice.wav')
voice_stem = np.zeros((N, 2), dtype='float32')
start = round(CONFIG['voice']['start'] * SR)
voice_stem[start:start + len(voice)] = voice
music = stereo(ROOT / 'public' / 'music.wav')[:N]
if len(music) < N:
    music = np.pad(music, ((0, N - len(music)), (0, 0)))
times = np.arange(N) / SR
envelope = np.interp(times, [0, .6, 14.2, 15.1, CONFIG['duration']], [.15, .55, .55, .72, .3])
music_stem = music * envelope[:, None]
sf.write(OUT / 'voice-stem.wav', voice_stem, SR, subtype='PCM_24')
sf.write(OUT / 'music-stem.wav', music_stem, SR, subtype='PCM_24')
sf.write(OUT / 'mix.wav', voice_stem + music_stem, SR, subtype='PCM_24')
normalize(OUT / 'mix.wav', OUT / 'master.wav')
normalize(OUT / 'voice-stem.wav', OUT / 'master-nobgm.wav')
for suffix, master in [('', 'master.wav'), ('-nobgm', 'master-nobgm.wav')]:
    subprocess.run(['ffmpeg', '-v', 'error', '-n', '-i', str(OUT / 'picture.mp4'), '-i', str(OUT / master), '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', str(SR), '-t', str(CONFIG['duration']), '-movflags', '+faststart', '-metadata', 'title=PhysicsOS — 回答之后，看依据', str(OUT / f'sample{suffix}.mp4')], check=True)
subprocess.run(['ffmpeg', '-v', 'error', '-n', '-ss', '1.5', '-i', str(OUT / 'sample.mp4'), '-frames:v', '1', str(OUT / 'poster.jpg')], check=True)


def stamp(seconds):
    milliseconds = round(seconds * 1000)
    hours, rem = divmod(milliseconds, 3600000)
    minutes, rem = divmod(rem, 60000)
    secs, millis = divmod(rem, 1000)
    return f'{hours:02}:{minutes:02}:{secs:02},{millis:03}'


(OUT / 'captions.srt').write_text('\n\n'.join(f"{index}\n{stamp(cue['from'])} --> {stamp(cue['to'])}\n{cue['text']}" for index, cue in enumerate(CONFIG['captions'], 1)) + '\n')
images = [OUT / 'frames' / f's{second:.2f}.png' for second in [1.5, 3.3, 4.2, 5.4, 6.9, 8.7, 9.8, 10.6, 13.4, 15.5]]
sheet = Image.new('RGB', (1200, 5 * 365), '#f8faf6')
draw = ImageDraw.Draw(sheet)
for index, file in enumerate(images):
    x, y = index % 2 * 600, index // 2 * 365
    with Image.open(file) as image:
        sheet.paste(image.resize((600, 338), Image.Resampling.LANCZOS), (x, y))
    draw.text((x + 12, y + 343), file.stem.removeprefix('s') + ' sec', fill='#24392e')
sheet.save(OUT / 'contact.jpg', quality=92)
print('Two MP4 versions, audio stems, poster, subtitles and review sheet are ready.')
