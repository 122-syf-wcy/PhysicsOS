from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol

_FIXED_WINDOW_LUA = """
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
local ttl = redis.call('TTL', KEYS[1])
return {current, ttl}
"""


@dataclass(frozen=True, slots=True)
class RateLimitDecision:
    allowed: bool
    remaining: int
    reset_after_seconds: int


class RateLimiter(Protocol):
    async def check(self, key: str, *, limit: int, window_seconds: int) -> RateLimitDecision: ...


class MemoryRateLimiter:
    """Process-local fixed-window limiter for tests and single-worker setups."""

    def __init__(self, *, clock: Callable[[], float] | None = None) -> None:
        self._clock = clock or time.monotonic
        self._buckets: dict[str, tuple[int, int]] = {}

    async def check(self, key: str, *, limit: int, window_seconds: int) -> RateLimitDecision:
        if limit <= 0 or window_seconds <= 0:
            raise ValueError("limit and window_seconds must be positive")
        now = self._clock()
        bucket = int(now // window_seconds)
        reset_after = max(1, int((bucket + 1) * window_seconds - now) + 1)
        prev = self._buckets.get(key)
        count = 1 if prev is None or prev[0] != bucket else prev[1] + 1
        self._buckets[key] = (bucket, count)
        return RateLimitDecision(
            allowed=count <= limit,
            remaining=max(0, limit - count),
            reset_after_seconds=reset_after,
        )


class RedisRateLimiter:
    """Fixed-window INCR + EXPIRE limiter backed by Redis under physicsos:py: prefix."""

    def __init__(self, client: Any, *, prefix: str = "physicsos:py:") -> None:
        self._client = client
        self._prefix = prefix

    async def check(self, key: str, *, limit: int, window_seconds: int) -> RateLimitDecision:
        if limit <= 0 or window_seconds <= 0:
            raise ValueError("limit and window_seconds must be positive")
        bucket = int(time.time() // window_seconds)
        redis_key = f"{self._prefix}{key}:{bucket}"
        count_raw, ttl_raw = await self._client.eval(_FIXED_WINDOW_LUA, 1, redis_key, window_seconds)
        count = int(count_raw)
        ttl = int(ttl_raw)
        return RateLimitDecision(
            allowed=count <= limit,
            remaining=max(0, limit - count),
            reset_after_seconds=ttl if ttl > 0 else window_seconds,
        )
