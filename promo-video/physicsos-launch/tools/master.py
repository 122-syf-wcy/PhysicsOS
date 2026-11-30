"""Calibrate an already-muxed AAC only when the library's true-peak guard left it too quiet.

Keep the picture bitstream. Never replace the batch's file until the candidate
passes both measured loudness and true peak; the original mix remains untouched.
"""
import json
import math
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def run(args):
    return subprocess.run(args, check=True, capture_output=True, text=True, timeout=180)


def measure(path):
    result = run(['ffmpeg', '-hide_banner', '-nostdin', '-nostats', '-i', str(path),
                  '-vn', '-af', 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json', '-f', 'null', '-'])
    data = json.loads(re.findall(r'\{\s*"input_i".*?\}', result.stderr, re.S)[-1])
    values = dict(lufs=float(data['input_i']), true_peak=float(data['input_tp']))
    if not all(math.isfinite(x) for x in values.values()):
        raise ValueError('The encoded audio is not measurable')
    return values


def main():
    path = Path(sys.argv[1]).resolve()
    before = measure(path)
    report = dict(before=before, attempts=[], after=before, changed=False)
    if -15 <= before['lufs'] <= -13 and before['true_peak'] <= -1:
        print(f'{path.name}: encoded audio already meets the target')
    else:
        if before['lufs'] >= -15 or before['true_peak'] > -1:
            raise ValueError(f'Mix needs correction before gain calibration: {before}')
        gain = min(-14 - before['lufs'], -1.25 - before['true_peak'])
        if before['lufs'] + gain < -14.95:
            raise ValueError(f'Not enough measured peak headroom for calibration: {before}')
        with tempfile.TemporaryDirectory(prefix='.master-', dir=path.parent) as temp:
            for attempt in range(3):
                candidate = Path(temp) / f'candidate-{attempt}.mp4'
                run(['ffmpeg', '-hide_banner', '-nostdin', '-loglevel', 'error', '-n', '-i', str(path),
                     '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy',
                     '-af', f'volume={gain:.4f}dB:precision=double', '-c:a', 'aac', '-b:a', '320k',
                     '-ar', '48000', '-movflags', '+faststart', '-shortest', str(candidate)])
                after = measure(candidate)
                report['attempts'].append(dict(gain_db=gain, **after))
                if -14.95 <= after['lufs'] <= -13 and after['true_peak'] <= -1:
                    os.replace(candidate, path)
                    report.update(after=after, changed=True)
                    print(f"{path.name}: +{gain:.2f} dB, measured {after['lufs']:.2f} LUFS / {after['true_peak']:.2f} dBTP; picture copied")
                    break
                gain -= max(.1, after['true_peak'] + 1.1)
            else:
                raise ValueError(f'Calibration did not pass; original retained: {report}')
    path.with_suffix('.mastering.json').write_text(json.dumps(report, indent=2) + '\n')


if __name__ == '__main__':
    main()
