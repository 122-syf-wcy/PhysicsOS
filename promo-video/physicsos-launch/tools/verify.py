"""Verify both finished v3 editions in FILM_OUT (default: the film's out).

Writes verify.json and SHA256SUMS even when media checks fail; exits nonzero on
any failure. Measures the encoded AAC, never adjusts the mix. Requires only
Python's stdlib plus the existing ffprobe/ffmpeg executables.
"""
import hashlib
import json
import math
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path

from srt import NAME, ROOT, milliseconds, render_srt

FPS, FRAMES, DURATION = 30, 1764, 58.8
FRAME = 1 / FPS
EXPECTED = dict(width=1920, height=1080, fps=FPS, frames=FRAMES,
                duration=DURATION, bpm=100)
BLACK_FILTER = 'blackdetect=d=0:pix_th=0.02:pic_th=0.999'


def require(condition, message, errors):
    if not condition:
        errors.append(message)


def number(value):
    try:
        value = float(value)
        return value if math.isfinite(value) else None
    except (ValueError, TypeError):
        return None


def rate(value):
    try:
        return Fraction(value)
    except (ValueError, TypeError, ZeroDivisionError):
        return None


def run(command):
    return subprocess.run(command, capture_output=True, text=True,
                          encoding='utf-8', errors='replace', timeout=600,
                          env={**os.environ, 'LC_ALL': 'C'})


def digest(path):
    sha = hashlib.sha256()
    with path.open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            sha.update(chunk)
    return sha.hexdigest()


def verify_media(path):
    errors = []
    result = dict(passed=False, errors=errors)
    try:
        probe = run(['ffprobe', '-v', 'error', '-count_frames', '-show_entries',
                     'stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,'
                     'r_frame_rate,nb_read_frames,sample_rate,duration,start_time:'
                     'format=duration', '-of', 'json', str(path)])
        if probe.returncode or probe.stderr.strip():
            raise ValueError(f'ffprobe exit {probe.returncode}: {probe.stderr.strip()[-1200:]}')
        metadata = json.loads(probe.stdout)
        video = [s for s in metadata.get('streams', []) if s.get('codec_type') == 'video']
        audio = [s for s in metadata.get('streams', []) if s.get('codec_type') == 'audio']
        if len(video) != 1 or len(audio) != 1:
            raise ValueError(f'expected one video and one audio stream, got {len(video)}/{len(audio)}')
        v, a = video[0], audio[0]
        result.update(video=v, audio=a)
        require(v.get('codec_name') == 'h264' and v.get('pix_fmt') == 'yuv420p',
                'video must be H.264 yuv420p', errors)
        require((v.get('width'), v.get('height')) == (1920, 1080),
                'video must be 1920x1080', errors)
        require(all(rate(v.get(key)) == FPS for key in ('avg_frame_rate', 'r_frame_rate')),
                'average and nominal video rates must both be 30 fps', errors)
        require(str(v.get('nb_read_frames')) == str(FRAMES),
                f'decoded video frame count must be {FRAMES}', errors)
        require(a.get('codec_name') == 'aac' and str(a.get('sample_rate')) == '48000',
                'audio must be AAC at 48000 Hz', errors)

        vd, ad = number(v.get('duration')), number(a.get('duration'))
        vs, aus = number(v.get('start_time')), number(a.get('start_time'))
        duration = number(metadata.get('format', {}).get('duration'))
        require(vd is not None and abs(vd - DURATION) <= 1e-6,
                f'video duration must be {DURATION} s', errors)
        require(duration is not None and abs(duration - DURATION) <= FRAME + 1e-6,
                'container duration must be 58.8 s within one frame', errors)
        delta = abs(vd - ad) if vd is not None and ad is not None else None
        start_delta = abs(vs - aus) if vs is not None and aus is not None else None
        end_delta = abs((vs + vd) - (aus + ad)) if None not in (vs, vd, aus, ad) else None
        result['timing'] = dict(container_duration=duration, av_duration_delta=delta,
                                av_start_delta=start_delta, av_end_delta=end_delta)
        for label, value in (('duration', delta), ('start', start_delta), ('end', end_delta)):
            require(value is not None and value <= FRAME + 1e-6,
                    f'audio/video {label} difference must be <= one frame ({FRAME:.6f} s)', errors)

        # Decode every video frame and audio sample, without -t or -shortest.
        # xerror/explode AND level-tagged stderr catch errors even if a decoder
        # otherwise conceals corruption or ffmpeg would return success.
        decoded = run(['ffmpeg', '-hide_banner', '-nostdin', '-nostats',
                       '-loglevel', 'level+info', '-xerror', '-err_detect', 'explode',
                       '-i', str(path), '-map', '0:v:0', '-map', '0:a:0',
                       '-vf', BLACK_FILTER,
                       '-af', 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json',
                       '-f', 'null', '-'])
        log = decoded.stderr
        decode_errors = [line for line in log.splitlines()
                         if re.search(r'\[(?:error|fatal|panic)\]', line, re.IGNORECASE)]
        result['full_decode_ok'] = decoded.returncode == 0 and not decode_errors
        if not result['full_decode_ok']:
            detail = '\n'.join(decode_errors[:3]) or log[-1200:]
            errors.append(f'full decode failed (exit {decoded.returncode}): {detail}')

        intervals = [dict(start=float(m[0]), end=float(m[1]), duration=float(m[2]))
                     for m in re.findall(r'black_start:(\S+)\s+black_end:(\S+)\s+black_duration:(\S+)', log)]
        result['black_interval_count'] = len(intervals)
        result['black_intervals'] = intervals[:20]
        # d=0 also catches a single black frame; there are no approved black gaps.
        require(not intervals and 'black_start:' not in log,
                'unexpected black frame(s); inspect black_intervals', errors)

        summaries = re.findall(r'\{\s*"input_i"\s*:.*?\}', log, re.DOTALL)
        if not summaries:
            raise ValueError('ffmpeg produced no loudness/true-peak measurement')
        measured = json.loads(summaries[-1])
        loudness, peak = number(measured.get('input_i')), number(measured.get('input_tp'))
        result['loudness'] = dict(integrated_lufs=loudness, true_peak_dbtp=peak)
        require(loudness is not None and -15 <= loudness <= -13,
                f'encoded loudness {loudness} LUFS is outside -14 +/- 1; report before adjusting mux', errors)
        require(peak is not None and peak <= -1,
                f'encoded true peak {peak} dBTP exceeds -1 or is unmeasurable; report before adjusting mux', errors)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
        errors.append(str(exc))
    result['passed'] = not errors
    return result


def main():
    out = Path(os.environ.get('FILM_OUT') or ROOT / 'out').expanduser().resolve()
    out.mkdir(parents=True, exist_ok=True)
    errors = []
    report = dict(passed=False, generated_at=datetime.now(timezone.utc).isoformat(),
                  expected={**EXPECTED, 'subtitles': 22, 'audio_sample_rate': 48000,
                            'integrated_lufs': [-15, -13], 'max_true_peak_dbtp': -1,
                            'black_filter': BLACK_FILTER}, errors=errors)
    try:
        schedule = json.loads((out / 'inputs/schedule.json').read_text(encoding='utf-8'))
        if not isinstance(schedule, dict):
            raise ValueError('schedule snapshot must use the object schema')
        for key, value in EXPECTED.items():
            require(schedule.get(key) == value, f'schedule.{key} must be {value}', errors)
        poster = number(schedule.get('poster'))
        require(poster is not None and 0 <= poster < DURATION
                and abs(poster * FPS - round(poster * FPS)) <= 1e-4,
                'schedule.poster must be an in-range, frame-aligned time', errors)
        expected_srt = render_srt(schedule)
        cards = schedule['subtitles']
        require(len(cards) == 22, f'expected 22 subtitles, got {len(cards)}', errors)
        actual_srt = (out / f'{NAME}.srt').read_text(encoding='utf-8')
        require(actual_srt == expected_srt,
                'SRT text/timing/numbering differs from the schedule snapshot', errors)
        report['subtitles'] = dict(count=len(cards), first_ms=milliseconds(cards[0]['t']),
                                   last_ms=milliseconds(cards[-1]['end']), matches_schedule=actual_srt == expected_srt)
        report['poster_seconds'] = poster
    except (OSError, ValueError, KeyError, TypeError) as exc:
        errors.append(f'schedule/subtitles: {exc}')

    editions = [f'{NAME}.mp4', f'{NAME}-novoice.mp4']
    report['media'] = {name: verify_media(out / name) for name in editions}
    hashes = {}
    for name in editions + ['video.mp4', f'{NAME}.srt', 'poster.jpg', 'inputs/schedule.json', 'inputs/events.json']:
        try:
            path = out / name
            if not path.is_file() or path.stat().st_size == 0:
                raise ValueError('missing or empty')
            hashes[name] = digest(path)
        except (OSError, ValueError) as exc:
            errors.append(f'{name}: {exc}')
    report['sha256'] = hashes
    report['passed'] = not errors and all(media['passed'] for media in report['media'].values())
    target = out / 'verify.json'
    target.write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    checksums = {**hashes, 'verify.json': digest(target)}
    (out / 'SHA256SUMS').write_text(''.join(f'{sha}  {name}\n' for name, sha in checksums.items()), encoding='utf-8')
    for issue in errors:
        print(f'FAIL: {issue}', file=sys.stderr)
    for name, media in report['media'].items():
        for issue in media['errors']:
            print(f'FAIL {name}: {issue}', file=sys.stderr)
    print(f"{'PASS' if report['passed'] else 'FAIL'} → {target}")
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except OSError as exc:
        print(f'verify: {exc}', file=sys.stderr)
        sys.exit(1)
