from __future__ import annotations

import base64
import json
from datetime import UTC, datetime

from pydantic import BaseModel


class CursorPage[T](BaseModel):
    items: list[T]
    next_cursor: str | None = None


def encode_cursor(created_at: datetime, row_id: str) -> str:
    """Encode a stable (created_at, id) keyset cursor into unpadded base64url JSON."""
    if not row_id:
        raise ValueError("cursor row_id must not be empty")
    normalized = created_at.astimezone(UTC) if created_at.tzinfo else created_at.replace(tzinfo=UTC)
    payload = json.dumps([normalized.isoformat(), row_id], separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(payload).rstrip(b"=").decode("ascii")


def decode_cursor(cursor: str) -> tuple[datetime, str]:
    """Decode a cursor previously created by encode_cursor."""
    if not cursor:
        raise ValueError("cursor must not be empty")
    padding = "=" * (-len(cursor) % 4)
    try:
        raw = base64.urlsafe_b64decode(f"{cursor}{padding}".encode("ascii"))
        parsed = json.loads(raw.decode("utf-8"))
    except Exception as error:
        raise ValueError("invalid cursor encoding") from error
    if (
        not isinstance(parsed, list)
        or len(parsed) != 2
        or not isinstance(parsed[0], str)
        or not isinstance(parsed[1], str)
        or not parsed[1]
    ):
        raise ValueError("invalid cursor structure")
    try:
        dt = datetime.fromisoformat(parsed[0])
    except ValueError as error:
        raise ValueError("invalid cursor timestamp") from error
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    else:
        dt = dt.astimezone(UTC)
    return dt, parsed[1]
