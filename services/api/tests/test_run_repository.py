from __future__ import annotations

from collections.abc import AsyncIterator

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from physicsos_api.db.base import Base
from physicsos_api.db.repository import LeaseLost, RunConflict, RunRepository
from physicsos_api.schemas import Actor, AgentRequest, RunStatus

SessionFactory = async_sessionmaker[AsyncSession]
pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture
async def session_factory() -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        execution_options={"schema_translate_map": {"physicsos_product": None}},
    )
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    try:
        yield factory
    finally:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.drop_all)
        await engine.dispose()


def actors() -> tuple[Actor, Actor]:
    return (
        Actor(
            account_id="acct-1",
            owner_key="school-a:student",
            school_id="school-a",
            username="student",
            role="STUDENT",
        ),
        Actor(
            account_id="acct-2",
            owner_key="school-b:student",
            school_id="school-b",
            username="student",
            role="STUDENT",
        ),
    )


async def test_session_requests_are_idempotent_and_owner_scoped(session_factory: SessionFactory) -> None:
    owner, other = actors()
    async with session_factory() as session:
        repo = RunRepository(session)
        session_id = await repo.create_session(owner)
    request = AgentRequest(
        request_id="request-1", session_id=session_id, content="Solve the motion question."
    )
    async with session_factory() as session:
        first = await RunRepository(session).enqueue(owner, request, "physics.tutor.v1")
    async with session_factory() as session:
        retry = await RunRepository(session).enqueue(owner, request, "physics.tutor.v1")
    assert retry.run_id == first.run_id

    with pytest.raises(RunConflict):
        async with session_factory() as session:
            await RunRepository(session).enqueue(
                owner,
                AgentRequest(request_id="request-1", session_id=session_id, content="different input"),
                "physics.tutor.v1",
            )

    async with session_factory() as session:
        assert await RunRepository(session).get_session(other, session_id) is None
        assert await RunRepository(session).get_run(other, first.run_id) is None
        events = await RunRepository(session).events_after(owner, session_id, 0)
    assert events is not None
    assert [event.event_type for event in events] == ["user.message"]


async def test_worker_lease_fences_duplicate_and_cancelled_commits(session_factory: SessionFactory) -> None:
    owner, _other = actors()
    async with session_factory() as session:
        repo = RunRepository(session)
        session_id = await repo.create_session(owner)
    request = AgentRequest(request_id="request-2", session_id=session_id, content="Explain energy.")
    async with session_factory() as session:
        receipt = await RunRepository(session).enqueue(owner, request, "physics.tutor.v1")

    async with session_factory() as session:
        claimed = await RunRepository(session).claim_next("worker-1", lease_seconds=15)
    assert claimed is not None
    assert claimed.run_id == receipt.run_id
    assert claimed.lease_epoch == 1

    async with session_factory() as session:
        loaded = await RunRepository(session).load_user_input(claimed.run_id, claimed.account_id)
        assert loaded["content"] == "Explain energy."
    async with session_factory() as session:
        committed = await RunRepository(session).commit_step(
            run_id=claimed.run_id,
            worker_id=claimed.lease_owner,
            lease_epoch=claimed.lease_epoch,
            expected_cursor=claimed.cursor,
            expected_step=claimed.step_index,
            step_key="graph.final.v1",
            operation_id="op-final-1",
            input_sha256=claimed.input_sha256,
            output={"answer": "The engine verified the values."},
            next_cursor="completed",
            event_type="assistant.message",
            event_payload={"text": "The engine verified the values."},
            workflow_state={"cursor": "done", "messages": []},
            terminal_status=RunStatus.COMPLETED,
        )
        assert committed.operation_id == "op-final-1"
        events = await repo.events_after(owner, session_id, 0)
    assert events is not None and [event.seq for event in events] == [1, 2]

    async with session_factory() as session:
        assert await RunRepository(session).claim_next("worker-2") is None

    # A stale claim cannot publish after a cancellation fences the lease epoch.
    request_two = AgentRequest(request_id="request-3", session_id=session_id, content="Run another scene.")
    async with session_factory() as session:
        receipt_two = await RunRepository(session).enqueue(owner, request_two, "physics.experiment.v1")
    async with session_factory() as session:
        claimed_two = await RunRepository(session).claim_next("worker-1")
    assert claimed_two is not None and claimed_two.run_id == receipt_two.run_id
    async with session_factory() as session:
        assert await RunRepository(session).cancel(owner, claimed_two.run_id)
    with pytest.raises(LeaseLost):
        async with session_factory() as session:
            await RunRepository(session).commit_step(
                run_id=claimed_two.run_id,
                worker_id=claimed_two.lease_owner,
                lease_epoch=claimed_two.lease_epoch,
                expected_cursor=claimed_two.cursor,
                expected_step=claimed_two.step_index,
                step_key="graph.final.v1",
                operation_id="op-stale",
                input_sha256=claimed_two.input_sha256,
                output={"answer": "late"},
                next_cursor="completed",
                event_type="assistant.message",
                event_payload={"text": "late"},
                workflow_state={"cursor": "done", "messages": []},
                terminal_status=RunStatus.COMPLETED,
            )
