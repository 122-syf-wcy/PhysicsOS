"""Prepare existing illustrations and licensed font subsets; no asset generation."""
from hashlib import sha256
import json
from pathlib import Path
import unicodedata

from fontTools import subset
from fontTools.ttLib import TTFont
from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
FONT_REVISION = "cc39c4c2c304bc368c9b7c311ea2bcc6013299fe"

source_text = "\n".join(
    path.read_text(encoding="utf-8")
    for path in sorted(HERE.iterdir())
    if path.suffix in {".mjs", ".js", ".css"}
)
characters = {
    ord(character) for character in source_text
    if not unicodedata.category(character).startswith("C")
}
characters.update(range(32, 127))
characters.update(map(ord, " −←→↗↙×"))
manifest = {"fontRevision": FONT_REVISION, "fonts": [], "images": []}

for kind in ("Sans", "Serif"):
    source = HERE / ".cache" / f"Noto{kind}SC.ttf"
    if not source.is_file():
        raise SystemExit(f"Download the pinned official Noto {kind} SC font first: {source.name}")
    font = TTFont(source, recalcTimestamp=False)
    available = set(font.getBestCmap())
    missing = sorted(characters - available)
    missing_cjk = [codepoint for codepoint in missing if 0x3400 <= codepoint <= 0x9FFF]
    if missing_cjk:
        raise SystemExit(f"Missing Chinese glyphs: {missing_cjk}")
    copyright_text = font["name"].getDebugName(0)
    options = subset.Options()
    options.name_IDs = ["*"]
    options.name_legacy = True
    options.name_languages = ["*"]
    options.layout_features = ["*"]
    options.recalc_timestamp = False
    options.notdef_glyph = True
    options.notdef_outline = True
    worker = subset.Subsetter(options=options)
    worker.populate(unicodes=characters & available)
    worker.subset(font)
    family = f"PhysicsOS Preview {kind}"
    names = {
        1: family,
        2: "Regular",
        3: f"PhysicsOSPreview{kind}-subset-20261116",
        4: family,
        6: f"PhysicsOSPreview{kind}-Regular",
        16: family,
        17: "Regular",
        25: f"PhysicsOSPreview{kind}",
    }
    for record in list(font["name"].names):
        if record.nameID in names:
            font["name"].setName(names[record.nameID], record.nameID, record.platformID, record.platEncID, record.langID)
    for name_id, value in names.items():
        font["name"].setName(value, name_id, 3, 1, 0x409)
    font.flavor = "woff2"
    target = HERE / "fonts" / f"preview-{kind.lower()}.woff2"
    font.save(target)
    check = TTFont(target)
    if not (characters & available).issubset(check.getBestCmap()):
        raise SystemExit(f"Font subset coverage failed: {kind}")
    manifest["fonts"].append({
        "family": family,
        "original": f"Noto {kind} SC",
        "copyright": copyright_text,
        "source": f"https://github.com/google/fonts/blob/{FONT_REVISION}/ofl/noto{kind.lower()}sc/Noto{kind}SC%5Bwght%5D.ttf",
        "sourceSha256": sha256(source.read_bytes()).hexdigest(),
        "file": str(target.relative_to(HERE)),
        "sha256": sha256(target.read_bytes()).hexdigest(),
        "bytes": target.stat().st_size,
        "glyphCount": len(check.getBestCmap()),
        "omittedNonCJK": [f"U+{value:04X}" for value in missing],
        "license": f"fonts/OFL-Noto{kind}SC.txt",
        "modification": "Text-specific WOFF2 subset; renamed family; variation weights retained.",
    })
    print(f"{family}: {target.stat().st_size // 1024} KB, {len(check.getBestCmap())} glyphs")

images = {
    "mascot": ROOT / "design-refs/guizhou-ip-2026-11-14/silver-greeting.png",
    "tuning-fork": HERE.parent / "assets/sound-properties-cover.png",
    "landscape": HERE.parent / "assets/guizhou-sound-landscape.png",
}
(HERE / "media").mkdir(exist_ok=True)
for name, source in images.items():
    image = Image.open(source)
    image.thumbnail((1440, 1000), Image.Resampling.LANCZOS)
    target = HERE / "media" / f"{name}.webp"
    image.save(target, "WEBP", quality=90, method=6)
    manifest["images"].append({
        "file": str(target.relative_to(HERE)),
        "source": str(source.relative_to(ROOT)),
        "sourceSha256": sha256(source.read_bytes()).hexdigest(),
        "sha256": sha256(target.read_bytes()).hexdigest(),
        "size": list(image.size),
        "bytes": target.stat().st_size,
        "modification": "Proportional resize and WebP encoding; original illustration unchanged.",
    })
    print(f"{name}: {image.width} x {image.height}, {target.stat().st_size // 1024} KB")

(HERE / "asset-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
