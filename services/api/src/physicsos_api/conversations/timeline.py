from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlalchemy.sql.elements import ColumnElement

from physicsos_api.db.models import AgentEvent, AgentRun, AgentSessionRewind


def visible_sequence(session_id: Any, seq: Any) -> ColumnElement[bool]:
    retired = AgentSessionRewind
    return ~select(1).where(
        retired.session_id == session_id, retired.retained_seq < seq, seq <= retired.through_seq,
    ).correlate_except(retired).exists()


def visible_event(event: Any = AgentEvent) -> ColumnElement[bool]:
    return visible_sequence(event.session_id, event.seq)


def published_run(run: Any = AgentRun) -> ColumnElement[bool]:
    answer = aliased(AgentEvent)
    return (
        select(1)
        .where(
            answer.session_id == run.session_id,
            answer.account_id == run.account_id,
            answer.run_id == run.id,
            answer.event_type == "assistant.message",
            visible_event(answer),
        )
        .correlate_except(answer)
        .exists()
    )


async def retained_prompt(
    db: AsyncSession, session_id: str, account_id: str, before: Any,
) -> AgentEvent | None:
    """Include the last retained, unanswered plain prompt in the first continuation."""

    later = aliased(AgentEvent)
    last_cut = (
        select(AgentSessionRewind.event_id)
        .where(AgentSessionRewind.session_id == session_id)
        .order_by(AgentSessionRewind.revision.desc())
        .limit(1)
        .scalar_subquery()
    )
    superseded = select(1).where(
        later.session_id == session_id, later.account_id == account_id,
        later.event_type.in_(("user.message", "assistant.message")),
        AgentEvent.seq < later.seq, later.seq < before, visible_event(later),
    ).correlate_except(later).exists()
    event = await db.scalar(select(AgentEvent).where(
        AgentEvent.session_id == session_id, AgentEvent.account_id == account_id,
        AgentEvent.event_type == "user.message", AgentEvent.id == last_cut,
        AgentEvent.seq < before, visible_event(), ~superseded,
    ))
    if event is None or any(event.payload.get(k) for k in ("attachments", "problemRef", "sourceRefs")):
        return None
    from physicsos_api.agent.memory_turn import memory_command

    text = event.payload.get("content")
    if not isinstance(text, str) or not text.strip() or text.lstrip().startswith("/") or memory_command(text, None) is not None:
        return None
    return event
