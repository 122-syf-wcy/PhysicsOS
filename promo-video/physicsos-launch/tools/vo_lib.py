"""What the narration tools share: Whisper listens to a reading, the script is lined up with what it heard, and the two
are compared BY SOUND (toneless pinyin), so a homophone Whisper wrote down differently is not counted as a misreading.

A tool cannot hear whether a voice is likeable. It can tell whether every word is understood, whether words were added
("哎，这句口诀…"), whether the pace is that of talk, how long the pauses are and how much the pitch moves.
"""
import difflib, os, re
import numpy as np
from faster_whisper import WhisperModel
from pypinyin import lazy_pinyin

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROMPT = '以下是普通话。PhysicsOS，凸透镜成像规律，口诀，蜡烛，光具座，焦距，光屏，倒立、缩小的像，虚像，验算。'
BRAND = re.compile(r'physics\s*o\s*s', re.I)
NUM = {'76': '七十六'}
han = lambda c: '\u4e00' <= c <= '\u9fff'
keep = lambda c: c.isalnum()

_models = {}
def model(size='small'):
    if size not in _models:
        path = os.environ.get('WHISPER_MODEL') if size == 'small' and os.environ.get('WHISPER_MODEL') else os.path.expanduser(f'~/.cache/whisper-models/faster-whisper-{size}')
        _models[size] = WhisperModel(path, device='cpu', compute_type='int8')
    return _models[size]


def listen(path, size='small'):
    """[(word, start, end)] as Whisper hears the file."""
    segs, _ = model(size).transcribe(path, language='zh', word_timestamps=True, initial_prompt=PROMPT, vad_filter=False)
    return [(w.word, w.start, w.end) for s in segs for w in s.words]


def tokens(text):
    """A sentence as spoken units: [(what is shown, how it sounds)]. A Han character is one unit (its toneless pinyin);
    the brand name is one unit; any other run of letters or digits is one unit."""
    for k, v in NUM.items(): text = text.replace(k, v)
    out, i = [], 0
    while i < len(text):
        m = BRAND.match(text, i)
        if m: out.append((m.group(0), 'physicsos')); i = m.end(); continue
        c = text[i]
        if han(c):
            j = i
            while j < len(text) and han(text[j]): j += 1
            run = text[i:j]; py = lazy_pinyin(run)
            out += list(zip(run, py)) if len(py) == len(run) else [(ch, lazy_pinyin(ch)[0]) for ch in run]
            i = j
        elif c.isascii() and c.isalnum():
            j = i
            while j < len(text) and text[j].isascii() and text[j].isalnum(): j += 1
            out.append((text[i:j], text[i:j].lower())); i = j
        else: i += 1
    return out


def _loose(p):
    """Sounds that Whisper (and many speakers) do not tell apart: zh/z, ch/c, sh/s, n/l, -ng/-n."""
    p = re.sub(r'^zh', 'z', p); p = re.sub(r'^ch', 'c', p); p = re.sub(r'^sh', 's', p); p = re.sub(r'^l', 'n', p)
    return re.sub(r'ng$', 'n', p)


def compare(written, heard):
    """→ (hard, near): lists of 'written→heard' where the sound differs; near = differs only in sounds that are easily confused.
    Words that were added or dropped are hard."""
    a, b = tokens(written), tokens(heard)
    hard, near = [], []
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, [p for _, p in a], [p for _, p in b], autojunk=False).get_opcodes():
        if tag == 'equal': continue
        w, h = ''.join(s for s, _ in a[i1:i2]), ''.join(s for s, _ in b[j1:j2])
        same = tag == 'replace' and i2 - i1 == j2 - j1 and all(_loose(x[1]) == _loose(y[1]) for x, y in zip(a[i1:i2], b[j1:j2]))
        (near if same else hard).append(f"{w or '∅'}→{h or '∅'}")
    return hard, near


def align(lines, words):
    """lines = [text, …] of one paragraph; words = listen(). → per line [[shown, t0, t1], …] in take time, and the text heard.
    Each spoken unit of the script gets the time of the sound matched to it; what was heard differently shares the span of
    what was heard instead; what was not heard at all shares the gap between its neighbours."""
    heard = ''.join(w for w, _, _ in words).strip()
    hs, ht = [], []
    for w, a, b in words:
        ts = tokens(w)
        for i, (_, p) in enumerate(ts): hs.append(p); ht.append((a + (b - a) * i / len(ts), a + (b - a) * (i + 1) / len(ts)))
    sc = [(li, s, p) for li, text in enumerate(lines) for s, p in tokens(text)]
    t = [None] * len(sc)
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, [p for _, _, p in sc], hs, autojunk=False).get_opcodes():
        if tag == 'equal':
            for k in range(i2 - i1): t[i1 + k] = ht[j1 + k]
        elif tag == 'replace':
            a, b = ht[j1][0], ht[j2 - 1][1]
            for k in range(i2 - i1): t[i1 + k] = (a + (b - a) * k / (i2 - i1), a + (b - a) * (k + 1) / (i2 - i1))
    i = 0
    while i < len(t):
        if t[i] is None:
            j = i
            while j < len(t) and t[j] is None: j += 1
            a = t[i - 1][1] if i > 0 else 0.0
            b = t[j][0] if j < len(t) else a + 0.2 * (j - i)
            for k in range(i, j): t[k] = (a + (b - a) * (k - i) / (j - i), a + (b - a) * (k - i + 1) / (j - i))
            i = j
        else: i += 1
    out = [[] for _ in lines]
    for (li, s, _), (a, b) in zip(sc, t): out[li].append([s, a, b])
    return out, heard


def syllables(text):
    """How many beats a sentence has when spoken (the brand name counts five: phy-sics-o-s … 'Physics O S')."""
    return sum(5 if p == 'physicsos' else 1 for _, p in tokens(text))


def pitch(x, sr):
    """Median pitch (Hz) and how far it moves (semitones between the 10th and 90th percentile), by autocorrelation."""
    if sr == 48000: x, sr = x[::3], 16000
    n, hop = int(0.04 * sr), int(0.01 * sr); f0 = []
    lo, hi = int(sr / 420), int(sr / 70)
    for i in range(0, len(x) - n, hop):
        w = x[i:i + n] * np.hanning(n)
        if np.sqrt(np.mean(w ** 2)) < 0.01: continue
        ac = np.correlate(w, w, 'full')[n - 1:]; ac /= ac[0] + 1e-12
        k = lo + int(np.argmax(ac[lo:hi]))
        if ac[k] > 0.55: f0.append(sr / k)
    f0 = np.array(f0)
    if len(f0) < 10: return 0.0, 0.0
    st = 12 * np.log2(f0 / np.median(f0))
    return float(np.median(f0)), float(np.percentile(st, 90) - np.percentile(st, 10))


def silences(x, sr, floor_db=-40, longer=0.18):
    """[(start, length)] of the pauses inside a reading."""
    env = np.abs(x); k = int(0.02 * sr); env = np.convolve(env, np.ones(k) / k, 'same'); quiet = env < 10 ** (floor_db / 20)
    edges = np.flatnonzero(np.diff(np.concatenate([[0], quiet.astype(np.int8), [0]])))
    return [(a / sr, (b - a) / sr) for a, b in zip(edges[::2], edges[1::2]) if (b - a) / sr > longer and a > 0 and b < len(x)]
