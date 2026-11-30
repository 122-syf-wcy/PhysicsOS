"""Export schedule.subtitles unchanged to FILM_OUT/physicsos-launch.srt.

FILM_OUT defaults to the film's out directory. --schedule can select a batch's
inputs/schedule.json instead of the current vo/schedule.json. Stdlib only.
"""
import argparse
import json
import os
import sys
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAME = 'physicsos-launch'


def seconds(value):
    try:
        value = Decimal(str(value))
    except InvalidOperation as exc:
        raise ValueError('timestamp must be numeric') from exc
    if not value.is_finite() or value < 0:
        raise ValueError('timestamp must be finite and nonnegative')
    return value


def milliseconds(value):
    return int((seconds(value) * 1000).quantize(Decimal('1'), rounding=ROUND_HALF_UP))


def stamp(value):
    # Round the TOTAL milliseconds first, so 59.9996 becomes 00:01:00,000.
    total, ms = divmod(milliseconds(value), 1000)
    total, sec = divmod(total, 60)
    hour, minute = divmod(total, 60)
    return f'{hour:02d}:{minute:02d}:{sec:02d},{ms:03d}'


def render_srt(schedule):
    if not isinstance(schedule, dict):
        raise ValueError('expected the object schedule schema with subtitles')
    duration = seconds(schedule['duration'])
    cards = schedule['subtitles']
    if duration <= 0 or not isinstance(cards, list) or not cards:
        raise ValueError('a positive duration and nonempty subtitles list are required')
    blocks, previous_end = [], Decimal(0)
    for index, card in enumerate(cards, 1):
        start, end = seconds(card['t']), seconds(card['end'])
        text = card['text']
        if not previous_end <= start < end <= duration:
            raise ValueError(f'subtitle {index}: invalid, overlapping or out-of-range interval')
        if milliseconds(end) <= milliseconds(start):
            raise ValueError(f'subtitle {index}: interval collapses at millisecond precision')
        if not isinstance(text, str) or '\r' in text or any(not line.strip() for line in text.split('\n')):
            raise ValueError(f'subtitle {index}: text must be nonempty without blank lines')
        blocks.append(f'{index}\n{stamp(start)} --> {stamp(end)}\n{text}\n\n')
        previous_end = end
    return ''.join(blocks)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--schedule', type=Path, default=ROOT / 'vo/schedule.json')
    args = parser.parse_args()
    try:
        schedule = json.loads(args.schedule.read_text(encoding='utf-8'))
        content = render_srt(schedule)
        out = Path(os.environ.get('FILM_OUT') or ROOT / 'out').expanduser().resolve()
        out.mkdir(parents=True, exist_ok=True)
        target = out / f'{NAME}.srt'
        target.write_text(content, encoding='utf-8')
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(f'srt: {exc}', file=sys.stderr)
        return 1
    print(f"{len(schedule['subtitles'])} cards → {target}")
    return 0


if __name__ == '__main__':
    sys.exit(main())
