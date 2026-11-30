"""Subset licensed fonts and encode existing illustrations for the selected C lesson."""
from hashlib import sha256
import json
from pathlib import Path
import shutil
import unicodedata

from fontTools import subset
from fontTools.ttLib import TTFont
from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
PREVIEWS = HERE.parent / "previews"
FONT_REVISION = "cc39c4c2c304bc368c9b7c311ea2bcc6013299fe"
text = "\n".join(path.read_text(encoding="utf-8") for path in HERE.iterdir() if path.suffix in {".mjs", ".js", ".css"})
characters = {ord(c) for c in text if not unicodedata.category(c).startswith("C")}
characters.update(range(32, 127))
characters.update(map(ord, " −←→↗↙×✓✕÷"))
manifest = {"fontRevision": FONT_REVISION, "fonts": [], "images": []}

for kind in ("Sans", "Serif"):
    source = PREVIEWS / ".cache" / f"Noto{kind}SC.ttf"
    font = TTFont(source, recalcTimestamp=False)
    available = set(font.getBestCmap())
    missing = sorted(characters - available)
    if any(0x3400 <= c <= 0x9FFF for c in missing):
        raise SystemExit(f"Missing Chinese glyphs: {missing}")
    copyright_text = font["name"].getDebugName(0)
    options = subset.Options()
    options.name_IDs = ["*"]
    options.name_languages = ["*"]
    options.name_legacy = True
    options.layout_features = ["*"]
    options.recalc_timestamp = False
    options.notdef_glyph = True
    options.notdef_outline = True
    worker = subset.Subsetter(options=options)
    worker.populate(unicodes=characters & available)
    worker.subset(font)
    family = f"PhysicsOS Course {kind}"
    names = {1: family, 2: "Regular", 3: f"PhysicsOSCourse{kind}-20261116", 4: family, 6: f"PhysicsOSCourse{kind}-Regular", 16: family, 17: "Regular", 25: f"PhysicsOSCourse{kind}"}
    for record in list(font["name"].names):
        if record.nameID in names:
            font["name"].setName(names[record.nameID], record.nameID, record.platformID, record.platEncID, record.langID)
    for name_id, value in names.items():
        font["name"].setName(value, name_id, 3, 1, 0x409)
    font.flavor = "woff2"
    target = HERE / "fonts" / f"course-{kind.lower()}.woff2"
    font.save(target)
    check = TTFont(target)
    if not (characters & available).issubset(check.getBestCmap()):
        raise SystemExit("Font subset coverage failed")
    license_name = f"OFL-Noto{kind}SC.txt"
    shutil.copyfile(PREVIEWS / "fonts" / license_name, HERE / "fonts" / license_name)
    manifest["fonts"].append({"family": family, "original": f"Noto {kind} SC", "copyright": copyright_text, "sourceSha256": sha256(source.read_bytes()).hexdigest(), "file": str(target.relative_to(HERE)), "sha256": sha256(target.read_bytes()).hexdigest(), "glyphCount": len(check.getBestCmap()), "bytes": target.stat().st_size, "omittedNonCJK": [f"U+{c:04X}" for c in missing], "license": f"fonts/{license_name}"})
    print(f"{family}: {target.stat().st_size // 1024} KB, {len(check.getBestCmap())} glyphs")

inputs = {
    "logo": ROOT / "overlays/harness/files/apps/web/public/physicsos/website/assets/logo.png",
    "landscape": HERE.parent / "assets/guizhou-sound-landscape.png",
    "greeting": ROOT / "design-refs/guizhou-ip-2026-11-14/silver-greeting.png",
    "thinking": ROOT / "design-refs/guizhou-ip-2026-11-14/thinking.png",
    "complete": ROOT / "design-refs/guizhou-ip-2026-11-14/complete.png",
    "drum": HERE.parent / "assets/drum-rice-experiment.png",
    "ruler": HERE.parent / "assets/steel-ruler-watercolor.png",
    "fork": HERE.parent / "assets/tuning-fork-watercolor.png",
    "instruments": HERE.parent / "assets/violin-flute-stilllife.png",
    "distance": HERE.parent / "assets/loudness-distance.png",
}
for name, source in inputs.items():
    image = Image.open(source)
    if name == "logo":
        target = HERE / "media" / "logo.png"
        shutil.copyfile(source, target)
        mime = "image/png"
        modification = "Unmodified official website PNG, original bytes and alpha channel retained."
    else:
        image.thumbnail((1440, 1100), Image.Resampling.LANCZOS)
        target = HERE / "media" / f"{name}.webp"
        image.save(target, "WEBP", quality=90, method=6)
        mime = "image/webp"
        modification = "Proportional resize and WebP encoding only; source illustration retained."
    manifest["images"].append({"id": name, "source": str(source.relative_to(ROOT)), "sourceSha256": sha256(source.read_bytes()).hexdigest(), "file": str(target.relative_to(HERE)), "mime": mime, "sha256": sha256(target.read_bytes()).hexdigest(), "size": list(image.size), "bytes": target.stat().st_size, "modification": modification})
    print(f"{name}: {image.width}x{image.height}, {target.stat().st_size // 1024} KB")

(HERE / "asset-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
