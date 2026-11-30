"""Owner-scoped visual evidence. No caller-provided filenames, paths, URLs or extracted text."""

from __future__ import annotations

import asyncio
import hashlib
import io
import math
import os
import re
import stat
import struct
import subprocess
import sys
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

from PIL import Image, ImageOps

if TYPE_CHECKING:
    from physicsos_api.core.db import Database
    from physicsos_api.schemas import Actor

MIB = 1 << 20
MAX_ATTACHMENTS = 4
MAX_FRAMES = 6
MAX_PDF_PAGES = 60
MAX_FILE_BYTES = 12 * MIB
MAX_SOURCE_BYTES = 20 * MIB
MAX_RENDER_BYTES = 6 * MIB
MAX_SOURCE_PIXELS = 12_000_000
MAX_EDGE = 1600
MAX_RENDER_PIXELS = 10_000_000
_RENDER_SLOTS = threading.BoundedSemaphore(2)
_PDF_FRAME = struct.Struct("!IIII")
_FORMATS = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP", "image/gif": "GIF"}
_TEXT = {"text/plain", "text/csv", "text/markdown"}


class VisualInputError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class Frame:
    jpeg: bytes = field(repr=False)
    width: int
    height: int
    source: int  # 1-based position in the authorized attachment list, never an external resource
    page: int | None = None


@dataclass(frozen=True)
class SelectedSource:
    id: str
    digest: str
    media: str
    pages: tuple[int, ...]

    @classmethod
    def from_ref(cls, ref: dict[str, Any]) -> SelectedSource:
        aid, digest, media = (ref.get(k) for k in ("attachmentId", "sha256", "mediaType"))
        pages = ref.get("pages", [])
        if (not isinstance(aid, str) or not re.fullmatch(r"att_[A-Za-z0-9_-]{1,96}", aid)
                or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest)
                or media not in {*_FORMATS, *_TEXT, "application/pdf"}):
            raise VisualInputError("VISUAL_INPUT_UNAVAILABLE", "原题附件引用无效")
        if (not isinstance(pages, list) or (media == "application/pdf") != bool(pages)
                or any(type(n) is not int or not 1 <= n <= MAX_PDF_PAGES for n in pages)
                or len(set(pages)) != len(pages)):
            raise _pages_error()
        return cls(aid, digest, media, tuple(pages))

    def ref(self) -> dict[str, Any]:
        return {"attachmentId": self.id, "sha256": self.digest, "mediaType": self.media,
                **({"pages": list(self.pages)} if self.pages else {})}


@dataclass(frozen=True)
class Evidence:
    frames: tuple[Frame, ...] = ()
    source_bytes: int = 0
    receipts: tuple[tuple[str, str], ...] = field(default=(), repr=False)
    session_id: str | None = field(default=None, repr=False)
    selection: tuple[SelectedSource, ...] | None = field(default=None, repr=False)

    def metrics(self) -> dict[str, int]:
        return {
            "imageCount": len(self.frames), "pdfPages": sum(f.page is not None for f in self.frames),
            "sourceBytes": self.source_bytes, "imageBytes": sum(len(f.jpeg) for f in self.frames),
            "imagePixels": sum(f.width * f.height for f in self.frames),
        }


def _limit() -> VisualInputError:
    return VisualInputError("VISUAL_INPUT_LIMIT", "附件超出字节、页数、像素或渲染预算，请缩小范围")


def _bad_media() -> VisualInputError:
    return VisualInputError("VISUAL_INPUT_FORMAT", "仅支持可读取的静态图片或未加密的 PDF")


def _pages_error() -> VisualInputError:
    return VisualInputError("VISUAL_INPUT_PAGES", "请为一份 PDF 指定有效的页码，从 1 开始且不重复")


def _encode(image: Image.Image, source: int, page: int | None = None) -> Frame:
    # Re-encode pixels only. EXIF, PDF objects, ICC/comments and storage metadata never leave the worker.
    image.thumbnail((MAX_EDGE, MAX_EDGE), Image.Resampling.LANCZOS)
    rgba = image.convert("RGBA")
    rgb = Image.new("RGB", rgba.size, "white")
    rgb.paste(rgba, mask=rgba.getchannel("A"))
    encoded = io.BytesIO()
    rgb.save(encoded, format="JPEG", quality=90, subsampling=0)
    if encoded.tell() > 3 * MIB:
        raise _limit()
    return Frame(encoded.getvalue(), rgb.width, rgb.height, source, page)


def _image(raw: bytes, media: str, source: int) -> Frame:
    try:
        with Image.open(io.BytesIO(raw), formats=[_FORMATS[media]]) as image:
            if image.width * image.height > MAX_SOURCE_PIXELS:
                raise _limit()
            if getattr(image, "is_animated", False):
                raise _bad_media()
            return _encode(ImageOps.exif_transpose(image), source)
    except (Image.DecompressionBombError, MemoryError):
        raise _limit() from None
    except (OSError, SyntaxError, ValueError) as exc:
        if isinstance(exc, VisualInputError):
            raise
        raise _bad_media() from None


def _read_blob(root: Path, digest: str, size: int) -> bytes:
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise _bad_media()
    try:
        path = root.resolve() / "attachments" / digest[:2] / digest
        if path.resolve(strict=True) != path:
            raise OSError
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size != size:
                raise OSError
            raw = stream.read(size + 1)
            if len(raw) != size or hashlib.sha256(raw).hexdigest() != digest:
                raise OSError
            return raw
    except (OSError, RuntimeError):
        raise VisualInputError("VISUAL_INPUT_UNAVAILABLE", "授权附件文件不可用或完整性校验失败") from None


def _pdf_frames(raw: bytes, source: int, pages: list[int] | None, room: int) -> list[Frame]:
    try:
        run = subprocess.run(
            [sys.executable, "-m", __name__, str(room), ",".join(map(str, pages or []))],
            input=raw, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=12, check=False,
            env={"PYTHONPATH": str(Path(__file__).resolve().parents[2]), "PYTHONDONTWRITEBYTECODE": "1"},
        )
    except subprocess.TimeoutExpired:
        raise _limit() from None
    except OSError:
        raise VisualInputError("VISUAL_RENDERER_UNAVAILABLE", "服务不能启动 PDF 渲染器") from None
    if run.returncode == 3:
        raise _pages_error()
    if run.returncode == 4 or run.returncode < 0:
        raise _limit()
    if run.returncode == 5:
        raise VisualInputError("VISUAL_RENDERER_UNAVAILABLE", "服务缺少 PDF 渲染器，不能读取扫描页")
    if run.returncode or len(run.stdout) > MAX_RENDER_BYTES + MAX_FRAMES * _PDF_FRAME.size:
        raise _bad_media()
    data = io.BytesIO(run.stdout)
    frames: list[Frame] = []
    while header := data.read(_PDF_FRAME.size):
        if len(header) != _PDF_FRAME.size or len(frames) >= room:
            raise _bad_media()
        page, w, h, size = _PDF_FRAME.unpack(header)
        blob = data.read(size)
        if not (0 < w <= MAX_EDGE and 0 < h <= MAX_EDGE and 0 < size == len(blob)):
            raise _bad_media()
        frames.append(Frame(blob, w, h, source, page))
    if not frames or pages is not None and [f.page for f in frames] != pages:
        raise _bad_media()
    return frames


def _pdf_worker(room: int, pages: list[int]) -> int:
    # PDFium is native and not thread-safe. Isolate a document in a short-lived, bounded process.
    import resource

    resource.setrlimit(resource.RLIMIT_CPU, (8, 9))
    if sys.platform == "linux":
        resource.setrlimit(resource.RLIMIT_AS, (512 * MIB, 512 * MIB))
    try:
        import pypdfium2 as pdfium  # type: ignore[import-not-found,import-untyped,unused-ignore]
    except ImportError:
        return 5
    raw = sys.stdin.buffer.read(MAX_FILE_BYTES + 1)
    if len(raw) > MAX_FILE_BYTES or not 1 <= room <= MAX_FRAMES:
        return 4
    if not raw.startswith(b"%PDF-"):
        return 2
    total = pixels = 0
    with pdfium.PdfDocument(raw) as doc:
        if not 1 <= len(doc) <= MAX_PDF_PAGES:
            return 4
        selected = pages or list(range(1, len(doc) + 1))
        if len(selected) > room or any(not 1 <= p <= len(doc) for p in selected):
            return 3
        for n in selected:
            page = doc[n - 1]
            try:
                w, h = page.get_size()
                if not all(math.isfinite(d) and 0 < d <= 14400 for d in (w, h)):
                    return 4
                scale = min(2.0, MAX_EDGE / max(w, h))
                bitmap = page.render(scale=scale, limit_image_cache=True, may_draw_forms=False)
                try:
                    frame = _encode(bitmap.to_pil(), 0, n)
                finally:
                    bitmap.close()
            finally:
                page.close()
            total += len(frame.jpeg)
            pixels += frame.width * frame.height
            if total > MAX_RENDER_BYTES or pixels > MAX_RENDER_PIXELS:
                return 4
            sys.stdout.buffer.write(_PDF_FRAME.pack(n, frame.width, frame.height, len(frame.jpeg)))
            sys.stdout.buffer.write(frame.jpeg)
    return 0


def _prepare(root: Path, items: list[tuple[str, str, int]], pages: list[list[int] | None]) -> Evidence:
    if not _RENDER_SLOTS.acquire(blocking=False):
        raise VisualInputError("VISUAL_INPUT_BUSY", "读图资源暂时繁忙")
    try:
        frames: list[Frame] = []
        for index, (digest, media, size) in enumerate(items, start=1):
            if media in _TEXT:
                # Its verified facts, not the private document, travel in the read-only data block.
                continue
            room = MAX_FRAMES - len(frames)
            if room < 1:
                raise _limit()
            raw = _read_blob(root, digest, size)
            if media == "application/pdf":
                frames.extend(_pdf_frames(raw, index, pages[index - 1], room))
            else:
                frames.append(_image(raw, media, index))
            if (sum(len(f.jpeg) for f in frames) > MAX_RENDER_BYTES
                    or sum(f.width * f.height for f in frames) > MAX_RENDER_PIXELS):
                raise _limit()
        return Evidence(tuple(frames), sum(item[2] for item in items))
    finally:
        _RENDER_SLOTS.release()


async def read_evidence(
    database: Database, root: Path, actor: Actor, attachment_ids: list[str], pages: list[int] | None,
    *, session_id: str | None = None, selection: tuple[SelectedSource, ...] | None = None,
) -> Evidence:
    from sqlalchemy import select

    from physicsos_api.db.models import AgentAttachment as A

    if (not isinstance(attachment_ids, list) or len(attachment_ids) > MAX_ATTACHMENTS
            or any(not isinstance(i, str) or not re.fullmatch(r"att_[A-Za-z0-9_-]{1,96}", i)
                   for i in attachment_ids) or len(set(attachment_ids)) != len(attachment_ids)):
        raise VisualInputError("VISUAL_INPUT_IDS", "仅接受有限数量的不重复上传附件 ID")
    if pages is not None and (not isinstance(pages, list) or not 1 <= len(pages) <= MAX_FRAMES
            or any(type(n) is not int or not 1 <= n <= MAX_PDF_PAGES for n in pages)
            or len(set(pages)) != len(pages)):
        raise _pages_error()
    if selection is not None:
        if session_id is None or [src.id for src in selection] != attachment_ids:
            raise VisualInputError("VISUAL_ATTACHMENT_NOT_FOUND", "附件不在本题选择范围内")
        sets = [list(src.pages) for src in selection if src.media == "application/pdf"]
        if pages is not None and sets != [pages]:
            raise _pages_error()
        if sum(len(src.pages) or int(src.media in _FORMATS) for src in selection) > MAX_FRAMES:
            raise _limit()
    if not attachment_ids:
        if pages is not None:
            raise _pages_error()
        return Evidence()
    # Resolve the entire owner/account/school batch before touching any file; don't load OCR or raw paths.
    async with database.sessions() as session:
        rows = (await session.execute(select(A.id, A.sha256, A.media_type, A.byte_size).where(
            A.id.in_(attachment_ids), A.account_id == actor.account_id,
            A.owner_key == actor.owner_key, A.school_id == actor.school_id,
            A.revoked_at.is_(None), A.session_id == session_id,
        ))).all()
    if len(rows) != len(attachment_ids):
        raise VisualInputError("VISUAL_ATTACHMENT_NOT_FOUND", "一个或多个附件不可访问")
    by_id = {row.id: (row.sha256, row.media_type, row.byte_size) for row in rows}
    items = [by_id[i] for i in attachment_ids]
    if selection is not None and any(by_id[s.id][:2] != (s.digest, s.media) for s in selection):
        raise VisualInputError("VISUAL_ATTACHMENT_NOT_FOUND", "原题附件或摘要已变更")
    if any(m not in _FORMATS and m != "application/pdf" and not (selection is not None and m in _TEXT)
           for _, m, _ in items):
        raise _bad_media()
    if pages is not None and sum(m == "application/pdf" for _, m, _ in items) != 1:
        raise _pages_error()
    if (any(not 0 < n <= MAX_FILE_BYTES for _, _, n in items)
            or sum(n for _, _, n in items) > MAX_SOURCE_BYTES):
        raise _limit()
    per_file = ([list(src.pages) or None for src in selection]
                if selection is not None else [pages] * len(items))
    evidence = await asyncio.to_thread(_prepare, root, items, per_file)
    return Evidence(evidence.frames, evidence.source_bytes, tuple((i, by_id[i][0]) for i in attachment_ids),
                    session_id, selection)


async def recheck_evidence(database: Database, actor: Actor, evidence: Evidence) -> None:
    if not evidence.receipts:
        return
    from sqlalchemy import select

    from physicsos_api.db.models import AgentAttachment as A

    receipts = dict(evidence.receipts)
    async with database.sessions() as session:
        rows = (await session.execute(select(A.id, A.sha256, A.media_type).where(
            A.id.in_(receipts), A.account_id == actor.account_id, A.owner_key == actor.owner_key,
            A.school_id == actor.school_id, A.revoked_at.is_(None), A.session_id == evidence.session_id,
        ))).all()
    if {row.id: row.sha256 for row in rows} != receipts:
        raise VisualInputError("VISUAL_ATTACHMENT_NOT_FOUND", "一个或多个附件已不可访问")
    if evidence.selection is not None:
        expected = {s.id: (s.digest, s.media) for s in evidence.selection}
        frames = [(i, p) for i, s in enumerate(evidence.selection, 1) if s.media not in _TEXT
                  for p in (s.pages if s.media == "application/pdf" else (None,))]
        if (expected != {row.id: (row.sha256, row.media_type) for row in rows}
                or frames != [(f.source, f.page) for f in evidence.frames]):
            raise VisualInputError("VISUAL_ATTACHMENT_NOT_FOUND", "附件不在原题所选范围内")


if __name__ == "__main__":
    try:
        code = _pdf_worker(int(sys.argv[1]), [int(n) for n in sys.argv[2].split(",") if n])
    except (MemoryError, VisualInputError):
        code = 4
    except Exception:
        code = 2
    sys.exit(code)
