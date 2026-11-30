from __future__ import annotations

import asyncio
import os
from contextlib import suppress
from datetime import UTC, datetime, timedelta, timezone

import pytest
from fastapi import HTTPException, Request
from fastapi.testclient import TestClient

from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.errors import ApiError
from physicsos_api.core.idempotency import idempotency_key
from physicsos_api.core.notify import asyncpg_dsn, listen, notify, validate_channel
from physicsos_api.core.pagination import CursorPage, decode_cursor, encode_cursor
from physicsos_api.core.ratelimit import MemoryRateLimiter, RedisRateLimiter
from physicsos_api.schemas import Actor


class _StubAuth:
    async def resolve(self, request: Request) -> Actor:
        raise HTTPException(status_code=401, detail="authentication required")

    async def close(self) -> None:
        return None


class _StubPhysics:
    enabled = False

    async def capabilities(self) -> dict[str, object]:
        return {"schemaVersion": 1, "engines": []}

    async def close(self) -> None:
        return None


class _StubDatabase:
    async def close(self) -> None:
        return None


def test_api_error_shape_and_http_exception_compat() -> None:
    settings = Settings(environment="test", trusted_hosts=("testserver",))
    app = create_app(
        settings,
        database=_StubDatabase(),  # type: ignore[arg-type]
        auth_provider=_StubAuth(),
        physics_runtime=_StubPhysics(),
    )

    @app.get("/_test/api-error")
    async def raise_api_error() -> None:
        raise ApiError(
            code="rate_limited",
            status=429,
            message="too many requests",
            details={"retryAfter": 15},
        )

    @app.get("/_test/http-error")
    async def raise_http_error() -> None:
        raise HTTPException(status_code=400, detail="plain detail")

    with TestClient(app) as client:
        api_res = client.get("/_test/api-error")
        assert api_res.status_code == 429
        assert api_res.json() == {
            "error": {
                "code": "rate_limited",
                "message": "too many requests",
                "details": {"retryAfter": 15},
            }
        }
        http_res = client.get("/_test/http-error")
        assert http_res.status_code == 400
        assert http_res.json() == {"detail": "plain detail"}


def test_cursor_roundtrip_and_validation() -> None:
    ts_plus8 = datetime(2026, 11, 24, 14, 5, 6, 123456, tzinfo=timezone(timedelta(hours=8)))
    token = encode_cursor(ts_plus8, "row-42")
    decoded_ts, decoded_id = decode_cursor(token)
    assert decoded_id == "row-42"
    assert decoded_ts == datetime(2026, 11, 24, 6, 5, 6, 123456, tzinfo=UTC)

    page = CursorPage(items=["a", "b"], next_cursor=token)
    assert page.model_dump() == {"items": ["a", "b"], "next_cursor": token}

    for bad in ["", "not-base64!!!", "e30"]:
        with pytest.raises(ValueError):
            decode_cursor(bad)


def test_idempotency_key_stability() -> None:
    first = idempotency_key("physicsos_notice:ann-1", b'{"title":"A"}')
    second = idempotency_key("physicsos_notice:ann-1", b'{"title":"A"}')
    changed_payload = idempotency_key("physicsos_notice:ann-1", b'{"title":"B"}')
    changed_key = idempotency_key("physicsos_notice:ann-2", b'{"title":"A"}')

    assert len(first) == 64
    assert first == second
    assert first != changed_payload
    assert first != changed_key


def test_notify_channel_validation_and_dsn_normalization() -> None:
    assert validate_channel("agent_events_1") == "agent_events_1"
    assert asyncpg_dsn("postgresql+asyncpg://u:p@localhost:5432/db") == "postgresql://u:p@localhost:5432/db"
    for bad in ["", "1abc", "AgentEvents", "agent-events", "a" * 64, "ch;DROP TABLE x"]:
        with pytest.raises(ValueError):
            validate_channel(bad)


async def test_memory_and_redis_rate_limiters() -> None:
    now = 100.2
    limiter = MemoryRateLimiter(clock=lambda: now)
    d1 = await limiter.check("acct-1:chat", limit=2, window_seconds=10)
    d2 = await limiter.check("acct-1:chat", limit=2, window_seconds=10)
    d3 = await limiter.check("acct-1:chat", limit=2, window_seconds=10)
    assert (d1.allowed, d1.remaining) == (True, 1)
    assert (d2.allowed, d2.remaining) == (True, 0)
    assert (d3.allowed, d3.remaining) == (False, 0)

    now = 110.1
    d4 = await limiter.check("acct-1:chat", limit=2, window_seconds=10)
    assert (d4.allowed, d4.remaining) == (True, 1)

    class _FakeRedis:
        def __init__(self) -> None:
            self.calls: list[tuple[str, int]] = []
            self.counts: dict[str, int] = {}

        async def eval(self, _script: str, numkeys: int, key: str, window: int) -> list[int]:
            assert numkeys == 1
            self.calls.append((key, window))
            next_val = self.counts.get(key, 0) + 1
            self.counts[key] = next_val
            return [next_val, window]

    fake = _FakeRedis()
    redis_limiter = RedisRateLimiter(fake)
    rd = await redis_limiter.check("acct-1:send", limit=3, window_seconds=60)
    assert rd.allowed is True
    assert rd.remaining == 2
    assert fake.calls[0][0].startswith("physicsos:py:acct-1:send:")


async def test_postgres_notify_listen_roundtrip() -> None:
    dsn = os.environ.get("PHYSICSOS_TEST_POSTGRES_URL")
    if not dsn:
        pytest.skip("set PHYSICSOS_TEST_POSTGRES_URL to verify PostgreSQL LISTEN/NOTIFY")

    import asyncpg

    channel = "physicsos_core_test_ch"
    received: list[str] = []

    async def _consumer() -> None:
        async for payload in listen(dsn, channel):
            received.append(payload)
            if len(received) >= 1:
                break

    task = asyncio.create_task(_consumer())
    await asyncio.sleep(0.15)
    conn = await asyncpg.connect(asyncpg_dsn(dsn))
    try:
        await notify(conn, channel, '{"run":"ok"}')
    finally:
        await conn.close()

    try:
        await asyncio.wait_for(task, timeout=3.0)
    finally:
        if not task.done():
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    assert received == ['{"run":"ok"}']
