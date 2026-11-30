from __future__ import annotations

import asyncio
import logging
from datetime import timedelta
from typing import Any

from sqlalchemy import Interval, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.conversations.pubsub import AGENT_RUNS_CHANNEL, SESSION_EVENTS_CHANNEL, emit_pg_notify
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentOutbox

logger = logging.getLogger("physicsos.workers.outbox_relay")

MAX_OUTBOX_ATTEMPTS = 10


def _channel_for_message_type(message_type: str) -> str:
    if message_type == "agent.run.accepted":
        return AGENT_RUNS_CHANNEL
    return SESSION_EVENTS_CHANNEL


class OutboxRelay:
    """Real durable consumer for physicsos_product.agent_outbox rows."""

    def __init__(self, database: Database, *, batch_size: int = 50, lease_seconds: int = 30) -> None:
        self._database = database
        self._batch_size = batch_size
        self._lease_seconds = lease_seconds

    @staticmethod
    def _clock(session: AsyncSession) -> Any:
        bind = session.get_bind()
        if bind is not None and bind.dialect.name == "sqlite":
            return func.current_timestamp()
        return func.clock_timestamp()

    @staticmethod
    def _lease_deadline(session: AsyncSession, seconds: int) -> Any:
        bind = session.get_bind()
        if bind is not None and bind.dialect.name == "sqlite":
            return func.datetime("now", f"+{seconds} seconds")
        return func.clock_timestamp() + literal(timedelta(seconds=seconds), type_=Interval())

    async def relay_once(self) -> int:
        """Claim and publish up to `batch_size` ready outbox rows; return count published."""
        async with self._database.sessions() as session:
            async with session.begin():
                clock = self._clock(session)
                stmt = (
                    select(AgentOutbox)
                    .where(
                        AgentOutbox.published_at.is_(None),
                        AgentOutbox.attempts < MAX_OUTBOX_ATTEMPTS,
                        or_(AgentOutbox.lease_until.is_(None), AgentOutbox.lease_until <= clock),
                    )
                    .order_by(AgentOutbox.created_at, AgentOutbox.id)
                    .limit(self._batch_size)
                    .with_for_update(skip_locked=True)
                )
                rows = list((await session.scalars(stmt)).all())
                if not rows:
                    return 0
                lease_until = self._lease_deadline(session, self._lease_seconds)
                published = 0
                for row in rows:
                    row.attempts += 1
                    row.lease_until = lease_until
                    channel = _channel_for_message_type(row.message_type)
                    payload = dict(row.payload)
                    payload.setdefault("message_type", row.message_type)
                    payload.setdefault("run_id", row.run_id)
                    payload.setdefault("event_id", row.event_id)
                    await emit_pg_notify(session, channel, payload)
                    row.published_at = clock
                    row.lease_until = None
                    published += 1
                await session.flush()
                return published

    async def run_forever(self, stop: asyncio.Event, *, idle_seconds: float = 5.0) -> None:
        while not stop.is_set():
            try:
                count = await self.relay_once()
                if count >= self._batch_size:
                    continue
            except Exception as error:
                logger.warning("Outbox relay cycle failed (%s)", type(error).__name__)
            try:
                await asyncio.wait_for(stop.wait(), timeout=idle_seconds)
            except TimeoutError:
                pass
