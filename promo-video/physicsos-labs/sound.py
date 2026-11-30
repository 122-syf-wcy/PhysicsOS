"""Sound for 《不用想象》: narration (Xiaomi MiMo), an original score on sampled instruments, and effects cut to the picture.

    python sound.py            ->  out/mix.wav, out/mix_novoice.wav  (+ out/stem_vo.wav, stem_music.wav, stem_sfx.wav)

Everything is placed from two files the picture also reads: vo/schedule.json (where each line starts) and events.json
(the cues the film page exports: clicks, the collision, cuts …). The score sits on the same grid as the cut:
120 BPM, bars of 2 s, bar 1 at 0.5 s, the two balls meeting on the downbeat of bar 4.
Run with the Lemo-Opuscar library's Python (numpy, scipy, soundfile, soxr, numba).
"""
import json, os, sys
import numpy as np
import soundfile as sf

HERE = os.path.dirname(os.path.abspath(__file__))
LIB = os.environ.get('LEMO_LIB', os.path.expanduser('~/lemo-opuscar'))
sys.path.insert(0, LIB)
from core.audio import sampler as S          # real sampled instruments (CC0 / CC BY)
from core.audio import sfx as X
from core.audio.sfx import SR, add

rng = np.random.default_rng(20261113)
S.seed(20261113)

BEAT, BAR, T0 = 0.5, 2.0, 0.5
bar = lambda b, k=1: T0 + (b - 1) * BAR + (k - 1) * BEAT
EV = json.load(open(os.path.join(HERE, 'events.json')))
DUR = EV['dur']
VO = json.load(open(os.path.join(HERE, 'vo/schedule.json')))
N = int((DUR + 1.0) * SR)
ev = lambda kind: [e for e in EV['ev'] if e['type'] == kind]
IMPACT = ev('impact')[0]['t']
CUTS = {e['name']: e['t'] for e in ev('cut')}
COMMIT = ev('enter')[0]['t']

# ───────────────────────── narration ─────────────────────────
vo = np.zeros((N, 2), np.float32)
env_vo = np.zeros(N, np.float32)                       # where the voice is, for ducking the score
for line in VO:
    x, sr = sf.read(os.path.join(HERE, 'vo', f"{line['id']}.wav"), dtype='float32')
    assert sr == SR and x.ndim == 1
    x = X.hp(x, 75).astype(np.float32)
    add(vo, x, line['t'], 1.0, 0.0)
    i = int(line['t'] * SR); env_vo[max(0, i - int(.05 * SR)): i + len(x) + int(.12 * SR)] = 1
k = int(.09 * SR); env_vo = np.convolve(env_vo, np.hanning(2 * k) / np.hanning(2 * k).sum(), 'same')

# ───────────────────────── score ─────────────────────────
# F major, one chord a bar: F(add9) | C/E | Dm7 | Bb(add9); the last bar before the end card is C/E, the end card lands on F.
CHORDS = [
    dict(bass='F2', fifth='C3', piano=['A3', 'C4', 'F4', 'G4'], arp=['F4', 'A4', 'C5', 'G4', 'A4', 'C5', 'F5', 'C5']),
    dict(bass='E2', fifth='C3', piano=['G3', 'C4', 'E4', 'G4'], arp=['E4', 'G4', 'C5', 'G4', 'E4', 'G4', 'C5', 'D5']),
    dict(bass='D2', fifth='A2', piano=['A3', 'C4', 'D4', 'F4'], arp=['D4', 'F4', 'A4', 'C5', 'F4', 'A4', 'C5', 'A4']),
    dict(bass='Bb1', fifth='F2', piano=['F3', 'Bb3', 'C4', 'D4'], arp=['Bb3', 'D4', 'F4', 'C5', 'D4', 'F4', 'Bb4', 'F4']),
]
chord = lambda b: CHORDS[(b - 4) % 4]
notes = []                                             # (t, instrument, pitch, dur, vel, pan, gain)
LEAD = .012                                             # a sampled attack takes a moment to speak: play everything this much early
def n(t, inst, pitch, dur, vel, pan=0.0, gain=1.0): notes.append((max(0, t - LEAD), inst, pitch, dur, float(np.clip(vel, .05, 1)), pan, gain))
human = lambda amount=.006: float(rng.normal(0, amount))

def drums(b, level):
    """level: 'full' | 'light' | 'stop' (one hit, then air) | 'drive' (full + hats and claps)"""
    t = bar(b)
    if level in ('full', 'drive'):
        for k_, v in ((0, .78), (.75, .34), (1.0, .7)): n(t + k_, 'cajon', 'bass', None, v, 0, .9)
        for k_ in (.5, 1.5): n(t + k_ + human(), 'cajon', 'slap', None, .56, .08, .62)
        for i in range(8): n(t + i * .25 + human(.004), 'shaker', 'down' if i % 2 == 0 else 'up', None, .5 if i % 2 == 0 else .34, -.25, .78)
    if level == 'drive':
        for i in range(16): n(t + i * .125 + human(.003), 'hihat', 'closed', None, .34 if i % 4 == 0 else .2, .3, .5)
        for k_ in (.5, 1.5): n(t + k_, 'claps', 'group', None, .5, -.05, .42)
    if level == 'light':
        for k_, v in ((0, .6), (1.0, .5)): n(t + k_, 'cajon', 'bass', None, v, 0, .8)
        n(t + 1.5 + human(), 'cajon', 'tone', None, .38, .1, .5)
        for i in (1, 3, 5, 7): n(t + i * .25 + human(.004), 'shaker', 'up', None, .3, -.25, .62)
    if level == 'stop':
        n(t, 'cajon', 'bass', None, .85, 0, 1.0); n(t, 'toms', 'low', None, .5, -.1, .5)
        for i in range(2, 8): n(t + i * .25 + human(.004), 'shaker', 'down' if i % 2 == 0 else 'up', None, .3, -.25, .6)
        n(t + 1.5, 'cajon', 'slap', None, .46, .08, .5); n(t + 1.75, 'cajon', 'tone', None, .4, .1, .5)

def harmony(b, level):
    t, c = bar(b), chord(b)
    # double bass
    if level in ('full', 'drive'):
        n(t, 'jazz_bass', c['bass'], .62, .78, 0, .95); n(t + .75, 'jazz_bass', c['bass'], .2, .55, 0, .9)
        n(t + 1.0, 'jazz_bass', c['fifth'], .42, .66, 0, .9); n(t + 1.5, 'jazz_bass', c['bass'], .3, .6, 0, .9)
    else:
        n(t, 'jazz_bass', c['bass'], .9, .7, 0, .9); n(t + 1.0, 'jazz_bass', c['fifth'] if level == 'light' else c['bass'], .7, .55, 0, .85)
    # piano
    hits = {'full': ((0, .58, .85), (.75, .4, .35), (1.5, .36, .4)), 'drive': ((0, .62, .85), (.75, .44, .35), (1.5, .42, .4)), 'light': ((0, .42, 1.5),), 'stop': ((0, .7, 1.2),)}[level]
    for k_, v, d in hits:
        for j, p in enumerate(c['piano']): n(t + k_ + j * .006, 'piano', p, d, v - .03 * j, -.18 + .12 * j, .6)
    # marimba, eighths over the chord
    for i, p in enumerate(c['arp']):
        if level == 'stop' and i < 2: continue
        v = (.56 if i % 2 == 0 else .44) * ({'full': 1, 'drive': 1.05, 'light': .8, 'stop': .8}[level])
        n(t + i * .25 + human(.004), 'marimba', p, .5, v, .22 if i % 2 else -.1, .62)

# intro, bars 1–3: only a pulse, getting closer, and air rising into the collision
for i in range(12):
    n(T0 + i * BEAT, 'woodblock', 'a' if i % 2 == 0 else 'b', None, .26 + .022 * i, -.15 if i % 2 == 0 else .15, .5)
n(bar(1), 'vibraphone_bowed', 'C4', 5.6, .34, -.2, .5); n(bar(2), 'vibraphone_bowed', 'G4', 3.8, .3, .2, .45); n(bar(3), 'vibraphone_bowed', 'F5', 1.9, .26, 0, .4)
n(bar(1), 'jazz_bass', 'F2', 1.6, .5, 0, .7); n(bar(2), 'jazz_bass', 'F2', 1.6, .5, 0, .7); n(bar(3), 'jazz_bass', 'F2', .9, .55, 0, .7); n(bar(3, 3), 'jazz_bass', 'C3', .9, .6, 0, .7)

LEVEL = {4: 'full', 5: 'full', 6: 'light', 7: 'light', 8: 'stop', 9: 'stop', 10: 'stop', 11: 'full', 12: 'full',
         13: 'light', 14: 'light', 15: 'full', 16: 'full', 17: 'light', 18: 'light', 19: 'drive', 20: 'drive', 21: 'drive'}
for b, level in LEVEL.items(): drums(b, level); harmony(b, level)

# the collision: everything comes in on it
for p, v in (('F1', .9), ('F2', .85), ('C3', .6)): n(IMPACT, 'piano', p, 2.2, v, 0, .8)
n(IMPACT, 'gran_cassa', 'hit', None, .8, 0, .9); n(IMPACT, 'clash', 'short', None, .34, .1, .36)
# a small tune on the vibraphone where there is room for one
def tune(b, phrase, vel=.5, inst='vibraphone_hard', gain=.5):
    for k_, p, d in phrase: n(bar(b) + k_, inst, p, d, vel, .28, gain)
tune(4, [(0.5, 'A5', .45), (1.0, 'C6', .45), (1.5, 'G5', .9)]); tune(5, [(0.5, 'E5', .45), (1.0, 'G5', .45), (1.5, 'C6', .9)])
tune(11, [(0.5, 'F5', .45), (1.0, 'D6', .45), (1.5, 'C6', .9)], .42); tune(12, [(0.5, 'A5', .45), (1.0, 'C6', .45), (1.75, 'F6', .7)], .42)
tune(15, [(0.0, 'D6', .4), (0.5, 'F6', .9)], .5); tune(16, [(0.5, 'A5', .45), (1.0, 'C6', .45), (1.5, 'G5', .9)], .4)
tune(19, [(0.5, 'F5', .45), (1.0, 'D6', .45), (1.5, 'C6', .9)], .44); tune(20, [(0.5, 'A5', .45), (1.0, 'C6', .45), (1.5, 'F6', .9)], .44); tune(21, [(0.5, 'G5', .45), (1.0, 'C6', .45), (1.5, 'E6', .4), (1.75, 'G6', .4)], .46)
# into bar 13 and bar 19: a lift; into the end card: a roll
for i, p in enumerate(['C5', 'D5', 'F5', 'G5', 'A5', 'C6']): n(bar(18, 3) + i * .125 + .25, 'vibraphone_hard', p, .3, .36 + .03 * i, .2, .45)
n(bar(21, 3), 'snare2', 'roll', None, .5, 0, .36); n(bar(21, 4), 'toms', 'high', None, .5, .2, .5); n(bar(21, 4) + .25, 'toms', 'low', None, .56, -.2, .55)
# end card, bar 22 on: one warm chord, then single notes that leave room for the voice
END = CUTS['end']
for j, (p, v) in enumerate((('F1', .7), ('F2', .72), ('C3', .6), ('A3', .56), ('C4', .54), ('F4', .52), ('G4', .5), ('A4', .5))): n(END + j * .012, 'piano', p, 5.5, v, -.3 + .08 * j, .78)
n(END, 'gran_cassa', 'hit', None, .6, 0, .7); n(END, 'sus_cymbal', 'hit', None, .3, 0, .3)
for p, pan in (('F3', -.3), ('C4', .3), ('A4', -.15), ('G4', .15)): n(END + .1, 'vibraphone_bowed', p, DUR - END - .6, .34, pan, .5)
for t, p in ((END + 2.0, 'A5'), (END + 3.0, 'C6'), (END + 4.0, 'G5')): n(t, 'marimba', p, 1.0, .4, .2, .5)
BELL = ev('bell')[0]['t']                              # "被看见"
for p, v, pan in (('C6', .5, -.2), ('A6', .44, .2), ('F5', .4, 0)): n(BELL, 'glockenspiel' if p != 'F5' else 'vibraphone', p, 3.0, v, pan, .5)
for j, p in enumerate(('F2', 'C3', 'A3', 'F4')): n(BELL + .02 * j, 'piano', p, 3.2, .42, -.2 + .12 * j, .6)

music = S.render(notes, dur=N / SR, master=False)[:N].astype(np.float32)
if len(music) < N: music = np.pad(music, ((0, N - len(music)), (0, 0)))
music = S.room(music, size=.34, mix=.13).astype(np.float32)
# these instruments are warm and soft on top: open the score up a little (presence and air), so it stays clear at low level
for c in range(2): music[:, c] += (.32 * X.bp(music[:, c], 1500, 4500) + .7 * X.hp(music[:, c], 5000)).astype(np.float32)

# the air before the collision: the last sustained piano chord played backwards, landing on the hit
swell = S.chord('piano', ['F3', 'A3', 'C4', 'G4'], 2.4, .6)
swell = swell[::-1].copy(); swell *= np.linspace(0, 1, len(swell)) ** 1.6; swell[-int(.01 * SR):] *= np.linspace(1, 0, int(.01 * SR))
add(music, swell.astype(np.float32), IMPACT - len(swell) / SR, .5, 0)
cresc = S.hit('sus_cymbal', 'cresc', .5); cresc = cresc[:int(min(len(cresc) / SR, 2.6) * SR)]
peak = int(np.argmax(np.abs(np.convolve(np.abs(cresc), np.ones(2400) / 2400, 'same'))))
add(music, cresc.astype(np.float32), IMPACT - peak / SR, .3, .1)
roll = S.hit('sus_cymbal', 'roll', .4)[:int(1.4 * SR)]; roll = roll * np.linspace(0, 1, len(roll)) ** 2
add(music, roll.astype(np.float32), END - len(roll) / SR, .34, 0)

# level by section, then get out of the voice's way
t = np.arange(N) / SR
ride = np.interp(t, [0, IMPACT - .05, IMPACT, CUTS['lens'], CUTS['lens'] + .3, CUTS['bench'], CUTS['bench'] + .4, COMMIT - .1, COMMIT, CUTS['centre'], END, END + 4, DUR - .4, DUR + .2],
                 [1.5, 1.6, 1.0, 1.0, 1.0, 1.0, .9, .9, .95, 1.0, 1.0, .95, .6, 0]).astype(np.float32)
duck = (1 - .42 * env_vo).astype(np.float32)            # about -4.7 dB under speech
music *= (ride * duck)[:, None]

# ───────────────────────── effects ─────────────────────────
fx = np.zeros((N, 2), np.float32)
def tick(v=1.0, pitch=1.0): return X.click(pitch, v).astype(np.float32)
pan_of = {'click': .0}
for e in ev('click'): add(fx, tick(.6, 1.22), e['t'] - .004, .78 if e['t'] > CUTS['centre'] + .1 else .56, .12)     # the chips have a full band to cut through
for i, e in enumerate(ev('key')): add(fx, tick(.5, .86 + .05 * i), e['t'] - .004, .52, .2)
# Enter: the key, and a soft confirmation in the key of the score
add(fx, tick(.6, .8), COMMIT - .004, .5, .2)
add(fx, S.note('glockenspiel', 'F6', 1.2, .5).astype(np.float32), COMMIT, .34, .25); add(fx, S.note('glockenspiel', 'C7', 1.2, .44).astype(np.float32), COMMIT + .09, .28, .3)
# the two balls: a glide on the air track, then the knock
for e in ev('roll'):
    d = e['dur']; x = X.bp(X.brown(d), 90, 520) * np.linspace(.1, 1, int(round(d * SR))) ** 1.5; x *= 1 + .25 * np.sin(2 * np.pi * 9 * np.arange(len(x)) / SR)
    add(fx, X.norm(x, .5).astype(np.float32), e['t'], .32, 0)
knock = X.clack(.78, 1.0) + .8 * np.pad(X.clack(1.05, .8), (int(.004 * SR), 0))[:len(X.clack(.78, 1.0))]
add(fx, X.norm(knock, .9).astype(np.float32), IMPACT - .003, .8, .05)
add(fx, X.thump(.9, 62).astype(np.float32), IMPACT, .7, 0)
add(fx, S.hit('woodblock', 'c', .9).astype(np.float32), IMPACT - .002, .5, .1)
# title words
for e in ev('word'):
    if not e.get('soft'): add(fx, X.thump(.5, 90).astype(np.float32), e['t'], .32, 0)
# cuts: a short breath of air into each new picture (the end card gets the score's own hit instead)
for name, at in CUTS.items():
    if name in ('end',): continue
    w = X.whoosh(.3, 1.0); add(fx, w.astype(np.float32), at - .2, .2 if name in ('lens', 'bench', 'centre', 'catalogue') else .16, rng.uniform(-.3, .3))
for e in ev('turn'):
    w = X.whoosh(e['dur'], 1.0); w = X.bp(w, 300, 3000) * np.hanning(len(w)); add(fx, X.norm(w, .5).astype(np.float32), e['t'], .22, -.2)
for e in ev('wind'):                                   # winding turns onto the coil: a ratchet that quickens and rises
    k_, at = 0, e['t']
    while at < e['t'] + e['dur']:
        u = (at - e['t']) / e['dur']; add(fx, tick(.4, .8 + .9 * u), at, .2 + .12 * u, -.25 + .5 * u); at += .1 - .055 * u; k_ += 1
for e in ev('wall'):                                   # twelve tiles arriving: a run up the marimba, one note a tile
    run = ['F4', 'G4', 'A4', 'C5', 'D5', 'F5', 'G5', 'A5', 'C6', 'D6', 'F6', 'G6']
    for i in range(e['n']): add(fx, S.note('marimba', run[i % len(run)], .5, .5 + .02 * i).astype(np.float32), e['t'] + i * e['step'] - .01, .3, -.5 + i / (e['n'] - 1))
for e in ev('scroll'):
    w = X.bp(X.noise(e['dur']), 500, 2600) * np.hanning(int(round(e['dur'] * SR))); add(fx, X.norm(w, .4).astype(np.float32), e['t'], .1, 0)

# ───────────────────────── mix ─────────────────────────
def lufs_gain(x, target_rms_db):                        # plain RMS over the non-silent part
    m = np.abs(x).max(axis=1) > 1e-4; r = np.sqrt((x[m] ** 2).mean()) if m.any() else 1e-9
    return 10 ** ((target_rms_db - 20 * np.log10(r)) / 20)
vo *= lufs_gain(vo, -19.5)
music *= lufs_gain(music, -25.5)
fx *= .9
mix = vo + music + fx
for c in range(2): mix[:, c] = X.limit(mix[:, c], .93)
fade = int(.35 * SR); mix[-fade:] *= np.linspace(1, 0, fade)[:, None] ** 1.5
mix = mix[:int(round(DUR * SR))]
os.makedirs(os.path.join(HERE, 'out'), exist_ok=True)
novoice = (music / np.maximum(duck, 1e-3)[:, None] + fx)[:len(mix)].copy()      # the score without the dips it makes for the voice
for c in range(2): novoice[:, c] = X.limit(X.compress(novoice[:, c], thr=.16, ratio=3.0), .9)
for name, x in (('mix', mix), ('mix_novoice', novoice), ('stem_vo', vo), ('stem_music', music), ('stem_sfx', fx)):
    sf.write(os.path.join(HERE, 'out', f'{name}.wav'), x[:len(mix)], SR, subtype='PCM_24')
db = lambda x: 20 * np.log10(max(1e-9, np.sqrt((x ** 2).mean())))
print(f'mix {len(mix) / SR:.2f}s  peak {np.abs(mix).max():.3f}  rms {db(mix):.1f} dB | vo {db(vo):.1f}  music {db(music):.1f}  sfx {db(fx):.1f}')
print('\n'.join(S.credits(sorted({x[1] for x in notes} | {'glockenspiel', 'woodblock', 'sus_cymbal'}))))
