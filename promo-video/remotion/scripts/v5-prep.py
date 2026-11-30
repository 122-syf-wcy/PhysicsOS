"""v5《一束光》素材整理（生图之后、合成之前）：

    .venv-v5/bin/python scripts/v5-prep.py

在 v5-depth.py 之后运行（它会重新导出各画板的 JPEG）。原始的 <name>-1.png 一律不动，只写成片用的文件：

1. 铜球：plates/ball-1.png（白底）→ sprites/ball.png（256×256 透明底，圆形羽化边）。
2. 法拉第：修掉画里静止的检流计指针（OpenCV inpaint）→ plates/faraday.jpg；成片里的指针由代码重画、可以摆动。
3. 伽利略：修掉画里静止的水滴 → plates/galileo.jpg；成片里的水滴由代码画，每 2 s 落一滴。
4. 伽利略深度图：斜面上方留一条等深带 → depth/galileo-band.png（铜球和标注跟着斜面一起做视差）。
5. 牛顿：「光还没进来」的底板 → plates/newton-off.jpg（只在有光的区域取用改画 newton-off-1.png）。
6. 法拉第：「磁铁还没推进去」的底板 → plates/faraday-pre.jpg（分层对齐后只取手臂、磁铁和线圈口）。
7. 山谷：「太阳还没照到」的底板 → plates/valley-pre.jpg（同一幅画调成清晨薄雾色，逐像素对齐）。
"""
import os

import cv2
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
PUB = os.path.join(os.path.dirname(HERE), 'public/v5')
os.makedirs(os.path.join(PUB, 'sprites'), exist_ok=True)

# ---- 1. 铜球 ----
im = np.asarray(Image.open(os.path.join(PUB, 'plates/ball-1.png')).convert('RGB')).astype(np.float32)
dist = 255.0 - im.min(axis=2)                      # 离纯白的距离
mask = (dist > 28).astype(np.uint8)
mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((9, 9), np.uint8))
ys, xs = np.nonzero(mask)
(cx, cy), r = cv2.minEnclosingCircle(np.stack([xs, ys], axis=1).astype(np.float32))
r_in = r * 0.975                                   # 往里收一点，去掉纸白的毛边
S = 256
half = r_in * 1.04
x0, y0 = cx - half, cy - half
crop = Image.fromarray(im.astype(np.uint8)).crop((int(round(x0)), int(round(y0)), int(round(x0 + 2 * half)), int(round(y0 + 2 * half)))).resize((S, S), Image.LANCZOS)
yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
d = np.hypot(xx - (S - 1) / 2, yy - (S - 1) / 2)
R = S / 2 / 1.04
alpha = np.clip((R - d) / 2.2, 0, 1)
out = np.dstack([np.asarray(crop), (alpha * 255).astype(np.uint8)])
Image.fromarray(out, 'RGBA').save(os.path.join(PUB, 'sprites/ball.png'))
print(f'ball: circle ({cx:.0f}, {cy:.0f}) r={r:.0f} → sprites/ball.png {S}px (ball radius {R:.1f}px)')

# ---- 2. 法拉第：修掉指针 ----
plate = cv2.imread(os.path.join(PUB, 'plates/faraday-1.png'), cv2.IMREAD_COLOR)
HUB = (3281, 1341)
m = np.zeros(plate.shape[:2], np.uint8)
cv2.fillPoly(m, [np.array([[3255, 1343], [3262, 1120], [3250, 1118], [3281, 1066], [3312, 1118], [3300, 1120], [3307, 1343]], np.int32)], 255)   # 指针 + 箭头 + 左侧的淡影，一直修到轴心
m = cv2.dilate(m, np.ones((5, 5), np.uint8))
fixed = cv2.inpaint(plate, m, 9, cv2.INPAINT_TELEA)
# 轴心的铜帽从原图贴回去（圆形羽化），这样修补边界上不会留下指针根部的深色
yy, xx = np.mgrid[HUB[1] - 40:HUB[1] + 40, HUB[0] - 40:HUB[0] + 40].astype(np.float32)
cap = np.clip((22.5 - np.hypot(xx - HUB[0], yy - HUB[1])) / 1.5, 0, 1)[..., None]
sl = (slice(HUB[1] - 40, HUB[1] + 40), slice(HUB[0] - 40, HUB[0] + 40))
fixed[sl] = (plate[sl].astype(np.float32) * cap + fixed[sl].astype(np.float32) * (1 - cap)).astype(np.uint8)
# 修补处补一点纸纹：从表盘上一块干净区域取高频纹理叠回去
x, y, w, h = 3240, 1060, 80, 270
src = plate[1250:1250 + h, 3090:3090 + w].astype(np.float32)   # 表盘左侧一块没有刻度和铜圈的纸面
tex = src - cv2.GaussianBlur(src, (0, 0), 6)
patch = fixed[y:y + h, x:x + w].astype(np.float32)
mm = cv2.GaussianBlur(m[y:y + h, x:x + w].astype(np.float32) / 255, (0, 0), 2)[..., None]
fixed[y:y + h, x:x + w] = np.clip(patch + tex * mm, 0, 255).astype(np.uint8)
cv2.imwrite(os.path.join(PUB, 'plates/faraday.jpg'), fixed, [cv2.IMWRITE_JPEG_QUALITY, 92])
print(f'faraday: needle inpainted (hub {HUB}) → plates/faraday.jpg')

# ---- 3. 伽利略：修掉画里静止的水滴（成片里的水滴由代码画，每 2 s 落一滴） ----
plate = cv2.imread(os.path.join(PUB, 'plates/galileo-1.png'), cv2.IMREAD_COLOR)
m = np.zeros(plate.shape[:2], np.uint8)
for (dx, dy) in [(1571, 836), (1571, 878), (1572, 912), (1572, 936)]:
    cv2.ellipse(m, (dx, dy), (11, 16), 0, 0, 360, 255, -1)
fixed = cv2.inpaint(plate, m, 7, cv2.INPAINT_TELEA)
cv2.imwrite(os.path.join(PUB, 'plates/galileo.jpg'), fixed, [cv2.IMWRITE_JPEG_QUALITY, 92])
print('galileo: painted drops removed → plates/galileo.jpg')

# ---- 4. 伽利略深度图：斜面上方留一条「等深带」 ----
# 铜球、影子、弧线和数字都画在斜面附近；这条带子里深度只沿斜面方向变化，视差位移时它们和斜面一起动，不会被拉扁。
dpath = os.path.join(PUB, 'depth/galileo.png')
depth = cv2.imread(dpath, cv2.IMREAD_GRAYSCALE).astype(np.float32)
DH, DW = depth.shape
K = 0.2221
cos_t = 1 / np.hypot(1, K)
vv, uu = np.mgrid[0:DH, 0:DW].astype(np.float32)
px, py = uu * (3840 / DW), vv * (2160 / DH)
ramp_y = 1051 + K * (px - 1050)
hgt = (ramp_y - py) * cos_t                         # 斜面线之上的垂直距离（画板像素）
# 斜面自己的深度：沿槽面下方一点取样，再沿 x 平滑
cols = np.arange(DW)
ry = np.clip(((1051 + K * (cols * (3840 / DW) - 1050)) + 24) / (2160 / DH), 0, DH - 1).astype(int)
line = depth[ry, cols]
line = cv2.GaussianBlur(line.reshape(1, -1), (0, 0), 40).reshape(-1)
smooth = lambda a, b, x: np.clip((x - a) / (b - a), 0, 1) ** 2 * (3 - 2 * np.clip((x - a) / (b - a), 0, 1))
w = smooth(-190, -70, hgt) * (1 - smooth(330, 470, hgt)) * smooth(820, 960, px)
banded = depth * (1 - w) + line[None, :] * w
cv2.imwrite(os.path.join(PUB, 'depth/galileo-band.png'), np.clip(banded, 0, 255).astype(np.uint8))
print(f'galileo depth: ramp band applied (ramp depth {line[300]:.0f}…{line[1800]:.0f}) → depth/galileo-band.png')


def feather(mask, sigma):
    """0/255 的遮罩 → 0…1 的柔边权重（H×W×1）。"""
    return (cv2.GaussianBlur(mask.astype(np.float32), (0, 0), sigma) / 255.0)[..., None]


# ---- 5. 牛顿：「光还没进来」的底板 ----
# newton-off-1.png 是以定稿画板为参考改画的（去掉光束、小孔和彩虹）。只在「有光」的区域取用改画，
# 其余像素仍是定稿画板本身，这样成片里把光「揭」出来时，画面别处一个像素都不变。
orig = cv2.imread(os.path.join(PUB, 'plates/newton-1.png'), cv2.IMREAD_COLOR).astype(np.float32)
edit = cv2.imread(os.path.join(PUB, 'plates/newton-off-1.png'), cv2.IMREAD_COLOR).astype(np.float32)
M = np.zeros(orig.shape[:2], np.uint8)
cv2.circle(M, (217, 705), 190, 255, -1)                                             # 小孔与光晕
cv2.line(M, (217, 705), (2040, 1203), 255, 170)                                     # 光束
cv2.fillPoly(M, [np.array([[90, 540], [1180, 560], [1180, 1360], [90, 1360]], np.int32)], 255)      # 窗板旁发亮的微尘
cv2.fillPoly(M, [np.array([[1880, 1040], [2260, 1040], [2300, 1640], [1860, 1640]], np.int32)], 255)  # 棱镜
cv2.fillPoly(M, [np.array([[2040, 1090], [3400, 800], [3400, 1700], [2040, 1330]], np.int32)], 255)   # 扇形色带
M[:, 2830:] = 255                                                                   # 右墙（光谱与光晕）
Mf = feather(M, 30)
off = orig * (1 - Mf) + edit * Mf
cv2.imwrite(os.path.join(PUB, 'plates/newton-off.jpg'), np.clip(off, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 92])
print('newton: off plate composited → plates/newton-off.jpg')

# ---- 6. 法拉第：「磁铁还没推进去」的底板 ----
# faraday-pre-1.png 整幅被重画过：背景差一两像素，人物差 6 px，桌上的线圈和检流计却右移了约 40 px。
# 所以分两层对齐后只取需要的两块：
#   B 层（按背景特征点做单应对齐）→ 取右臂、手和磁铁；
#   T 层（按线圈自己的特征点做相似变换对齐）→ 取线圈左端的空筒口。
# 其余像素仍是定稿画板（指针已修掉的 faraday.jpg），成片里两张底板切换时只有手臂和磁铁在动。
orig = cv2.imread(os.path.join(PUB, 'plates/faraday-1.png'), cv2.IMREAD_COLOR)
edit = cv2.imread(os.path.join(PUB, 'plates/faraday-pre-1.png'), cv2.IMREAD_COLOR)
g0 = cv2.cvtColor(orig, cv2.COLOR_BGR2GRAY)
g1 = cv2.cvtColor(edit, cv2.COLOR_BGR2GRAY)
sift = cv2.SIFT_create(12000)
k0, d0 = sift.detectAndCompute(g0, None)
k1, d1 = sift.detectAndCompute(g1, None)
matches = cv2.BFMatcher().knnMatch(d1, d0, k=2)
good = [a for a, b in matches if a.distance < 0.72 * b.distance]
src = np.float32([k1[m.queryIdx].pt for m in good])
dst = np.float32([k0[m.trainIdx].pt for m in good])
Hm, inl = cv2.findHomography(src, dst, cv2.RANSAC, 3.0)
res = np.linalg.norm(cv2.perspectiveTransform(src[inl.ravel() == 1].reshape(-1, 1, 2), Hm).reshape(-1, 2) - dst[inl.ravel() == 1], axis=1)
print(f'faraday-pre B: {len(good)} matches, {int(inl.sum())} inliers, residual median {np.median(res):.2f}px')
size = (orig.shape[1], orig.shape[0])
layer_b = cv2.warpPerspective(edit, Hm, size, flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REFLECT)
in_coil = (dst[:, 0] > 760) & (dst[:, 0] < 1460) & (dst[:, 1] > 1400) & (dst[:, 1] < 1820)
Sm, inl2 = cv2.estimateAffinePartial2D(src[in_coil], dst[in_coil], method=cv2.RANSAC, ransacReprojThreshold=3.0)
print(f'faraday-pre T: {int(in_coil.sum())} coil matches, {int(inl2.sum())} inliers, scale {np.hypot(Sm[0, 0], Sm[1, 0]):.3f}, shift ({Sm[0, 2]:.1f}, {Sm[1, 2]:.1f})')
layer_t = cv2.warpAffine(edit, Sm, size, flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REFLECT)
post = cv2.imread(os.path.join(PUB, 'plates/faraday.jpg'), cv2.IMREAD_COLOR).astype(np.float32)   # 定稿（指针已修掉）
M = np.zeros(orig.shape[:2], np.uint8)
cv2.fillPoly(M, [np.array([[160, 860], [600, 640], [900, 545], [1020, 600], [1015, 900], [965, 1150], [905, 1380], [850, 1440], [800, 1470], [790, 1700], [700, 1765], [160, 1765]], np.int32)], 255)
Mb = feather(M, 14)
pre = post * (1 - Mb) + layer_b.astype(np.float32) * Mb
M = np.zeros(orig.shape[:2], np.uint8)
cv2.ellipse(M, (884, 1612), (104, 200), 0, 0, 360, 255, -1)
Mt = feather(M, 7)
pre = pre * (1 - Mt) + layer_t.astype(np.float32) * Mt
cv2.imwrite(os.path.join(PUB, 'plates/faraday-pre.jpg'), np.clip(pre, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 92])
print('faraday: pre plate composited → plates/faraday-pre.jpg')


# 7 山谷「太阳还没照到」的底板：同一幅画调成清晨的薄雾色（偏冷、降饱和、略收对比，仍然是亮的），
#   成片里再用遮罩把定稿画板（暖色的阳光）沿着光束一点点揭出来。没有重画，所以两层逐像素对齐。
def valley_pre():
    im = np.asarray(Image.open(os.path.join(PUB, 'plates/valley.jpg')).convert('RGB')).astype(np.float32) / 255
    lum = (im * np.array([0.299, 0.587, 0.114], np.float32)).sum(2, keepdims=True)
    c = lum + (im - lum) * 0.42                       # 降饱和
    c = c * np.array([0.93, 0.975, 1.035], np.float32)  # 偏冷
    c = 0.5 + (c - 0.5) * 0.86 + 0.035                # 收一点对比，整体抬亮：是雾，不是暗
    # 画里已经画好的那道阳光（左上的太阳到学校）：在底板里压回雾色
    h, w = lum.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    sun = np.exp(-(((xx - 698) / 520) ** 2 + ((yy - 270) / 420) ** 2))[..., None]
    fog = np.array([0.90, 0.925, 0.94], np.float32)
    c = c * (1 - 0.5 * sun) + fog * (0.5 * sun)
    out = Image.fromarray((np.clip(c, 0, 1) * 255 + 0.5).astype(np.uint8))
    out.save(os.path.join(PUB, 'plates/valley-pre.jpg'), quality=92)
    print('valley-pre.jpg', out.size)


valley_pre()
