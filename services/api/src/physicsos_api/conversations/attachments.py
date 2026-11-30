from __future__ import annotations

import base64
import hashlib
import os
import re
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

from pypdf import PdfReader

MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
MAX_EXTRACTED_TEXT_CHARS = 48_000
MAX_PDF_PAGES = 60
MAX_VISION_IMAGE_BYTES = 4 * 1024 * 1024

ALLOWED_MEDIA_TYPES = frozenset(
    {
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/gif",
        "application/pdf",
        "text/plain",
        "text/markdown",
        "text/csv",
    }
)

_SAFE_NAME = re.compile(r"[^A-Za-z0-9._\-\u4e00-\u9fff ]+")


class AttachmentError(Exception):
    pass


@dataclass(frozen=True, slots=True)
class StoredAttachment:
    filename: str
    media_type: str
    byte_size: int
    sha256: str
    storage_path: str
    extracted_text: str | None


def sanitize_filename(name: str | None) -> str:
    raw = (name or "attachment").strip()
    base = Path(raw).name
    cleaned = _SAFE_NAME.sub("_", base).strip(". ")
    return (cleaned or "attachment")[:200]


def detect_media_type(data: bytes, declared: str | None, filename: str) -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if data.startswith(b"%PDF-"):
        return "application/pdf"

    normalized = (declared or "").split(";", 1)[0].strip().lower()
    suffix = Path(filename).suffix.lower()
    if normalized in {"text/plain", "text/markdown", "text/x-markdown", "text/csv"}:
        return "text/markdown" if normalized == "text/x-markdown" else normalized
    if suffix in {".md", ".markdown"}:
        return "text/markdown"
    if suffix == ".csv":
        return "text/csv"
    if suffix == ".txt":
        return "text/plain"
    raise AttachmentError("unsupported or mismatched attachment file type")


def extract_attachment_text(data: bytes, media_type: str) -> str | None:
    if media_type.startswith("image/"):
        return None
    if media_type == "application/pdf":
        try:
            reader = PdfReader(BytesIO(data), strict=False)
        except Exception as error:
            raise AttachmentError("unable to read PDF attachment") from error
        if len(reader.pages) > MAX_PDF_PAGES:
            raise AttachmentError(f"PDF attachment exceeds the {MAX_PDF_PAGES}-page limit")
        parts: list[str] = []
        total = 0
        for idx, page in enumerate(reader.pages, start=1):
            text = (page.extract_text() or "").strip()
            if not text:
                continue
            chunk = f"[第{idx}页]\n{text}"
            if total + len(chunk) > MAX_EXTRACTED_TEXT_CHARS:
                parts.append(chunk[: max(0, MAX_EXTRACTED_TEXT_CHARS - total)])
                break
            parts.append(chunk)
            total += len(chunk)
        joined = "\n\n".join(parts).strip()
        return joined or None
    if media_type in {"text/plain", "text/markdown", "text/csv"}:
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError as error:
            raise AttachmentError("text attachment must be valid UTF-8") from error
        return text[:MAX_EXTRACTED_TEXT_CHARS].strip() or None
    return None


def store_attachment_bytes(
    root: Path,
    *,
    filename: str | None,
    declared_media_type: str | None,
    data: bytes,
) -> StoredAttachment:
    if not data:
        raise AttachmentError("attachment file is empty")
    if len(data) > MAX_ATTACHMENT_BYTES:
        raise AttachmentError("attachment exceeds the 20 MB limit")
    safe_name = sanitize_filename(filename)
    media_type = detect_media_type(data, declared_media_type, safe_name)
    if media_type not in ALLOWED_MEDIA_TYPES:
        raise AttachmentError("unsupported attachment media type")
    extracted = extract_attachment_text(data, media_type)
    digest = hashlib.sha256(data).hexdigest()
    target_dir = root / "attachments" / digest[:2]
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / digest
    if not target.exists():
        tmp = target_dir / f"{digest}.{os.getpid()}.partial"
        tmp.write_bytes(data)
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        os.replace(tmp, target)
    return StoredAttachment(
        filename=safe_name,
        media_type=media_type,
        byte_size=len(data),
        sha256=digest,
        storage_path=str(target),
        extracted_text=extracted,
    )


def read_image_data_url(storage_path: str, media_type: str) -> str | None:
    if not media_type.startswith("image/"):
        return None
    path = Path(storage_path)
    if not path.is_file():
        return None
    raw = path.read_bytes()
    if not raw or len(raw) > MAX_VISION_IMAGE_BYTES:
        return None
    encoded = base64.b64encode(raw).decode("ascii")
    return f"data:{media_type};base64,{encoded}"
