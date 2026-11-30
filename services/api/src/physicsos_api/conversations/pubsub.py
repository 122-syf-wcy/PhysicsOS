from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.core.notify import listen, notify

logger = logging.getLogger("physicsos.conversations.pubsub")

SESSION_EVENTS_CHANNEL = "physicsos_session_events"
AGENT_RUNS_CHANNEL = "physicsos_agent_runs"


@dataclass(frozen=True, slots=True)
class DeltaFrame:
    session_id: str
    run_id: str
    revision: int
    content: str = ""
    reasoning: str = ""
    stage: str = ""
    status_text: str = ""
    reset_content: bool = False
    tool: dict[str, Any] | None = None
    plan: list[dict[str, Any]] | None = None
    subagent: dict[str, Any] | None = None
    artifact: dict[str, Any] | None = None
    trace_span: dict[str, Any] | None = None

    def to_sse_data(self) -> str:
        payload: dict[str, Any] = {
            "type": "delta",
            "sessionId": self.session_id,
            "runId": self.run_id,
            "revision": self.revision,
        }
        if self.content:
            payload["content"] = self.content
        if self.reasoning:
            payload["reasoning"] = self.reasoning
        if self.stage:
            payload["stage"] = self.stage
        if self.status_text:
            payload["statusText"] = self.status_text
        if self.reset_content:
            payload["resetContent"] = True
        if self.tool:
            payload["tool"] = self.tool
        if self.plan is not None:
            payload["plan"] = self.plan
        if self.subagent is not None:
            payload["subagent"] = self.subagent
        if self.artifact is not None:
            payload["artifact"] = self.artifact
        if self.trace_span is not None:
            payload["traceSpan"] = self.trace_span
        return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


@dataclass(frozen=True, slots=True)
class CommitWakeup:
    session_id: str
    seq: int = 0


HubItem = DeltaFrame | CommitWakeup


async def emit_pg_notify(session: AsyncSession, channel: str, payload: dict[str, Any]) -> None:
    """Emit PG NOTIFY inside an open transaction; no-op on SQLite test engines."""
    bind = session.get_bind()
    if bind is None or bind.dialect.name != "postgresql":
        return
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    if len(raw.encode("utf-8")) > 7_500:
        raw = json.dumps({"session_id": payload.get("session_id", "")}, separators=(",", ":"))
    await notify(session, channel, raw)


class SessionEventHub:
    """In-process fan-out for transient token deltas + PG LISTEN/NOTIFY durable commit wakeups."""

    def __init__(self, pg_dsn: str | None = None) -> None:
        self._pg_dsn = pg_dsn
        self._subscribers: dict[str, set[asyncio.Queue[HubItem]]] = {}
        self._listener_task: asyncio.Task[None] | None = None
        self._closed = False

    def start(self) -> None:
        if self._pg_dsn and self._pg_dsn.startswith("postgresql") and self._listener_task is None:
            self._listener_task = asyncio.create_task(self._pg_listen_loop(), name="pg-session-events-listen")

    async def close(self) -> None:
        self._closed = True
        if self._listener_task is not None:
            self._listener_task.cancel()
            with suppress(asyncio.CancelledError):
                await self._listener_task
            self._listener_task = None
        self._subscribers.clear()

    async def _pg_listen_loop(self) -> None:
        backoff = 0.5
        while not self._closed:
            assert self._pg_dsn is not None
            try:
                async for raw in listen(self._pg_dsn, SESSION_EVENTS_CHANNEL):
                    backoff = 0.5
                    try:
                        parsed = json.loads(raw)
                    except json.JSONDecodeError:
                        continue
                    session_id = parsed.get("session_id") or parsed.get("sessionId")
                    if isinstance(session_id, str) and session_id:
                        seq = parsed.get("seq")
                        self.publish_committed(session_id, int(seq) if isinstance(seq, int) else 0)
            except asyncio.CancelledError:
                raise
            except Exception as error:
                logger.warning(
                    "PG LISTEN %s interrupted (%s); reconnecting",
                    SESSION_EVENTS_CHANNEL,
                    type(error).__name__,
                )
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 10.0)

    @asynccontextmanager
    async def subscribe(self, session_id: str) -> AsyncIterator[asyncio.Queue[HubItem]]:
        queue: asyncio.Queue[HubItem] = asyncio.Queue(maxsize=512)
        bucket = self._subscribers.setdefault(session_id, set())
        bucket.add(queue)
        try:
            yield queue
        finally:
            bucket.discard(queue)
            if not bucket:
                self._subscribers.pop(session_id, None)

    def _dispatch(self, session_id: str, item: HubItem) -> None:
        bucket = self._subscribers.get(session_id)
        if not bucket:
            return
        for queue in tuple(bucket):
            try:
                queue.put_nowait(item)
            except asyncio.QueueFull:
                # Drop oldest transient delta to preserve durable commit wakeups.
                with suppress(asyncio.QueueEmpty):
                    queue.get_nowait()
                with suppress(asyncio.QueueFull):
                    queue.put_nowait(item)

    def publish_delta(
        self,
        session_id: str,
        run_id: str,
        revision: int,
        *,
        content: str = "",
        reasoning: str = "",
        stage: str = "",
        status_text: str = "",
        reset_content: bool = False,
        tool: dict[str, Any] | None = None,
        plan: list[dict[str, Any]] | None = None,
        subagent: dict[str, Any] | None = None,
        artifact: dict[str, Any] | None = None,
        trace_span: dict[str, Any] | None = None,
    ) -> None:
        if (
            not content
            and not reasoning
            and not stage
            and not status_text
            and not reset_content
            and not tool
            and plan is None
            and subagent is None
            and artifact is None
            and trace_span is None
        ):
            return
        self._dispatch(
            session_id,
            DeltaFrame(
                session_id=session_id,
                run_id=run_id,
                revision=revision,
                content=content,
                reasoning=reasoning,
                stage=stage,
                status_text=status_text,
                reset_content=reset_content,
                tool=tool,
                plan=plan,
                subagent=subagent,
                artifact=artifact,
                trace_span=trace_span,
            ),
        )

    def publish_committed(self, session_id: str, seq: int = 0) -> None:
        self._dispatch(session_id, CommitWakeup(session_id=session_id, seq=seq))
