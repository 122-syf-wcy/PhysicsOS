from __future__ import annotations

import asyncio
import copy
import hashlib
import importlib.util
import io
import json
from collections.abc import AsyncIterator
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
import pytest_asyncio
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import FastAPI
from sqlalchemy import create_engine, delete, event, func, inspect, select, update
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.conversations.attachments import store_attachment_bytes
from physicsos_api.conversations.problems import ProblemAccessDenied
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Base, Database
from physicsos_api.core.errors import ApiError, register_error_handlers
from physicsos_api.db.models import AgentAttachment, AgentEvent, AgentOutbox, AgentRun, AgentSession
from physicsos_api.db.repository import RunRepository, canonical_digest
from physicsos_api.experiments.models import (
    QuestionCodeArtifact,
    QuestionCodeJob,
    QuestionCodeValidationHistory,
    QuestionCodeWorkGrant,
)
from physicsos_api.generation import question_code, visual_routes
from physicsos_api.generation import visual_jobs as jobs
from physicsos_api.generation.visual_lesson import CHECKS, PROFILE, RENDERER_BUILD, WORKER_BUILD
from physicsos_api.generation.visual_physics_validation import ENGINE_BUILD
from physicsos_api.identity.models import AuthAccountDeletion, AuthSchool, AuthUser
from physicsos_api.schemas import Actor, AgentRequest

pytestmark = pytest.mark.asyncio


def actor(name: str, role: str = "TEACHER", school: str = "school-a") -> Actor:
    return Actor(account_id=name, owner_key=f"{school}:{name}", school_id=school, username=name, role=role)


TEACHER, OTHER, STUDENT, FOREIGN = (
    actor("teacher"),
    actor("colleague"),
    actor("student", "STUDENT"),
    actor("other", school="school-b"),
)


@pytest_asyncio.fixture
async def db(tmp_path: Path, request: pytest.FixtureRequest) -> AsyncIterator[Database]:
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:"
        if getattr(request, "param", None) == "memory"
        else f"sqlite+aiosqlite:///{tmp_path / 'visual.db'}",
        execution_options={"schema_translate_map": {"physicsos_product": None}},
    )

    @event.listens_for(engine.sync_engine, "connect")
    def _check_foreign_keys(connection: Any, _: Any) -> None:
        connection.execute("PRAGMA foreign_keys=ON")

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    database = Database(Settings(), engine=engine)
    async with database.sessions.begin() as s:
        s.add_all([AuthSchool(id="school-a", name="Alpha"), AuthSchool(id="school-b", name="Beta")])
        s.add_all(
            [
                AuthUser(
                    id=a.account_id,
                    owner_key=a.owner_key,
                    school_id=a.school_id,
                    username=a.username,
                    role=a.role,
                    display_name=a.username,
                    password_hash="unused",
                )
                for a in (TEACHER, OTHER, STUDENT, FOREIGN)
            ]
        )
    try:
        yield database
    finally:
        await engine.dispose()


async def parent(
    db: Database, owner: Actor = TEACHER, attachments: tuple[str, ...] = (), *, content: str = "制作物理演示"
) -> tuple[str, str]:
    async with db.sessions() as s:
        sid = await RunRepository(s).create_session(owner)
    async with db.sessions() as s:
        run = await RunRepository(s).enqueue(
            owner,
            AgentRequest(
                session_id=sid,
                request_id="teacher-request",
                content=content,
                attachments=attachments,
                model_id="teacher-model",
            ),
            "physics.tutor.v1",
        )
    return sid, run.run_id


async def attachment(db: Database, root: Path, owner: Actor, id: str, sid: str | None = None) -> None:
    from test_problem_ledger import _pdf

    original = _pdf(["m = 1 kg", "m = 2 kg", "m = 3 kg"])
    stored = store_attachment_bytes(
        root, filename="private-student-document.pdf", data=original, declared_media_type="application/pdf"
    )
    async with db.sessions.begin() as s:
        s.add(
            AgentAttachment(
                id=id,
                owner_key=owner.owner_key,
                school_id=owner.school_id,
                account_id=owner.account_id,
                session_id=sid,
                filename="private-student-document.pdf",
                media_type="application/pdf",
                storage_path=stored.storage_path,
                sha256=stored.sha256,
                byte_size=stored.byte_size,
                extracted_text=stored.extracted_text,
            )
        )


async def submit(
    db: Database, p: tuple[str, str], owner: Actor = TEACHER, **overrides: Any
) -> dict[str, Any]:
    kw = {
        "session_id": p[0],
        "parent_run_id": p[1],
        "brief": "private author instructions",
        "mode": "auto",
        "attachment_ids": [],
        "call_key": "visual-author",
        **overrides,
    }
    return await jobs.submit_visual_job(db, owner, **kw)


async def claimed(db: Database) -> jobs.VisualJobClaim:
    claim = await jobs.claim_visual_job(db, "worker-one", lease_seconds=60)
    assert claim is not None
    return claim


async def expire(db: Database, job_id: str) -> None:
    async with db.sessions.begin() as s:
        await s.execute(
            update(QuestionCodeJob)
            .where(QuestionCodeJob.id == job_id)
            .values(lease_until=datetime.now(UTC) - timedelta(seconds=5))
        )


def scene(title: str) -> dict[str, Any]:
    return {"schemaVersion": 1, "title": title, "mode": "3d", "bodies": [{"id": "ball"}]}


def validated(
    claim: jobs.VisualJobClaim, source: dict[str, Any], step: str = "author"
) -> tuple[dict[str, Any], dict[str, Any]]:
    lesson = {
        "schemaVersion": 1,
        "sceneId": "visual-fixture",
        "revision": claim.lease_epoch,
        "title": source["title"],
        "mode": "3d",
        "steps": [{"title": "释放", "text": "观察运动"}],
        "engine": {"buildId": ENGINE_BUILD, "variants": []},
    }
    report = {
        "passed": True,
        "jobId": claim.job_id,
        "attemptId": f"{claim.job_id}:{claim.lease_epoch}:{step}",
        "leaseEpoch": claim.lease_epoch,
        "sceneRevision": claim.lease_epoch,
        "sceneId": lesson["sceneId"],
        "ownerSha256": hashlib.sha256(claim.actor.owner_key.encode()).hexdigest(),
        "sceneSha256": canonical_digest(source),
        "definitionSha256": canonical_digest(lesson),
        "framesSha256": canonical_digest(lesson["engine"]),
        "rendererBuildId": RENDERER_BUILD,
        "engineBuildId": ENGINE_BUILD,
        "workerBuildId": WORKER_BUILD,
        "validationProfile": PROFILE,
        "evidenceSha256": "c" * 64,
        "checks": [{"name": n, "passed": True, "evidenceSha256": "c" * 64} for n in sorted(CHECKS)],
    }
    return lesson, report


async def candidate(
    db: Database, claim: jobs.VisualJobClaim, source: dict[str, Any], step: str = "author"
) -> None:
    await jobs.transition_visual_job(db, claim, stage="authoring")
    attempt = await jobs.begin_visual_attempt(db, claim, step=step)
    await jobs.finish_visual_attempt(
        db, claim, attempt, checkpoint={"lesson": source, "route": {"channelId": "private-route"}}
    )
    await jobs.transition_visual_job(db, claim, stage="candidate")
    await jobs.transition_visual_job(db, claim, stage="validating")


async def ready(
    db: Database, p: tuple[str, str], **submit_options: Any
) -> tuple[jobs.VisualJobClaim, dict[str, Any]]:
    await submit(db, p, **submit_options)
    claim = await claimed(db)
    source = scene(f"运动观察 {claim.revision}")
    await candidate(db, claim, source)
    lesson, report = validated(claim, source)
    return claim, await jobs.complete_visual_job(db, claim, lesson=lesson, validation=report)


@pytest.mark.parametrize("db", ["file", "memory"], indirect=True)
async def test_submit_is_atomic_idempotent_and_public_projection_matches_durable_event(
    db: Database, tmp_path: Path
) -> None:
    await attachment(db, tmp_path, TEACHER, "att_picture")
    p = await parent(db, attachments=("att_picture",), content="制作第 2 页的物理演示")
    first, retry = await asyncio.gather(
        *[submit(db, p, attachment_ids=["att_picture"], pages=[2]) for _ in range(2)]
    )
    assert first == retry == (await jobs.list_visual_jobs(db, TEACHER, session_id=p[0]))[0]
    assert first["status"] == "queued" and first["eventSeq"] == 2
    with pytest.raises(ApiError, match="不同的输入"):
        await submit(db, p, brief="different")
    async with db.sessions() as s:
        row = await s.get(QuestionCodeJob, first["id"])
        assert (
            row
            and row.parent_run_id == p[1]
            and row.scene_id is row.scene_sha256 is row.scene_revision is None
        )
        assert (await s.get(AgentAttachment, "att_picture")).session_id == p[0]
        log = (await s.scalars(select(AgentEvent).where(AgentEvent.event_type == "visualization.job"))).one()
        assert log.payload == {"job": first} and log.seq == first["eventSeq"] and log.run_id == p[1]
        out = (await s.scalars(select(AgentOutbox).where(AgentOutbox.event_id == log.id))).one()
        assert out.message_type == "agent.event.committed" and out.payload["seq"] == log.seq
        assert all(
            x not in json.dumps(log.payload)
            for x in ("private", "attachment", "picture", "leaseEpoch", "callKey")
        )


async def test_authorization_binds_school_parent_attachment_and_checks_account_liveness(
    db: Database, tmp_path: Path
) -> None:
    allowed = await parent(db)
    other_session = await parent(db)
    await attachment(db, tmp_path, OTHER, "att_foreign")
    for owner, att, attached_sid in [
        (OTHER, "att_other", None),
        (TEACHER, "att_wrong_session", other_session[0]),
    ]:
        await attachment(db, tmp_path, owner, att, attached_sid)
        with pytest.raises(ProblemAccessDenied):
            await parent(db, attachments=(att,))  # Admission already rejects the foreign/non-session file.
        with pytest.raises(ApiError) as exc:
            await submit(db, allowed, attachment_ids=[att])
        assert exc.value.status == 404
    with pytest.raises(ApiError):
        await submit(db, (allowed[0], other_session[1]))
    with pytest.raises(ApiError):
        await submit(db, allowed, attachment_ids=["att_foreign"])
    with pytest.raises(ApiError):
        await submit(db, await parent(db, STUDENT), STUDENT)
    job = await submit(db, allowed)
    for wrong in (OTHER, FOREIGN, TEACHER.model_copy(update={"school_id": "school-b"})):
        with pytest.raises(ApiError):
            await jobs.get_visual_job(db, wrong, job["id"])
        with pytest.raises(ApiError):
            await jobs.cancel_visual_job(db, wrong, job["id"])
    assert await jobs.list_visual_jobs(db, OTHER) == []
    claim = await claimed(db)
    async with db.sessions.begin() as s:
        await s.execute(
            update(AuthUser).where(AuthUser.owner_key == TEACHER.owner_key).values(role="STUDENT")
        )
    assert not await jobs.renew_visual_lease(db, claim)
    with pytest.raises(jobs.VisualLeaseLost):
        await jobs.transition_visual_job(db, claim, stage="authoring")
    async with db.sessions.begin() as s:
        await s.execute(
            update(AuthUser).where(AuthUser.owner_key == TEACHER.owner_key).values(role="TEACHER")
        )
        await s.execute(
            update(AuthSchool).where(AuthSchool.id == TEACHER.school_id).values(status="disabled")
        )
    assert not await jobs.renew_visual_lease(db, claim)
    async with db.sessions.begin() as s:
        await s.execute(update(AuthSchool).where(AuthSchool.id == TEACHER.school_id).values(status="active"))
        s.add(
            AuthAccountDeletion(
                id="request",
                owner_key=TEACHER.owner_key,
                user_id=TEACHER.account_id,
                school_id=TEACHER.school_id,
            )
        )
    with pytest.raises(ApiError):
        await jobs.get_visual_job(db, TEACHER, job["id"])


async def test_cancel_fences_pending_and_never_delivers(db: Database) -> None:
    p = await parent(db)
    job = await submit(db, p)
    claim = await claimed(db)
    await jobs.transition_visual_job(db, claim, stage="authoring")
    paid = await jobs.begin_visual_attempt(db, claim, step="author")
    cancelled = await jobs.cancel_visual_job(db, TEACHER, job["id"])
    assert cancelled["status"] == "cancelled" and cancelled == await jobs.cancel_visual_job(
        db, TEACHER, job["id"]
    )
    assert not await jobs.renew_visual_lease(db, claim)
    with pytest.raises(jobs.VisualLeaseLost):
        await jobs.finish_visual_attempt(db, claim, paid, checkpoint={"question": "旧结果"})
    with pytest.raises(jobs.VisualLeaseLost):
        await jobs.complete_visual_job(db, claim, lesson={}, validation={})
    assert await jobs.claim_visual_job(db, "next") is None and await jobs.claim_visual_delivery(db) is None
    async with db.sessions() as s:
        assert (await s.get(QuestionCodeJob, job["id"])).attempts_json[-1]["status"] == "unknown"
        assert await s.scalar(select(func.count()).select_from(QuestionCodeArtifact)) == 0


async def test_pending_expired_is_unknown_but_completed_checkpoint_survives_reclaim(db: Database) -> None:
    p = await parent(db)
    job = await submit(db, p)
    claim = await claimed(db)
    await jobs.transition_visual_job(db, claim, stage="authoring")
    await jobs.begin_visual_attempt(db, claim, step="author")
    with pytest.raises(ApiError):
        await jobs.begin_visual_attempt(db, claim, step="author")
    await expire(db, job["id"])
    with pytest.raises(jobs.VisualLeaseLost):
        await jobs.finish_visual_attempt(db, claim, 1, outcome="unknown")
    assert await jobs.claim_visual_job(db, "new-process") is None
    failure = await jobs.get_visual_job(db, TEACHER, job["id"])
    assert failure["status"] == "failed" and failure["code"] == "VISUAL_UPSTREAM_UNKNOWN"
    assert await jobs.claim_visual_job(db, "another-process") is None

    job2 = await submit(db, p, call_key="second")
    first = await claimed(db)
    source = scene("惯性观察")
    await candidate(db, first, source)
    await expire(db, job2["id"])
    recovered = await jobs.claim_visual_job(db, "new-process")
    assert (
        recovered
        and recovered.lease_epoch > first.lease_epoch
        and recovered.checkpoints["author"]["lesson"] == source
    )
    with pytest.raises(jobs.VisualLeaseLost):
        await jobs.transition_visual_job(db, first, stage="failed")
    await jobs.transition_visual_job(db, recovered, stage="authoring")
    with pytest.raises(ApiError):
        await jobs.begin_visual_attempt(db, recovered, step="author")
    await jobs.transition_visual_job(db, recovered, stage="validating")
    lesson, report = validated(recovered, source)
    for key, wrong in [
        ("jobId", job["id"]),
        ("definitionSha256", "0" * 64),
        ("leaseEpoch", first.lease_epoch),
        ("rendererBuildId", "wrong"),
        ("checks", []),
    ]:
        with pytest.raises(ApiError):
            await jobs.complete_visual_job(db, recovered, lesson=lesson, validation={**report, key: wrong})
    assert (await jobs.complete_visual_job(db, recovered, lesson=lesson, validation=report))[
        "status"
    ] == "ready"


async def test_free_supplement_new_round_excludes_private_author_details(
    db: Database, tmp_path: Path
) -> None:
    p = await parent(db)
    await attachment(db, tmp_path, TEACHER, "att_replacement")
    await attachment(db, tmp_path, OTHER, "att_foreign")
    job = await submit(db, p)
    first = await claimed(db)
    await jobs.transition_visual_job(db, first, stage="authoring")
    a = await jobs.begin_visual_attempt(db, first, step="author")
    await jobs.finish_visual_attempt(db, first, a, checkpoint={"question": "private data:base64,abcd"})
    question = await jobs.transition_visual_job(db, first, stage="needs_input", message="data:base64,secret")
    assert question["status"] == "needs_input" and "secret" not in json.dumps(question)
    assert await jobs.claim_visual_job(db, "idle") is None
    with pytest.raises(ApiError):
        await jobs.supplement_visual_job(
            db, TEACHER, job["id"], text="第 3 页", attachment_ids=["att_foreign"]
        )
    with pytest.raises(
        ApiError
    ):  # An uploaded problem needs ledger admission, even if owned by this teacher.
        await jobs.supplement_visual_job(
            db, TEACHER, job["id"], text="第 2–3 页", attachment_ids=["att_replacement"]
        )
    queued = await jobs.supplement_visual_job(db, TEACHER, job["id"], text="演示一辆小车的匀速运动")
    new = await claimed(db)
    assert queued["id"] == job["id"] and new.pages is None and new.attachment_ids == []
    assert "演示一辆小车" in new.brief and new.checkpoints == {}
    assert not await jobs.renew_visual_lease(db, first)


async def test_artifact_is_immutable_and_grants_are_exact_expiring_revocable_read_only(db: Database) -> None:
    p = await parent(db)
    first, result = await ready(db, p)
    vid = result["versionId"]
    old = await jobs.get_visual_work(db, TEACHER, vid)
    assert old["canShare"] and all(
        x not in json.dumps(old) for x in ("private", "attachment", "route", "files", "checks")
    )
    for who in (STUDENT, OTHER, FOREIGN):
        with pytest.raises(ApiError):
            await jobs.get_visual_work(db, who, vid)
    expires = datetime.now(UTC) + timedelta(hours=1)
    with pytest.raises(ApiError):
        await jobs.grant_visual_work(db, TEACHER, vid, account_id=FOREIGN.account_id, expires_at=expires)
    g = await jobs.grant_visual_work(db, TEACHER, vid, account_id=STUDENT.account_id, expires_at=expires)
    assert (await jobs.get_visual_work(db, STUDENT, vid))["canShare"] is False
    with pytest.raises(ApiError):
        await jobs.get_visual_job(db, STUDENT, result["id"])
    with pytest.raises(ApiError):
        await jobs.list_visual_grants(db, STUDENT, vid)
    with pytest.raises(ApiError):
        await jobs.grant_visual_work(db, STUDENT, vid, account_id=OTHER.account_id, expires_at=expires)
    with pytest.raises(ApiError):
        await submit(db, await parent(db, OTHER), OTHER, base_version_id=vid)
    second, next_ver = await ready(db, p, call_key="revise", base_version_id=vid)
    assert second.base_lesson == scene("运动观察 1") and "engine" not in second.base_lesson
    assert next_ver["revision"] == 2 and next_ver["versionId"] != vid
    assert await jobs.get_visual_work(db, TEACHER, vid) == old
    with pytest.raises(ApiError):
        await jobs.get_visual_work(db, STUDENT, next_ver["versionId"])
    await jobs.revoke_visual_grant(db, TEACHER, vid, g["id"])
    assert (await jobs.list_visual_grants(db, TEACHER, vid))[0]["revokedAt"]
    with pytest.raises(ApiError):
        await jobs.get_visual_work(db, STUDENT, vid)
    g2 = await jobs.grant_visual_work(db, TEACHER, vid, account_id=STUDENT.account_id, expires_at=expires)
    async with db.sessions.begin() as s:
        await s.execute(
            update(QuestionCodeWorkGrant)
            .where(QuestionCodeWorkGrant.id == g2["id"])
            .values(expires_at=datetime.now(UTC) - timedelta(seconds=3))
        )
    with pytest.raises(ApiError):
        await jobs.get_visual_work(db, STUDENT, vid)
    async with db.sessions.begin() as s:
        await s.execute(delete(AuthUser).where(AuthUser.owner_key == TEACHER.owner_key))
        assert await s.get(QuestionCodeJob, first.job_id) is None
        assert (
            await s.get(QuestionCodeArtifact, vid) is None
            and await s.get(QuestionCodeWorkGrant, g2["id"]) is None
        )


async def test_terminal_replay_and_concurrent_delivery_never_duplicate_or_displace_chat(db: Database) -> None:
    p = await parent(db)
    claim, result = await ready(db, p)
    lesson, report = validated(claim, scene("运动观察 1"))
    assert result == await jobs.complete_visual_job(
        db, claim, lesson=copy.deepcopy(lesson), validation=report
    )
    with pytest.raises(ApiError):
        await jobs.complete_visual_job(db, claim, lesson={**lesson, "title": "changed"}, validation=report)
    with pytest.raises(jobs.VisualLeaseLost):
        await jobs.complete_visual_job(
            db, replace(claim, worker_id="wrong"), lesson=lesson, validation=report
        )
    assert await jobs.claim_visual_delivery(db) is None  # parent still queued
    async with db.sessions.begin() as s:
        await s.execute(update(AgentRun).where(AgentRun.id == p[1]).values(status="completed"))
        await s.execute(update(AgentSession).where(AgentSession.id == p[0]).values(active_run_id=p[1]))
    assert await jobs.claim_visual_delivery(db) is None
    async with db.sessions.begin() as s:
        await s.execute(update(AgentSession).where(AgentSession.id == p[0]).values(active_run_id=None))
    claimed_runs = await asyncio.gather(
        jobs.claim_visual_delivery(db), jobs.claim_visual_delivery(db, job_id=claim.job_id)
    )
    assert len([rid for rid in claimed_runs if rid]) == 1
    assert await jobs.claim_visual_delivery(db) is None
    async with db.sessions() as s:
        present = (
            await s.scalars(select(AgentRun).where(AgentRun.graph_name == "visualization.present"))
        ).one()
        assert (
            present.state_json["jobId"] == result["id"]
            and present.state_json["versionId"] == result["versionId"]
        )
        assert (
            present.state_json["model_id"] == "teacher-model"
            and (await s.get(AgentSession, p[0])).active_run_id is None
        )
        assert (
            await s.scalar(
                select(func.count()).select_from(AgentEvent).where(AgentEvent.run_id == present.id)
            )
            == 0
        )
        assert await s.scalar(select(func.count()).select_from(QuestionCodeValidationHistory)) == 1
        events = list(await s.scalars(select(AgentEvent).order_by(AgentEvent.seq)))
        assert [e.seq for e in events] == list(range(1, len(events) + 1))
        assert [e for e in events if e.event_type == "user.message"] == events[:1]
        assert sum(e.payload.get("job", {}).get("status") == "ready" for e in events) == 1
        out = (await s.scalars(select(AgentOutbox).where(AgentOutbox.run_id == present.id))).one()
        assert out.message_type == "agent.run.accepted"


async def test_rewind_blocks_busy_visuals_and_never_delivers_a_retired_ready_job(
    db: Database, tmp_path: Path
) -> None:
    from test_problem_ledger import Ledger

    p = await parent(db)
    ledger = Ledger(db, TEACHER, p[0], tmp_path)
    _, retained = await ready(db, p, call_key="retained")
    late = await submit(db, p, call_key="late")
    await ledger.commit(await ledger.claim(p[1]), {"content": "保留此处"})

    async def assert_busy(event_type: str) -> None:
        with pytest.raises(ApiError) as busy:
            await ledger.rewind(p[1], event_type)
        assert busy.value.code == "SESSION_BUSY"

    assert late["status"] == "queued"
    await assert_busy("user.message")
    author = await claimed(db)
    assert author.job_id == late["id"]
    await assert_busy("assistant.message")
    source = scene("稍后发布的作品")
    await candidate(db, author, source)
    lesson, report = validated(author, source)
    late = await jobs.complete_visual_job(db, author, lesson=lesson, validation=report)
    version = late["versionId"]
    expiry = datetime.now(UTC) + timedelta(hours=1)
    await jobs.grant_visual_work(db, TEACHER, version, account_id=STUDENT.account_id, expires_at=expiry)

    await ledger.rewind(p[1], "assistant.message")
    assert await jobs.list_visual_jobs(db, TEACHER, session_id=p[0]) == [retained]
    async with db.sessions() as s:
        assert await jobs.visual_job_on_timeline(s, TEACHER, p[0], retained["id"])
        assert not await jobs.visual_job_on_timeline(s, TEACHER, p[0], late["id"])
    with pytest.raises(ApiError) as hidden:
        await jobs.get_visual_job(db, TEACHER, late["id"], session_id=p[0])
    assert hidden.value.status == 404
    assert await jobs.claim_visual_delivery(db, job_id=late["id"]) is None
    with pytest.raises(ApiError) as base:
        await submit(db, p, call_key="reuse", base_version_id=version)
    assert base.value.status == 404
    assert not (await jobs.get_visual_work(db, TEACHER, version))["canShare"]
    assert (await jobs.get_visual_work(db, STUDENT, version))["lesson"] == lesson
    with pytest.raises(ApiError):
        await jobs.grant_visual_work(db, TEACHER, version, account_id=OTHER.account_id, expires_at=expiry)

    present = await jobs.claim_visual_delivery(db, job_id=retained["id"])
    assert present == "vpresent_" + retained["id"]
    claim = await ledger.claim(present)
    assert claim.state["timeline_revision"] == 1
    await ledger.commit(claim, {"content": "保留的作品已完成"})
    async with db.sessions() as s:
        assert (await s.get(QuestionCodeJob, late["id"])).status == "ready"
        assert await s.get(QuestionCodeArtifact, version) is not None


async def test_routes_reject_identity_injection_and_legacy_write_around(db: Database) -> None:
    app = FastAPI()
    app.state.database = db
    app.include_router(visual_routes.router)
    app.include_router(question_code.router)
    register_error_handlers(app)

    class Identity:
        async def resolve(self, request: Any) -> Actor:
            return TEACHER

    app.state.auth_provider = Identity()
    p = await parent(db)
    prefix = "/physicsos/v1/visualizations"
    payload = {"sessionId": p[0], "parentRunId": p[1], "callKey": "visual", "brief": "制作演示"}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="https://app.test",
        headers={"origin": "https://app.test", "cookie": "physicsos_session=test"},
    ) as client:
        assert (
            await client.post(f"{prefix}/jobs", json={**payload, "ownerKey": "attacker"})
        ).status_code == 422
        assert (
            await client.post(f"{prefix}/jobs", json=payload, headers={"origin": "https://elsewhere.test"})
        ).status_code == 403
        response = await client.post(f"{prefix}/jobs", json=payload)
        assert response.status_code == 200 and response.headers["cache-control"] == "private, no-store"
        job = response.json()["job"]
        jid = job["id"]
        assert (await client.get(f"{prefix}/jobs/{jid}")).json() == {"job": job}
        for method, path in [("GET", ""), ("GET", "/candidate"), ("POST", "/validate")]:
            assert (
                await client.request(method, f"/physicsos/question-code/jobs/{jid}{path}", json={})
            ).status_code == 404
        assert (await client.post(f"{prefix}/jobs/{jid}/supplement", json={"text": "new"})).status_code == 409
        assert (await client.post(f"{prefix}/jobs/{jid}/cancel")).json()["job"]["status"] == "cancelled"
        _, published = await ready(db, p, call_key="second")
        vid = published["versionId"]
        endpoint = f"{prefix}/works/{vid}"
        assert (await client.get(endpoint)).json()["work"]["canShare"]
        expiry = (datetime.now(UTC) + timedelta(days=1)).isoformat()
        grant = await client.post(
            f"{endpoint}/grants", json={"accountId": STUDENT.account_id, "expiresAt": expiry}
        )
        assert grant.status_code == 200 and (await client.get(f"{endpoint}/grants")).json()["grants"] == [
            grant.json()["grant"]
        ]
        revoked = await client.delete(f"{endpoint}/grants/{grant.json()['grant']['id']}")
        assert revoked.status_code == 204 and not revoked.content
        for path in ("source", "preview"):
            assert (await client.get(f"/physicsos/question-code/artifacts/{vid}/{path}")).status_code == 404


async def test_quota_serialized_across_sessions_without_charging_replays(
    db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PHYSICSOS_VISUAL_MAX_ACTIVE", "1")
    monkeypatch.setenv("PHYSICSOS_VISUAL_MAX_DAILY", "1")
    left, right = await parent(db), await parent(db)
    attempts = await asyncio.gather(submit(db, left), submit(db, right), return_exceptions=True)
    success = next(x for x in attempts if isinstance(x, dict))
    error = next(x for x in attempts if isinstance(x, ApiError))
    assert error.code == "VISUAL_ACTIVE_LIMIT"
    p = left if success["sessionId"] == left[0] else right
    assert (await submit(db, p)) == success
    await jobs.cancel_visual_job(db, TEACHER, success["id"])
    with pytest.raises(ApiError) as caught:
        await submit(db, p, call_key="another")
    assert caught.value.code == "VISUAL_DAILY_LIMIT"


async def test_material_rejection_and_repair_record_only_safe_durable_outcomes(db: Database) -> None:
    p = await parent(db)
    await submit(db, p)
    claim = await claimed(db)
    await jobs.transition_visual_job(db, claim, stage="authoring")
    a = await jobs.begin_visual_attempt(db, claim, step="author")
    await jobs.finish_visual_attempt(db, claim, a, outcome="rejected", code="VISUAL_INPUT_FORMAT")
    job = await jobs.get_visual_job(db, TEACHER, claim.job_id)
    assert job["code"] == "VISUAL_MATERIAL_REQUIRED" and job["status"] == "needs_input"
    await jobs.supplement_visual_job(db, TEACHER, claim.job_id, text="无附件，请按自由落体处理")
    resumed = await claimed(db)
    source = scene("修订后的场景")
    await candidate(db, resumed, scene("第一候选"))
    await candidate(db, resumed, source, step="repair")
    lesson, report = validated(resumed, source, step="repair")
    await jobs.complete_visual_job(db, resumed, lesson=lesson, validation=report)
    async with db.sessions() as s:
        records = list(await s.scalars(select(QuestionCodeValidationHistory)))
        assert sorted(r.validation_json["passed"] for r in records) == [False, True]


async def test_0010_preserves_legacy_jobs_and_refuses_lossy_downgrade() -> None:
    path = Path(__file__).parents[1] / "migrations/versions/0010_visual_jobs.py"
    spec = importlib.util.spec_from_file_location("migration0010", path)
    assert spec and spec.loader
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    assert migration.down_revision == "0009_model_pool_context_windows"

    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        conn.exec_driver_sql("PRAGMA foreign_keys=ON")
        conn.exec_driver_sql("CREATE TABLE agent_runs (id VARCHAR(200) PRIMARY KEY)")
        conn.exec_driver_sql(
            "CREATE TABLE auth_users (id VARCHAR(128) UNIQUE, owner_key VARCHAR(300) PRIMARY KEY)"
        )
        conn.exec_driver_sql(
            "CREATE TABLE question_code_artifacts (id VARCHAR(64) PRIMARY KEY, "
            "child_session_id VARCHAR(200) NOT NULL)"
        )
        conn.exec_driver_sql("INSERT INTO question_code_artifacts VALUES ('legacy-artifact', 'legacy-child')")
        conn.exec_driver_sql(
            "CREATE TABLE question_code_jobs (id VARCHAR(200) PRIMARY KEY, scene_id VARCHAR(200) NOT NULL,"
            "scene_revision INTEGER NOT NULL, scene_sha256 VARCHAR(64) NOT NULL, status VARCHAR(32),"
            "created_at DATETIME)"
        )
        conn.exec_driver_sql(
            "INSERT INTO question_code_jobs VALUES ('old','scene',1,'old-sha','ready',CURRENT_TIMESTAMP)"
        )
        conn.exec_driver_sql("INSERT INTO agent_runs VALUES ('owner-run')")
        with Operations.context(MigrationContext.configure(conn)):
            migration.upgrade()
            cols = {c["name"]: c["nullable"] for c in inspect(conn).get_columns("question_code_jobs")}
            assert cols["scene_id"] and cols["scene_revision"] and cols["scene_sha256"]
            assert {c["name"]: c["nullable"] for c in inspect(conn).get_columns("question_code_artifacts")}[
                "child_session_id"
            ]
            conn.exec_driver_sql(
                "INSERT INTO question_code_jobs (id,parent_run_id,call_key) VALUES ('new','owner-run','call')"
            )
            with pytest.raises(RuntimeError, match="Archive delegated visual jobs"):
                migration.downgrade()
            conn.exec_driver_sql("DELETE FROM question_code_jobs WHERE id='new'")
            migration.downgrade()
            assert (
                conn.exec_driver_sql("SELECT scene_id FROM question_code_jobs WHERE id='old'").scalar_one()
                == "scene"
            )
            assert "question_code_work_grants" not in inspect(conn).get_table_names()
            assert (
                conn.exec_driver_sql("SELECT child_session_id FROM question_code_artifacts").scalar_one()
                == "legacy-child"
            )
    engine.dispose()
    # Offline compile of the production dialect, no remote database or credentials.
    sql = io.StringIO()
    ctx = MigrationContext.configure(dialect_name="postgresql", opts={"as_sql": True, "output_buffer": sql})
    with Operations.context(ctx):
        migration.upgrade()
    assert "physicsos_product.question_code_jobs" in sql.getvalue()
