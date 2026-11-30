"""v5《一束光》程序纹理（确定性，固定随机种子）：

    .venv-v5/bin/python scripts/v5-tex.py

  public/v5/tex/paper.png   1920×1080  纸纹（接近白，带极淡的纤维与颗粒；正片叠底的原始形式，只作参照）
  public/v5/tex/paper-shade.png        同一张纸纹的半透明形式（片中用的是这张，见下面的说明）
  public/v5/tex/bloom.png   1536×1536  水彩晕开的遮罩（白色 + alpha：中间实、边缘不规则）
  public/v5/tex/bloom-edge.png         同一形状的边缘环（晕开时那圈略深的湿边）
  public/v5/tex/band.png    1920×260   字幕带上沿：画面向纸白过渡的不规则水彩边（纸色 + alpha）
"""
import os

import cv2
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), 'public/v5/tex')
os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(20261112)
PAPER = np.array([248, 250, 246], np.float32)


def fbm(h, w, scales, seed_rng):
    """多尺度平滑噪声，0..1。"""
    acc = np.zeros((h, w), np.float32)
    amp_sum = 0
    for s, amp in scales:
        n = seed_rng.random((max(2, h // s + 2), max(2, w // s + 2))).astype(np.float32)
        n = cv2.resize(n, (w, h), interpolation=cv2.INTER_CUBIC)
        acc += n * amp
        amp_sum += amp
    acc /= amp_sum
    return (acc - acc.min()) / (acc.max() - acc.min() + 1e-6)


# ---- 纸纹 ----
H, W = 1080, 1920
grain = rng.normal(0, 1, (H, W)).astype(np.float32)
grain = cv2.GaussianBlur(grain, (0, 0), 0.7)
fibre = cv2.GaussianBlur(rng.normal(0, 1, (H, W)).astype(np.float32), (0, 0), sigmaX=9, sigmaY=1.2)
cloud = fbm(H, W, [(220, 1.0), (90, 0.5)], rng) - 0.5
v = 1.0 - 0.018 * np.clip(grain, -2.5, 2.5) / 2.5 - 0.012 * np.clip(fibre / fibre.std(), -2.5, 2.5) / 2.5 - 0.02 * cloud
v = np.clip(v, 0.93, 1.0)
paper = np.dstack([v * 255, v * 255, v * 253]).astype(np.uint8)
Image.fromarray(paper).save(os.path.join(OUT, 'paper.png'))

# 同一张纸纹的「不用混合模式」写法：片中实际用的是这一张。
# 正片叠底 = 把底色乘以 T；等价于盖一层黑、alpha = 1 − T。蓝通道比红绿多暗一点（纸偏暖），
# 所以 alpha 取蓝通道的，红绿用一点纸色补回来（按纸白为底算，暗处的误差不到 1.5 级）。
# 这样纸纹只是一张普通的半透明图，不依赖 mix-blend-mode：放进任何独立的图层组里结果都一样。
t_rg, t_b = paper[..., 0].astype(np.float32), paper[..., 2].astype(np.float32)
a = 255.0 - t_b
comp = np.where(a > 0, (t_rg - t_b) / np.maximum(a, 1), 0)
shade = np.dstack([PAPER[0] * comp, PAPER[1] * comp, np.zeros_like(comp), a])
Image.fromarray(np.clip(np.round(shade), 0, 255).astype(np.uint8), 'RGBA').save(os.path.join(OUT, 'paper-shade.png'))

# ---- 晕开遮罩 ----
S = 1536
yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
dx, dy = (xx - S / 2) / (S / 2), (yy - S / 2) / (S / 2)
rad = np.hypot(dx, dy)
ang = np.arctan2(dy, dx)
# 半径方向的扰动：低频花瓣 + 噪声，水彩晕开的不规则边
lobes = 0.035 * np.sin(ang * 3 + 0.7) + 0.028 * np.sin(ang * 7 + 2.1) + 0.016 * np.sin(ang * 13 + 4.0)
noise = (fbm(S, S, [(120, 1.0), (48, 0.6), (18, 0.3)], rng) - 0.5) * 0.16
edge_r = 0.80 + lobes + noise
a = np.clip((edge_r - rad) / 0.035, 0, 1)
a = a * a * (3 - 2 * a)
alpha = (a * 255).astype(np.uint8)
white = np.full((S, S, 3), 255, np.uint8)
Image.fromarray(np.dstack([white, alpha]), 'RGBA').save(os.path.join(OUT, 'bloom.png'))
# 湿边：边缘内侧一圈
ring = np.clip(1 - np.abs((edge_r - rad) - 0.03) / 0.03, 0, 1) ** 1.5
ring_col = np.zeros((S, S, 3), np.uint8)
ring_col[...] = (96, 122, 108)
Image.fromarray(np.dstack([ring_col, (ring * 150).astype(np.uint8)]), 'RGBA').save(os.path.join(OUT, 'bloom-edge.png'))

# ---- 字幕带上沿 ----
BH, BW = 260, 1920
yy = np.mgrid[0:BH, 0:BW][0].astype(np.float32)
wob = (fbm(BH, BW, [(260, 1.0), (90, 0.55), (30, 0.25)], rng) - 0.5) * 70
u = np.clip((yy + wob - 60) / 110, 0, 1)
u = u * u * (3 - 2 * u)
band = np.dstack([np.broadcast_to(PAPER, (BH, BW, 3)).astype(np.uint8), (u * 255).astype(np.uint8)])
Image.fromarray(band, 'RGBA').save(os.path.join(OUT, 'band.png'))
print('tex written:', sorted(os.listdir(OUT)))
