"""Subset the locally cached, OFL Noto fonts for this offline lesson series."""
from __future__ import annotations

from hashlib import sha256
import json
from pathlib import Path
import shutil
import unicodedata

from fontTools import subset
from fontTools.ttLib import TTFont

HERE = Path(__file__).resolve().parent
CACHE = HERE.parent / "previews" / ".cache"
PREVIEW_FONTS = HERE.parent / "previews" / "fonts"
REVISION = "cc39c4c2c304bc368c9b7c311ea2bcc6013299fe"
sources = [p for p in (HERE / "model.mjs", HERE / "decks.mjs", HERE / "art.mjs", HERE / "course.css", HERE / "lab.css", HERE / "lab3d.mjs", HERE / "lab-markup.mjs", HERE / "runtime.js", HERE / "build.mjs") if p.is_file()]
text = "\n".join(p.read_text(encoding="utf-8") for p in sources)
codepoints = {ord(c) for c in text if not unicodedata.category(c).startswith("C")}
codepoints.update(range(32, 127))
codepoints.update(map(ord, " −←→↗↙×✓✕÷→°℃Ωρλπ₂₁₀浮力熔化并联串联"))

manifest = {"fontRevision": REVISION, "fonts": []}
(HERE / "fonts").mkdir(exist_ok=True)
for kind in ("Sans", "Serif"):
    source = CACHE / f"Noto{kind}SC.ttf"
    font = TTFont(source, recalcTimestamp=False)
    available = set(font.getBestCmap())
    missing = sorted(codepoints - available)
    chinese_missing = [c for c in missing if 0x3400 <= c <= 0x9FFF]
    if chinese_missing:
        raise SystemExit(f"Missing {kind} glyphs: {''.join(chr(c) for c in chinese_missing)}")
    options = subset.Options()
    options.name_IDs = ["*"]
    options.name_languages = ["*"]
    options.name_legacy = True
    options.layout_features = ["*"]
    options.recalc_timestamp = False
    options.notdef_glyph = True
    options.notdef_outline = True
    worker = subset.Subsetter(options=options)
    worker.populate(unicodes=codepoints & available)
    worker.subset(font)
    family = f"Inquiry {kind}"
    names = {1: family, 2: "Regular", 3: f"PhysicsOSInquiry{kind}-20261130", 4: family, 6: f"PhysicsOSInquiry{kind}-Regular", 16: family, 17: "Regular", 25: f"PhysicsOSInquiry{kind}"}
    for record in list(font["name"].names):
        if record.nameID in names:
            font["name"].setName(names[record.nameID], record.nameID, record.platformID, record.platEncID, record.langID)
    for name_id, value in names.items():
        font["name"].setName(value, name_id, 3, 1, 0x409)
    font.flavor = "woff2"
    target = HERE / "fonts" / f"inquiry-{kind.lower()}.woff2"
    font.save(target)
    check = TTFont(target)
    if not (codepoints & available).issubset(check.getBestCmap()):
        raise SystemExit(f"{kind} subset character coverage failed")
    license_name = f"OFL-Noto{kind}SC.txt"
    shutil.copyfile(PREVIEW_FONTS / license_name, HERE / "fonts" / license_name)
    manifest["fonts"].append({"family": family, "original": f"Noto {kind} SC", "sourceSha256": sha256(source.read_bytes()).hexdigest(), "file": target.name, "sha256": sha256(target.read_bytes()).hexdigest(), "glyphCount": len(check.getBestCmap()), "bytes": target.stat().st_size, "license": license_name})
    print(f"{family}: {target.stat().st_size // 1024} KiB, {len(check.getBestCmap())} glyphs")
(HERE / "font-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
