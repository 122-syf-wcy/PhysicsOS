"""One timing source for 《别背了，做一遍》: picture, voice, captions and sound.

Use the selected readings as they are. gaps.json measures word-to-word silence,
not silence to append after a WAV. Nothing here regenerates or stretches a voice.
"""
import hashlib
import json
import math
import re
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FPS, BPM = 30, 100
BEAT = 60 / BPM


def load(name):
    return json.loads((ROOT / name).read_text())


def frame(t):
    return round(math.ceil(t * FPS - 1e-7) / FPS, 6)


def beat(t):
    return round(math.ceil(t / BEAT - 1e-7) * BEAT, 6)


def main():
    script = load('lines.json')
    words, gaps = load('vo/words.json'), load('vo/gaps.json')
    lines, previous_end = [], 0
    for paragraph in script['paragraphs']:
        start = BEAT if not lines else beat(previous_end + .4)
        previous = None
        for source in paragraph['lines']:
            ident = source['id']
            with wave.open(str(ROOT / 'vo' / f'{ident}.wav')) as wav:
                assert wav.getframerate() == 48000 and wav.getnchannels() == 1, ident
                duration = wav.getnframes() / wav.getframerate()
            local = [[text, max(0, min(a, duration)), max(0, min(b, duration))]
                     for text, a, b in words[ident]]
            assert local and all(0 <= a <= b <= duration for _, a, b in local), ident
            if previous:
                start = frame(max(previous_end, previous['t'] + previous['words'][-1][2]
                                  + gaps[previous['id']] - local[0][1]))
            line = dict(id=ident, t=start, dur=round(duration, 6),
                        text=source.get('show', source['text']), spoken=source['text'], words=local)
            lines.append(line)
            previous, previous_end = line, start + duration

    by_id = {line['id']: line for line in lines}

    def word(ident, phrase, end=False):
        line = by_id[ident]
        text = ''.join(w[0] for w in line['words'])
        index = text.index(phrase)
        offset = 0
        for token, a, b in line['words']:
            target = index + len(phrase) - 1 if end else index
            if offset <= target < offset + len(token):
                return round(line['t'] + (b if end else a), 6)
            offset += len(token)
        raise ValueError((ident, phrase))

    at = lambda ident: by_id[ident]['t']
    end = lambda ident: by_id[ident]['t'] + by_id[ident]['dur']
    cues = dict(
        stop=word('v03', '别背了'),
        screenOn=word('v03', '打开'),
        enterStart=10.2, enterEnd=12.6,
        turnStart=word('v04', '拖'), turnEnd=word('v04', '旋转', True),
        smallStart=at('v05'), smallImage=word('v05', '倒立'),
        candleStart=word('v06', '挪近'), candleEnd=word('v06', '像就'),
        screenStart=word('v06', '光屏'), screenEnd=word('v06', '像变大'),
        virtualStart=word('v07', '挪'), virtualEnd=word('v07', '以内', True),
        virtualWord=word('v07', '虚像'),
        recap=frame(end('v07') + .2),
        checks=frame(at('v09') - .25), checksMark=word('v09', '验算'),
        centre=frame(at('v10') - .25), wallStart=frame(at('v10') + 1.8),
        wallEnd=word('v10', '一共'), count=word('v10', '七十六'),
        classroom=frame(end('v10') + .1),
        home=word('v11', '回到家'),
        end=frame(at('v12') - .3), brand=at('v12'),
        openSource=word('v12', '开源'), publicGood=word('v12', '公益'),
        cta=word('v12', '打开'), ctaDone=word('v12', '就能做'),
        url=frame(word('v12', '浏览器')),
    )
    cues['subjects'] = [dict(name=name, t=word('v10', name)) for name in ['力', '热', '光', '电']]
    duration = beat(previous_end + 2.4)
    shots = [
        ('desk', 0), ('lens', cues['enterEnd']), ('recap', cues['recap']),
        ('checks', cues['checks']), ('catalogue', cues['centre']),
        ('subjects', cues['wallStart']), ('count', cues['wallEnd']),
        ('classroom', cues['classroom']), ('home', cues['home']), ('end', cues['end']),
    ]
    shots = [dict(name=name, t=t, end=shots[i + 1][1] if i + 1 < len(shots) else duration)
             for i, (name, t) in enumerate(shots)]

    # Split only at measured clauses; captions and SRT use exactly the same list.
    clauses = {
        'v01': [('一倍焦距分虚实，', None), ('二倍焦距分大小。', '二倍')],
        'v03': [('别背了。', None), ('打开 PhysicsOS，', '打开'), ('把这个实验亲手做一遍。', '把')],
        'v05': [('蜡烛在二倍焦距以外，', None), ('光屏上是个倒立、缩小的像。', '光屏')],
        'v06': [('把蜡烛挪近，像就跑远了；', None), ('光屏跟过去，像变大了。', '光屏')],
        'v07': [('再挪到一倍焦距以内，', None), ('光屏上什么都接不到，', '光屏'), ('这就是虚像。', '这就是')],
        'v10': [('像这样能动手的实验，', None), ('力、热、光、电，一共 76 个。', '力')],
        'v11': [('老师上课能投到大屏上讲，', None), ('回到家，你还能接着做。', '回到家')],
        'v12': [('PhysicsOS，开源、公益。', None), ('打开浏览器，就能做。', '打开')],
    }
    subtitles = []
    for i, line in enumerate(lines):
        parts = clauses.get(line['id'], [(line['text'], None)])
        starts = [line['t'] if anchor is None else word(line['id'], anchor) for _, anchor in parts]
        last = min(line['t'] + line['dur'] + .2, lines[i + 1]['t'] - 1 / FPS if i + 1 < len(lines) else duration)
        for j, ((text, _), start) in enumerate(zip(parts, starts)):
            stop = starts[j + 1] if j + 1 < len(starts) else last
            subtitles.append(dict(id=f"{line['id']}-{j + 1}", t=round(start, 6), end=round(stop, 6), text=text))

    events = [dict(t=s['t'], type='cut', name=s['name']) for s in shots if s['t'] > 0]
    events += [dict(t=cues['stop'], type='word'), dict(t=cues['screenOn'], type='screen'),
               dict(t=cues['enterStart'], type='push', dur=cues['enterEnd'] - cues['enterStart']),
               dict(t=cues['turnStart'], type='turn', dur=cues['turnEnd'] - cues['turnStart']),
               dict(t=cues['checks'], type='click'), dict(t=cues['checksMark'], type='check'),
               dict(t=cues['count'], type='count'), dict(t=cues['ctaDone'], type='bell')]
    for a, b in [('candleStart', 'candleEnd'), ('screenStart', 'screenEnd'), ('virtualStart', 'virtualEnd')]:
        events.append(dict(t=cues[a], type='slide', dur=cues[b] - cues[a]))
    events += [dict(t=s['t'], type='word', soft=True) for s in cues['subjects']]
    events += [dict(t=cues[k], type='word', soft=True) for k in ['openSource', 'publicGood']]
    events.sort(key=lambda e: e['t'])

    # Short, explicit checks catch a missing word, an old caption, or a cropped line before rendering.
    assert [l['id'] for l in lines] == [f'v{i:02}' for i in range(1, 13)]
    assert 55 <= duration <= 66
    assert all(a['t'] + a['dur'] <= b['t'] + 1e-6 for a, b in zip(lines, lines[1:]))
    assert all(0 <= s['t'] < s['end'] <= duration for s in subtitles + shots)
    assert all(a['end'] <= b['t'] + 1e-6 for a, b in zip(subtitles, subtitles[1:]))
    assert all(0 <= e['t'] < duration and e.get('dur', 1) > 0 for e in events)
    compact = lambda text: re.sub(r'[\s，。；、,.]', '', text)
    for line in lines:
        actual = ''.join(s['text'] for s in subtitles if s['id'].startswith(line['id'] + '-'))
        assert compact(actual) == compact(line['text']), (line['id'], actual)

    inputs = ['lines.json', 'vo/words.json', 'vo/gaps.json'] + [f"vo/{line['id']}.wav" for line in lines]
    data = dict(title='别背了，做一遍', width=1920, height=1080, fps=FPS, bpm=BPM, beat=BEAT,
                bar=BEAT * 4, musicStart=.6, duration=duration, frames=round(duration * FPS),
                poster=frame(cues['ctaDone'] + .8), vo=lines, subtitles=subtitles, shots=shots,
                cues=cues, events=events,
                inputs={name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in inputs})
    (ROOT / 'vo/schedule.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')
    print(f"{data['title']} · {duration:.2f}s · {data['frames']} frames · {BPM} BPM · {len(subtitles)} captions")
    for line in lines:
        print(f"  {line['id']}  {line['t']:7.3f} – {line['t'] + line['dur']:7.3f}  {line['text']}")


if __name__ == '__main__':
    main()
