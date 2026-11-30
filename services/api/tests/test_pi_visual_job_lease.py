from __future__ import annotations

import pytest
from sqlalchemy import func, select, update

from physicsos_api.core.db import Database
from physicsos_api.core.errors import ApiError
from physicsos_api.db.models import AgentEvent, AgentOutbox, AgentRun, AgentSession
from physicsos_api.db.repository import RunRepository
from physicsos_api.experiments.models import QuestionCodeJob
from physicsos_api.generation import visual_jobs
from test_visual_jobs import TEACHER, parent, submit
from test_visual_jobs import db as db

pytestmark = pytest.mark.asyncio


async def _claim_parent(db: Database, run_id: str) -> tuple[str, int]:
    async with db.sessions() as session:
        claim = await RunRepository(session).claim_next("pi-worker", lease_seconds=120)
    assert claim is not None and claim.run_id == run_id
    return claim.lease_owner, claim.lease_epoch


async def _expire_parent(db: Database, run_id: str) -> None:
    async with db.sessions.begin() as session:
        await session.execute(
            update(AgentRun)
            .where(AgentRun.id == run_id)
            .values(lease_until=func.datetime("now", "-1 second"))
        )


async def _ledger_counts(db: Database, p: tuple[str, str]) -> tuple[int, ...]:
    sid, rid = p
    stmt = select(
        select(func.count()).where(QuestionCodeJob.parent_run_id == rid).scalar_subquery(),
        select(func.count()).where(AgentEvent.run_id == rid).scalar_subquery(),
        select(func.count()).where(AgentOutbox.run_id == rid).scalar_subquery(),
        AgentSession.next_seq,
    ).where(AgentSession.id == sid)
    async with db.sessions() as session:
        return tuple((await session.execute(stmt)).one())


async def test_leased_submit_is_idempotent_across_parent_reclaim(db: Database) -> None:
    p = await parent(db)
    lease = await _claim_parent(db, p[1])
    before = await _ledger_counts(db, p)
    job = await submit(db, p, parent_lease=lease)
    assert job["status"] == "queued"
    assert await submit(db, p, parent_lease=lease) == job

    await _expire_parent(db, p[1])
    reclaimed = await _claim_parent(db, p[1])
    assert reclaimed == (lease[0], lease[1] + 1)  # Same worker ID; only the epoch changed.
    for call_key in ("visual-author", "new-call"):
        with pytest.raises(ApiError) as lost:
            await submit(db, p, call_key=call_key, parent_lease=lease)
        assert (lost.value.code, lost.value.status) == ("VISUAL_PARENT_LEASE_LOST", 409)
    assert await submit(db, p, parent_lease=reclaimed) == job
    with pytest.raises(ApiError) as conflict:
        await submit(db, p, brief="different", parent_lease=reclaimed)
    assert (conflict.value.code, conflict.value.status) == ("VISUAL_CALL_CONFLICT", 409)
    assert await _ledger_counts(db, p) == tuple(n + 1 for n in before)


@pytest.mark.parametrize("failure", ["cancelled", "expired", "inactive", "not-running", "wrong-owner"])
async def test_invalid_parent_lease_cannot_submit(db: Database, failure: str) -> None:
    p = await parent(db)
    sid, rid = p
    lease = await _claim_parent(db, rid)
    if failure == "cancelled":
        async with db.sessions() as session:
            assert await RunRepository(session).cancel(TEACHER, rid)
    elif failure == "expired":
        await _expire_parent(db, rid)
    elif failure == "inactive":
        async with db.sessions.begin() as session:
            await session.execute(
                update(AgentSession).where(AgentSession.id == sid).values(active_run_id=None)
            )
    elif failure == "not-running":
        async with db.sessions.begin() as session:
            await session.execute(update(AgentRun).where(AgentRun.id == rid).values(status="completed"))
    else:
        lease = "other-worker", lease[1]

    before = await _ledger_counts(db, p)
    with pytest.raises(ApiError) as lost:
        await submit(db, p, parent_lease=lease)
    assert (lost.value.code, lost.value.status, lost.value.details) == ("VISUAL_PARENT_LEASE_LOST", 409, None)
    assert await _ledger_counts(db, p) == before


async def test_lease_expiring_during_publication_rolls_back(
    db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    p = await parent(db)
    lease = await _claim_parent(db, p[1])
    before = await _ledger_counts(db, p)

    async def advance_db_clock(*_args: object) -> None:
        # Publication has flushed the job, event and outbox; simulate the DB clock passing the deadline.
        monkeypatch.setattr(visual_jobs, "_clock", lambda _: func.datetime("now", "+5 minutes"))

    monkeypatch.setattr(visual_jobs, "emit_pg_notify", advance_db_clock)
    with pytest.raises(ApiError) as lost:
        await submit(db, p, parent_lease=lease)
    assert (lost.value.code, lost.value.status) == ("VISUAL_PARENT_LEASE_LOST", 409)
    assert await _ledger_counts(db, p) == before


async def test_submit_without_lease_keeps_existing_behavior(db: Database) -> None:
    p = await parent(db)  # A queued run has no lease, but legacy submission is allowed.
    job = await submit(db, p)
    assert job["status"] == "queued"
    assert await submit(db, p, parent_lease=await _claim_parent(db, p[1])) == job
    async with db.sessions() as session:
        assert await RunRepository(session).cancel(TEACHER, p[1])
    assert await submit(db, p) == job
    with pytest.raises(ApiError) as conflict:
        await submit(db, p, call_key="new-call")
    assert (conflict.value.code, conflict.value.status) == ("VISUAL_CONFLICT", 409)
