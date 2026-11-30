from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from fastapi import HTTPException, Request

from physicsos_api.core.db import Database
from physicsos_api.core.errors import ApiError
from physicsos_api.schemas import Actor

SHANGHAI_TZ = timezone(timedelta(hours=8))


def db_from(request: Request) -> Database:
    db: Database | None = getattr(request.app.state, "database", None)
    if db is None:
        raise HTTPException(status_code=503, detail="database unavailable")
    return db


def as_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)


def iso_utc(dt: datetime | None) -> str:
    target = dt if dt is not None else datetime.now(UTC)
    if target.tzinfo is None:
        target = target.replace(tzinfo=UTC)
    return target.astimezone(UTC).isoformat().replace("+00:00", "Z")


def iso_opt(dt: datetime | None) -> str | None:
    return iso_utc(dt) if dt is not None else None


def shanghai_day(dt: datetime | None = None) -> str:
    target = dt if dt is not None else datetime.now(UTC)
    if target.tzinfo is None:
        target = target.replace(tzinfo=UTC)
    return target.astimezone(SHANGHAI_TZ).strftime("%Y-%m-%d")


def canonical_sha256(value: Any) -> str:
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def check_owner_header(
    request: Request,
    actor: Actor,
    header_name: str,
    *,
    required: bool = False,
    mismatch_status: int = 409,
    mismatch_code: str = "ACCOUNT_CHANGED",
) -> None:
    """Header can only narrow cookie authority; it never supplies or switches an owner."""
    raw = request.headers.get(header_name)
    if raw is None:
        if required:
            raise ApiError(mismatch_code, 428 if mismatch_status == 428 else 400, "缺少预期账号头")
        return
    if len(raw) > 4096:
        raise ApiError("BAD_ACCOUNT_HEADER", 400, "预期账号头过长")
    try:
        parsed = json.loads(unquote(raw))
    except Exception as exc:
        raise ApiError("BAD_ACCOUNT_HEADER", 400, "预期账号头格式无效") from exc
    if not isinstance(parsed, dict) or set(parsed.keys()) != {"schoolId", "username"}:
        raise ApiError("BAD_ACCOUNT_HEADER", 400, "预期账号头仅允许 schoolId 与 username")
    if parsed.get("schoolId") != actor.school_id or parsed.get("username") != actor.username:
        raise ApiError(mismatch_code, mismatch_status, "当前登录账号已变化，请刷新后重试")


def require_cookie_only(request: Request, code: str = "COOKIE_ONLY") -> None:
    if request.headers.get("authorization") is not None:
        raise ApiError(code, 403, "此接口仅接受浏览器登录 Cookie，不接受 Authorization 令牌")


def teaching_blob_root(request: Request, subdir: str) -> Path:
    base = Path(request.app.state.settings.blob_storage_dir)
    root = base / subdir
    root.mkdir(parents=True, exist_ok=True)
    return root


def write_content_blob(root: Path, digest: str, data: bytes) -> Path:
    sub = root / digest[:2]
    sub.mkdir(parents=True, exist_ok=True)
    path = sub / digest
    if not path.exists():
        tmp = sub / f".{digest}.tmp"
        tmp.write_bytes(data)
        tmp.replace(path)
    return path


def read_content_blob(root: Path, digest: str, fallback_dirs: tuple[Path, ...] = ()) -> bytes | None:
    candidates = [root / digest[:2] / digest, root / digest]
    for fb in fallback_dirs:
        candidates.extend([fb / digest[:2] / digest, fb / digest, fb / "blobs" / digest[:2] / digest])
    for candidate in candidates:
        if candidate.is_file() and not candidate.is_symlink():
            return candidate.read_bytes()
    return None
