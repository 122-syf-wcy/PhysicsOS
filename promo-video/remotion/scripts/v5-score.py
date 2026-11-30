#!/usr/bin/env python3
"""v5《一束光》的声音：原创配乐 + 合成拟音 + 旁白，全部对着画面的 cue 写。

跑法（用 lemo-opuscar 的环境，采样音色在那边）：
    cd ~/lemo-opuscar && .venv/bin/python <repo>/promo-video/remotion/scripts/v5-score.py

输出：
    public/v5/audio/{vo,sfx,bgm}.wav   三条 stem，Remotion 里各一条 <Audio>（bgm 受 inputProp 控制）
    out/v5/audio/mix-{bgm,nobgm}.wav    只用来量响度和回测对点
    src/v5/sound-cues.json              钉点表（哪一秒、什么声音、对的是哪个画面动作）

音乐的想法：D 大调。「1、3、5、7」就是 do–mi–sol–ti（D F# A C#），四个音贯穿全片——
四个数字、时间线上的四个年份、四张小画重放、产品段的主题；ti 一直悬着不解决，
直到最后一句「轮到你了」才落到高音 do。
乐器全部是 CC0 采样（VCSL / Karoryfer），不用需要署名的钢琴。
"""
import json
import os
import re
import sys

LEMO = os.path.expanduser('~/lemo-opuscar')
sys.path.insert(0, LEMO)

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402
from scipy.ndimage import maximum_filter1d, uniform_filter1d  # noqa: E402
from scipy.signal import lfilter, resample_poly  # noqa: E402

from core.audio import pluck as P  # noqa: E402
from core.audio import sampler as S  # noqa: E402
from core.audio import sfx as X  # noqa: E402

SR = X.SR
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PUB = os.path.join(ROOT, 'public/v5')
OUT = os.path.join(PUB, 'audio')
DBG = os.path.join(ROOT, 'out/v5/audio')
TOTAL = 84.0
N = int(TOTAL * SR)
rng = np.random.default_rng(20261112)

# ───────────────────────── 时间轴：从 cues.ts 读，不另抄一份 ─────────────────────────
src = open(os.path.join(ROOT, 'src/v5/cues.ts'), encoding='utf8').read()
DUR = json.load(open(os.path.join(ROOT, 'src/v5/voiceover-durations.json')))
START = {k: float(v) for k, v in re.findall(r"^\s*(v\d\d): ([\d.]+),", src, re.M)}
assert set(START) == set(DUR), (START, DUR)
CUE = {k: START[v] + float(r) for k, v, r in re.findall(r"^\s*(\w+): at\('(v\d\d)', ([\d.]+)\)", src, re.M)}
NUMS = [START[v] + float(r) for v, r in re.findall(r"at\('(v\d\d)', ([\d.]+)\)", re.search(r"numbers: \[(.*?)\]", src).group(1))]

# 画面里的动作时刻（出处写在右边；画面改了这里要跟着改）
RELEASE = CUE['release']  # S1Galileo.RELEASE
DRIPS = [RELEASE + 2 * k for k in range(-1, 5)]  # S1Galileo：每 2 s 一滴，1.1 … 11.1
STOP = RELEASE + 8  # 铜球到挡块
BLOOM1 = 14.4  # Film.WindowLight
T_HOLE = CUE['drill'] + 0.42  # S2Newton
T_BEAM = T_HOLE + 0.3
T_PRISM = CUE['prism'] - 0.06
T_FAN = T_PRISM + 1.75
T_WALL = CUE['colours'] + 0.9
SWEEP_COL = 27.05  # Film.ColourSweep
KICK = 32.9 + 0.07  # S3Faraday.T_PUSH + 0.07：指针起摆
SWING = [KICK + (k + 0.5) / 1.5 for k in range(4)]  # 0.75 Hz 的阻尼摆：每 0.667 s 到一次端点
Y_IN = 35.25  # S4Years.YEARS_T
DOTS = [36.15 + 0.6 * i for i in range(4)]  # 时间线上的四个点
Y_SWEEP = CUE['seen'] - 0.1
SWEEPS = [Y_SWEEP + 1.8 * (x - 60 + 200) / 2320 for x in (72, 524, 976, 1428)]  # S4Years.sweepAt(i)
Y_OPEN = 40.5
LIT = CUE['lit'] - 0.03  # S5Screen.SCREEN_T
PUSH = 50.3
LAND = 51.45
SHEEN1 = CUE['brand'] - 0.05  # S6Product.Home
LABS = [54.0, 55.9, 57.5]  # S6Product.LABS[].from
EC_IN = 59.14
CIRCLE = CUE['count'] + 0.12
WALL_IN = 60.4
WAVE = CUE['open'] - 0.05
CHAT_IN = 62.98
ASK = 63.12
ANSWER = 64.0
UNDERLINE = CUE['engine'] + 0.2
VALLEY = 68.75  # Film：BloomReveal 开始
BEAM = CUE['beam']
REACH = CUE['reach']
SUN = 77.1  # Film.SunBloom
NOW = CUE['now'] - 0.06
TURN = CUE['yourTurn'] - 0.06
BRAND = [80.75, 80.95, 81.15]  # S8Lockup：品牌行 / 口号 / 网址
SHEEN2 = 81.75

CUES = []  # 钉点表


def cue(t, what, sound):
    CUES.append({'t': round(float(t), 3), 'frame': int(round(t * 30)), 'action': what, 'sound': sound})


# ───────────────────────── 采样乐器：事件表 ─────────────────────────
BGM = {k: [] for k in ('harp', 'vib', 'bell', 'mar', 'bass', 'perc')}
PIN = {k: [] for k in ('harp', 'vib', 'bell', 'perc')}  # 钉在画面动作上的音，归到 SFX stem


def note(bank, bus, t, inst, pitch, dur, vel, pan=0.0, gain=1.0, human=True, **kw):
    if human:
        t += float(rng.normal(0, 0.005))
        vel *= 1 + float(rng.normal(0, 0.04))
    bank[bus].append(dict(t=max(0.0, t), inst=inst, pitch=pitch, dur=dur, vel=float(np.clip(vel, 0.05, 1)), pan=pan, gain=gain, **kw))


def bg(bus, t, inst, pitch, dur, vel, pan=0.0, gain=1.0, **kw):
    note(BGM, bus, t, inst, pitch, dur, vel, pan, gain, True, **kw)


PIN_GAIN = 1.0


def level(g):
    """下面一组钉点音的音量倍数（用音量而不是力度来定电平，音色不变）。"""
    global PIN_GAIN
    PIN_GAIN = g


PIN_LEAD = 0.008  # 采样音头从起振到最响约 10–40 ms：提前 8 ms，让「听到的那一下」落在画面动作上


def pin(bus, t, inst, pitch, dur, vel, pan=0.0, gain=1.0, **kw):
    note(PIN, bus, t - PIN_LEAD, inst, pitch, dur, vel, pan, gain * PIN_GAIN, False, **kw)


def arp(t0, t1, pitches, vel, inst='harp', bus='harp', pan=-0.22, ring=2.4, acc=1.12):
    """在 [t0, t1) 里等距地弹 pitches（None = 空拍）；第一个音稍重。"""
    step = (t1 - t0) / len(pitches)
    for i, p in enumerate(pitches):
        if p is not None:
            bg(bus, t0 + i * step, inst, p, step * ring, vel * (acc if i == 0 else 1.0), pan)


def roll(t, pitches, vel, gap=0.045, inst='harp', bus='harp', pan=-0.22, dur=3.0, bank=None):
    for i, p in enumerate(pitches):
        (pin if bank == 'pin' else bg)(bus, t + i * gap, inst, p, dur, vel * (1 - 0.03 * i), pan)


def gliss(t0, t1, pitches, v0, v1, pan=-0.22, curve=1.0):
    n = len(pitches)
    for i, p in enumerate(pitches):
        u = i / max(1, n - 1)
        bg('harp', t0 + (t1 - t0) * u ** curve, 'harp', p, 1.6, v0 + (v1 - v0) * u, pan + 0.3 * u)


HARP, VIB, GLOCK, CHIME, BOW, MAR, BASS = 'harp', 'vibraphone', 'glockenspiel', 'hand_chimes', 'vibraphone_bowed', 'marimba', 'jazz_bass'
MOTIF = ['D', 'F#', 'A', 'C#']  # 1 3 5 7

# —— 0 · 开场：「从前……」一个很轻的 D 和弦，然后只剩水钟 ——
roll(0.30, ['D3', 'A3', 'F#4'], 0.30, gap=0.16, dur=4.0)
bg('bass', 0.30, BASS, 'D2', 2.5, 0.30)

# —— A · 伽利略（3.1–15.3）：一小节 = 一滴水（2 s，3/4 拍 90 BPM），水钟就是节拍器 ——
arp(3.1, 5.1, ['D3', 'A3', 'D4', 'F#4', 'A4', 'F#4'], 0.36)
arp(5.1, 7.1, ['D3', 'B3', 'D4', 'G4', 'B4', 'G4'], 0.36)
arp(7.1, 9.1, ['B2', 'F#3', 'B3', 'D4', 'F#4', 'D4'], 0.36)
arp(9.1, 11.1, ['A2', 'E3', 'A3', 'D4', 'E4', 'G4'], 0.38)
for t, p in [(3.1, 'D2'), (5.1, 'D2'), (7.1, 'B1'), (9.1, 'A1')]:
    bg('bass', t, BASS, p, 1.7, 0.36)
for t, p in [(5.1, 'B4'), (7.1, 'D5'), (9.1, 'E5')]:
    bg('vib', t, VIB, p, 1.9, 0.44, 0.12)
# 球停住：伴奏收住，留一个 D 大七的长音，让四个数字自己响
bg('bass', STOP, BASS, 'D2', 3.0, 0.42)
roll(STOP, ['D3', 'A3'], 0.34, gap=0.33)
bg('vib', STOP, BOW, 'F#4', 3.4, 0.30, 0.1, attack=0.5, release=1.2)
bg('vib', STOP, BOW, 'A4', 3.4, 0.28, -0.1, attack=0.6, release=1.2)
# 窗外的光漫进来：竖琴上行刮奏
gliss(BLOOM1 + 0.05, BLOOM1 + 0.85, ['D4', 'E4', 'F#4', 'A4', 'B4', 'D5', 'E5', 'F#5', 'A5', 'B5', 'D6'], 0.22, 0.4)

# —— B · 牛顿（15.3–27.2）：换到 vi 级，暗一点点（只是一点点）；光出来以后回到大调 ——
arp(15.3, 17.2, ['B2', 'F#3', 'B3', 'D4', 'F#4', 'A4'], 0.34)
arp(17.2, 19.1, ['G2', 'D3', 'G3', 'B3', 'D4', 'F#4'], 0.34)
for t, p in [(15.3, 'B1'), (17.2, 'G1')]:
    bg('bass', t, BASS, p, 1.7, 0.36)
bg('vib', 15.3, VIB, 'F#5', 1.8, 0.42, 0.12)
bg('vib', 17.2, VIB, 'D5', 1.8, 0.42, 0.12)
# 钻孔：屏住呼吸，只留一个低音和两下竖琴
bg('bass', 19.1, BASS, 'E2', 1.8, 0.34)
bg('harp', 19.1, HARP, 'E3', 2.2, 0.30, -0.22)
bg('harp', 19.1 + 1 / 3, HARP, 'B3', 2.2, 0.26, -0.22)
# 光束：一个纯净的长音（弓拉颤音琴），一直拉到棱镜
bg('vib', T_BEAM, BOW, 'A5', T_PRISM - T_BEAM + 0.1, 0.36, -0.3, attack=0.35, release=0.9)
arp(21.1, T_PRISM, ['A2', 'E3', 'A3', 'D4'], 0.34)
bg('bass', 21.1, BASS, 'A1', 1.3, 0.36)
# 棱镜之后：IV 级，亮开
arp(T_PRISM, T_FAN, ['G2', 'D3', 'G3', 'B3', 'D4'], 0.36)
bg('bass', T_PRISM, BASS, 'G1', 1.6, 0.38)
arp(T_FAN, T_WALL, ['A2', 'E3', 'A3', 'D4', 'E4'], 0.36)
bg('bass', T_FAN, BASS, 'A1', 1.5, 0.38)
# 墙上的光谱显全：D 大九和弦铺开
bg('bass', T_WALL, BASS, 'D2', 2.2, 0.42)
roll(T_WALL, ['D3', 'A3', 'D4', 'F#4', 'A4', 'C#5', 'E5'], 0.40, gap=0.05)
bg('vib', T_WALL, VIB, 'F#5', 2.0, 0.34, 0.12)
# 彩虹扫过去：五声音阶上行刮奏
gliss(SWEEP_COL + 0.1, SWEEP_COL + 1.05, ['D4', 'E4', 'F#4', 'A4', 'B4', 'D5', 'E5', 'F#5', 'A5', 'B5', 'D6', 'E6'], 0.24, 0.42)

# —— C · 法拉第（28.3–35.25） ——
arp(28.3, 30.3, ['G2', 'D3', 'G3', 'B3', 'D4', 'B3'], 0.35)
arp(30.3, 32.3, ['E2', 'B2', 'E3', 'G3', 'B3', 'G3'], 0.35)
for t, p in [(28.3, 'G1'), (30.3, 'E2')]:
    bg('bass', t, BASS, p, 1.7, 0.36)
bg('vib', 28.3, VIB, 'B4', 1.9, 0.44, 0.12)
bg('vib', 30.3, VIB, 'D5', 1.9, 0.44, 0.12)
# 磁铁推进去：属和弦挂留，停在半空
bg('bass', 32.3, BASS, 'A1', 2.6, 0.40)
bg('harp', 32.3, HARP, 'A2', 2.6, 0.34, -0.22)
bg('harp', 32.3 + 1 / 3, HARP, 'E3', 2.6, 0.30, -0.22)
bg('vib', KICK, BOW, 'A4', 2.2, 0.26, 0.0, attack=0.4, release=1.0)

# —— D · 四张小画（35.25–41.65）：BPM 提到 100，四个年份 = 四个音 ——
gliss(Y_IN + 0.08, Y_IN + 0.8, ['A5', 'F#5', 'E5', 'D5', 'B4', 'A4', 'F#4', 'E4'], 0.30, 0.20, pan=0.1)
bg('bass', DOTS[0], BASS, 'D2', 2.2, 0.44)
for i, p in enumerate(['D3', 'A3', 'D4', 'A3']):
    bg('harp', DOTS[i], HARP, p, 1.6, 0.34, -0.22)
bg('vib', DOTS[3] + 0.3, BOW, 'F#4', 2.6, 0.26, -0.15, attack=0.5, release=1.0)
bg('vib', DOTS[3] + 0.3, BOW, 'A4', 2.6, 0.26, 0.15, attack=0.5, release=1.0)
# 第四张小画打开：C#（ti）悬在空气里，其余都撤掉
bg('vib', SWEEPS[3], BOW, 'C#6', 2.6, 0.2, 0.2, attack=0.3, release=1.3)

# —— E · 教室（41.65–46）：音乐停。只有窗外很远的鸟（在 SFX 里） ——
# —— 两张脸：竖琴一个音一个音往上走，像在等什么 ——
bg('bass', 46.3, BASS, 'G1', 2.4, 0.30)
for i, p in enumerate(['G3', 'D4', 'B4', 'D5', 'F#5']):
    bg('harp', 46.3 + 0.6 * i, HARP, p, 2.0, 0.28 + 0.02 * i, -0.22)
# 屏幕亮了：属和弦，一下子有了颜色
bg('bass', LIT, BASS, 'A1', 1.8, 0.42)
roll(LIT, ['A2', 'E3', 'A3', 'B3', 'E4'], 0.38, gap=0.04)
# 推进屏幕：上行刮奏，越来越快
gliss(PUSH + 0.12, LAND - 0.06, ['A3', 'B3', 'C#4', 'D4', 'E4', 'F#4', 'G4', 'A4', 'B4', 'C#5', 'D5', 'E5', 'F#5', 'A5'], 0.26, 0.5, curve=0.8)

# —— G · 产品（51.45–68.75）：八分音符一直流动（0.32 s 一个），和弦跟着画面换 ——
E8 = 0.32


def g(n):
    return LAND + E8 * n


SEGS = [  # (起点 n, 长度, 低音, 琶音, 钢片琴 pad)
    (0, 8, 'D2', ['D3', 'A3', 'D4', 'E4', 'F#4', 'A4', 'F#4', 'E4'], ['A3', 'D4', 'F#4']),
    (8, 6, 'G2', ['G2', 'D3', 'G3', 'B3', 'D4', 'F#4'], ['B3', 'D4', 'F#4']),
    (14, 5, 'A2', ['A2', 'E3', 'A3', 'C#4', 'E4'], ['A3', 'C#4', 'E4']),
    (19, 5, 'B2', ['B2', 'F#3', 'B3', 'D4', 'A4'], ['A3', 'D4', 'F#4']),
    (24, 6, 'G2', ['G2', 'D3', 'G3', 'B3', 'D4', 'B3'], ['B3', 'D4', 'G4']),
    (30, 6, 'A2', ['A2', 'E3', 'A3', 'C#4', 'E4', 'A4'], ['A3', 'C#4', 'E4']),
    (36, 6, 'F#2', ['F#2', 'D3', 'A3', 'D4', 'F#4', 'A4'], ['A3', 'D4', 'F#4']),
    (42, 6, 'G2', ['G2', 'D3', 'B3', 'D4', 'G4', 'D4'], ['B3', 'D4', 'G4']),
    (48, 6, 'A2', ['A2', 'E3', 'A3', 'C#4', 'E4', 'G4'], ['G3', 'A3', 'C#4', 'E4']),
]
FIFTH = {'D2': 'A2', 'G2': 'D3', 'A2': 'E3', 'B2': 'F#3', 'F#2': 'D3'}
for n0, ln, bass, pat, pad in SEGS:
    quiet = n0 == 36  # 「想不通，就问」：撤掉低音和沙锤，轻一点
    for i, p in enumerate(pat):
        if i > 0:
            bg('mar', g(n0 + i), MAR, p, 0.5, 0.46 if i % 3 else 0.52, 0.2)
        if i in (0, 3):
            bg('harp', g(n0 + i), HARP, p, 1.4, 0.36, -0.22)
    if not quiet:
        bg('bass', g(n0), BASS, bass, E8 * 2.6, 0.56)
        bg('bass', g(n0 + 3), BASS, FIFTH[bass], E8 * 1.8, 0.44)
        if ln == 8:
            bg('bass', g(n0 + 6), BASS, 'D3', E8 * 1.8, 0.44)
    for j, p in enumerate(pad):
        bg('vib', g(n0) + 0.012 * j, VIB, p, E8 * (ln - 0.5), 0.26, -0.25 + 0.2 * j)
    if n0 >= 8 and not quiet:
        for i in range(ln):
            bg('perc', g(n0 + i), 'shaker', 'down' if i % 3 == 0 else 'up', None, [0.34, 0.2, 0.24][i % 3], 0.35)
bg('bass', g(7), BASS, 'F#2', E8, 0.4)
bg('bass', g(23), BASS, 'A2', E8, 0.4)
bg('bass', g(35), BASS, 'G2', E8, 0.4)
bg('bass', g(53), BASS, 'E2', E8, 0.42)
# 落地的一下
roll(LAND, ['D3', 'A3', 'D4', 'E4', 'F#4', 'A4', 'D5'], 0.44, gap=0.028)
# 主题（颤音琴；每段第一个音叠钟琴高八度）
MEL = [
    (0, 'D5', 2), (2, 'F#5', 2), (4, 'A5', 2), (6, 'C#6', 2),
    (8, 'B5', 3), (11, 'A5', 1), (12, 'G5', 2),
    (14, 'A5', 3), (17, 'E5', 2),
    (19, 'F#5', 3), (22, 'D5', 2),
    (24, 'G5', 2), (26, 'B5', 2), (28, 'D6', 2),
    (30, 'E6', 3), (33, 'C#6', 1), (34, 'A5', 2),
    (36, 'F#5', 2), (38, 'A5', 2), (40, 'D6', 2),
    (42, 'B5', 4), (46, 'G5', 2),
    (48, 'A5', 2), (50, 'B5', 2), (52, 'C#6', 2),
]
STARTS = {s[0] for s in SEGS}
for n, p, ln in MEL:
    bg('vib', g(n), VIB, p, E8 * ln * 1.1, 0.5, 0.12)
    if n in STARTS and p[-1] in '56':
        up = p[:-1] + str(int(p[-1]) + 1)
        bg('bell', g(n), GLOCK, up, 1.2, 0.28, -0.12)
# 卡片墙的波浪：竖琴跟着从左到右扫一遍
gliss(WAVE + 0.05, WAVE + 0.82, ['A3', 'C#4', 'E4', 'A4', 'B4', 'C#5', 'E5', 'A5', 'B5', 'C#6', 'E6'], 0.26, 0.4, pan=-0.5)

# —— H · 山谷（68.75–78）：半速，铺开 ——
bg('bass', VALLEY, BASS, 'D2', 3.2, 0.6)
roll(VALLEY, ['D3', 'A3', 'D4', 'F#4', 'A4', 'D5'], 0.46, gap=0.04)
gliss(VALLEY + 0.1, VALLEY + 1.2, ['D4', 'E4', 'F#4', 'A4', 'B4', 'D5', 'E5', 'F#5', 'A5', 'B5', 'D6', 'E6', 'F#6', 'A6'], 0.3, 0.2, curve=0.9)
Q = 0.64
for i, p in enumerate(['A3', 'F#4', 'A4', 'D5', 'A4']):
    bg('harp', VALLEY + Q * (i + 1), HARP, p, 2.0, 0.36, -0.22)
T_BM = VALLEY + Q * 6  # 72.59
step = (REACH - T_BM) / 3
bg('bass', T_BM, BASS, 'B1', 1.6, 0.5)
for i, p in enumerate(['B2', 'F#3', 'D4']):
    bg('harp', T_BM + step * i, HARP, p, 2.0, 0.38, -0.22)
# 光照到学校：IV 级，最宽的一个和弦
bg('bass', REACH, BASS, 'G1', 2.2, 0.6)
roll(REACH, ['G2', 'D3', 'B3', 'D4', 'G4'], 0.46, gap=0.04)
for i, p in enumerate(['D3', 'B3', 'D4']):
    bg('harp', REACH + 0.6 * (i + 1), HARP, p, 2.0, 0.36, -0.22)
T_A = REACH + 2.4  # 76.74
bg('bass', T_A, BASS, 'A1', 2.6, 0.54)
roll(T_A, ['A2', 'E3', 'A3'], 0.42, gap=0.07)
bg('harp', T_A + 0.21, HARP, 'D4', 0.45, 0.38, -0.22)  # 挂留四度，下一拍解决到三度（D 先止住）
bg('harp', T_A + 0.63, HARP, 'C#4', 2.5, 0.36, -0.22)
bg('harp', T_A + 1.26, HARP, 'E4', 2.5, 0.32, -0.22)
# 山谷的旋律：光一路走过去，音一路往上
for t, p, d, v in [
    (VALLEY, 'D6', 1.9, 0.58), (VALLEY + Q * 3, 'A5', 1.2, 0.52), (VALLEY + Q * 5, 'F#5', 0.6, 0.5),
    (T_BM, 'F#5', 0.55, 0.52), (T_BM + step, 'A5', 0.55, 0.54), (T_BM + 2 * step, 'B5', 0.55, 0.56),
    (REACH, 'D6', 1.2, 0.62), (REACH + 1.2, 'B5', 0.6, 0.52), (REACH + 1.8, 'A5', 0.6, 0.5),
    (T_A, 'E5', 0.6, 0.48), (T_A + 0.63, 'C#6', 2.2, 0.54),
]:
    bg('vib', t, VIB, p, d * 1.15, v, 0.12)
bg('bell', VALLEY, GLOCK, 'D7', 1.5, 0.26, -0.12)
# 光束在路上：弓拉长音，很轻
bg('vib', BEAM, BOW, 'A5', REACH - BEAM - 0.2, 0.28, -0.3, attack=1.2, release=1.0)
# ti 悬着，穿过白光，等最后一句
bg('vib', T_A + 0.63, BOW, 'C#6', TURN - (T_A + 0.63) - 0.15, 0.30, 0.2, attack=0.5, release=0.5)
bg('vib', SUN + 0.6, BOW, 'E5', TURN - SUN - 0.75, 0.24, -0.2, attack=0.6, release=0.5)

# —— 落版：「轮到你了」= ti 落到 do ——
bg('bass', TURN, BASS, 'D2', 3.5, 0.6)
roll(TURN, ['D3', 'A3', 'D4', 'F#4', 'A4', 'D5', 'F#5'], 0.46, gap=0.035, dur=4.0)
bg('vib', TURN, VIB, 'D6', 2.4, 0.52, 0.12)
bg('vib', TURN + 0.01, VIB, 'A4', 2.4, 0.3, -0.15)
bg('vib', TURN + 0.02, VIB, 'F#5', 2.4, 0.3, 0.0)
bg('bell', TURN, GLOCK, 'D7', 1.6, 0.26, -0.12)
bg('vib', BRAND[2] + 0.3, VIB, 'C#6', 0.4, 0.36, 0.12)  # 1 3 5 之后的 7，由音乐补上
bg('bass', SHEEN2, BASS, 'D2', 2.2, 0.5)
roll(SHEEN2, ['D3', 'A3', 'D4', 'F#4', 'A4'], 0.36, gap=0.04, dur=3.0)
gliss(SHEEN2 + 0.05, SHEEN2 + 0.75, ['A4', 'D5', 'E5', 'F#5', 'A5', 'D6', 'E6', 'F#6', 'A6'], 0.2, 0.14, pan=-0.3)

# ───────────────────────── 钉在画面上的音（SFX stem 里的有音高的部分） ─────────────────────────
level(1.41)
# 斜面上的铃：每滴水响一下，同一个音——「相等的时间」
for k, t in enumerate(DRIPS[2:]):
    pin('bell', t, GLOCK, 'A6', 1.0, 0.26, -0.2 + 0.25 * k, 0.7)
    cue(t, f'铜球经过第 {k + 1} 个记号', '钟琴 A6（同一个音：相等的时间）')
level(0.8)
# 1、3、5、7 = do mi sol ti
for i, t in enumerate(NUMS):
    pin('bell', t, GLOCK, MOTIF[i] + ('6' if i < 3 else '7'), 1.5, 0.42, -0.1)
    pin('vib', t, VIB, MOTIF[i] + ('5' if i < 3 else '6'), 1.6, 0.42, 0.12)
    pin('harp', t, HARP, MOTIF[i] + ('4' if i < 3 else '5'), 1.6, 0.36, -0.22)
    cue(t, f'数字「{[1, 3, 5, 7][i]}」出现', f'钟琴+颤音琴+竖琴 {MOTIF[i]}（音阶第 {[1, 3, 5, 7][i]} 级）')
level(0.8)
# 棱镜：玻璃的一声
pin('bell', T_PRISM, GLOCK, 'A6', 1.4, 0.44, 0.1)
pin('perc', T_PRISM, 'triangle', 'muted', None, 0.3, 0.1, 0.5)
cue(T_PRISM, '光束碰到棱镜', '钟琴 A6 + 三角铁（闷击）')
level(0.63)
# 色散：七种颜色 = 音阶的七个音
RUN = ['D5', 'E5', 'F#5', 'G5', 'A5', 'B5', 'C#6']
for i, p in enumerate(RUN):
    t = T_PRISM + 0.13 + i * (T_FAN - T_PRISM - 0.22) / 6
    pin('harp', t, HARP, p, 1.4, 0.36 + 0.015 * i, -0.1 + 0.1 * i)
    pin('bell', t, GLOCK, p[:-1] + str(int(p[-1]) + 1), 0.9, 0.24, -0.1 + 0.1 * i, 0.7)
cue(T_PRISM + 0.13, '光扇形散开（到 %.2f s）' % T_FAN, '竖琴+钟琴 D 大调音阶七个音上行')
level(1.26)
for i, p in enumerate(['A6', 'C#7', 'E7']):
    pin('bell', T_WALL + 0.15 * i, GLOCK, p, 1.2, 0.3, 0.5)
cue(T_WALL, '墙上的光谱显全', '钟琴 A6–C#7–E7')
level(1.06)
# 指针：两个音来回摆，和指针同一个频率
for i, t in enumerate(SWING):
    pin('vib', t, VIB, 'F#5' if i % 2 == 0 else 'E5', 1.2, 0.5 - 0.08 * i, 0.45)
    pin('bell', t, GLOCK, 'F#6' if i % 2 == 0 else 'E6', 0.9, 0.3 - 0.05 * i, 0.45, 0.7)
    cue(t, f'指针摆到端点（第 {i + 1} 次）', '颤音琴+钟琴 ' + ('F#' if i % 2 == 0 else 'E'))
level(1.06)
# 时间线上的四个点
for i, t in enumerate(DOTS):
    pin('vib', t, VIB, MOTIF[i] + ('5' if i < 3 else '6'), 1.3, 0.46, -0.6 + 0.4 * i)
    pin('bell', t, GLOCK, MOTIF[i] + ('6' if i < 3 else '7'), 1.1, 0.38, -0.6 + 0.4 * i)
    cue(t, f'时间线画到第 {i + 1} 个年份', f'颤音琴+钟琴 {MOTIF[i]}')
level(0.63)
# 光带扫过四张小画：四个音再来一遍
for i, t in enumerate(SWEEPS):
    pin('harp', t, HARP, MOTIF[i] + ('4' if i < 3 else '5'), 1.4, 0.46, -0.6 + 0.4 * i)
    pin('bell', t, CHIME, MOTIF[i] + ('5' if i < 3 else '6'), 1.6, 0.42, -0.6 + 0.4 * i)
    cue(t, f'光带扫到第 {i + 1} 张小画', f'竖琴+手摇钟 {MOTIF[i]}')
level(1.78)
# 屏幕亮
pin('bell', LIT, CHIME, 'A5', 2.4, 0.5, -0.15)
pin('bell', LIT + 0.03, CHIME, 'E6', 2.4, 0.44, -0.15)
pin('bell', LIT, GLOCK, 'A6', 1.4, 0.28, -0.15)
cue(LIT, '屏幕亮起来', '手摇钟 A5+E6、钟琴 A6')
level(1.26)
# 首页的光带
for i, p in enumerate(['F#6', 'A6', 'D7']):
    pin('bell', SHEEN1 + 0.12 + 0.075 * i, GLOCK, p, 1.0, 0.26, 0.2, 0.7)
cue(SHEEN1 + 0.12, '首页横幅上的光带扫过', '钟琴 F#6–A6–D7')
level(3.2)
# 光照到学校：远远的一声钟
pin('bell', REACH, 'tubular_bells', 'D5', 3.5, 0.3, 0.3, 0.7)
pin('bell', REACH, CHIME, 'D6', 2.5, 0.42, 0.3)
pin('bell', REACH + 0.08, CHIME, 'A6', 2.5, 0.36, 0.3)
cue(REACH, '光照到学校', '管钟 D5 + 手摇钟 D6、A6')
level(1.0)
# 落版：品牌行 / 口号 / 网址 = do mi sol，然后光带 = 高音 do
for i, t in enumerate(BRAND):
    pin('vib', t, VIB, MOTIF[i] + '5', 1.2, 0.44, -0.3)
    pin('bell', t, GLOCK, MOTIF[i] + '6', 1.0, 0.3, -0.3)
    cue(t, ['品牌行出现', '口号出现', '网址出现'][i], f'颤音琴+钟琴 {MOTIF[i]}')
level(2.2)
pin('bell', SHEEN2, CHIME, 'D6', 3.0, 0.42, 0.0)
pin('bell', SHEEN2 + 0.06, CHIME, 'A6', 3.0, 0.36, 0.2)
pin('bell', SHEEN2 + 0.12, GLOCK, 'D7', 1.6, 0.3, 0.3)
pin('vib', SHEEN2, VIB, 'D6', 2.5, 0.46, 0.1)
cue(SHEEN2, '最后一道光带扫过落版', '手摇钟 D6+A6、钟琴 D7、颤音琴 D6（高音 do）')


# ───────────────────────── 合成拟音 ─────────────────────────
def stereo(n=N):
    return np.zeros((n, 2), np.float32)


FX_ROOM = stereo()  # 伽利略的屋子：水滴、滚动、木头
FX_DRY = stereo()  # 贴近的声音：纸、笔
FX_AIR = stereo()  # 光漫开 / 转场的气息
FX_AMB = stereo()  # 教室窗外


MASTER_EST = 3.7  # 总线增益的估计值（dB）；下面的电平都写成片里的峰值 dBFS


def put(buf, x, at, level, pan=0.0):
    """把 x 归一化后按「成片里的峰值电平」放进去。"""
    X.add(buf, (X.norm(np.asarray(x, np.float64)) * 10 ** ((level - MASTER_EST) / 20)).astype(np.float32), at, 1.0, pan)


def put_moving(buf, x, at, level, pan0, pan1, curve=1.0):
    x = X.norm(np.asarray(x, np.float64))
    gain = 10 ** ((level - MASTER_EST) / 20)
    u = np.linspace(0, 1, len(x)) ** curve
    pan = pan0 + (pan1 - pan0) * u
    s = int(at * SR)
    e = min(len(buf), s + len(x))
    k = e - s
    buf[s:e, 0] += (x[:k] * gain * np.cos((pan[:k] + 1) * np.pi / 4) * 1.414).astype(np.float32)
    buf[s:e, 1] += (x[:k] * gain * np.sin((pan[:k] + 1) * np.pi / 4) * 1.414).astype(np.float32)


def drip(pitch=1.0):
    """水滴：气泡合拢时音高往上一挑，很短。"""
    d = 0.26
    t = X.t_(d)
    f = (680 + 980 * (1 - np.exp(-t / 0.011))) * pitch
    tone = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.032)
    tick = X.hp(X.noise(d), 3200) * np.exp(-t / 0.0018) * 0.3
    low = np.sin(2 * np.pi * 210 * pitch * t) * np.exp(-t / 0.018) * 0.22
    y = tone + tick + low
    y[:48] *= np.linspace(0, 1, 48)
    return X.norm(y)


def ball_roll(dur=8.0):
    """铜球在木槽里滚：越滚越快——滚动的「咕噜」频率、亮度、音量都跟着速度走。"""
    t = X.t_(dur)
    v = t / dur
    body = X.bp(X.noise(dur), 110, 700)
    grit = X.bp(X.noise(dur), 900, 3600)
    rot = 2 * np.pi * np.cumsum(0.6 + 5.0 * v) / SR  # 转一圈磕一下木纹
    am = 0.55 + 0.45 * np.abs(np.sin(rot)) ** 1.5
    wob = 0.85 + 0.15 * np.sin(2 * np.pi * 0.7 * t + 1.0)
    y = (body * (0.5 + 0.5 * v) + grit * 0.5 * v ** 1.6) * am * wob
    env = np.minimum(1, t / 0.5) * (0.12 + 0.88 * v ** 0.9)
    env[-int(0.03 * SR):] *= np.linspace(1, 0, int(0.03 * SR))
    return X.norm(y * env)


def air(d, lo=1500, hi=8000, shape='swell', seed_gain=1.0):
    """一口气：带通噪声。swell = 中间鼓起来；rise = 一路涨到头再收。"""
    t = X.t_(d)
    n = X.bp(X.noise(d), lo, hi)
    if shape == 'swell':
        env = np.sin(np.pi * t / d) ** 2
    else:
        u = t / d
        env = u ** 2.2 * np.minimum(1, (1 - u) / 0.1)
    return X.norm(n * env) * seed_gain


def paper(d=0.3):
    """纸卡滑进来。"""
    t = X.t_(d)
    u = t / d
    n = X.bp(X.noise(d), 700, 5200)
    env = np.sin(np.pi * u) ** 1.4 * (1 - 0.45 * u)
    return X.norm(n * env)


def flick(pitch=1.0):
    """一张小卡片翻起来。"""
    d = 0.045
    t = X.t_(d)
    n = X.bp(X.noise(d), 1400 * pitch, 5200 * pitch)
    return X.norm(n * np.exp(-t / 0.009) * np.minimum(1, t / 0.002))


def pen(d):
    """笔在纸上画一道。"""
    t = X.t_(d)
    n = X.bp(X.noise(d), 1700, 7200)
    am = 0.68 + 0.32 * np.sin(2 * np.pi * 29 * t + 1.4 * np.sin(2 * np.pi * 6.5 * t))
    env = np.minimum(1, t / 0.035) * np.minimum(1, (d - t) / 0.07)
    return X.norm(n * am * env)


def gimlet():
    """手钻拧一下木头。"""
    d = 0.12
    t = X.t_(d)
    f0 = 95
    saw = 2 * ((t * f0 * (1 + 0.25 * np.sin(2 * np.pi * 11 * t))) % 1) - 1
    y = X.bp(saw, 500, 2600) * np.abs(np.sin(2 * np.pi * 27 * t)) ** 2 * np.sin(np.pi * t / d)
    return X.norm(y)


def chirp(f0, f1, d, bend=0.0):
    t = X.t_(d)
    u = t / d
    f = f0 + (f1 - f0) * u + bend * np.sin(np.pi * u)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.sin(np.pi * u) ** 1.5


def bird(kind=0):
    """很远的一只鸟：几个音节。"""
    if kind == 0:
        parts = [(chirp(4100, 5000, 0.07, 350), 0.0), (chirp(4200, 5100, 0.07, 350), 0.14), (chirp(5000, 3500, 0.13), 0.29)]
    elif kind == 1:
        parts = [(chirp(3300, 4300, 0.06, 200), 0.0), (chirp(4300, 3300, 0.06, 200), 0.09), (chirp(3300, 4300, 0.06, 200), 0.18), (chirp(4300, 3300, 0.08, 200), 0.27)]
    else:
        parts = [(chirp(5200, 4300, 0.09), 0.0), (chirp(4300, 5300, 0.11, 400), 0.16)]
    n = int((parts[-1][1] + 0.2) * SR)
    y = np.zeros(n)
    for x, at in parts:
        s = int(at * SR)
        y[s:s + len(x)] += x
    return X.lp(y, 6500)


# —— 伽利略 ——
for k, t in enumerate(DRIPS):
    put(FX_ROOM, drip([1.0, 0.94, 1.05, 0.97, 1.03, 0.95][k]), t, -13, -0.3)
    cue(t, f'水钟滴下第 {k + 1} 滴', '水滴（合成）')
put_moving(FX_ROOM, ball_roll(8.0), RELEASE, -19.5, -0.35, 0.55, 2.0)
cue(RELEASE, '松手，铜球开始滚（8 s，越来越快）', '铜球滚过木槽（合成，频率/亮度/音量随速度）')
put(FX_ROOM, S.hit('woodblock', 'b', 0.42), STOP, -13, 0.55)
put(FX_ROOM, S.hit('woodblock', 'b', 0.2), STOP + 0.24, -21, 0.55)
cue(STOP, '铜球撞到挡块，轻轻弹一下', '木鱼两下（采样）')
put(FX_AIR, air(1.15), BLOOM1 - 0.05, -21, -0.6)
put(FX_AIR, air(1.15), BLOOM1 - 0.05, -21, 0.6)
cue(BLOOM1, '窗外的光漫满画面 → 牛顿', '气息 + 竖琴上行刮奏')
# —— 牛顿 ——
for i in range(3):
    put(FX_DRY, gimlet(), CUE['drill'] + 0.02 + 0.13 * i, -19, -0.6)
put(FX_DRY, X.clack(1.1, 1.0), T_HOLE, -20, -0.6)
cue(CUE['drill'], '在窗板上钻孔 → 小孔亮起（%.2f s）' % T_HOLE, '手钻三下 + 木头轻响（合成）')
cue(T_BEAM, '光束射出', '弓拉颤音琴 A5 长音（在 BGM 里）')
put_moving(FX_AIR, air(1.25, 1200, 7000), SWEEP_COL - 0.05, -20, -0.7, 0.7)
cue(SWEEP_COL, '彩虹扫过画面 → 法拉第', '气息从左到右 + 竖琴刮奏')
# —— 法拉第 ——
put(FX_AIR, X.whoosh(0.3), 32.9 - 0.18, -22, -0.3)
put(FX_DRY, X.step(1.0), KICK, -30, 0.45)
cue(32.9, '磁铁推进线圈', '很轻的一下挥动（合成）')
# —— 四张小画 ——
put_moving(FX_AIR, air(0.95, 900, 5000), Y_IN, -22, 0.0, 0.3)
cue(Y_IN, '法拉第的画面缩成第三张小画', '气息 + 竖琴下行刮奏')
put_moving(FX_AIR, air(1.9, 4500, 11000), Y_SWEEP, -33, -0.8, 0.8)
put(FX_AIR, air(1.1, 800, 5000), Y_OPEN, -23, 0.3)
put(FX_AIR, air(1.1, 800, 5000), Y_OPEN + 0.02, -25, -0.3)
cue(Y_OPEN, '第四张小画打开成教室', '气息；音乐只留一个悬着的 C#')
# —— 教室：窗外很远的鸟，别的什么都没有 ——
amb = X.bp(X.brown(9.2), 140, 900) * 0.5 + X.bp(X.noise(9.2), 1500, 5000) * 0.05
t9 = X.t_(9.2)
amb *= np.minimum(1, t9 / 1.2) * np.minimum(1, (9.2 - t9) / 1.5)
put(FX_AMB, amb, 40.6, -38, -0.4)
put(FX_AMB, np.roll(amb, 7777), 40.6, -38, 0.4)
for t, kind, level, pan in [(41.25, 0, -25, -0.6), (43.3, 2, -32, -0.3), (45.95, 1, -24, -0.5), (46.75, 0, -28, -0.7)]:
    put(FX_AMB, bird(kind), t, level, pan)
cue(41.25, '空教室', '窗外远处的鸟（合成）；音乐停')
# —— 屏幕 / 推进 ——
put(FX_AIR, air(1.2, 900, 6500, 'rise'), PUSH, -17, -0.5)
put(FX_AIR, air(1.2, 900, 6500, 'rise'), PUSH, -17, 0.5)
cue(PUSH, '镜头推进屏幕（落在 %.2f s）' % LAND, '气息渐强 + 竖琴上行刮奏')
# —— 产品 ——
for i, t in enumerate(LABS):
    put(FX_DRY, paper(0.3), t - 0.03, -18, -0.25)
    cue(t, ['斜面运动', '小孔成像', '变压器'][i] + ' 的卡片滑入', '纸卡滑动（合成）')
put(FX_DRY, paper(0.3), EC_IN - 0.02, -19, 0.0)
cue(EC_IN, '实验中心滑入', '纸卡滑动（合成）')
put(FX_DRY, pen(0.42), CIRCLE, -15, 0.5)
cue(CIRCLE, '手绘圈出「76」', '笔在纸上画（合成）')
put_moving(FX_AIR, air(0.95, 800, 5000), WALL_IN, -22, 0.2, -0.2)
cue(WALL_IN, '拉远成 76 张卡片的墙', '气息')
for c in range(16):
    put(FX_DRY, flick(0.85 + 0.03 * c), WAVE + 0.06 + 0.044 * c, -20 + 3 * np.sin(np.pi * c / 15), -0.75 + 0.1 * c)
cue(WAVE, '卡片墙从左到右起一道波浪', '十六下卡片轻翻（合成）+ 竖琴刮奏')
put(FX_DRY, P.pluck('kalimba', 'A5', None, 0.6), ASK, -15, 0.4)
cue(ASK, '问题气泡弹出', '卡林巴 A5 一声')
put(FX_DRY, pen(0.36), UNDERLINE, -16, -0.1)
cue(UNDERLINE, '划出「守恒校验 67/67 项通过」', '笔在纸上画（合成）')
# —— 山谷 ——
put(FX_AIR, air(1.4, 900, 6000), VALLEY - 0.05, -19, -0.5)
put(FX_AIR, air(1.4, 900, 6000), VALLEY - 0.05, -19, 0.5)
cue(VALLEY, '水彩从太阳处晕开 → 山谷', '气息 + 竖琴刮奏 + D 和弦')
cue(BEAM, '光束出发，走向学校（到 %.2f s）' % REACH, '弓拉颤音琴 A5 长音（在 BGM 里）')
put(FX_AIR, air(1.0, 1000, 7000, 'rise'), SUN, -21, -0.4)
put(FX_AIR, air(1.0, 1000, 7000, 'rise'), SUN, -21, 0.4)
cue(SUN, '太阳的光漫成纸白 → 落版', '气息渐强；音乐停在属和弦，C# 悬着')
cue(TURN, '「轮到你了。」出现', '主和弦：C# 解决到 D（在 BGM 里）')


# ───────────────────────── 渲染各条总线 ─────────────────────────
def render(bank):
    out = {}
    for k, evs in bank.items():
        out[k] = S.render(evs, TOTAL, master=False)[:N] if evs else stereo()
    return out


def k_weight(x):
    y = lfilter([1.53512485958697, -2.69169618940638, 1.19839281085285], [1.0, -1.69065929318241, 0.73248077421585], x, axis=0)
    return lfilter([1.0, -2.0, 1.0], [1.0, -1.99004745483398, 0.99007225036621], y, axis=0)


def lufs(x, t0=None, t1=None):
    """BS.1770 综合响度（400 ms 块、75% 重叠、-70 绝对门限、-10 LU 相对门限）。"""
    x = np.asarray(x, np.float64)
    if x.ndim == 1:
        x = np.stack([x, x], 1)
    if t0 is not None:
        x = x[int(t0 * SR):int(t1 * SR)]
    y = k_weight(x)
    blk, hop = int(0.4 * SR), int(0.1 * SR)
    if len(y) < blk:
        return -99.0
    z = np.array([np.mean(y[i:i + blk] ** 2, axis=0).sum() for i in range(0, len(y) - blk + 1, hop)])
    lk = -0.691 + 10 * np.log10(z + 1e-12)
    z1 = z[lk > -70]
    if not len(z1):
        return -99.0
    rel = -0.691 + 10 * np.log10(z1.mean()) - 10
    z2 = z[(lk > -70) & (lk > rel)]
    return float(-0.691 + 10 * np.log10(z2.mean())) if len(z2) else -99.0


def true_peak(x):
    return float(20 * np.log10(np.abs(resample_poly(np.asarray(x, np.float64), 4, 1, axis=0)).max() + 1e-12))


def db(g):
    return 10 ** (g / 20)


print('rendering buses …')
bgm_bus = render(BGM)
pin_bus = render(PIN)
ROOMS = {'harp': (0.55, 0.22), 'vib': (0.7, 0.26), 'bell': (0.75, 0.3), 'mar': (0.42, 0.14), 'bass': (0.3, 0.05), 'perc': (0.4, 0.12)}
GAIN = {'harp': 1.0, 'vib': 0.85, 'bell': 0.6, 'mar': 1.5, 'bass': 1.0, 'perc': 0.7}
bgm = stereo()
WIN = [('伽利略', 3.1, 11.1), ('牛顿', 15.3, 27.0), ('法拉第', 28.3, 35.2), ('产品', 51.45, 68.7), ('山谷', 68.75, 78.0), ('落版', 79.6, 83.5)]
print('  ' + ' ' * 28 + ''.join(f'{w[0]:>7s}' for w in WIN))
for k, x in bgm_bus.items():
    y = S.room(x, *ROOMS[k]) * GAIN[k]
    print(f'  bgm/{k:5s} {len(BGM[k]):4d} notes  {lufs(y):6.1f} LUFS ' + ''.join(f'{lufs(y, a, b):8.1f}' for _, a, b in WIN))
    bgm += y
pins = stereo()
for k, x in pin_bus.items():
    y = S.room(x, *ROOMS[k]) * GAIN[k]
    print(f'  pin/{k:5s} {len(PIN[k]):4d} notes  {lufs(y):6.1f} LUFS  peak {20 * np.log10(np.abs(y).max() + 1e-9):6.1f} dB')
    pins += y
foley = S.room(FX_ROOM, 0.45, 0.22) + S.room(FX_DRY, 0.3, 0.08) + S.room(FX_AIR, 0.6, 0.2) + S.room(FX_AMB, 0.8, 0.45)
print(f'  foley  {lufs(foley):6.1f} LUFS  peak {20 * np.log10(np.abs(foley).max() + 1e-9):6.1f} dB')

# ───────────────────────── 旁白 ─────────────────────────
def squeeze(x, thr=-25.0, ratio=3.0, knee=10.0):
    """旁白的轻压缩：TTS 的峰值比响度高很多，先收一收，总线限幅就不用硬压。"""
    e = np.sqrt(np.maximum(uniform_filter1d(x ** 2, int(0.012 * SR)), 1e-12))
    e = maximum_filter1d(e, size=int(0.004 * SR) * 2 + 1)
    lv = 20 * np.log10(e)
    over = lv - thr
    gr = np.where(over <= -knee / 2, 0.0, np.where(over >= knee / 2, over * (1 - 1 / ratio), (over + knee / 2) ** 2 / (2 * knee) * (1 - 1 / ratio)))
    gr = uniform_filter1d(gr, int(0.04 * SR))
    return x * 10 ** (-gr / 20)


vo = stereo()
VO_TARGET = -17.0
crest = []
for vid in sorted(START):
    x, sr = sf.read(os.path.join(PUB, f'vo/{vid}.wav'), dtype='float64')
    assert sr == SR, sr
    if x.ndim > 1:
        x = x.mean(1)
    x = X.hp(x, 70)
    x = x * db(VO_TARGET - lufs(x))
    x = squeeze(x)
    for _ in range(3):  # 旁白自己的限幅：峰值收到 −6.5 dBFS（成片约 −2.8），这样总线限幅基本不动，音乐不会被人声的峰值带着抖
        x = x * db(VO_TARGET - lufs(x))
        x = X.limit(x, db(-6.5), 0.004)
    k = int(0.008 * SR)
    x[:k] *= np.linspace(0, 1, k)
    x[-k:] *= np.linspace(1, 0, k)
    crest.append(20 * np.log10(np.abs(x).max()) - lufs(x))
    X.add(vo, x.astype(np.float32), START[vid], 1.0, 0.0)
vo_mono = vo.mean(1).astype(np.float64)

# ───────────────────────── 混音 ─────────────────────────
# 旁白说话时把音乐压下去（提前 0.12 s 让开，说完 0.5 s 回来）
env = np.sqrt(np.maximum(uniform_filter1d(vo_mono ** 2, int(0.05 * SR)), 0))
active = (env > db(-46)).astype(np.float64)
active = maximum_filter1d(active, size=int(0.3 * SR) * 2 + 1)
talk = uniform_filter1d(uniform_filter1d(active, int(0.4 * SR)), int(0.2 * SR))
tt = np.arange(N) / SR
# 各段的密度不一样（前半只有竖琴，产品段是全编制），用一条自动化曲线把听感拉平；落版没有旁白了，音乐往前站
ride = np.interp(tt, [0, 41.0, 46.0, 50.2, 51.45, 68.0, 68.75, 80.5, 81.3, 84], [4.5, 4.5, 3.0, 1.0, 0.0, 0.0, 0.5, 0.5, 3.0, 3.0])
bgm_level = db(-25.5 - lufs(bgm))  # 音乐不压时的综合响度
bgm = bgm * bgm_level * db(ride - 6.5 * talk)[:, None]
print(f'  pins: LUFS {lufs(pins):.1f}')
pins_g, foley_g = 1.0, 1.0  # 钉点音的电平由各自的 gain 定，拟音的电平在 put() 里按成片峰值写死
sfx_stem = (pins * pins_g + foley * foley_g) * db(-2.5 * talk)[:, None]
# 首尾
fade = np.ones(N)
k0, k1 = int(82.7 * SR), int(83.9 * SR)
fade[k0:k1] = np.cos(np.linspace(0, np.pi / 2, k1 - k0)) ** 2
fade[k1:] = 0
bgm *= fade[:, None]
sfx_stem *= fade[:, None]

mix = vo + sfx_stem + bgm
g_master = db(-14.0 - lufs(mix))
# 总线限幅：在 stem 的和上算一条增益曲线，再同样乘到每条 stem 上（和 = 限幅后的和）。
# 带 BGM / 不带 BGM 两种和都要守住上限，取两者里更高的峰值。
CEIL = db(-2.0)
for _ in range(4):
    m = np.maximum(np.abs(mix * g_master).max(axis=1), np.abs((vo + sfx_stem) * g_master).max(axis=1))
    look = int(0.008 * SR)
    pk = maximum_filter1d(m, size=2 * look + 1)
    gl = np.minimum(1.0, CEIL / np.maximum(pk, 1e-9))
    gl = uniform_filter1d(gl, size=look)
    lim = mix * g_master * gl[:, None]
    over = -14.0 - lufs(lim)
    if abs(over) < 0.05:
        break
    g_master *= db(over)
curve = (g_master * gl)[:, None]
stems = {'vo': vo * curve, 'sfx': sfx_stem * curve, 'bgm': bgm * curve}
mix_bgm = stems['vo'] + stems['sfx'] + stems['bgm']
mix_nobgm = stems['vo'] + stems['sfx']

os.makedirs(OUT, exist_ok=True)
os.makedirs(DBG, exist_ok=True)
for k, x in stems.items():
    sf.write(os.path.join(OUT, f'{k}.wav'), x.astype(np.float32), SR, subtype='PCM_24')
sf.write(os.path.join(DBG, 'mix-bgm.wav'), mix_bgm.astype(np.float32), SR, subtype='PCM_24')
sf.write(os.path.join(DBG, 'mix-nobgm.wav'), mix_nobgm.astype(np.float32), SR, subtype='PCM_24')
CUES.sort(key=lambda c: c['t'])
json.dump({'fps': 30, 'note': '由 scripts/v5-score.py 生成；t 为画面动作的时刻（秒）', 'cues': CUES}, open(os.path.join(ROOT, 'src/v5/sound-cues.json'), 'w', encoding='utf8'), ensure_ascii=False, indent=1)

# ───────────────────────── 报告 ─────────────────────────
print(f'\nmaster gain {20 * np.log10(g_master):+.2f} dB   limiter max reduction {20 * np.log10(gl.min()):.2f} dB   limited samples {np.mean(gl < 0.999) * 100:.2f}%')
print(f'mix (BGM)    {lufs(mix_bgm):6.2f} LUFS   true peak {true_peak(mix_bgm):6.2f} dBTP')
print(f'mix (no BGM) {lufs(mix_nobgm):6.2f} LUFS   true peak {true_peak(mix_nobgm):6.2f} dBTP')
print(f'stems: vo {lufs(stems["vo"]):6.2f}   sfx {lufs(stems["sfx"]):6.2f}   bgm {lufs(stems["bgm"]):6.2f} LUFS')
print('\n旁白 vs 音乐（每句话的时间段内，短时响度）：')
worst = 99
for vid in sorted(START):
    a, b = START[vid], START[vid] + DUR[vid]
    lv, lm, ls = lufs(stems['vo'], a, b), lufs(stems['bgm'], a, b), lufs(stems['sfx'], a, b)
    worst = min(worst, lv - lm)
    print(f'  {vid} {a:5.1f}–{b:5.1f}  vo {lv:6.1f}  bgm {lm:6.1f}  sfx {ls:6.1f}   vo−bgm {lv - lm:5.1f} dB')
print(f'  最小差值 {worst:.1f} dB')
print('\n每 6 s 的响度（BGM 版）：')
for a in range(0, 84, 6):
    print(f'  {a:2d}–{a + 6:2d}s  mix {lufs(mix_bgm, a, a + 6):6.1f}   bgm {lufs(stems["bgm"], a, a + 6):6.1f}   sfx {lufs(stems["sfx"], a, a + 6):6.1f}')
pk_vo = 20 * np.log10(np.abs(stems['vo']).max() + 1e-9)
print('\n旁白各句压缩后的峰值因数（dB）：', ' '.join(f'{c:.1f}' for c in crest))
print(f'\n旁白 stem：峰值 {pk_vo:.1f} dBFS，响度 {lufs(stems["vo"]):.1f} LUFS（峰值因数 {pk_vo - lufs(stems["vo"]):.1f} dB）；总线增益估计 {MASTER_EST} dB，实际 {20 * np.log10(g_master):.2f} dB')
print('\n钉点音在 SFX stem 里的峰值（dBFS，0.25 s 窗）：')
pn = pins * pins_g * db(-2.5 * talk)[:, None] * curve
row = []
for c in CUES:
    if any(k in c['sound'] for k in ('钟琴', '颤音琴 ', '手摇钟', '管钟', '颤音琴+')) and '（在 BGM 里）' not in c['sound']:
        seg = pn[int(c['t'] * SR):int((c['t'] + 0.25) * SR)]
        row.append(f"{c['t']:6.2f} {20 * np.log10(np.abs(seg).max() + 1e-9):6.1f}")
for i in range(0, len(row), 6):
    print('  ' + '   '.join(row[i:i + 6]))
print('\n拟音在 SFX stem 里的峰值（dBFS）：')
fo = foley * foley_g * curve
for name, a, b in [('水滴', 1.05, 1.5), ('滚动 前段', 3.5, 5.0), ('滚动 后段', 9.5, 11.0), ('挡块', 11.08, 11.5), ('手钻', CUE['drill'], T_HOLE + 0.2), ('彩虹气息', 27.0, 28.3), ('磁铁挥动', 32.7, 33.1), ('缩成小画', 35.2, 36.2), ('鸟 1', 41.2, 41.8), ('鸟 3', 45.9, 46.5), ('推进气息', 50.3, 51.5), ('纸卡', 53.9, 54.4), ('画圈', CIRCLE, CIRCLE + 0.45), ('卡片波浪', WAVE, WAVE + 1.0), ('气泡', ASK, ASK + 0.4), ('划线', UNDERLINE, UNDERLINE + 0.4), ('山谷气息', 68.7, 70.1), ('太阳气息', 77.1, 78.1)]:
    seg = fo[int(a * SR):int(b * SR)]
    print(f'  {name:8s} {a:6.2f}s  peak {20 * np.log10(np.abs(seg).max() + 1e-9):6.1f}   rms {20 * np.log10(np.sqrt(np.mean(seg ** 2)) + 1e-9):6.1f}')
print('\ncredits:', S.credits(sorted({e['inst'] for b in (BGM, PIN) for evs in b.values() for e in evs} | {'woodblock'})))
print('cues:', len(CUES), '→ src/v5/sound-cues.json')
