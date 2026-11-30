"""Prepare reproducible crops of existing product captures for static direction frames."""
import json
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent
ASSETS = ROOT / 'assets'
SOURCE = ROOT.parent / 'remotion' / 'public' / 'v5' / 'live' / 'chat'
CROPS = {
    'answer-context.png': ('s_00.jpg', (640, 0, 2630, 1110)),
    'answer-source.png': ('s_00.jpg', (640, 0, 2630, 895)),
    'answer-explanation.png': ('s_00.jpg', (640, 285, 2630, 895)),
    'answer-proof.png': ('s_00.jpg', (640, 970, 2630, 1730)),
    'answer-verification.png': ('s_04.jpg', (640, 785, 2630, 1530)),
}
records = []
for filename, (source, bounds) in CROPS.items():
    image = Image.open(SOURCE / source).convert('RGB')
    if not (0 <= bounds[0] < bounds[2] <= image.width and 0 <= bounds[1] < bounds[3] <= image.height):
        raise ValueError(f'Crop outside source image: {filename}')
    image.crop(bounds).save(ASSETS / filename)
    records.append({'file': filename, 'source': str((SOURCE / source).relative_to(ROOT.parent.parent)), 'sourceBoundsPx': bounds})

plate = Image.open(ASSETS / 'developer-desk-plate.png').convert('RGB')
answer = Image.open(ASSETS / 'answer-context.png').convert('RGB')
# Inner display corners measured in the 1360 x 768 plate, clockwise from top left.
quad = [(517, 92), (1218, 91), (1218, 502), (505, 500)]
input_corners = [(0, 0), (answer.width, 0), (answer.width, answer.height), (0, answer.height)]
rows, targets = [], []
for (x, y), (u, v) in zip(quad, input_corners):
    rows.extend([[x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]])
    targets.extend([u, v])
coefficients = np.linalg.solve(np.array(rows, dtype=float), np.array(targets, dtype=float))
screen = answer.transform(plate.size, Image.Transform.PERSPECTIVE, coefficients, Image.Resampling.BICUBIC)
mask_source = Image.new('L', answer.size, 255)
mask = mask_source.transform(plate.size, Image.Transform.PERSPECTIVE, coefficients, Image.Resampling.BICUBIC)
# The image is near black in the glass: add back only its faint reflection over the UI.
reflection = np.asarray(plate, dtype=np.float32)
ui = np.asarray(screen, dtype=np.float32)
combined = 255 - (255 - ui * .94) * (255 - reflection * .45) / 255
composite = Image.composite(Image.fromarray(np.clip(combined, 0, 255).astype('uint8')), plate, mask)
composite.save(ASSETS / 'developer-desk-composite.png')
records.append({'file': 'developer-desk-composite.png', 'source': 'developer-desk-plate.png + answer-context.png', 'displayQuadPx': quad, 'note': 'One static perspective composite for style direction; no tracking or generated video is implied.'})
(ASSETS / 'crops.json').write_text(json.dumps(records, ensure_ascii=False, indent=2) + '\n')
print(f'Prepared {len(records)} assets in {ASSETS}')
