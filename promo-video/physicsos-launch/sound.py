"""Sound for 《别背了，做一遍》: narration, the F-major sampled score, and picture-led effects.

    FILM_OUT=out/v3/audio-check <Lemo-Opuscar Python> sound.py

vo/schedule.json is the sole timing authority (100 BPM / 58.8 s for v3). Use its events directly;
we do not read the picture's redundant events.json export. Original narration WAVs stay untouched.
Writes mix.wav, mix_novoice.wav and the three stems to FILM_OUT (default: HERE/out).
All samples must already be local; missing libraries fail rather than download.
"""
import json, os, sys
import numpy as np
import soundfile as sf
from scipy.ndimage import uniform_filter1d
from scipy.signal import fftconvolve

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.environ.get('FILM_OUT', os.path.join(HERE, 'out'))
LIB = os.environ.get('LEMO_LIB', os.path.expanduser('~/lemo-opuscar'))
os.environ['LEMO_FETCH'] = '0'
sys.path.insert(0, LIB)
from core.audio import sampler as S          # real sampled instruments (CC0 / CC BY)
from core.audio import sfx as X
from core.audio.sfx import SR, add

rng = np.random.default_rng(20261113)
S.seed(20261113)

with open(os.path.join(HERE, 'vo/schedule.json'), encoding='utf-8') as f:
    schedule = json.load(f)
BEAT, BAR, T0, DUR = (schedule[k] for k in ('beat', 'bar', 'musicStart', 'duration'))
VO, CUES, EVENTS = (schedule[k] for k in ('vo', 'cues', 'events'))
if not (np.isclose(BEAT * schedule['bpm'], 60) and np.isclose(BAR, 4 * BEAT)
        and np.isclose(DUR * schedule['fps'], schedule['frames'])):
    raise ValueError('schedule tempo, duration and frame count disagree')
N = int(round(DUR * SR))
bar = lambda b, k=1: T0 + (b - 1) * BAR + (k - 1) * BEAT
SCREEN, END = CUES['screenOn'], CUES['end']
WARM_BAR = int(round((CUES['enterStart'] - T0) / BAR)) + 1
if not np.isclose(bar(WARM_BAR), CUES['enterStart']):
    raise ValueError('enterStart must be on the scheduled music grid')
for e in EVENTS:
    if e['type'] not in {'cut', 'word', 'screen', 'push', 'turn', 'click', 'check', 'count', 'bell', 'slide'}:
        raise ValueError(f"unsupported schedule event: {e['type']}")
    if not (0 <= e['t'] < DUR and 0 <= e.get('dur', 0) <= DUR - e['t']):
        raise ValueError(f'event outside the schedule: {e}')

# ───────────────────────── narration ─────────────────────────
vo = np.zeros((N, 2), np.float32)
env_vo = np.zeros(N, np.float32)                       # hold ducking through each line's natural pauses
vo_stats = []
voice_target = 10 ** (-20.5 / 20)
for line in VO:
    x, sr = sf.read(os.path.join(HERE, 'vo', f"{line['id']}.wav"), dtype='float32')
    if sr != SR or x.ndim != 1 or abs(len(x) / sr - line['dur']) > 1 / SR:
        raise ValueError(f"{line['id']}: WAV format/duration disagrees with schedule")
    i = int(line['t'] * SR)
    if i < 0 or i + len(x) > N:
        raise ValueError(f"{line['id']}: narration would be truncated")
    x = X.hp(x, 75).astype(np.float32)
    spoken = np.zeros(len(x), bool)
    for _, start, end in line['words']:                # word times are local, only used to measure level
        spoken[max(0, round(start * SR)):min(len(x), round(end * SR))] = True
    if not spoken.any():
        raise ValueError(f"{line['id']}: no spoken interval for normalization")
    level = float(np.sqrt(np.mean(x[spoken] ** 2)))
    if level < 1e-7:
        raise ValueError(f"{line['id']}: silent narration")
    gain = voice_target / level
    x *= gain
    x = X.compress(x, thr=.16, ratio=2.0, att=.003, rel=.09).astype(np.float32)
    x *= voice_target / max(1e-9, np.sqrt(np.mean(x[spoken] ** 2)))
    x = X.limit(x, .68).astype(np.float32)              # catch isolated plosives, not a noise gate
    add(vo, x, line['t'], 1.0, 0.0)
    env_vo[max(0, i - int(.05 * SR)):min(N, i + len(x) + int(.12 * SR))] = 1
    vo_stats.append((line['id'], 20 * np.log10(np.abs(x).max()), 20 * np.log10(np.sqrt(np.mean(x[spoken] ** 2)))))
k = int(.09 * SR)
window = np.hanning(2 * k)
env_vo = np.clip(fftconvolve(env_vo, window / window.sum(), 'same'), 0, 1).astype(np.float32)

# ───────────────────────── score ─────────────────────────
# F major, one chord a bar: F(add9) | C/E | Dm7 | Bb(add9); C/E leads into the final F.
CHORDS = [
    dict(bass='F2', fifth='C3', piano=['A3', 'C4', 'F4', 'G4'], arp=['F4', 'A4', 'C5', 'G4', 'A4', 'C5', 'F5', 'C5']),
    dict(bass='E2', fifth='C3', piano=['G3', 'C4', 'E4', 'G4'], arp=['E4', 'G4', 'C5', 'G4', 'E4', 'G4', 'C5', 'D5']),
    dict(bass='D2', fifth='A2', piano=['A3', 'C4', 'D4', 'F4'], arp=['D4', 'F4', 'A4', 'C5', 'F4', 'A4', 'C5', 'A4']),
    dict(bass='Bb1', fifth='F2', piano=['F3', 'Bb3', 'C4', 'D4'], arp=['Bb3', 'D4', 'F4', 'C5', 'D4', 'F4', 'Bb4', 'F4']),
]
chord = lambda b: CHORDS[1 if bar(b) + BAR >= END else (b - WARM_BAR) % 4]
notes = []                                             # (t, instrument, pitch, dur, vel, pan, gain)
LEAD = .012                                            # physical sample attack, not a rhythmic offset
def n(t, inst, pitch, dur, vel, pan=0.0, gain=1.0): notes.append((max(0, t - LEAD), inst, pitch, dur, float(np.clip(vel, .05, 1)), pan, gain))
human = lambda amount=.006: float(rng.normal(0, amount))  # milliseconds of feel stay independent of tempo

def drums(b, level):
    """The original groove, in beats: 'full' | 'light' | 'drive' (hats and soft claps)."""
    t = bar(b)
    if level in ('full', 'drive'):
        for k_, v in ((0, .78), (1.5, .34), (2, .7)): n(t + k_ * BEAT, 'cajon', 'bass', None, v, 0, .9)
        for k_ in (1, 3): n(t + k_ * BEAT + human(), 'cajon', 'slap', None, .56, .08, .62)
        for i in range(8): n(t + i * BEAT / 2 + human(.004), 'shaker', 'down' if i % 2 == 0 else 'up', None, .5 if i % 2 == 0 else .34, -.25, .78)
    if level == 'drive':
        for i in range(16): n(t + i * BEAT / 4 + human(.003), 'hihat', 'closed', None, .34 if i % 4 == 0 else .2, .3, .5)
        for k_ in (1, 3): n(t + k_ * BEAT, 'claps', 'group', None, .42, -.05, .32)
    if level == 'light':
        for k_, v in ((0, .6), (2, .5)): n(t + k_ * BEAT, 'cajon', 'bass', None, v, 0, .8)
        n(t + 3 * BEAT + human(), 'cajon', 'tone', None, .38, .1, .5)
        for i in (1, 3, 5, 7): n(t + i * BEAT / 2 + human(.004), 'shaker', 'up', None, .3, -.25, .62)

def harmony(b, level):
    t, c = bar(b), chord(b)
    # double bass; all held lengths and rhythmic offsets are beat proportions
    if level in ('full', 'drive'):
        n(t, 'jazz_bass', c['bass'], 1.24 * BEAT, .78, 0, .95); n(t + 1.5 * BEAT, 'jazz_bass', c['bass'], .4 * BEAT, .55, 0, .9)
        n(t + 2 * BEAT, 'jazz_bass', c['fifth'], .84 * BEAT, .66, 0, .9); n(t + 3 * BEAT, 'jazz_bass', c['bass'], .6 * BEAT, .6, 0, .9)
    else:
        n(t, 'jazz_bass', c['bass'], 1.8 * BEAT, .7, 0, .9); n(t + 2 * BEAT, 'jazz_bass', c['fifth'], 1.4 * BEAT, .55, 0, .85)
    # piano: (beat offset, velocity, held beats)
    hits = {'full': ((0, .58, 1.7), (1.5, .4, .7), (3, .36, .8)), 'drive': ((0, .62, 1.7), (1.5, .44, .7), (3, .42, .8)), 'light': ((0, .42, 3),)}[level]
    for k_, v, d in hits:
        for j, p in enumerate(c['piano']): n(t + k_ * BEAT + j * .006, 'piano', p, d * BEAT, v - .03 * j, -.18 + .12 * j, .6)
    # keep the marimba colour, but leave space while the experiment is explained
    for i, p in enumerate(c['arp']):
        if level == 'light' and i % 2: continue
        v = (.56 if i % 2 == 0 else .44) * {'full': 1, 'drive': 1.05, 'light': .8}[level]
        n(t + i * BEAT / 2 + human(.004), 'marimba', p, BEAT, v, .22 if i % 2 else -.1, .62)

# Opening: a sparse pulse and bowed air, not a build to an unrelated action.
for i, at in enumerate(np.arange(T0, SCREEN, 2 * BEAT)):
    n(at, 'woodblock', 'a' if i % 2 == 0 else 'b', None, .24 + .012 * i, -.15 if i % 2 == 0 else .15, .3)
n(bar(1), 'vibraphone_bowed', 'C4', 3 * BAR, .28, -.2, .34)
n(bar(2), 'vibraphone_bowed', 'G4', 2 * BAR, .24, .2, .3)
n(bar(3), 'vibraphone_bowed', 'F5', BAR, .2, 0, .25)
for b in range(1, WARM_BAR): n(bar(b), 'jazz_bass', 'F2', 2.8 * BEAT, .38, 0, .5)
for j, p in enumerate(CHORDS[0]['piano']): n(SCREEN + j * .006, 'piano', p, 1.5 * BEAT, .42 - .02 * j, -.18 + .12 * j, .45)

LEVEL = {}
for b in range(WARM_BAR, int(np.ceil((END - T0) / BAR)) + 1):
    at = bar(b)
    if CUES['centre'] <= at < CUES['classroom'] - BEAT / 2:
        level = 'drive'
    elif at < CUES['enterEnd'] or CUES['recap'] <= at < CUES['checks'] - BEAT:
        level = 'full'
    else:
        level = 'light'
    LEVEL[b] = level
    drums(b, level); harmony(b, level)

# The same small vibraphone phrases, only in the warm/full and catalogue bars.
def tune(b, phrase, vel=.38, inst='vibraphone_hard', gain=.42):
    for k_, p, d in phrase: n(bar(b) + k_ * BEAT, inst, p, d * BEAT, vel, .28, gain)
melodies = [('A5', 'C6', 'G5'), ('E5', 'G5', 'C6'), ('F5', 'A5', 'C6'), ('F5', 'D6', 'C6')]
for b, level in LEVEL.items():
    if level in ('full', 'drive'):
        pitches = melodies[(b - WARM_BAR) % 4]
        tune(b, [(1, pitches[0], .9), (2, pitches[1], .9), (3, pitches[2], 1.8)], .4 if level == 'drive' else .38)
for i, p in enumerate(['C5', 'D5', 'F5', 'G5', 'A5', 'C6']):
    n(CUES['centre'] - 1.5 * BEAT + i * BEAT / 4, 'vibraphone_hard', p, .6 * BEAT, .28 + .015 * i, .2, .28)
notes = [note for note in notes if note[0] < END - LEAD]  # no groove attacks after the end-card cut

# End card: resolve to F, then leave the entire last line and its 2.49-second tail intact.
for j, (p, v) in enumerate((('F1', .48), ('F2', .54), ('C3', .46), ('A3', .44), ('C4', .42), ('F4', .4), ('G4', .38), ('A4', .38))):
    n(END + j * .012, 'piano', p, 8 * BEAT, v, -.3 + .08 * j, .66)
n(END, 'sus_cymbal', 'hit', None, .2, 0, .16)
for p, pan in (('F3', -.3), ('C4', .3), ('A4', -.15), ('G4', .15)):
    n(END + BEAT / 6, 'vibraphone_bowed', p, DUR - END - 2 * BEAT, .3, pan, .4)
for k_, p in ((4, 'A5'), (6, 'C6'), (8, 'G5')): n(END + k_ * BEAT, 'marimba', p, 2 * BEAT, .32, .2, .36)
for e in EVENTS:
    if e['type'] == 'bell':
        for j, p in enumerate(('F2', 'C3', 'A3', 'F4')): n(e['t'] + .02 * j, 'piano', p, 3.2 * BEAT, .34, -.2 + .12 * j, .45)

USED = {note[1] for note in notes} | {'glockenspiel', 'vibraphone', 'sus_cymbal', 'piano', 'marimba'}
S.ensure(sorted(USED), fetch=False)
music = S.render(notes, dur=N / SR, master=False)[:N].astype(np.float32)
if len(music) < N: music = np.pad(music, ((0, N - len(music)), (0, 0)))
music = S.room(music, size=.34, mix=.13).astype(np.float32)
# Keep the original presence/air treatment, so the sampled score reads at low level.
for c in range(2): music[:, c] += (.32 * X.bp(music[:, c], 1500, 4500) + .7 * X.hp(music[:, c], 5000)).astype(np.float32)

swell = S.chord('piano', ['F3', 'A3', 'C4', 'G4'], 2 * BEAT, .35)
swell = swell[::-1].copy(); swell *= np.linspace(0, 1, len(swell)) ** 1.6; swell[-int(.01 * SR):] *= np.linspace(1, 0, int(.01 * SR))
add(music, swell.astype(np.float32), SCREEN - len(swell) / SR, .16, 0)
roll = S.hit('sus_cymbal', 'roll', .24)[:int(2 * BEAT * SR)]; roll = roll * np.linspace(0, 1, len(roll)) ** 2
add(music, roll.astype(np.float32), END - len(roll) / SR, .14, 0)

# Section energy follows the cues, not obsolete shot names. Normalize BEFORE voice ducking.
t = np.arange(N) / SR
ride = np.interp(t, [0, SCREEN - BEAT / 2, SCREEN, CUES['enterStart'], CUES['enterEnd'], CUES['enterEnd'] + BEAT / 2,
                     CUES['recap'], CUES['checks'], CUES['centre'] - BEAT / 2, CUES['centre'], CUES['wallStart'],
                     CUES['count'], CUES['classroom'], CUES['home'], END, END + 2 * BEAT, DUR - BEAT, DUR],
                    [.7, .7, .95, 1, 1, .7, .82, .72, .72, 1.05, 1.12, 1.12, .9, .8, .88, .75, .45, .45]).astype(np.float32)
duck = (1 - .58 * env_vo).astype(np.float32)            # about -7.5 dB under speech, no intra-line pumping
music *= ride[:, None]

# ───────────────────────── effects ─────────────────────────
fx = np.zeros((N, 2), np.float32)
def tick(v=1.0, pitch=1.0): return X.click(pitch, v).astype(np.float32)
def cue_hit(x, at, gain, pan=0.0):
    """Place the 10-ms energy peak on the visual cue, compensating the source's attack only."""
    x = np.asarray(x, np.float32)
    peak = int(np.argmax(uniform_filter1d(x * x, size=int(.01 * SR))))
    add(fx, x, at - peak / SR, gain, pan)

soft_index = 0
for e in EVENTS:
    kind, at = e['type'], e['t']
    if kind == 'cut':
        if e.get('name') == 'end': continue             # the score already resolves here
        cue_hit(X.whoosh(BEAT / 2), at, .065 if e.get('name') in ('catalogue', 'subjects') else .045, rng.uniform(-.25, .25))
    elif kind == 'word':
        if e.get('soft'):
            p = ('F4', 'A4', 'C5', 'F5')[soft_index % 4]; soft_index += 1
            cue_hit(S.note('marimba', p, .6 * BEAT, .32), at, .2, .15)
        else:
            cue_hit(X.thump(.32, 100), at, .32)
    elif kind == 'screen':
        cue_hit(tick(.4, .95), at, .22, .1)
        cue_hit(S.note('vibraphone', 'F5', BEAT, .3), at, .2, -.1)
    elif kind in ('push', 'turn'):
        w = X.whoosh(e['dur'])
        w = X.bp(w, 180 if kind == 'push' else 300, 1800 if kind == 'push' else 3000) * np.hanning(len(w))
        add(fx, X.norm(w, .35).astype(np.float32), at, .14 if kind == 'push' else .18, -.12)
    elif kind == 'slide':                              # exactly the candle/screen motion window, no invented ticks
        w = X.bp(X.brown(e['dur']), 200, 1800)
        w *= np.hanning(len(w))
        add(fx, X.norm(w, .32).astype(np.float32), at, .14, .14)
    elif kind == 'click':
        cue_hit(tick(.45, 1.08), at, .32, .1)
    elif kind == 'check':
        cue_hit(S.note('glockenspiel', 'F6', .75 * BEAT, .32), at, .2, .15)
    elif kind == 'count':
        cue_hit(S.chord('marimba', ['F4', 'C5'], BEAT, .36), at, .22)
        cue_hit(X.thump(.25, 90), at, .24)
    elif kind == 'bell':
        cue_hit(S.note('glockenspiel', 'C6', 2 * BEAT, .36, release=1.5), at, .22, -.15)
        cue_hit(S.note('vibraphone', 'F5', 2 * BEAT, .34, release=1.5), at, .18, .15)

# ───────────────────────── mix ─────────────────────────
def rms_gain(x, target_rms_db):                         # plain active RMS, not LUFS
    m = np.abs(x).max(axis=1) > 1e-4; r = np.sqrt((x[m] ** 2).mean()) if m.any() else 1e-9
    return 10 ** ((target_rms_db - 20 * np.log10(r)) / 20)
music *= rms_gain(music, -25.5)
fx *= .9
# Fade every deliverable INSIDE its exact duration, never in discarded padding after it.
fade = np.ones(N, np.float32)
fade_n = int(round(1.2 * BEAT * SR))
fade[-fade_n:] = np.linspace(1, 0, fade_n) ** 1.5
for stem in (vo, music, fx): stem *= fade[:, None]
music_noduck = music.copy()
music *= duck[:, None]
mix = vo + music + fx
novoice = music_noduck + fx                             # independent of the narration/duck envelope
for c in range(2):
    mix[:, c] = X.limit(mix[:, c], .93)
    # Without speech the sparse score has a much higher crest factor. Tame its attacks
    # before delivery loudness normalization, instead of clipping the encoded peaks.
    novoice[:, c] = X.limit(X.compress(novoice[:, c], thr=.06, ratio=3.0, att=.002, rel=.12), .9)
os.makedirs(OUT, exist_ok=True)
db = lambda x: 20 * np.log10(max(1e-9, np.sqrt((x ** 2).mean())))
for name, x in (('mix', mix), ('mix_novoice', novoice), ('stem_vo', vo), ('stem_music', music), ('stem_sfx', fx)):
    if x.shape != (N, 2) or not np.isfinite(x).all() or np.abs(x).max() >= 1:
        raise ValueError(f'{name}: invalid length, non-finite samples or clipping')
    sf.write(os.path.join(OUT, f'{name}.wav'), x, SR, subtype='PCM_24')
    print(f'{name}: {len(x) / SR:.6f}s / {len(x)} samples, peak {20 * np.log10(max(1e-9, np.abs(x).max())):.2f} dBFS, RMS {db(x):.2f} dBFS')
for ident, peak, rms in vo_stats: print(f'{ident}: balanced peak {peak:.2f} dBFS, spoken RMS {rms:.2f} dBFS')
voice_end = max(line['t'] + line['dur'] for line in VO)
print(f'Last voice ends {voice_end:.6f}s; tail {DUR - voice_end:.6f}s; final fade {DUR - fade_n / SR:.3f}–{DUR:.3f}s. Output: {OUT}')
print('\n'.join(S.credits(sorted(USED))))
