from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.agent.pi_contract import PI_GRAPH_V4, PI_TEACHING_POLICY
from physicsos_api.agent.turn_router import TeachingFeatures
from physicsos_api.agent_os.models import AgentAutomation, AgentMemory, AgentMemorySettings
from physicsos_api.agent_os.scheduler import AutomationScheduler
from physicsos_api.agent_os.service import AgentOsService
from physicsos_api.conversations.problem_models import ConversationProblem, ConversationProblemVersion, RunProblemBinding
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Base, Database
from physicsos_api.core.errors import ApiError
from physicsos_api.db.models import AgentEvent, AgentOutbox, AgentRun, AgentSession, AgentSessionRewind
from physicsos_api.db.repository import RunRepository
from physicsos_api.identity.models import AuthAccountDeletion, AuthSchool, AuthUser
from physicsos_api.identity.provider import NativeIdentityProvider
from physicsos_api.schemas import Actor, RunStatus
from physicsos_api.teaching.common import as_utc

OWNER = Actor(account_id="owner", owner_key="school:owner", school_id="school", username="owner", role="STUDENT")
PROMPT = "/quiz\n请出两道共点力平衡练习题。"


@pytest.fixture
async def database(tmp_path: Path) -> AsyncIterator[Database]:
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'automation.db'}",
        execution_options={"schema_translate_map": {"physicsos_product": None}},
    )
    models = (
        AgentAutomation, AgentMemory, AgentMemorySettings,
        AgentEvent, AgentOutbox, AgentRun, AgentSession, AgentSessionRewind,
        ConversationProblem, ConversationProblemVersion, RunProblemBinding,
        AuthAccountDeletion, AuthSchool, AuthUser,
    )
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all, tables=[model.__table__ for model in models])
        db = Database(Settings(environment="test"), engine=engine)
        async with db.sessions.begin() as session:
            session.add(AuthSchool(id=OWNER.school_id, name="Test school"))
            session.add(AuthUser(
                id=OWNER.account_id, owner_key=OWNER.owner_key, school_id=OWNER.school_id,
                username=OWNER.username, display_name="Test user", password_hash="unused", role=OWNER.role,
            ))
        yield db
    finally:
        await engine.dispose()


async def create_job(db: Database, *, enabled: bool = True) -> str:
    async with db.sessions() as session:
        result = await AgentOsService(session).create_automation(
            OWNER, name="Scheduled practice", cron_expr="0 20 * * *", prompt=PROMPT, enabled=enabled,
        )
    if enabled:
        async with db.sessions.begin() as session:
            row = await session.get(AgentAutomation, result["id"])
            assert row is not None
            row.next_run_at = datetime.now(UTC) - timedelta(minutes=1)
    return result["id"]


async def listed(db: Database, actor: Actor = OWNER) -> dict[str, Any]:
    async with db.sessions() as session:
        item, = await AgentOsService(session).list_automations(actor)
        return item


@pytest.mark.parametrize("role", ["STUDENT", "TEACHER", "SCHOOL_ADMIN", "SUPER_ADMIN"])
async def test_due_automation_uses_current_native_identity(
    database: Database, role: Literal["STUDENT", "TEACHER", "SCHOOL_ADMIN", "SUPER_ADMIN"],
) -> None:
    await create_job(database)
    async with database.sessions.begin() as session:
        user = await session.get(AuthUser, OWNER.owner_key)
        assert user is not None
        user.role = role
    scheduler = AutomationScheduler(database=database, coordinator=None, hub=None)
    assert await scheduler.tick_once() == 1
    assert await scheduler.tick_once() == 0
    item = await listed(database, OWNER.model_copy(update={"role": role}))
    assert item["scheduleLabel"] == "每天 20:00 UTC"
    assert (item["lastStatus"], item["lastSummary"], item["runCount"]) == ("queued", "已排队", 1)
    async with database.sessions() as session:
        run = (await session.scalars(select(AgentRun))).one()
        assert run.session_id == item["lastSessionId"]
        assert run.state_json["slash_command"] == "/quiz"
        assert run.role == role
        assert await NativeIdentityProvider(database).is_owner_active(RunRepository._claim_actor(run))


@pytest.mark.parametrize("blocked_by", ["account", "school", "deletion", "different-owner", "different-school"])
async def test_due_automation_without_current_owner_never_creates_session(database: Database, blocked_by: str) -> None:
    job_id = await create_job(database)
    async with database.sessions.begin() as session:
        user = await session.get(AuthUser, OWNER.owner_key)
        school = await session.get(AuthSchool, OWNER.school_id)
        row = await session.get(AgentAutomation, job_id)
        assert user is not None and school is not None and row is not None
        if blocked_by == "account":
            user.status = "disabled"
        elif blocked_by == "school":
            school.status = "disabled"
        elif blocked_by == "deletion":
            session.add(AuthAccountDeletion(id="deletion", owner_key=user.owner_key, user_id=user.id, school_id=user.school_id))
        elif blocked_by == "different-owner":
            row.owner_key = "school:other"
        else:
            row.school_id = "other-school"
    scheduler = AutomationScheduler(database=database, coordinator=None, hub=None)
    assert await scheduler.tick_once() == 0
    async with database.sessions() as session:
        row = await session.get(AgentAutomation, job_id)
        assert row is not None and row.next_run_at is not None
        assert as_utc(row.next_run_at) > datetime.now(UTC)
        assert (row.last_status, row.last_session_id, row.run_count) == ("failed", None, 0)
        assert await session.scalar(select(AgentSession.id).limit(1)) is None


async def test_manual_dispatch_and_status_stay_bound_to_original_run(database: Database) -> None:
    job_id = await create_job(database, enabled=False)
    scheduler = AutomationScheduler(database=database, coordinator=None, hub=None)
    assert await scheduler.trigger_now(OWNER.model_copy(update={"school_id": "other-school"}), job_id) is None
    with pytest.raises(ApiError, match="账号授权已变更"):
        await scheduler.trigger_now(OWNER.model_copy(update={"role": "SUPER_ADMIN"}), job_id)
    result = await scheduler.trigger_now(OWNER, job_id)
    assert result is not None
    run_id = result["runId"]
    assert result["automation"]["nextRunAt"] is None
    assert result["automation"]["lastStatus"] == "queued"
    async with database.sessions.begin() as session:
        row = await session.get(AgentAutomation, job_id)
        run = await session.get(AgentRun, run_id)
        assert row is not None and run is not None
        # Historical rows marked running on enqueue; read the actual durable outcome instead.
        row.last_status = "running"
        row.last_summary = "已启动任务"
        run.status = RunStatus.FAILED.value
        run.error_code = "OWNER_AUTHORIZATION_UNAVAILABLE"
        session.add(AgentRun(
            id="later-run", session_id=run.session_id, account_id=run.account_id,
            owner_key=run.owner_key, school_id=run.school_id, role=run.role,
            request_id="later-message", graph_name=run.graph_name, input_sha256="b" * 64,
            status=RunStatus.COMPLETED.value,
        ))
    item = await listed(database)
    assert item["lastStatus"] == "failed"
    assert item["lastSummary"] == "运行失败：账号授权校验未通过"
    assert item["lastSessionId"] == result["sessionId"]
    async with database.sessions.begin() as session:
        run = await session.get(AgentRun, run_id)
        assert run is not None
        run.status = RunStatus.COMPLETED.value
        session.add(AgentEvent(
            id="dispatch-answer", run_id=run.id, session_id=run.session_id, account_id=run.account_id,
            seq=2, event_type="assistant.message", payload={"content": "Test answer"},
        ))
    item = await listed(database)
    assert (item["lastStatus"], item["lastSummary"]) == ("completed", "已完成")
    async with database.sessions.begin() as session:
        prompt = await session.scalar(select(AgentEvent).where(
            AgentEvent.session_id == result["sessionId"], AgentEvent.seq == 1,
        ))
        assert prompt is not None
        session.add(AgentSessionRewind(
            session_id=prompt.session_id, revision=1, request_id="rewind", event_id=prompt.id,
            retained_seq=1, through_seq=2,
        ))
    item = await listed(database)
    assert item["lastStatus"] == "unavailable" and item["lastSessionId"] is None


@pytest.mark.parametrize(("command", "study"), [("/quiz", True), ("/review", True), ("/verify", False)])
async def test_scheduled_text_study_has_no_action_capabilities(database: Database, command: str, study: bool) -> None:
    job_id = await create_job(database)
    async with database.sessions.begin() as session:
        row = await session.get(AgentAutomation, job_id)
        assert row is not None and row.next_run_at is not None
        row.prompt = (
            f"{command} 请新建原题：质量为 2 kg 的小车。" if study else f"{command} 请处理共点力平衡练习。"
        )
        previous_due = as_utc(row.next_run_at)
    scheduler = AutomationScheduler(
        database=database, coordinator=None, hub=None,
        teaching_features=TeachingFeatures(enabled=True, memory=True, research=True, problem=True, work=True),
    )
    result = await scheduler.trigger_now(OWNER, job_id)
    assert result is not None
    assert as_utc(datetime.fromisoformat(result["automation"]["nextRunAt"])) == previous_due
    assert result["automation"]["lastStatus"] == "queued"
    async with database.sessions() as session:
        run = await session.get(AgentRun, result["runId"])
        assert run is not None
        if study:
            assert run.graph_name == PI_GRAPH_V4
            assert run.state_json["scheduled_study"] is True
            assert await session.scalar(select(ConversationProblem.id).limit(1)) is None
            assert run.state_json[PI_TEACHING_POLICY] == {
                "version": 1, "projectId": None, "memory": True,
                "lookup": False, "publicSearch": False, "physics": False, "work": False,
            }
            assert run.state_json["search_enabled"] is False
        else:
            assert run.graph_name == "physicsos.tutor.v1"
            assert PI_TEACHING_POLICY not in run.state_json
            assert run.state_json["slash_command"] == "/verify"


async def test_failed_enqueue_never_leaves_an_empty_conversation(
    database: Database, monkeypatch: pytest.MonkeyPatch,
) -> None:
    await create_job(database)

    async def fail(*_args: Any, **_kwargs: Any) -> None:
        raise RuntimeError("internal failure details must not be displayed")

    monkeypatch.setattr(RunRepository, "enqueue", fail)
    scheduler = AutomationScheduler(database=database, coordinator=None, hub=None)
    assert await scheduler.tick_once() == 0
    assert await scheduler.tick_once() == 0
    item = await listed(database)
    assert item["lastStatus"] == "failed"
    assert item["lastSummary"] == "未能触发：暂时无法创建运行"
    assert item["lastSessionId"] is None and item["runCount"] == 0
    async with database.sessions() as session:
        assert await session.scalar(select(AgentSession.id).limit(1)) is None


async def test_initial_cron_poll_waits_for_startup(database: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    scheduler = AutomationScheduler(database=database, coordinator=None, hub=None, poll_interval_seconds=0.02)
    polled = asyncio.Event()

    async def tick() -> int:
        polled.set()
        return 0

    monkeypatch.setattr(scheduler, "tick_once", tick)
    scheduler.start()
    try:
        await asyncio.sleep(0)
        assert not polled.is_set()
        await asyncio.wait_for(polled.wait(), timeout=2)
    finally:
        await scheduler.close()


async def test_automation_option_edits_do_not_discard_an_overdue_slot(database: Database) -> None:
    job_id = await create_job(database)
    async with database.sessions.begin() as session:
        row = await session.get(AgentAutomation, job_id)
        assert row is not None and row.next_run_at is not None
        before = as_utc(row.next_run_at)
        row.project_id = "removed-project"
        row.model_id = "retired-model"
    async with database.sessions() as session:
        updated = await AgentOsService(session).update_automation(
            OWNER, job_id, {"name": "Updated task", "project_id": None, "model_id": None},
        )
    assert updated is not None and updated["projectId"] is None and updated["modelId"] is None
    assert as_utc(datetime.fromisoformat(updated["nextRunAt"])) == before


async def test_a_generic_review_can_recall_unpinned_weak_points(database: Database) -> None:
    async with database.sessions.begin() as session:
        session.add_all([
            AgentMemory(
                id=key, account_id=account, owner_key=owner, school_id=OWNER.school_id,
                title="动量守恒", content="不确定系统的边界。", category=category, pinned=False,
            )
            for key, account, owner, category in [
                ("weak-point", OWNER.account_id, OWNER.owner_key, "weak_point"),
                ("ordinary-note", OWNER.account_id, OWNER.owner_key, "note"),
                ("foreign", "other", "school:other", "weak_point"),
            ]
        ])
    async with database.sessions() as session:
        svc = AgentOsService(session)
        assert await svc.recall_relevant_memories(OWNER, "整理近期复习重点") == []
        recalled = await svc.recall_relevant_memories(OWNER, "整理近期复习重点", include_weak_points=True)
        assert [item["id"] for item in recalled] == ["weak-point"]
