from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
import pytest_asyncio
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.agent_os.memory import ownership
from physicsos_api.agent_os.models import (
    AGENT_OS_TABLES,
    AgentMemory,
    AgentMemoryOperation,
    AgentMemorySettings,
    AgentMemoryUse,
)
from physicsos_api.agent_os.routes import router as memory_router
from physicsos_api.agent_os.service import AgentOsService, MemoryResolutionError
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Base, Database
from physicsos_api.core.errors import register_error_handlers
from physicsos_api.db.models import AgentEvent, AgentProject, AgentRun, AgentSession, AgentSessionRewind
from physicsos_api.identity.models import AuthAccountDeletion, AuthApiToken, AuthSchool, AuthSession, AuthUser
from physicsos_api.identity.provider import SESSION_COOKIE_NAME, NativeIdentityProvider, sha256_hex
from physicsos_api.identity.routes import auth_router
from physicsos_api.schemas import Actor
from physicsos_api.teaching.models import CanvasHead, CoursewareDeck, LearningAttempt, SavedScene, Whiteboard

_ACTOR = Actor(
    account_id="account-a", owner_key="school-a:a", school_id="school-a", username="a", role="STUDENT"
)
_PEER = Actor(
    account_id="account-b", owner_key="school-b:b", school_id="school-b", username="b", role="STUDENT"
)
_MEMORIES = "/physicsos/v1/agent/memories"
_SETTINGS = "/physicsos/v1/agent/memory-settings"
_HEADERS = {"cookie": f"{SESSION_COOKIE_NAME}=memory-test", "origin": "http://testserver"}


@pytest_asyncio.fixture
async def memory_db(tmp_path: Path) -> AsyncIterator[Database]:
    path = tmp_path / "memory.sqlite"
    url = f"sqlite+aiosqlite:///{path}"
    engine = create_async_engine(url, execution_options={"schema_translate_map": {"physicsos_product": None}})
    db = Database(Settings(database_url=url), engine=engine)
    tables = [
        *AGENT_OS_TABLES,
        *[
            model.__table__
            for model in (
                AuthAccountDeletion,
                AuthApiToken,
                AuthSchool,
                AuthSession,
                AuthUser,
                AgentProject,
                AgentSession,
                AgentSessionRewind,
                AgentRun,
                AgentEvent,
                CanvasHead,
                CoursewareDeck,
                LearningAttempt,
                SavedScene,
                Whiteboard,
            )
        ],
    ]
    try:
        async with engine.begin() as conn:
            await conn.run_sync(lambda sync: Base.metadata.create_all(sync, tables=tables))
        async with db.sessions() as session, session.begin():
            for actor in (_ACTOR, _PEER):
                session.add(AuthSchool(id=actor.school_id, name=actor.school_id))
                session.add(
                    AuthUser(
                        id=actor.account_id,
                        owner_key=actor.owner_key,
                        school_id=actor.school_id,
                        username=actor.username,
                        role=actor.role,
                        display_name=actor.username,
                        password_hash="unused",
                    )
                )
            for project_id, actor in (("target", _ACTOR), ("unrelated", _ACTOR), ("foreign", _PEER)):
                session.add(
                    AgentProject(
                        id=project_id,
                        account_id=actor.account_id,
                        owner_key=actor.owner_key,
                        school_id=actor.school_id,
                        title=project_id,
                    )
                )
            session.add(
                AuthSession(
                    token_hash=sha256_hex("memory-test"),
                    id="memory-cookie",
                    user_id=_ACTOR.account_id,
                    owner_key=_ACTOR.owner_key,
                    school_id=_ACTOR.school_id,
                    username=_ACTOR.username,
                    expires_at=datetime.now(UTC) + timedelta(minutes=15),
                )
            )
        yield db
    finally:
        await engine.dispose()


def _client(db: Database) -> httpx.AsyncClient:
    app = FastAPI()
    app.state.database = db
    app.state.auth_provider = NativeIdentityProvider(db)
    register_error_handlers(app)
    app.include_router(memory_router)
    app.include_router(auth_router)
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver", headers=_HEADERS
    )


@pytest.mark.asyncio
async def test_retiring_origin_prevents_future_memory_recall(memory_db: Database) -> None:
    async with memory_db.sessions() as session, session.begin():
        session.add(AgentSession(
            id="memory-origin", account_id=_ACTOR.account_id, owner_key=_ACTOR.owner_key,
            school_id=_ACTOR.school_id, next_seq=2,
        ))
        await session.flush()
        session.add(AgentRun(
            id="origin", session_id="memory-origin", account_id=_ACTOR.account_id, owner_key=_ACTOR.owner_key,
            school_id=_ACTOR.school_id, role=_ACTOR.role, graph_name="physicsos.tutor.pi.v4", status="completed",
            request_id="origin-request", input_sha256="0" * 64,
        ))
        await session.flush()
        session.add_all([
            AgentEvent(id="origin-prompt", run_id="origin", session_id="memory-origin", account_id=_ACTOR.account_id,
                       seq=1, event_type="user.message", payload={"content": "记住：分步骤"}),
            AgentEvent(id="origin-answer", run_id="origin", session_id="memory-origin", account_id=_ACTOR.account_id,
                       seq=2, event_type="assistant.message", payload={"memoryAction": "saved"}),
        ])
    async with memory_db.sessions() as session:
        service = AgentOsService(session)
        item = await service.create_memory(
            _ACTOR, title="分步骤", content="分步骤讲解", pinned=True, source="agent", origin_run_id="origin",
        )
        independent = await service.create_memory(_ACTOR, title="用中文", content="用中文", pinned=True)
        refs = [(item["id"], item["version"])]
        assert (await service.resolve_memories(_ACTOR, refs))[0]["id"] == item["id"]

    async with memory_db.sessions() as session, session.begin():
        session.add(AgentSessionRewind(
            session_id="memory-origin", revision=1, request_id="rewind-origin", event_id="origin-prompt",
            retained_seq=1, through_seq=2,
        ))

    async with memory_db.sessions() as session, session.begin():
        service = AgentOsService(session)
        assert [row["id"] for row in await service.recall_relevant_memories(_ACTOR, "分步骤")] == [independent["id"]]
        with pytest.raises(MemoryResolutionError):
            await service.resolve_memories(_ACTOR, refs, lock=True)
        with pytest.raises(MemoryResolutionError):
            await service.record_memory_use(_ACTOR, "another-chat", refs)
        assert await session.get(AgentMemory, item["id"]) is not None
        assert await session.scalar(sa.select(sa.func.count()).select_from(AgentMemoryUse)) == 0


async def test_recall_filters_before_limit_and_never_mutates_memory(memory_db: Database) -> None:
    actor = _ACTOR
    async with memory_db.sessions() as session:
        svc = AgentOsService(session)
        global_item = await svc.create_memory(actor, title="角动量", content="global conservation note")
        project_item = await svc.create_memory(
            actor, title="角动量", content="project conservation note", project_id="target"
        )
        scoped = dict(account_id=actor.account_id, owner_key=actor.owner_key, school_id=actor.school_id)
        noisy_scopes = [
            *(dict(scoped, project_id="unrelated") for _ in range(65)),
            dict(scoped, project_id="foreign"),
            dict(scoped, project_id="deleted"),
            dict(scoped, account_id=_PEER.account_id),
            dict(scoped, owner_key=_PEER.owner_key),
            dict(scoped, school_id=_PEER.school_id),
        ]
        session.add_all(
            [
                AgentMemory(id=f"noise-{i}", title="角动量", content="outside scope", pinned=True, **scope)
                for i, scope in enumerate(noisy_scopes)
            ]
        )
        await session.commit()

        assert await svc.recall_relevant_memories(actor, "解释角动量守恒", limit=1) == [global_item]
        assert await svc.recall_relevant_memories(actor, "解释角动量守恒", project_id="target", limit=2) == [
            project_item,
            global_item,
        ]
        assert await svc.recall_relevant_memories(actor, "角动量", project_id="foreign") == []
        assert await svc.list_memories(actor, query="PROJECT conservation", limit=1) == [project_item]
        assert await svc.list_memories(actor, query="%") == []
        assert await svc.list_memories(actor, project_id="target", query="outside scope") == []
        assert (await svc.get_overview(actor))["memoriesCount"] == 67
        assert await svc.resolve_current_memory(actor, global_item["id"]) == global_item
        with pytest.raises(MemoryResolutionError):
            await svc.resolve_current_memory(actor, project_item["id"])
        with pytest.raises(MemoryResolutionError):
            await svc.resolve_memories(actor, [(global_item["id"], 1)], project_id="foreign")
        refs = [(global_item["id"], 1), (project_item["id"], 1)]
        assert await svc.resolve_memories(actor, refs, project_id="target") == [global_item, project_item]
        assert await svc.update_memory(actor, "noise-65", {"title": "not owned"}) is None
        assert not await svc.delete_memory(actor, "noise-69")
        assert global_item["usageCount"] == 0 and global_item["lastUsedAt"] is None


@pytest.mark.asyncio
async def test_memory_http_versions_opt_out_and_retry_receipts(memory_db: Database) -> None:
    create = {"title": "a private title", "content": "a private memory note", "operationId": "create-one"}
    async with _client(memory_db) as client:
        assert (await client.get(_SETTINGS)).json() == {"enabled": True}
        assert (await client.patch(_SETTINGS, json={"enabled": "false"})).status_code == 422
        assert (await client.patch(_SETTINGS, json={"enabled": False})).json() == {"enabled": False}
        assert (await client.get(_SETTINGS)).json() == {"enabled": False}
        assert (await client.post(_MEMORIES, json={**create, "projectId": "foreign"})).status_code == 404
        created = await client.post(_MEMORIES, json={**create, "projectId": "target"})
        assert created.status_code == 201, created.text
        original = created.json()["item"]
        assert original["version"] == 1
        assert original["source"] == "user"
        assert (await client.get(_MEMORIES)).json() == {"items": [original]}
        assert (await client.post(_MEMORIES, json={**create, "projectId": "target"})).json()[
            "item"
        ] == original
        assert (await client.post(_MEMORIES, json=create)).status_code == 409
        path = f"{_MEMORIES}/{original['id']}"

        async with memory_db.sessions() as session:
            svc = AgentOsService(session)
            assert not await svc.memory_enabled(_ACTOR)
            assert await svc.memory_enabled(_PEER)
            assert await svc.recall_relevant_memories(_ACTOR, "private", project_id="target") == []
            with pytest.raises(MemoryResolutionError) as disabled:
                await svc.resolve_memories(_ACTOR, [(original["id"], 1)], project_id="target")
            assert disabled.value.code == "MEMORY_DISABLED"
            with pytest.raises(MemoryResolutionError):
                await svc.record_memory_use(_ACTOR, "run", [(original["id"], 1)], project_id="target")
            with pytest.raises(MemoryResolutionError):
                await svc.create_memory(_ACTOR, title="agent", content="not saved", source="agent")

        assert (
            await client.patch(path, json={"expectedVersion": 1, "projectId": "foreign"})
        ).status_code == 404
        edit = {"expectedVersion": 1, "operationId": "edit-one", "pinned": True, "projectId": None}
        res = await client.patch(path, json=edit)
        assert res.status_code == 200, res.text
        edited = res.json()["item"]
        assert edited["version"] == 2 and edited["projectId"] is None
        assert (await client.patch(path, json=edit)).json()["item"] == edited
        assert (await client.patch(path, json={**edit, "pinned": False})).status_code == 409
        assert (await client.patch(path, json={"expectedVersion": 1, "title": "stale"})).status_code == 409
        assert (await client.delete(path, params={"expectedVersion": 1})).status_code == 409
        forget = {"operationId": "delete-one", "expectedVersion": 2}
        assert (await client.delete(path, params=forget)).status_code == 204
        assert (await client.delete(path, params=forget)).status_code == 204
        assert (await client.delete(path, params={**forget, "expectedVersion": 1})).status_code == 409
        assert (await client.post(_MEMORIES, json={**create, "projectId": "target"})).status_code == 404
        assert (await client.post(_MEMORIES, json=create)).status_code == 409
        assert (await client.patch(path, json=edit)).status_code == 404
        assert (await client.get(_MEMORIES)).json() == {"items": []}

    async with memory_db.sessions() as session:
        receipts = (await session.scalars(sa.select(AgentMemoryOperation))).all()
        assert len(receipts) == 3
        assert all(r.memory_id == original["id"] for r in receipts)
        assert all(len(r.operation_key) == len(r.input_sha256) == 64 for r in receipts)
        assert set(AgentMemoryOperation.__table__.columns.keys()) == {
            "account_id",
            "owner_key",
            "school_id",
            "operation_key",
            "input_sha256",
            "memory_id",
        }


@pytest.mark.asyncio
async def test_publication_atomically_records_use_at_most_once_per_revision(memory_db: Database) -> None:
    async with memory_db.sessions() as session:
        item = await AgentOsService(session).create_memory(_ACTOR, title="Kinematics", content="Speed")
    refs = [(item["id"], item["version"])]

    async with memory_db.sessions() as session:
        svc = AgentOsService(session)
        assert await svc.resolve_memories(_ACTOR, refs, lock=True) == [item]
        await svc.record_memory_use(_ACTOR, "run", refs + refs)
        await svc.create_memory(
            _ACTOR,
            title="Unpublished",
            content="discard",
            source="agent",
            operation_id="saving",
            commit=False,
        )
        await session.rollback()

    async with memory_db.sessions() as session, session.begin():
        svc = AgentOsService(session)
        assert await svc.list_memories(_ACTOR) == [item]
        await svc.record_memory_use(_ACTOR, "run", refs + refs)
        receipt = await svc.create_memory(
            _ACTOR, title="Published", content="persist", source="agent", operation_id="saving", commit=False
        )
        assert receipt["version"] == 1

    async with memory_db.sessions() as session, session.begin():
        svc = AgentOsService(session)
        used = (await svc.resolve_memories(_ACTOR, refs))[0]
        assert used["usageCount"] == 1 and used["lastUsedAt"] is not None
        assert used["updatedAt"] == item["updatedAt"]
        await svc.record_memory_use(_ACTOR, "run", refs)
        assert (await svc.resolve_memories(_ACTOR, refs))[0] == used
        revised = await svc.update_memory(
            _ACTOR, item["id"], {"pinned": True}, expected_version=1, commit=False
        )
        assert revised is not None and revised["version"] == 2
        with pytest.raises(MemoryResolutionError):
            await svc.resolve_memories(_ACTOR, refs)
        current = [(item["id"], 2)]
        await svc.record_memory_use(_ACTOR, "run", current)
        accounted = (await svc.resolve_memories(_ACTOR, current))[0]
        assert accounted["usageCount"] == 2 and accounted["updatedAt"] == revised["updatedAt"]


@pytest.mark.asyncio
async def test_self_erasure_purges_memory_after_waiting_for_a_writer(memory_db: Database) -> None:
    async with memory_db.sessions() as session:
        svc = AgentOsService(session)
        await svc.create_memory(_PEER, title="Other owner", content="retain", operation_id="save")
        owned = await svc.create_memory(_ACTOR, title="Erase", content="private", operation_id="save")
        await svc.record_memory_use(_ACTOR, "run", [(owned["id"], owned["version"])])
        await svc.set_memory_enabled(_ACTOR, False)

    deleting = asyncio.Event()

    def before_execute(_conn, _cursor, statement, _params, _context, _many) -> None:
        if statement.startswith("DELETE FROM main.agent_sessions"):
            deleting.set()

    sa.event.listen(memory_db.engine.sync_engine, "before_cursor_execute", before_execute)
    try:
        async with _client(memory_db) as client, memory_db.sessions() as session:
            await AgentOsService(session).create_memory(
                _ACTOR, title="Concurrent", content="erase", commit=False
            )
            task = asyncio.create_task(client.post("/physicsos/auth/account/delete"))
            try:
                await asyncio.wait_for(deleting.wait(), timeout=5)
            finally:
                await session.commit()
            response = await task
            assert response.status_code == 200, response.text
            assert (await client.get(_SETTINGS)).status_code == 401
    finally:
        sa.event.remove(memory_db.engine.sync_engine, "before_cursor_execute", before_execute)

    async with memory_db.sessions() as session:
        for table in (AgentMemory, AgentMemoryOperation, AgentMemorySettings, AgentMemoryUse):
            assert (
                await session.scalar(
                    sa.select(sa.func.count()).select_from(table).where(*ownership(table, _ACTOR))
                )
                == 0
            )
        svc = AgentOsService(session)
        assert await svc.list_memories(_PEER) and await svc.memory_enabled(_PEER)
        with pytest.raises(MemoryResolutionError):
            await svc.create_memory(
                _ACTOR, title="Stale auth", content="never recreated", operation_id="save"
            )


@pytest.mark.parametrize("legacy", [False, True])
def test_memory_migration_accepts_fresh_or_startup_created_table(legacy: bool) -> None:
    scripts = ScriptDirectory(str(Path(__file__).resolve().parents[1] / "migrations"))
    revision = scripts.get_revision("0014_agent_memory_store")
    assert revision is not None and revision.down_revision == "0013_context_compaction"
    engine = sa.create_engine("sqlite://")
    try:
        with engine.begin() as connection, Operations.context(MigrationContext.configure(connection)):
            if legacy:
                revision.module.upgrade()
                revision.module.downgrade()
                assert not any(
                    c["name"] == "version" for c in sa.inspect(connection).get_columns("agent_memories")
                )
                connection.execute(
                    sa.text("""
                    INSERT INTO agent_memories (id, account_id, owner_key, school_id, category, title,
                                                content, confidence, source, pinned, usage_count, updated_at)
                    VALUES (:id, :account, :owner, :school, :category, :title,
                            :content, 0.95, :source, 0, 4, :updated_at)
                """),
                    {
                        "id": "old",
                        "account": "a",
                        "owner": "s:a",
                        "school": "s",
                        "category": "note",
                        "title": "old title",
                        "content": "old content",
                        "source": "user",
                        "updated_at": "2026-11-27",
                    },
                )

            revision.module.upgrade()
            assert {
                "agent_memories",
                "agent_memory_settings",
                "agent_memory_uses",
                "agent_memory_operations",
            } <= set(sa.inspect(connection).get_table_names())
            if legacy:
                existing = connection.execute(
                    sa.text(
                        "SELECT version, content, usage_count, updated_at FROM agent_memories WHERE id = :id"
                    ),
                    {"id": "old"},
                ).one()
                assert existing == (1, "old content", 4, "2026-11-27")
                with pytest.raises(sa.exc.IntegrityError):
                    connection.execute(sa.text("UPDATE agent_memories SET version = 0"))
    finally:
        engine.dispose()
