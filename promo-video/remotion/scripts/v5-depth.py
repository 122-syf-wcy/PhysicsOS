"""v5《一束光》画板深度图：Depth Anything V2 Small（ONNX，本机 CPU），给水彩画板做 2.5D 视差。

    .venv-v5/bin/python scripts/v5-depth.py [name ...]      # public/v5/plates/<name>-1.png → public/v5/depth/<name>.png（8 bit，近处亮）

模型文件不入库：~/.cache/onebeam/depth-anything-v2-small.onnx（ModelScope onnx-community/depth-anything-v2-small，Apache-2.0）。
同时导出成片用的 JPEG 画板（public/v5/plates/<name>.jpg，3840×2160，quality 92）。
"""
import os
import sys

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(HERE)
PLATES = os.path.join(PROJ, 'public/v5/plates')
OUT = os.path.join(PROJ, 'public/v5/depth')
MODEL = os.path.expanduser('~/.cache/onebeam/depth-anything-v2-small.onnx')
os.makedirs(OUT, exist_ok=True)

names = sys.argv[1:] or ['galileo', 'newton', 'faraday', 'classroom', 'screen', 'valley']
sess = ort.InferenceSession(MODEL, providers=['CPUExecutionProvider'])
inp = sess.get_inputs()[0].name
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)

for name in names:
    src = os.path.join(PLATES, f'{name}-1.png')
    im = Image.open(src).convert('RGB')
    W, H = im.size
    # 输入边长取 14 的倍数；1022×574 足够给视差用，再大只会把笔触当成深度
    w, h = 1022, 574
    x = np.asarray(im.resize((w, h), Image.BICUBIC), dtype=np.float32) / 255.0
    x = ((x - MEAN) / STD).transpose(2, 0, 1)[None]
    d = sess.run(None, {inp: x})[0].squeeze().astype(np.float32)
    d = (d - d.min()) / (d.max() - d.min() + 1e-6)          # 1 = 近
    d = cv2.resize(d, (1920, 1080), interpolation=cv2.INTER_CUBIC)
    # 导向滤波味道的平滑：先双边去掉笔触噪声，再轻微膨胀前景，减少视差时前景边缘被背景“咬”
    d8 = np.clip(d * 255, 0, 255).astype(np.uint8)
    d8 = cv2.bilateralFilter(d8, 9, 40, 9)
    d8 = cv2.dilate(d8, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
    d8 = cv2.GaussianBlur(d8, (0, 0), 3.2)
    cv2.imwrite(os.path.join(OUT, f'{name}.png'), d8)
    im.save(os.path.join(PLATES, f'{name}.jpg'), quality=92, subsampling=0)
    print(f'{name}: plate {W}x{H} → depth 1920x1080 (min {d8.min()}, max {d8.max()}, mean {d8.mean():.0f})')
