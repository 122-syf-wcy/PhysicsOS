"""Validate encoded review deliverables, rather than relying on the browser preview."""
import hashlib
import json
import subprocess
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
OUT = ROOT / (sys.argv[1] if len(sys.argv) > 1 else 'out/v1')
EXPECTED = json.loads((ROOT / 'timeline.json').read_text())


def call(args):
    return subprocess.run(args, check=True, capture_output=True)


def measure(path):
    result = call(['ffmpeg', '-hide_banner', '-i', str(path), '-af', 'loudnorm=I=-16:TP=-1.8:LRA=11:print_format=json', '-f', 'null', '-']).stderr.decode()
    return json.JSONDecoder().raw_decode(result[result.rfind('{'):])[0]


records = []
for name in ['sample.mp4', 'sample-nobgm.mp4']:
    path = OUT / name
    probe = json.loads(call(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(path)]).stdout)
    video = next(stream for stream in probe['streams'] if stream['codec_type'] == 'video')
    audio = next(stream for stream in probe['streams'] if stream['codec_type'] == 'audio')
    call(['ffmpeg', '-v', 'error', '-i', str(path), '-f', 'null', '-'])
    black = call(['ffmpeg', '-hide_banner', '-i', str(path), '-an', '-vf', 'blackdetect=d=0.04:pix_th=0.05:pic_th=0.98', '-f', 'null', '-']).stderr.decode()
    video_hash = call(['ffmpeg', '-v', 'error', '-i', str(path), '-map', '0:v:0', '-c:v', 'copy', '-f', 'hash', '-hash', 'sha256', '-']).stdout.decode().strip()
    meter = measure(path)
    pixel = call(['ffmpeg', '-v', 'error', '-ss', '12', '-i', str(path), '-vf', 'crop=2:2:600:40,format=rgb24', '-frames:v', '1', '-f', 'rawvideo', '-']).stdout
    rgb = np.frombuffer(pixel, dtype=np.uint8).reshape((-1, 3)).mean(axis=0).tolist()
    passed = (
        video['width'] == 1920 and video['height'] == 1080
        and video['codec_name'] == 'h264' and video['pix_fmt'] == 'yuv420p'
        and video['r_frame_rate'] == '60/1'
        and int(video['nb_frames']) == round(EXPECTED['duration'] * 60)
        and abs(float(video['duration']) - EXPECTED['duration']) < 1 / 60
        and audio['codec_name'] == 'aac' and audio['sample_rate'] == '48000'
        and abs(float(audio['duration']) - float(video['duration'])) < 1 / 60
        and -18 <= float(meter['input_i']) <= -14
        and float(meter['input_tp']) <= -1
        and 'black_start:' not in black
        and max(abs(a - b) for a, b in zip(rgb, [248, 250, 246])) <= 3
    )
    records.append({
        'file': name, 'passed': passed, 'duration': float(probe['format']['duration']),
        'videoDuration': video['duration'], 'audioDuration': audio['duration'],
        'frames': int(video['nb_frames']), 'fps': video['r_frame_rate'],
        'dimensions': [video['width'], video['height']], 'pixelFormat': video['pix_fmt'],
        'colorSpace': video.get('color_space'), 'colorRange': video.get('color_range'),
        'audioCodec': audio['codec_name'], 'audioSampleRate': audio['sample_rate'],
        'loudnessLUFS': float(meter['input_i']), 'truePeakDbTP': float(meter['input_tp']),
        'decodedPaperRGB': rgb, 'blackIntervalsDetected': 'black_start:' in black,
        'fullDecode': True, 'videoBitstreamHash': video_hash,
        'sizeBytes': path.stat().st_size, 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
    })
    print(json.dumps({key: records[-1][key] for key in ['file', 'passed', 'duration', 'loudnessLUFS', 'truePeakDbTP', 'sizeBytes']}, ensure_ascii=False), flush=True)
identical_picture = records[0]['videoBitstreamHash'] == records[1]['videoBitstreamHash']
result = {'passed': all(record['passed'] for record in records) and identical_picture, 'identicalPictureInBothVersions': identical_picture, 'deliverables': records}
(OUT / 'verify.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
if not result['passed']:
    sys.exit('Media verification failed; inspect verify.json')
print('Encoded media verification passed.')
