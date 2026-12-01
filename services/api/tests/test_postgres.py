from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncIterator
from dataclasses import replace
from pathlib import Path

import httpx
import pytest
import pytest_asyncio
from alembic.script import ScriptDirectory
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import WorkflowBundle
from physicsos_api.agent_os.observability import ObservationWriter, observed_stage
from physicsos_api.app import create_app
from physicsos_api.config import Settings
from physicsos_api.db.models import AgentRun, AgentSession, AgentStepReceipt, KnowledgeDocument
from physicsos_api.db.repository import ClaimedRun, LeaseLost, RunRepository
from physicsos_api.db.session import Database
from physicsos_api.identity.models import AuthAdminAudit
from physicsos_api.knowledge.embeddings import EmbeddingClient
from physicsos_api.knowledge.library import (
    KnowledgeLibrary,
    ReplacementInput,
    ResourceInput,
    RevisionConflict,
)
from physicsos_api.knowledge.retrieval import KnowledgeRetriever
from physicsos_api.physics.client import PhysicsRuntimeClient
from physicsos_api.schemas import Actor, AgentRequest, RunStatus

SessionFactory = async_sessionmaker[AsyncSession]
pytestmark = pytest.mark.asyncio

ACTOR = Actor(
    account_id="verify-account",
    owner_key="verify-school:verify-student",
    school_id="verify-school",
    username="verify-student",
    role="STUDENT",
)


@pytest_asyncio.fixture
async def postgres_engine() -> AsyncIterator[AsyncEngine]:
    value = os.environ.get("PHYSICSOS_TEST_POSTGRES_URL")
    if not value:
        pytest.skip("set PHYSICSOS_TEST_POSTGRES_URL to a migrated verification database")
    url = make_url(value)
    if url.drivername != "postgresql+asyncpg" or url.database != "physicsos_verify":
        pytest.fail("PostgreSQL tests require a dedicated physicsos_verify database with asyncpg")

    engine = create_async_engine(
        url,
        connect_args={"timeout": 10, "server_settings": {"statement_timeout": "10000"}},
    )
    try:
        async with engine.connect() as connection:
            verified_database = await connection.scalar(
                text(
                    "SELECT current_database() = 'physicsos_verify' AND NOT rolsuper "
                    "FROM pg_roles WHERE rolname = current_user"
                )
            )
            assert verified_database is True, "expected the scratch database and a non-superuser role"
        yield engine
    finally:
        await engine.dispose()


@pytest_asyncio.fixture
async def session_factory(postgres_engine: AsyncEngine) -> AsyncIterator[SessionFactory]:
    factory = async_sessionmaker(postgres_engine, expire_on_commit=False, autoflush=False)
    # claim_next scans the queue across accounts, so these tests require exclusive test data.
    async with factory() as session:
        existing = await session.scalar(select(AgentSession.id).limit(1))
        assert existing is None, "verification requires an empty agent session table"
    try:
        yield factory
    finally:
        async with factory.begin() as session:
            await session.execute(
                delete(AgentSession).where(
                    AgentSession.account_id == ACTOR.account_id,
                    AgentSession.owner_key == ACTOR.owner_key,
                )
            )


async def _enqueue(session_factory: SessionFactory, *request_ids: str) -> tuple[str, list[str]]:
    async with session_factory() as session:
        repo = RunRepository(session)
        session_id = await repo.create_session(ACTOR)
        receipts = [
            await repo.enqueue(
                ACTOR,
                AgentRequest(request_id=request_id, session_id=session_id, content="Explain the motion."),
                "physics.tutor.v1",
            )
            for request_id in request_ids
        ]
    return session_id, [receipt.run_id for receipt in receipts]


async def _claim(session_factory: SessionFactory, worker_id: str) -> ClaimedRun | None:
    async with session_factory() as session:
        return await RunRepository(session).claim_next(worker_id, lease_seconds=120)


async def _commit_step(
    session: AsyncSession, claim: ClaimedRun, step_key: str, *, terminal: bool = False
) -> AgentStepReceipt:
    cursor = "completed" if terminal else "draft"
    return await RunRepository(session).commit_step(
        run_id=claim.run_id,
        worker_id=claim.lease_owner,
        lease_epoch=claim.lease_epoch,
        expected_cursor=claim.cursor,
        expected_step=claim.step_index,
        step_key=step_key,
        operation_id=f"op-{step_key}",
        input_sha256=claim.input_sha256,
        output={"text": step_key},
        next_cursor=cursor,
        event_type="assistant.message" if terminal else "run.progress",
        event_payload={"text": step_key},
        workflow_state={"cursor": cursor, "messages": []},
        terminal_status=RunStatus.COMPLETED if terminal else None,
    )


@pytest.fixture
def migration_heads() -> set[str]:
    migrations = Path(__file__).resolve().parents[1] / "migrations"
    return set(ScriptDirectory(str(migrations)).get_heads())


async def test_alembic_head_has_pgvector_schema(
    postgres_engine: AsyncEngine, migration_heads: set[str]
) -> None:
    async with postgres_engine.connect() as connection:
        actual_heads = await connection.scalars(
            text("SELECT version_num FROM public.alembic_version_physicsos")
        )
        assert set(actual_heads) == migration_heads
        assert await connection.scalar(text("SELECT 1 FROM pg_extension WHERE extname = 'vector'")) == 1
        embedding_type = await connection.scalar(
            text(
                "SELECT format_type(atttypid, atttypmod) FROM pg_attribute "
                "WHERE attrelid = 'physicsos_product.knowledge_chunks'::regclass AND attname = 'embedding'"
            )
        )
        assert embedding_type == "vector(1024)"


async def test_concurrent_claim_skips_a_locked_session(
    postgres_engine: AsyncEngine, session_factory: SessionFactory
) -> None:
    _, (first_run,) = await _enqueue(session_factory, "first")
    # A savepoint lets the repository finish its transaction while PostgreSQL still holds the row lock.
    async with postgres_engine.begin() as connection:
        async with AsyncSession(bind=connection, join_transaction_mode="create_savepoint") as session:
            first = await RunRepository(session).claim_next("worker-one", lease_seconds=120)
            assert first is not None and first.run_id == first_run and first.lease_epoch == 1
            assert await _claim(session_factory, "worker-two") is None

            _, (independent_run,) = await _enqueue(session_factory, "independent")
            other = await _claim(session_factory, "worker-two")
            assert other is not None and other.run_id == independent_run

    assert await _claim(session_factory, "worker-three") is None


async def test_session_keeps_one_active_run_and_step_writer(session_factory: SessionFactory) -> None:
    session_id, (first_run,) = await _enqueue(session_factory, "first")
    first = await _claim(session_factory, "worker-one")
    assert first is not None and first.run_id == first_run

    async with session_factory() as session:
        waiting = await RunRepository(session).enqueue(
            ACTOR,
            AgentRequest(request_id="waiting", session_id=session_id, content="Explain friction."),
            "physics.tutor.v1",
        )
    assert await _claim(session_factory, "worker-two") is None

    async def write_step(step_key: str) -> AgentStepReceipt:
        async with session_factory() as session:
            return await _commit_step(session, first, step_key)

    # Distinct keys make the loser exercise the cursor/lease fence instead of the idempotent retry path.
    outcomes = await asyncio.gather(write_step("draft-one"), write_step("draft-two"), return_exceptions=True)
    receipts = [outcome for outcome in outcomes if isinstance(outcome, AgentStepReceipt)]
    losses = [outcome for outcome in outcomes if isinstance(outcome, LeaseLost)]
    assert len(receipts) == len(losses) == 1, outcomes

    async with session_factory() as session:
        active = await session.scalar(select(AgentSession.active_run_id).where(AgentSession.id == session_id))
        assert active == first_run
        committed = await session.scalars(
            select(AgentStepReceipt.step_key).where(AgentStepReceipt.run_id == first_run)
        )
        assert list(committed) == [receipts[0].step_key]

    resumed = await _claim(session_factory, "worker-two")
    assert resumed is not None and resumed.run_id == first_run
    assert resumed.step_index == first.step_index + 1
    assert resumed.cursor == "draft"
    assert resumed.workflow_state == {"cursor": "draft", "messages": []}
    async with session_factory() as session:
        with pytest.raises(LeaseLost):
            await _commit_step(session, replace(resumed, cursor=first.cursor), "stale-cursor")
        with pytest.raises(LeaseLost):
            await _commit_step(session, replace(resumed, step_index=first.step_index), "stale-step")
        await _commit_step(session, resumed, "finish", terminal=True)
        events = await RunRepository(session).events_after(ACTOR, session_id, 0)
    assert events is not None
    assert [(event.seq, event.event_type) for event in events] == [
        (1, "user.message"),
        (2, "user.message"),
        (3, "run.progress"),
        (4, "assistant.message"),
    ]

    next_claim = await _claim(session_factory, "worker-three")
    assert next_claim is not None and next_claim.run_id == waiting.run_id


async def test_late_commit_is_fenced_by_database_clock_and_reclaim_epoch(
    postgres_engine: AsyncEngine, session_factory: SessionFactory
) -> None:
    session_id, (run_id,) = await _enqueue(session_factory, "late")
    claim = await _claim(session_factory, "worker-one")
    assert claim is not None and claim.run_id == run_id

    async with postgres_engine.begin() as old_transaction:
        started = await old_transaction.scalar(select(func.now()))
        # Expire the lease from a separate transaction. now() in the old transaction still sees it as live.
        async with session_factory.begin() as session:
            expired = await session.scalar(
                update(AgentRun)
                .where(AgentRun.id == run_id)
                .values(lease_until=func.clock_timestamp())
                .returning(AgentRun.lease_until)
            )
            assert started is not None and expired is not None and started < expired < claim.lease_until
        async with AsyncSession(bind=old_transaction, join_transaction_mode="create_savepoint") as session:
            with pytest.raises(LeaseLost):
                await _commit_step(session, claim, "expired", terminal=True)

    # Reuse the worker ID so only the epoch distinguishes the expired claim from the current one.
    reclaimed = await _claim(session_factory, claim.lease_owner)
    assert reclaimed is not None and reclaimed.run_id == run_id
    assert reclaimed.lease_epoch == claim.lease_epoch + 1
    async with session_factory() as session:
        with pytest.raises(LeaseLost):
            await _commit_step(session, claim, "stale-epoch", terminal=True)
        await _commit_step(session, reclaimed, "current-epoch", terminal=True)
        committed = await session.scalars(
            select(AgentStepReceipt.step_key).where(AgentStepReceipt.run_id == run_id)
        )
        assert list(committed) == ["current-epoch"]
        events = await RunRepository(session).events_after(ACTOR, session_id, 0)
    assert events is not None
    assert [(event.seq, event.event_type) for event in events] == [
        (1, "user.message"),
        (2, "assistant.message"),
    ]


async def test_hybrid_knowledge_preserves_school_scope_and_current_revision(
    session_factory: SessionFactory,
) -> None:
    teacher = Actor(
        account_id="verify-teacher",
        owner_key="verify-school:teacher",
        school_id="verify-school",
        username="teacher",
        role="TEACHER",
    )
    other = Actor(
        account_id="foreign-student",
        owner_key="foreign-school:student",
        school_id="foreign-school",
        username="student",
        role="STUDENT",
    )
    settings = Settings(
        vector_index_enabled=True,
        embedding_base_url="http://embeddings.invalid/v1",
        embedding_model="fixture-zh",
    )

    def embedding_provider(request: httpx.Request) -> httpx.Response:
        import json

        payload = json.loads(request.content)
        assert request.url.path == "/v1/embeddings" and payload["dimensions"] == 1024
        rows = [{"index": index, "embedding": [1, *[0] * 1023]} for index, _ in enumerate(payload["input"])]
        return httpx.Response(200, json={"model": "fixture-zh-v1", "data": rows})

    embeddings = EmbeddingClient(settings, transport=httpx.MockTransport(embedding_provider))
    library = KnowledgeLibrary(settings, embeddings)
    retriever = KnowledgeRetriever(settings, embeddings)
    resource = ResourceInput(
        title="声音传播",
        text="声波在空气中传播。在真空中，声音缺少传播介质。",
        media_type="text/markdown",
        visibility="school",
        rights_attested=True,
    )
    try:
        async with session_factory() as session:
            document = await library.publish(session, teacher, resource)
            assert document.index_mode == "hybrid"
        async with session_factory() as session:
            results = await retriever.search(session, ACTOR, "为什么真空不传声？")
            assert len(results) == 1 and results[0].citation.document_id == document.id
            assert (results[0].lexical_rank, results[0].vector_rank) == (1, 1)
            old_citation = results[0].citation
            assert not await retriever.search(session, other, "声音传播介质")
            assert not await retriever.resolve_citations(session, other, [old_citation])
        replacement = ReplacementInput(
            title=resource.title,
            media_type=resource.media_type,
            visibility="school",
            rights_attested=True,
            text="振动产生声音，声音可在空气中传播。",
            expected_revision=document.source_revision,
        )
        async with session_factory() as session:
            revised = await library.replace(session, teacher, document.id, replacement)
            assert revised.source_revision == 2
            with pytest.raises(RevisionConflict):
                await library.replace(session, teacher, document.id, replacement)
            assert await retriever.resolve_citations(session, ACTOR, [old_citation]) == ()
        async with session_factory() as session:
            withdrawn = await library.unpublish(session, teacher, document.id, revised.source_revision)
            assert withdrawn.status == "withdrawn"
            assert not await retriever.search(session, ACTOR, "声音在空气中传播")
    finally:
        async with session_factory.begin() as session:
            await session.execute(
                delete(KnowledgeDocument).where(KnowledgeDocument.account_id == teacher.account_id)
            )


async def test_observability_reads_real_postgres_buckets_and_spans(
    postgres_engine: AsyncEngine, session_factory: SessionFactory,
) -> None:
    _, (run_id,) = await _enqueue(session_factory, "verify-observability")
    settings = Settings(environment="test")
    database = Database(settings, engine=postgres_engine)
    operator = ACTOR.model_copy(update={"role": "SUPER_ADMIN"})

    class FixtureAuth:
        async def resolve(self, _request: object) -> Actor:
            return operator

        async def close(self) -> None:
            pass

    writer = ObservationWriter(database)
    writer.start()
    try:
        async with observed_stage(database, run_id, 1, "retrieval_complete", attributes={"resultCount": 1}):
            pass
    finally:
        await writer.close()

    app = create_app(settings, database=database, auth_provider=FixtureAuth())
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver",
            cookies={"physicsos_session": "fixture-cookie"},
        ) as client:
            base = "/physicsos/admin/observability"
            detail = (await client.get(f"{base}/runs/{run_id}")).raise_for_status().json()
            assert detail["spans"][0]["stage"] == "retrieval_complete"
            assert detail["spans"][0]["attributes"] == {"resultCount": 1}
            daily = (await client.get(f"{base}/metrics", params={"days": 1})).raise_for_status().json()
            assert [(row["stage"], row["count"]) for row in daily["items"]] == [("retrieval_complete", 1)]
            index = (await client.get(f"{base}/index")).raise_for_status().json()
            assert index["vectorHnswIndexPresent"] is True
    finally:
        async with session_factory.begin() as session:
            await session.execute(delete(AuthAdminAudit).where(
                AuthAdminAudit.actor_key == operator.owner_key,
                AuthAdminAudit.action == "observability.read",
            ))


async def test_http_admission_runs_authoritative_physics_and_persists_scene(
    postgres_engine: AsyncEngine,
    session_factory: SessionFactory,
    tmp_path: Path,
) -> None:
    compute_url = os.environ.get("PHYSICSOS_TEST_PHYSICS_URL")
    if not compute_url:
        pytest.skip("run the physics-compute compose verification profile")
    if compute_url != "http://physics-compute:8098":
        pytest.fail("the test requires the private compute container")

    settings = Settings(
        physics_runtime_url=compute_url,
    )

    class _FixtureAuth:
        async def resolve(self, request: object) -> Actor:
            headers = getattr(request, "headers", {})
            if headers.get("cookie") == "physicsos_session=fixture":
                return ACTOR
            from fastapi import HTTPException

            raise HTTPException(status_code=401, detail="unauthenticated")

        async def is_owner_active(self, actor: Actor) -> bool:
            return actor.owner_key == ACTOR.owner_key

        async def close(self) -> None:
            return None

    database = Database(settings, engine=postgres_engine)
    database.sessions = session_factory
    physics = PhysicsRuntimeClient(settings)
    try:
        auth = _FixtureAuth()
        api = create_app(settings, database=database, auth_provider=auth, physics_runtime=physics)
        worker = AgentWorker(
            settings,
            database,
            auth,
            KnowledgeRetriever(settings),
            physics,
            WorkflowBundle(tutor=None, experiment=None),
        )
        headers = {"cookie": "physicsos_session=fixture", "origin": "http://testserver"}
        question = (
            "在光滑水平面上，质量 m1 = 2 kg 的小球以速度 v1 = 6 m/s 与静止的质量 m2 = 4 kg "
            "的小球发生碰撞，碰后两球粘在一起共同运动。已知：m1 = 2 kg，v1 = 6 m/s，"
            "m2 = 4 kg，v2 = 0 m/s。求碰撞后两球的共同速度。"
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=api),
            base_url="http://testserver",
            headers=headers,
        ) as browser:
            created = await browser.post("/physicsos/v1/sessions", json={"title": "隔离物理验收"})
            assert created.status_code == 201, created.text
            session_id = created.json()["id"]
            session_url = f"/physicsos/v1/sessions/{session_id}"
            accepted = await browser.post(
                f"{session_url}/runs",
                json={
                    "requestId": "verify-physics",
                    "sessionId": session_id,
                    "content": question,
                    "mode": "question",
                },
            )
            assert accepted.status_code == 202, accepted.text
            assert await worker.run_once()
            run = await browser.get(f"/physicsos/v1/runs/{accepted.json()['runId']}")
            assert run.json()["status"] == "completed"
            history = await browser.get(f"{session_url}/history")
            event = history.json()[-1]
            assert event["eventType"] == "physics.question.result"
            assert event["data"]["solution"]["verification"]["status"] == "passed"
            answers = event["data"]["solution"]["answers"]
            assert any(
                answer["key"] == "common_velocity" and answer["value"] == "2.00" and answer["unit"] == "m/s"
                for answer in answers
            )
            reference = event["data"]["scene"]
            scene = await browser.get(
                f"{session_url}/scenes/{reference['id']}?revision={reference['revision']}"
            )
            assert scene.status_code == 200 and scene.json()["sha256"] == reference["sha256"]
            assert scene.json()["scene"]["id"] == reference["id"]
    finally:
        await physics.close()
