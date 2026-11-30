from __future__ import annotations

import asyncio
import re
from collections.abc import AsyncIterator
from typing import Any

import asyncpg
from sqlalchemy import text

CHANNEL_PATTERN = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")


def validate_channel(channel: str) -> str:
    if not CHANNEL_PATTERN.fullmatch(channel):
        raise ValueError("invalid PostgreSQL LISTEN/NOTIFY channel name")
    return channel


def asyncpg_dsn(dsn: str) -> str:
    """Convert SQLAlchemy postgresql+asyncpg DSNs to plain asyncpg postgresql DSNs."""
    if dsn.startswith("postgresql+asyncpg://"):
        return "postgresql://" + dsn[len("postgresql+asyncpg://") :]
    return dsn


async def notify(conn: Any, channel: str, payload: str) -> None:
    """Emit a PostgreSQL notification through either a raw asyncpg or SQLAlchemy connection."""
    valid = validate_channel(channel)
    if isinstance(conn, asyncpg.Connection):
        await conn.execute("SELECT pg_notify($1, $2)", valid, payload)
        return
    await conn.execute(
        text("SELECT pg_notify(:channel, :payload)"),
        {"channel": valid, "payload": payload},
    )


async def listen(dsn: str, channel: str) -> AsyncIterator[str]:
    """Listen on a dedicated asyncpg connection and clean up listener/socket on cancel."""
    valid = validate_channel(channel)
    queue: asyncio.Queue[str] = asyncio.Queue()
    conn = await asyncpg.connect(asyncpg_dsn(dsn))

    def _on_notify(_conn: Any, _pid: int, _channel: str, payload: str) -> None:
        queue.put_nowait(payload)

    await conn.add_listener(valid, _on_notify)
    try:
        while True:
            yield await queue.get()
    finally:
        try:
            await conn.remove_listener(valid, _on_notify)
        finally:
            await conn.close()
