"""Prepare a generated plate for compositing: find the four inner corners of the black display, measure it, clean the plate.

    python tools/plate_prep.py            # every plate named in plates/plates.json
    python tools/plate_prep.py desk       # one

For each plate in plates/plates.json ({ "<name>": { "raw": "desk-copy-1", "dark": 8, "inset": 0.0, "patch": [...] } }):
  plates/<name>.jpg          the plate the film shows (3840x2160, cleaned)
  plates/<name>.json         { size, quad: [TL, TR, BR, BL] in plate pixels, aspect, radius }
  out/plates/<name>_quad.jpg the plate with the quad drawn on it, to check by eye that the corners sit inside the bezel

Corner finding: the display is the largest connected region darker than `dark` (max of R, G, B). Each of its four sides is a
straight line fitted to the boundary pixels of the middle 70% of that side (rounded corners and the notch do not vote), and
the corners are where those lines meet. Run with the Lemo-Opuscar library's Python (numpy, scipy, Pillow).
"""
import json, os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage as ndi

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = json.load(open(os.path.join(HERE, 'plates/plates.json')))
os.makedirs(os.path.join(HERE, 'out/plates'), exist_ok=True)


def fit_side(mask, side, x0, x1, y0, y1):
    """Fit a line to one side of the dark region. Returns (a, b): x = a*y + b for left/right, y = a*x + b for top/bottom."""
    pts = []
    if side in ('left', 'right'):
        for y in range(int(y0 + 0.15 * (y1 - y0)), int(y1 - 0.15 * (y1 - y0)), 2):
            xs = np.flatnonzero(mask[y, x0 - 4:x1 + 5])
            if len(xs): pts.append((y, (xs[0] if side == 'left' else xs[-1] + 1) + x0 - 4))
    else:
        for x in range(int(x0 + 0.15 * (x1 - x0)), int(x1 - 0.15 * (x1 - x0)), 2):
            ys = np.flatnonzero(mask[y0 - 4:y1 + 5, x])
            if len(ys): pts.append((x, (ys[0] if side == 'top' else ys[-1] + 1) + y0 - 4))
    p = np.array(pts, dtype=np.float64)
    keep = np.ones(len(p), bool)
    for _ in range(4):                                   # least squares, dropping what sits off the line (notch, reflections, a head)
        a, b = np.polyfit(p[keep, 0], p[keep, 1], 1)
        r = np.abs(p[:, 1] - (a * p[:, 0] + b))
        keep = r < max(1.5, 2.5 * np.median(r[keep]))
    return a, b, int(keep.sum()), len(p), float(np.abs(p[keep, 1] - (a * p[keep, 0] + b)).mean())


def meet(v, h):
    """Where a near-vertical line x = av*y + bv meets a near-horizontal line y = ah*x + bh."""
    (av, bv), (ah, bh) = v, h
    y = (ah * bv + bh) / (1 - ah * av)
    return [av * y + bv, y]


def true_aspect(q, W, H):
    """Width / height of the rectangle whose picture is the quad q (TL, TR, BR, BL), principal point at the image centre
    (Zhang & He, whiteboard scanning). Falls back to the ratio of mean side lengths when the view is almost frontal."""
    m1, m2, m4, m3 = [np.array([x - W / 2, y - H / 2, 1.0]) for x, y in q]      # their order: TL, TR, BL, BR
    k2 = np.dot(np.cross(m1, m4), m3) / np.dot(np.cross(m2, m4), m3)
    k3 = np.dot(np.cross(m1, m4), m2) / np.dot(np.cross(m3, m4), m2)
    n2, n3 = k2 * m2 - m1, k3 * m3 - m1
    side = lambda a, b: float(np.hypot(*(np.array(a) - np.array(b))))
    plain = (side(q[0], q[1]) + side(q[3], q[2])) / (side(q[0], q[3]) + side(q[1], q[2]))
    f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]) if abs(n2[2] * n3[2]) > 1e-12 else -1
    if not (f2 > 0): return plain, plain, None
    f = np.sqrt(f2)
    A = np.array([[f, 0, 0], [0, f, 0], [0, 0, 1.0]]); Ai = np.linalg.inv(A)
    return float(np.sqrt((n2 @ Ai.T @ Ai @ n2) / (n3 @ Ai.T @ Ai @ n3))), plain, float(f)


for name, cfg in CFG.items():
    if len(sys.argv) > 1 and name not in sys.argv[1:]: continue
    im = Image.open(os.path.join(HERE, 'plates/raw', cfg['raw'] + '.png')).convert('RGB')
    W, H = im.size
    px = np.asarray(im).astype(np.float32)

    # clean-ups (things the image model added that a photograph would not have: a watermark-like mark in a corner, a drawn
    # ring around a fingertip).
    # patch: [x, y, w, h, dx, dy, raw?] copies the patch that lies (dx, dy) away (in this picture, or in another raw
    #        picture taken from the same camera) over the rectangle, with a feathered edge; edges on the picture border stay full
    #        The grain (fine detail) comes from the copied patch; the light (coarse brightness) is carried in from the
    #        same-coloured surroundings of the rectangle, so the patch does not show as a lighter or darker square.
    for x, y, w, h, dx, dy, *other in cfg.get('patch', []):
        from_px = np.asarray(Image.open(os.path.join(HERE, 'plates/raw', other[0] + '.png')).convert('RGB')).astype(np.float32) if other else px
        m = 90                                                                     # work on the rectangle and a margin around it
        Y0, Y1, X0, X1 = max(0, y - m), min(H, y + h + m), max(0, x - m), min(W, x + w + m)
        area = px[Y0:Y1, X0:X1]; inside = np.zeros(area.shape[:2], bool); inside[y - Y0:y - Y0 + h, x - X0:x - X0 + w] = True
        src = from_px[y + dy:y + dy + h, x + dx:x + dx + w]
        alike = np.abs(area - np.median(src.reshape(-1, 3), axis=0)).max(axis=2) < 55          # the same material as the patch (wood, not sleeve or laptop)
        wgt = (alike & ~inside).astype(np.float32)
        light = np.stack([ndi.gaussian_filter(area[..., c] * wgt, 34) for c in range(3)], axis=-1) / np.maximum(ndi.gaussian_filter(wgt, 34), 1e-4)[..., None]
        sy0, sx0 = max(0, y + dy - m), max(0, x + dx - m)
        src_area = from_px[sy0:min(H, y + dy + h + m), sx0:min(W, x + dx + w + m)]
        grain = (src_area - ndi.gaussian_filter(src_area, (14, 14, 0)))[y + dy - sy0:y + dy - sy0 + h, x + dx - sx0:x + dx - sx0 + w]
        new = np.clip(light[y - Y0:y - Y0 + h, x - X0:x - X0 + w] + grain, 0, 255)
        feather = np.zeros((h + 2, w + 2), np.float32); f = max(3, min(w, h) // 8); feather[f:-f, f:-f] = 1
        if y + h >= H - 1: feather[-f - 1:, f:-f] = 1
        if x + w >= W - 1: feather[f:-f, -f - 1:] = 1
        feather = ndi.gaussian_filter(feather, f / 2.2)[1:-1, 1:-1, None]
        px[y:y + h, x:x + w] = px[y:y + h, x:x + w] * (1 - feather) + new * feather
    # open: [x, y, w, h, size] removes bright lines thinner than `size` px inside the rectangle (grey opening), leaving skin alone
    for x, y, w, h, size in cfg.get('open', []):
        roi = px[y:y + h, x:x + w]
        opened = np.stack([ndi.grey_opening(roi[..., c], size=(size, size)) for c in range(3)], axis=-1)
        opened = ndi.gaussian_filter(opened, (1.2, 1.2, 0))
        skin = ndi.binary_dilation(roi[..., 0] > 135, iterations=3)
        lift = np.clip((roi.mean(axis=2) - opened.mean(axis=2) - 1.0) / 3.0, 0, 1) * (~skin)
        feather = np.zeros((h, w), np.float32); f = 10; feather[f:-f, f:-f] = 1; feather = ndi.gaussian_filter(feather, f / 2.2)
        k = (lift * feather)[..., None]
        px[y:y + h, x:x + w] = roi * (1 - k) + opened * k

    L = px.max(axis=2)
    lab, n = ndi.label(L < cfg.get('dark', 8))
    sizes = ndi.sum(np.ones_like(L), lab, range(1, n + 1))
    mask = ndi.binary_fill_holes(lab == int(np.argmax(sizes)) + 1)
    mask = ndi.binary_opening(mask, iterations=2)
    ys, xs = np.where(mask); x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    fits = {s: fit_side(mask, s, x0, x1, y0, y1) for s in ('left', 'right', 'top', 'bottom')}
    line = {s: fits[s][:2] for s in fits}
    quad = [meet(line['left'], line['top']), meet(line['right'], line['top']), meet(line['right'], line['bottom']), meet(line['left'], line['bottom'])]
    # pull the corners in a little: the picture must stay inside the glass, never on the bezel
    inset = cfg.get('inset', 0.0)
    c = np.mean(quad, axis=0); quad = [list(c + (np.array(p) - c) * (1 - inset)) for p in quad]
    aspect, plain, focal = true_aspect(quad, W, H)
    # corner radius of the glass: how far the dark region's corner is cut away along the diagonal
    def cut(corner, towards):
        d = (np.array(towards) - np.array(corner)); d /= np.hypot(*d)
        for k in range(0, 200):
            x, y = np.array(corner) + d * k
            if mask[int(round(y)), int(round(x))]: return k
        return 0
    cuts = [cut(quad[i], quad[(i + 2) % 4]) for i in range(4)]
    radius = float(np.median(cuts)) / (np.sqrt(2) - 1) if np.median(cuts) > 1 else 0.0
    width = float(np.hypot(*(np.array(quad[1]) - np.array(quad[0]))))

    meta = {'size': [W, H], 'quad': [[round(float(x), 2), round(float(y), 2)] for x, y in quad], 'aspect': round(aspect, 4), 'aspectPlain': round(plain, 4),
            'radius': round(radius / width, 5), 'black': round(float(np.median(L[mask])), 1)}

    # whatever stands in front of the screen (a hand, a head): cut it out of the plate so it can go back on top of the page.
    # fg: [{ roi: [x, y, w, h], lo, hi }]: inside the rectangle, opacity rises from 0 at brightness `lo` (just above the glass
    # and its reflections) to 1 at `hi`. The colour is un-mixed from the black it was photographed against.
    meta['fg'] = []
    for i, c in enumerate(cfg.get('fg', [])):
        x, y, w, h = c['roi']; lo, hi = c.get('lo', 16), c.get('hi', 40)
        roi = px[y:y + h, x:x + w]; Lr = roi.max(axis=2)
        a = np.clip((Lr - lo) / (hi - lo), 0, 1)
        a = ndi.gaussian_filter(a, 0.7)
        edge = np.zeros((h, w), np.float32); f = 6; edge[f:-f, f:-f] = 1; edge = ndi.gaussian_filter(edge, 2.5)     # the rectangle itself must not show
        for side in c.get('open', ''):                     # sides where the thing runs on outside the rectangle: no fade there
            if side == 'l': edge[f:-f, :f + 8] = edge[f:-f, f + 8:f + 9]
            if side == 'r': edge[f:-f, -f - 8:] = edge[f:-f, -f - 9:-f - 8]
            if side == 'b': edge[-f - 8:, :] = edge[-f - 9:-f - 8, :]
            if side == 't': edge[:f + 8, :] = edge[f + 8:f + 9, :]
        a = a * edge
        rgb = np.clip(roi / np.maximum(a, 0.25)[..., None], 0, 255)
        out = np.dstack([rgb, a * 255]).astype(np.uint8)
        file = f'{name}_fg{i}.png'; Image.fromarray(out, 'RGBA').save(os.path.join(HERE, 'plates', file))
        meta['fg'].append({'file': file, 'x': x, 'y': y, 'w': w, 'h': h})
        Image.fromarray(np.dstack([rgb * (a[..., None]) + 255 * (1 - a[..., None])]).astype(np.uint8)).resize((w * 3, h * 3), Image.LANCZOS).save(os.path.join(HERE, 'out/plates', f'{name}_fg{i}.jpg'), quality=90)
    json.dump(meta, open(os.path.join(HERE, 'plates', name + '.json'), 'w'), indent=1)
    Image.fromarray(np.clip(px, 0, 255).astype(np.uint8)).save(os.path.join(HERE, 'plates', name + '.jpg'), quality=93, subsampling=0)

    # the check picture
    dbg = Image.fromarray(np.clip(px, 0, 255).astype(np.uint8)); d = ImageDraw.Draw(dbg)
    d.line([tuple(p) for p in quad] + [tuple(quad[0])], fill=(0, 255, 120), width=3)
    for i, (x, y) in enumerate(quad): d.ellipse([x - 14, y - 14, x + 14, y + 14], outline=(255, 60, 60), width=4); d.text((x + 20, y + 10), 'TL TR BR BL'.split()[i], fill=(255, 255, 0))
    dbg.resize((1920, 1080), Image.LANCZOS).save(os.path.join(HERE, 'out/plates', name + '_quad.jpg'), quality=90)
    for i, (x, y) in enumerate(quad):                     # each corner at 2x, to see the line against the bezel
        box = [int(x) - 90, int(y) - 60, int(x) + 90, int(y) + 60]
        dbg.crop(box).resize((720, 480), Image.LANCZOS).save(os.path.join(HERE, 'out/plates', f'{name}_corner{i}.jpg'), quality=90)
    print(name, json.dumps(meta), '| fit (kept/all, mean px off the line):', {s: (fits[s][2], fits[s][3], round(fits[s][4], 2)) for s in fits}, '| corner cuts', cuts, '| focal', focal)
