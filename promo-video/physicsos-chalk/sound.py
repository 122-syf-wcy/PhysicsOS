"""Sound for 《谁先落地？》 -> out/mix.wav (48 kHz stereo, exactly DUR seconds).

    node core/render/events.mjs <this folder>        (events.json from the picture)
    $LIB/.venv/bin/python sound.py [novoice]         (novoice: the same mix without the narration -> out/mix_novoice.wav)

Everything except the voice is computed here; there are no recordings and no sample libraries:
  chalk      an irregular train of tiny slips (the chalk skipping over the slate's grain) through the bands in which
             a chalk stick and a board ring; one sound per stroke, its length and level from the stroke
  knocks     a few damped modes and a contact click: the landing (the most important sound of the film), the taps
  felt, the sliding panel, the whip, room tone: filtered noise
  score      nylon guitar and plucked bass by physical modelling (core/audio/pluck.py), a modal marimba and a wood
             block; 100 BPM, A dorian turning to A major on the answer. The pulse is born from the slow fall: one
             position kept per beat; the experiments on the back board keep the same bar.
The voice (edge-tts, vo/*.wav) is the loudest thing; the score ducks about 15 dB under it."""
import sys, os, json
HERE = os.path.dirname(os.path.abspath(__file__))
LIB = os.environ.get('LIB') or os.path.expanduser('~/lemo-opuscar')
sys.path.insert(0, LIB)
import numpy as np, soundfile as sf, soxr
from scipy.signal import fftconvolve, lfilter, butter, sosfilt
from core.audio import pluck as P
from core.audio.sfx import SR, add, bp, hp, lp, noise, brown, t_, thump, whoosh

NOVOICE = len(sys.argv) > 1 and sys.argv[1] == 'novoice'
rng = np.random.default_rng(20261112)
EV = json.load(open(os.path.join(HERE, 'events.json')))
DUR = EV['dur']; ev = EV['ev']; N = int(round(DUR * SR))
T = next(e for e in ev if e['type'] == 'T')['T']; BEAT = T['BEAT']
of = lambda k: [e for e in ev if e['type'] == k]
vo = {e['id']: e['t'] for e in of('vo')}
voice, fx, mus, acc = (np.zeros((N, 2), np.float32) for _ in range(4))   # acc: notes born from the picture, kept above the duck
beat = lambda k: T['rep'] + k * BEAT
bar = lambda k: T['rep'] + k * 4 * BEAT


def fade(x, a=.004, b=.03):
    n = len(x); a, b = min(int(a * SR), n // 2), min(int(b * SR), n // 2)
    x = x.copy(); x[:a] *= np.linspace(0, 1, a); x[n - b:] *= np.linspace(1, 0, b); return x


def room(x, rt=.5, mix=.15, predelay=.012, damp=.6, seed=3):
    """a small room: decorrelated, exponentially decaying noise as the impulse response (the treble dies first)"""
    st = x if x.ndim == 2 else np.stack([x, x], 1)
    n = int(rt * SR); t = np.arange(n) / SR; r = np.random.default_rng(seed); out = np.zeros_like(st)
    for c in range(2):
        w = r.standard_normal(n); d = sosfilt(butter(1, 9000 * (1 - .75 * damp) + 1500, 'low', fs=SR, output='sos'), w)
        k = np.clip(t / rt, 0, 1) ** .6; ir = (w * (1 - k) + d * k * 1.4) * np.exp(-6.9 * t / rt)
        ir[:int(.004 * SR)] *= np.linspace(0, 1, int(.004 * SR))
        ir = np.concatenate([np.zeros(int(predelay * SR)), ir]); ir /= np.sqrt(np.sum(ir ** 2)) + 1e-9
        out[:, c] = fftconvolve(st[:, c], ir)[:len(st)] * .5
    return (st * (1 - mix) + out * mix * 2.2).astype(np.float32)


# ---------------------------------------------------------------- voice
if not NOVOICE:
    for vid, t in vo.items():
        x, sr = sf.read(os.path.join(HERE, 'vo', vid + '.wav'), dtype='float32')
        if x.ndim > 1: x = x.mean(1)
        x = soxr.resample(x, sr, SR); x = hp(x, 90).astype(np.float32)
        x = x / (np.sqrt(np.mean(x ** 2)) + 1e-9) * .085                 # every line at the same speaking level
        add(voice, x, t, 1.0, 0)
vpres = np.zeros(N)
for vid, t in vo.items():                                              # where the voice is (also when it is left out: the same score)
    d = sf.info(os.path.join(HERE, 'vo', vid + '.wav')).duration; a, b = int(max(0, t - .12) * SR), int(min(DUR, t + d + .1) * SR); vpres[a:b] = 1
k = int(.3 * SR); vpres = np.convolve(vpres, np.hanning(k) / np.hanning(k).sum(), 'same')
if NOVOICE: vpres[:] = 0                                              # nothing to make room for

# ---------------------------------------------------------------- chalk
def tap(v=1.0, f=1.0):
    """the chalk landing on the board: a click and the board's short answer"""
    d = .09; tt = t_(d)
    x = hp(noise(d), 1800) * np.exp(-tt / .0016) * .7
    x += np.sin(2 * np.pi * 215 * f * tt) * np.exp(-tt / .012) * .7 + np.sin(2 * np.pi * 655 * f * tt + 1) * np.exp(-tt / .008) * .45
    return (x * v).astype(np.float32)


def chalk(d, v, color='white'):
    """one stroke of duration d: the hand lands slowly, moves fast, lifts slowly; the chalk skips over the grain"""
    d = max(.035, d); n = int((d + .06) * SR); tt = np.arange(n) / SR; u = np.clip(tt / d, 0, 1)
    speed = np.clip(1 - .8 * np.cos(2 * np.pi * u), .2, None)
    g = np.abs(lp(rng.standard_normal(n), 240)); g /= g.max() + 1e-9                    # where the chalk slips
    x = rng.standard_normal(n) * (.18 + 2.4 * g ** 2.2)
    y = bp(x, 1700, 2600) + bp(x, 2900, 4300) * .9 + bp(x, 4800, 7400) * .42
    f0 = 2300 + 1000 * rng.random(); y += bp(x, f0 * .94, f0 * 1.06) * .55            # the stick's own thin note, different every stroke
    y += bp(rng.standard_normal(n) * (.3 + g), 330, 1150) * .3                           # the board's hollow body under it
    if color == 'orange': y = lp(y, 3600) * 1.15                                       # a softer, duller stick
    elif color == 'kid': y = hp(y, 1100) * .9                                          # a lighter hand
    env = speed ** 1.1 * (1 + .22 * np.sin(2 * np.pi * (15 + 10 * rng.random()) * tt + rng.random() * 6))
    a = int(.006 * SR); env[:a] *= np.linspace(0, 1, a)
    m = int(d * SR); env[m:] *= np.exp(-np.arange(n - m) / (.012 * SR))
    y = y * env; y /= np.abs(y).max() + 1e-9
    return (y * v).astype(np.float32)


for e in of('chalk'):
    if e['t'] + e['d'] < .05: continue
    d = max(.04, e['d']); size = min(1.0, e['len'] / 700)                # (a stroke already under way at 0 is heard from where it is)
    v = (.11 + .3 * size) * (1.25 if e['big'] else 1.0) * (.8 if e['color'] != 'white' else 1)
    add(fx, chalk(d, v, e['color']), e['t'], 1.0, e['pan'])
    if d > .1 and rng.random() < .65: add(fx, tap(1.0, .9 + .2 * rng.random()) * .5 * v, e['t'] - .004, 1.0, e['pan'])

# ---------------------------------------------------------------- the landing, the kept positions, small knocks
def knock(v=1.0, f=1.0):
    """something small and hard meets the ground: five damped modes, the contact, the ground giving a little"""
    d = .55; tt = t_(d)
    x = sum(a * np.sin(2 * np.pi * fr * f * tt + ph) * np.exp(-tt / tau) for (fr, a, tau), ph in
            zip([(152, 1.0, .08), (381, .7, .045), (822, .55, .028), (1510, .36, .017), (2660, .2, .009)], [0, .6, 1.3, 2.1, .4]))
    x = x + hp(noise(d), 2200) * np.exp(-tt / .002) * .9 + lp(noise(d), 480) * np.exp(-tt / .028) * .35
    return (x / np.abs(x).max() * v).astype(np.float32)


def block(f=930, v=1.0):
    """a wood block, struck lightly"""
    d = .2; tt = t_(d)
    x = np.sin(2 * np.pi * f * tt) * np.exp(-tt / .032) + .5 * np.sin(2 * np.pi * f * 1.62 * tt + .7) * np.exp(-tt / .018) + .22 * np.sin(2 * np.pi * f * 2.71 * tt) * np.exp(-tt / .01)
    x = x + hp(noise(d), 3000) * np.exp(-tt / .0012) * .35
    return (x / np.abs(x).max() * v).astype(np.float32)


for e in of('knock'):                                                  # two balls, one instant: one sound across the frame
    v = e['v']
    add(fx, knock(v, 1.0), e['t'], .5, -.4); add(fx, knock(v, 1.07), e['t'], .5, .15)
    add(fx, thump(.5 * v, 74), e['t'], .25, -.1)
for e in of('stamp'): add(fx, block(930, .16), e['t'], 1.0, -.25); add(fx, block(985, .13), e['t'] + .012, 1.0, .1)
for e in of('play'): add(fx, block(1240, .1), e['t'], 1.0, -.2)
for e in of('release'):                                                # let go: the lightest touch, so the eye knows when to start
    if e['k'] != 2: add(fx, block(1240, .07), e['t'], 1.0, -.2)
for e in of('stop'): add(fx, knock(.1, 1.5), e['t'], 1.0, -.5)

# ---------------------------------------------------------------- room, wipe, panel, whip
r_ = lp(brown(DUR + .5), 900) * .009; fx[:, 0] += r_[:N]; fx[:, 1] += np.roll(r_, 997)[:N]
for e in of('wipe'):                                                   # one soft felt pass
    d = e['d']; w = bp(noise(d + .1), 260, 2100) * .13
    w *= np.sin(np.pi * np.clip(t_(d + .1) / (d + .1), 0, 1)) ** 1.2 * (1 + .35 * np.sin(2 * np.pi * 2.2 * t_(d + .1)))
    add(fx, w.astype(np.float32), e['t'], 1.0, .45)
for e in of('slide'):                                                  # the panel on its track; it meets its stop
    d = e['d']; r = lp(brown(d + .3), 250) * .5; r *= np.sin(np.pi * np.clip(t_(d + .3) / (d + .3), 0, 1)) ** .7
    tick = np.zeros_like(r); per = int(.043 * SR)
    for i in range(0, len(tick) - 400, per): tick[i:i + 300] += np.exp(-np.arange(300) / 40) * .25 * (.5 + .5 * np.sin(np.pi * i / len(tick)))
    add(fx, ((r + lp(tick, 1200)) * .26).astype(np.float32), e['t'] - .12, 1.0, .1)
    add(fx, thump(.8, 60) * .22, e['t'] + d, 1.0, .5); add(fx, knock(.12, .55), e['t'] + d, 1.0, .5)
for e in of('whip'): add(fx, whoosh(.36, .7) * .28, e['t'] - .02, 1.0, -.3)

# ---------------------------------------------------------------- score
def hz(p): return 440.0 * 2 ** ((P.midi(p) - 69) / 12)


def marimba(p, dur=1.0, v=.7):
    """a rosewood bar: the tuned partials 1 : 4 : 10, the upper ones gone in a moment; a soft mallet"""
    f = hz(p); t60 = 1.15 * (440 / f) ** .55; n = int(min(dur + t60, 3.2) * SR); tt = np.arange(n) / SR
    x = np.sin(2 * np.pi * f * tt) * np.exp(-6.9 * tt / t60)
    x += (.2 + .14 * v) * np.sin(2 * np.pi * f * 3.94 * tt + .3) * np.exp(-6.9 * tt / (t60 * .2))
    x += .07 * v * np.sin(2 * np.pi * f * 9.7 * tt + 1.1) * np.exp(-6.9 * tt / (t60 * .07))
    L = int(.02 * SR); x[:L] += lp(rng.standard_normal(L), 1300 + 2600 * v) * np.exp(-np.arange(L) / (.004 * SR)) * .3 * v
    x[:96] *= np.linspace(0, 1, 96); k = min(n, 960); x[-k:] *= np.linspace(1, 0, k)
    return (x * .13 * (v / .8) ** 1.2).astype(np.float32)


def gt(t, p, dur=2.0, v=.7, pan=0, g=1.0, bus=None, **kw):
    if 0 <= t < DUR: add(mus if bus is None else bus, P.pluck('nylon_guitar', p, dur, v, **kw), t, g, pan)
def bs(t, p, dur=.7, v=.6, g=1.0):
    if 0 <= t < DUR: add(mus, P.pluck('upright_bass_pizz', p, dur, v), t, g, 0)
def mb(t, p, dur=.8, v=.6, pan=0, g=1.0, bus=None):
    if 0 <= t < DUR: add(mus if bus is None else bus, marimba(p, dur, v), t, g, pan)
def strum(t, ps, dur=3.0, v=.65, pan=0, g=1.0, spread=.035):
    if 0 <= t < DUR: add(mus, P.strum('nylon_guitar', ps, dur, v, spread=spread), t, g, pan)


# two balls: two harmonics a fifth apart, each born as its ring closes; the question left open
for e in of('ball'): gt(e['t'], ['A4', 'E5'][e['k']], 2.6, .55, [-.3, .3][e['k']], 1.1, bus=acc, harmonic=True)
gt(T['title'] - .05, 'B4', 3.0, .45, .25, 1.1, bus=acc, harmonic=True); gt(T['title'] - .03, 'E4', 3.0, .4, -.1, .9, bus=acc, harmonic=True)
# the guess: two unsure notes
mb(vo['v05'] + 1.2, 'C5', .5, .45, .35, 1.3, bus=acc); mb(vo['v05'] + 1.75, 'B4', .6, .4, .35, 1.3, bus=acc)
# the slow fall: the pulse starts. Bar 1 on A, bar 2 on D; every equal-height line gives a note, falling with the height
for k in range(4): bs(beat(k), 'A2', .5, .62 if k == 0 else .5, .8)
for k in range(4, 8): bs(beat(k), 'D3', .5, .55 if k == 4 else .46, .75)
for e in of('level'): mb(e['t'], ['E5', 'D5', 'B4', 'A4'][e['k'] - 1], .9, .62, -.3 + .15 * e['k'], 1.5, bus=acc)
bs(beat(8), 'A2', 1.4, .6, .85)
# the answer: A major, the first major chord of the film
tv = T['verdict']
bs(tv, 'A2', 2.2, .7, .9); strum(tv, ['A3', 'E4', 'A4', 'C#5', 'E5'], 3.6, .7, 0, .85); mb(tv + .02, 'A4', 1.5, .5, -.3, .7); mb(tv + .16, 'E5', 1.5, .45, .3, .6)
# the panel slides: the experiments behind it are already keeping time (heard before they are seen)
k0 = int(np.ceil((T['slide0'] - 1.3 - T['rep']) / (4 * BEAT))); k1 = int(np.floor((T['card'] - T['rep']) / (4 * BEAT)))
CH = [dict(mar=['A4', 'C5', 'E5'], bass=['A2', 'E3']), dict(mar=['A4', 'D5', 'F#5'], bass=['D3', 'A2'])]
for k in range(k0, k1 + 1):
    c = CH[(k - k0) % 2]; t0 = bar(k); soft = .6 if t0 < T['slide1'] else 1.0
    for i, e8 in enumerate([0, 3, 6]):
        tn = t0 + e8 * BEAT / 2; p = c['mar'][i] if tn < vo['v14'] - .15 else ['A4', 'E5', 'B4'][i]     # no thirds under the closing chords
        if tn < T['card'] - .1: mb(tn, p, .5, .5 if i else .6, [-.35, .35, 0][i], 1.5 * soft)
    if t0 >= T['slide1'] - .05 and t0 < vo['v14'] - .3:
        bs(t0, c['bass'][0], .9, .6, 1.5)
        if t0 + 2 * BEAT < vo['v14'] - .3: bs(t0 + 2 * BEAT, c['bass'][1], .6, .45, 1.2)
# the theme, on the guitar, from the first bar the camera spends on the back board
km = int(np.ceil((T['v1'] - .3 - T['rep']) / (4 * BEAT)))
TH = [[(0, 'E5', 1.0), (1.5, 'G5', .5), (2, 'E5', 1.6)], [(0, 'F#5', 1.6), (2, 'D5', .8), (3, 'E5', .9)],
      [(0, 'A5', 1.6), (2, 'G5', .8), (3, 'E5', .9)], [(0, 'F#5', .8), (1, 'E5', .8), (2, 'D5', 1.8)]]
for j in range(max(0, k1 - km)):
    par = (km + j - k0) % 2                                            # stay with the bar's chord
    for b_, p, d in TH[((j // 2) % 2) * 2 + par]:
        tn = bar(km + j) + b_ * BEAT
        if tn < T['v14s'] - .2: gt(tn, p, d * BEAT + .6, .55, .18, 1.35)
# named, and there: the forces, the field, the path
gt(T['force'], 'A3', 2.0, .7, -.45, .85, bus=acc)
for i, p in enumerate(['E4', 'A4', 'B4', 'E5']): gt(T['field'] + i * .085, p, 2.2, .55 - .03 * i, -.1 + .1 * i, .75, bus=acc)
gt(T['path'], 'A5', 3.0, .6, .45, 1.25, bus=acc, harmonic=True)
# the name, the line, the address: D, E sus, home on A
strum(vo['v14'] - .05, ['D3', 'A3', 'D4', 'F#4', 'A4'], 2.6, .6, -.1, 1.5); bs(vo['v14'] - .05, 'D3', 1.6, .6, 1.3)
strum(vo['v14'] + 1.85, ['E3', 'B3', 'E4', 'A4', 'B4'], 2.6, .58, .1, 1.5); bs(vo['v14'] + 1.85, 'E3', 1.6, .6, 1.3)
tc = T['card']
bs(tc, 'A2', 3.0, .7, .9); strum(tc, ['A3', 'E4', 'A4', 'C#5', 'E5'], 5.0, .7, 0, .9, spread=.05); mb(tc + .05, 'A5', 2.0, .5, .3, .6); gt(tc + .3, 'B5', 4.0, .4, -.3, .5, harmonic=True)

# ---------------------------------------------------------------- mix
fx = room(fx, rt=.45, mix=.1, seed=5); mus = room(mus, rt=1.1, mix=.2, seed=3); acc = room(acc, rt=1.1, mix=.2, seed=4)
duck = (1 - .68 * vpres)[:, None]                                    # the score drops about 10 dB under the voice and comes back in the pauses
fduck = (1 - .3 * vpres)[:, None]
stems = {'voice': voice, 'chalk+fx': fx * fduck, 'score': mus * .9 * duck + acc * .9 * (1 - .3 * vpres)[:, None]}
mix = sum(stems.values())


def lufs(x):                                                          # BS.1770 K-weighted integrated loudness (gated)
    b1, a1 = [1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, .73248077421585]
    b2, a2 = [1, -2, 1], [1, -1.99004745483398, .99007225036621]
    y = lfilter(b2, a2, lfilter(b1, a1, x, axis=0), axis=0); blk = int(.4 * SR); hop = int(.1 * SR)
    ms = np.array([np.mean(np.sum(y[i:i + blk] ** 2, 1)) for i in range(0, len(y) - blk, hop)])
    l = -.691 + 10 * np.log10(ms + 1e-12); ms = ms[l > -70]
    if not len(ms): return -99.0
    l0 = -.691 + 10 * np.log10(ms.mean()) - 10
    ms = ms[-.691 + 10 * np.log10(ms + 1e-12) > l0]; return -.691 + 10 * np.log10(ms.mean())


def limit2(x, ceil, look=.004):                                       # linked stereo look-ahead limiter
    from scipy.ndimage import maximum_filter1d, uniform_filter1d
    n = int(look * SR); m = maximum_filter1d(np.abs(x).max(1), size=2 * n + 1)
    g = uniform_filter1d(np.minimum(1, ceil / np.maximum(m, 1e-9)), size=n); return x * g[:, None]


raw = {k: lufs(v.astype(np.float64)) for k, v in stems.items()}
gain = 1.0; m_ = mix.copy()
for _ in range(4):                                                    # level, catch the knocks, level again
    g = 10 ** ((-16 - lufs(m_)) / 20); gain *= g; m_ = limit2(m_ * g, .6)
mix = limit2(mix * gain, .6)
over = soxr.resample(mix, SR, SR * 4); tp = 20 * np.log10(np.abs(over).max() + 1e-12)
if tp > -2.0: mix *= 10 ** ((-2.0 - tp) / 20)
mix = mix[:N].astype(np.float32)
mix[:240] *= np.linspace(0, 1, 240)[:, None]                          # the first stroke is already sounding at 0: no click
if len(mix) < N: mix = np.pad(mix, ((0, N - len(mix)), (0, 0)))
OUT = 'mix_novoice.wav' if NOVOICE else 'mix.wav'
os.makedirs(os.path.join(HERE, 'out'), exist_ok=True)
sf.write(os.path.join(HERE, 'out', OUT), mix, SR, subtype='PCM_24')
over = soxr.resample(mix, SR, SR * 4)
print(f'{OUT}  {DUR:.2f} s  {lufs(mix):.1f} LUFS  true peak {20 * np.log10(np.abs(over).max()):.1f} dBFS')
gl = 20 * np.log10(gain)
print('stems (LUFS in the mix):', {k: round(v + gl, 1) for k, v in raw.items()})
# the low end: 20-120 Hz against the rest (a synthetic score gets bass-heavy quickly)
X = np.abs(np.fft.rfft(mix.mean(1))) ** 2; f = np.fft.rfftfreq(len(mix), 1 / SR)
lo = X[(f > 20) & (f < 120)].sum(); rest = X[f >= 120].sum()
print(f'20-120 Hz vs the rest: {10 * np.log10(lo / rest):.1f} dB')
if '--stems' in sys.argv:
    for k, v in stems.items(): sf.write(os.path.join(HERE, 'out', 'stem_' + k.replace('+', '_') + '.wav'), (v * gain).astype(np.float32), SR, subtype='PCM_24')
