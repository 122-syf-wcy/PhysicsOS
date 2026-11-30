"""Durable delegated authoring on the existing question-code ledger."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager, nullcontext
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4
from weakref import WeakKeyDictionary

from sqlalchemy import Interval, Select, and_, exists, func, literal, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased, load_only
from sqlalchemy.pool import StaticPool

from physicsos_api.conversations import problems
from physicsos_api.conversations.pubsub import AGENT_RUNS_CHANNEL, SESSION_EVENTS_CHANNEL, emit_pg_notify
from physicsos_api.conversations.timeline import published_run, visible_event
from physicsos_api.core.db import Database
from physicsos_api.core.errors import ApiError
from physicsos_api.db.models import AgentAttachment, AgentEvent, AgentOutbox, AgentRun, AgentSession
from physicsos_api.db.repository import canonical_digest
from physicsos_api.experiments.models import (
    QuestionCodeArtifact as Artifact,
)
from physicsos_api.experiments.models import (
    QuestionCodeJob as Job,
)
from physicsos_api.experiments.models import (
    QuestionCodeValidationHistory as ValidationHistory,
)
from physicsos_api.experiments.models import (
    QuestionCodeWorkGrant as Grant,
)
from physicsos_api.identity.models import AuthAccountDeletion, AuthSchool, AuthUser
from physicsos_api.schemas import Actor
from physicsos_api.teaching.common import as_utc, iso_utc

from . import visual_code
from .visual_contract_validation import canonical
from .visual_inputs import MAX_ATTACHMENTS, MAX_FRAMES, MAX_PDF_PAGES, SelectedSource, VisualInputError
from .visual_lesson import CHECKS, PROFILE, RENDERER_BUILD, WORKER_BUILD
from .visual_physics_validation import ENGINE_BUILD

_AUTHORS = ("TEACHER", "SCHOOL_ADMIN", "SUPER_ADMIN")
_ID = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.:-]{0,199}\Z")
_SHA = re.compile(r"[0-9a-f]{64}\Z")
_MODES = {"auto", "3d", "animation", "experiment"}
_STAGES = ("reading", "designing", "authoring", "candidate", "building", "validating")
_TERMINAL = {"ready", "cancelled", "failed"}
_MESSAGES = {
    "queued": "已加入生成队列。",
    "reading": "正在阅读题目和材料。",
    "designing": "正在设计演示步骤。",
    "authoring": "正在制作演示。",
    "candidate": "已生成候选演示。",
    "building": "正在隔离编译 Three.js 作品。",
    "validating": "正在验证演示。",
    "needs_input": "请补充题目中缺少的物理条件。",
    "cancelled": "已取消生成。",
    "failed": "本次生成未能完成。",
    "ready": "演示已就绪。",
}
_UNKNOWN = "上游请求结果未确认，已停止生成以避免重复调用。"
_TITLES = {"auto": "物理演示", "3d": "三维物理演示", "animation": "物理动画", "experiment": "物理实验"}
_PRIVATE_POLICY = "private-lesson-v1"
_PRESENT = "visualization.present"
_MEMORY_CONNECTIONS: WeakKeyDictionary[StaticPool, asyncio.Lock] = WeakKeyDictionary()
_WORK_FIELDS = {
    "schemaVersion",
    "sceneId",
    "revision",
    "title",
    "mode",
    "durationSeconds",
    "steps",
    "parameters",
    "objects",
    "frameBindings",
    "units",
    "engine",
}
_MATERIAL = {"VISUAL_INPUT_LIMIT", "VISUAL_INPUT_FORMAT", "VISUAL_INPUT_PAGES", "VISUAL_CONTEXT_BUDGET"}
_REASONS = {
    "VISUAL_PROBLEM_NEEDS_INPUT": "请先在原题中确认转写、选页和物理条件，再按新版本生成演示。",
    "VISUAL_PROBLEM_CHANGED": "原题或所选版本已变更，请按当前题面重新生成。",
    "VISUAL_PROBLEM_MISMATCH": "候选演示的默认条件与原题不符，未发布。",
    "VISUAL_PROBLEM_UNSUPPORTED": "当前物理模型不能按原题条件核验，未发布。",
    "VISUAL_MATERIAL_REQUIRED": "请换用清晰的静态图片或 PDF，或指定需要的页码（如第 2–3 页）。",
    "VISUAL_UPSTREAM_UNKNOWN": _UNKNOWN,
    "VISUAL_AUTHOR_UNAVAILABLE": "制作服务暂不可用，本次未交付演示。",
    "VISUAL_VALIDATOR_UNAVAILABLE": "验收服务暂不可用，本次未发布作品。",
    "VISUAL_PHYSICS_REJECTED": "当前物理条件未能通过验证，本次未发布作品。",
    "VISUAL_SOURCE_UNAVAILABLE": "原始材料不再可用。",
    "VISUAL_CODE_DISABLED": "Three.js 作品服务暂不可用。",
    "VISUAL_CODE_SOURCE_INVALID": "源码不符合工作区格式，本次未发布。",
    "VISUAL_CODE_BUILD_UNAVAILABLE": "编译暂不可用，可以从已有源码继续。",
    "VISUAL_CODE_VALIDATION_UNAVAILABLE": "画面验证暂不可用，可以从已有源码继续。",
    "VISUAL_CODE_BUILD_REJECTED": "Three.js 源码未通过编译，本次未发布。",
    "VISUAL_CODE_VALIDATION_REJECTED": "Three.js 画面未通过验证，本次未发布。",
    "VISUAL_CODE_FRAME_PLAN_UNSUPPORTED": "当前场景无法建立可信的同步对照，本次未发布。",
    "VISUAL_GENERATION_FAILED": _MESSAGES["failed"],
}
_RESUMABLE_CODE = {"VISUAL_CODE_DISABLED", "VISUAL_CODE_BUILD_UNAVAILABLE", "VISUAL_CODE_VALIDATION_UNAVAILABLE", "VISUAL_VALIDATOR_UNAVAILABLE"}
_SCENE_STEPS = {"author", "repair"}
_CODE_STEPS = {"code-author", "code-repair"}


def _reason(code: str | None) -> str:
    if code in _REASONS:
        return str(code)
    if code in _MATERIAL:
        return "VISUAL_MATERIAL_REQUIRED"
    if code in {"VISUAL_INPUT_UNAVAILABLE", "VISUAL_ATTACHMENT_NOT_FOUND", "VISUAL_OWNER_CHANGED"}:
        return "VISUAL_SOURCE_UNAVAILABLE"
    if code in {"VISUAL_PHYSICS_UNAVAILABLE", "VISUAL_RENDERER_UNAVAILABLE"}:
        return "VISUAL_VALIDATOR_UNAVAILABLE"
    if code in {
        "VISUAL_UNSUPPORTED_PHYSICS",
        "VISUAL_UNIT_MISMATCH",
        "VISUAL_NUMERIC_RANGE",
        "VISUAL_WIRE_LIMIT",
        "VISUAL_MODE_MISMATCH",
        "VISUAL_PHYSICS_VERIFICATION_FAILED",
        "VISUAL_BROWSER_REJECTED",
        "VISUAL_INVALID_RECEIPT",
        "VISUAL_PAINT_UNRESOLVED",
        "VISUAL_VALIDATION_MISMATCH",
    }:
        return "VISUAL_PHYSICS_REJECTED"
    if code in {
        "VISUAL_ROUTE_UNAVAILABLE",
        "VISUAL_KEY_UNAVAILABLE",
        "VISUAL_BUDGET_EXHAUSTED",
        "VISUAL_CONNECT_FAILED",
        "VISUAL_UPSTREAM_ERROR",
        "VISUAL_RATE_LIMITED",
        "VISUAL_KEY_REJECTED",
        "VISUAL_ROUTE_INVALID",
        "VISUAL_ROUTE_CHANGED",
        "VISUAL_KEY_BINDING_INVALID",
        "VISUAL_SEAL_UNAVAILABLE",
    }:
        return "VISUAL_AUTHOR_UNAVAILABLE"
    return "VISUAL_GENERATION_FAILED"


class VisualLeaseLost(ApiError):
    def __init__(self) -> None:
        super().__init__("VISUAL_LEASE_LOST", 409, "生成任务的租约已失效。")


@dataclass(frozen=True, slots=True)
class VisualJobClaim:
    job_id: str
    worker_id: str
    lease_epoch: int
    actor: Actor
    session_id: str
    parent_run_id: str
    brief: str
    mode: str
    attachment_ids: list[str]
    pages: list[int] | None
    base_version_id: str | None
    base_lesson: dict[str, Any] | None
    checkpoints: dict[str, dict[str, Any]]
    revision: int
    problem_binding: dict[str, Any] | None = None
    renderer: str = "lesson"
    base_files: dict[str, str] | None = None
    built_code: dict[str, Any] | None = None


def _bad() -> ApiError:
    return ApiError("VISUAL_INPUT_INVALID", 422, "可视化请求的参数无效。")


def _missing() -> ApiError:
    return ApiError("VISUAL_NOT_FOUND", 404, "未找到该资源。")


def _conflict() -> ApiError:
    return ApiError("VISUAL_CONFLICT", 409, "请求与任务的当前状态不匹配。")


def _parent_lease_lost() -> ApiError:
    return ApiError("VISUAL_PARENT_LEASE_LOST", 409, "当前对话运行的租约已失效。")


def _source_unavailable() -> ApiError:
    return ApiError("VISUAL_SOURCE_UNAVAILABLE", 404, _REASONS["VISUAL_SOURCE_UNAVAILABLE"])


def _changed() -> ApiError:
    return ApiError("VISUAL_PROBLEM_CHANGED", 409, _REASONS["VISUAL_PROBLEM_CHANGED"])


def _needs_problem() -> ApiError:
    return ApiError("VISUAL_PROBLEM_NEEDS_INPUT", 409, _REASONS["VISUAL_PROBLEM_NEEDS_INPUT"])


def _problem_ref(data: dict[str, Any]) -> dict[str, Any]:
    return {k: data[k] for k in ("problemId", "revision", "digest")}


def _pin(context: dict[str, Any] | None) -> dict[str, Any] | None:
    if context is None:
        return None
    facts = context["factBundle"]
    payload = {k: facts[k] for k in ("schemaVersion", "sourceDigest", "facts", "targets")}
    if facts["status"] == "locked":
        if facts["pending"] or not facts["facts"] or canonical_digest(payload) != facts["factLock"]:
            raise _source_unavailable()
    elif facts["status"] != "pending" or facts["factLock"] is not None:
        raise _source_unavailable()
    try:
        sources = [SelectedSource.from_ref(r).ref() for r in context["sourceRefs"]]
    except VisualInputError as exc:
        raise _source_unavailable() from exc
    return {
        **_problem_ref(context),
        "schemaVersion": facts["schemaVersion"],
        "factLock": facts["factLock"],
        "sourceRefs": sources,
    }


def _pages_for(pin: dict[str, Any]) -> list[int] | None:
    pdfs = [r["pages"] for r in pin["sourceRefs"] if r["mediaType"] == "application/pdf"]
    return pdfs[0] if len(pdfs) == 1 else None  # Multiple PDFs always use the per-source selection.


def _public_facts(context: dict[str, Any], field: str) -> list[dict[str, Any]]:
    return [
        {k: row[k] for k in ("kind", "key", "value", "unit")}
        for row in context["factBundle"][field]
        if row["status"] == "confirmed"
    ]


def read_only_problem(context: dict[str, Any]) -> dict[str, Any]:
    if context["factBundle"]["status"] != "locked":
        raise _needs_problem()
    return {
        **_problem_ref(context),
        "factLock": context["factBundle"]["factLock"],
        "facts": _public_facts(context, "facts"),
        "targets": _public_facts(context, "targets"),
    }


async def _run_context(
    db: AsyncSession,
    actor: Actor,
    sid: str,
    rid: str,
    *,
    job: Job | None = None,
    allow_retired_origin: bool = False,
) -> dict[str, Any] | None:
    # Revision writers take this same session lock; keep it until the side-effect/outbox commits.
    try:
        sess = await problems.lock_problem_session(db, actor, sid)
        if sess is None or sess.is_legacy_archive:
            raise _source_unavailable()
        if sess.timeline_revision and not allow_retired_origin:
            if job is None:
                retained = await db.scalar(
                    select(AgentRun.id).where(
                        AgentRun.id == rid, AgentRun.session_id == sid, _retained_parent()
                    )
                )
            else:
                retained = await _job_is_retained(db, job.id)
            if not retained:
                raise _missing()
        bound = await problems.authorized_run_problem(
            db, actor, sid, rid, lock=True, allow_retired_origin=allow_retired_origin
        )
        return await problems.bound_problem_context(db, bound) if bound else None
    except problems.ProblemError as exc:
        raise _source_unavailable() from exc


def _check_pin(
    pin: dict[str, Any] | None,
    context: dict[str, Any] | None,
    *,
    historical: bool = False,
    pending: bool = False,
) -> None:
    if _pin(context) != pin:
        raise _source_unavailable()  # A missing binding never turns an old problem into a free experiment.
    if context is not None:
        if not historical and context["stale"]:
            raise _changed()
        if not pending and context["factBundle"]["status"] != "locked":
            raise _needs_problem()


async def _job_context(
    db: AsyncSession,
    actor: Actor,
    job: Job,
    *,
    historical: bool = False,
    pending: bool = False,
    allow_retired_origin: bool = False,
) -> dict[str, Any] | None:
    if not job.parent_run_id:
        raise _source_unavailable()
    spec = job.declarative_spec_json or {}
    context = await _run_context(
        db, actor, job.owner_session_id, job.parent_run_id, job=job, allow_retired_origin=allow_retired_origin
    )
    pin = spec.get("problemBinding")
    _check_pin(pin, context, historical=historical, pending=pending)
    if pin is not None and (
        spec.get("attachmentIds") != [r["attachmentId"] for r in pin["sourceRefs"]]
        or spec.get("pages") != _pages_for(pin)
    ):
        raise _source_unavailable()
    return context


@asynccontextmanager
async def _transaction(database: Database, *, write: bool = True) -> AsyncIterator[AsyncSession]:
    async with database.sessions() as db:
        engine = db.get_bind().engine
        sqlite = engine.dialect.name == "sqlite"
        # A memory SQLite pool is a single connection, even across concurrent AsyncSessions.
        gate = (
            _MEMORY_CONNECTIONS.setdefault(engine.pool, asyncio.Lock())
            if sqlite and isinstance(engine.pool, StaticPool)
            else nullcontext()
        )
        async with gate, db.begin():
            if write and sqlite:  # SQLite ignores FOR UPDATE: reserve before reading.
                await db.execute(text("BEGIN IMMEDIATE"))
            yield db


def _clock(db: AsyncSession) -> Any:
    return func.datetime("now") if db.get_bind().dialect.name == "sqlite" else func.clock_timestamp()


def _deadline(db: AsyncSession, seconds: int) -> Any:
    if type(seconds) is not int or not 1 <= seconds <= 600:
        raise ValueError("lease_seconds must be between 1 and 600")
    if db.get_bind().dialect.name == "sqlite":
        return func.datetime("now", f"+{seconds} seconds")
    return _clock(db) + literal(timedelta(seconds=seconds), type_=Interval())


def _principal(account: Any, owner: Any, school: Any, *, author: bool = True) -> Any:
    stmt = (
        select(AuthUser)
        .options(
            load_only(AuthUser.id, AuthUser.owner_key, AuthUser.school_id, AuthUser.username, AuthUser.role)
        )
        .join(AuthSchool, AuthSchool.id == AuthUser.school_id)
        .where(
            AuthUser.id == account,
            AuthUser.owner_key == owner,
            AuthUser.school_id == school,
            AuthUser.status == "active",
            AuthSchool.status == "active",
            ~exists().where(AuthAccountDeletion.owner_key == AuthUser.owner_key),
        )
    )
    return stmt.where(AuthUser.role.in_(_AUTHORS)) if author else stmt


async def _authorized(db: AsyncSession, actor: Actor, *, author: bool = True, lock: bool = False) -> None:
    stmt = _principal(actor.account_id, actor.owner_key, actor.school_id, author=author)
    row = await db.scalar(stmt.with_for_update(of=AuthUser) if lock else stmt)
    if row is None or row.role != actor.role:
        raise ApiError("VISUAL_FORBIDDEN", 403, "当前账号无权操作此资源。")


def _owner(actor: Actor) -> tuple[Any, ...]:
    return (
        Job.account_id == actor.account_id,
        Job.owner_key == actor.owner_key,
        Job.school_id == actor.school_id,
        Job.parent_run_id.is_not(None),
    )


def _live_session() -> Any:
    return exists().where(
        AgentSession.id == Job.owner_session_id,
        AgentSession.account_id == Job.account_id,
        AgentSession.owner_key == Job.owner_key,
        AgentSession.school_id == Job.school_id,
        AgentSession.status == "active",
        AgentSession.archived.is_(False),
        AgentSession.is_legacy_archive.is_(False),
    )


def _retained_parent() -> Any:
    prompt = aliased(AgentEvent)
    accepted = (
        select(1)
        .where(
            prompt.run_id == AgentRun.id,
            prompt.session_id == AgentRun.session_id,
            prompt.account_id == AgentRun.account_id,
            prompt.event_type == "user.message",
            visible_event(prompt),
        )
        .correlate_except(prompt)
        .exists()
    )
    # A pending parent can submit on its accepted prompt. A finished reply must also survive the rewind.
    return and_(accepted, or_(AgentRun.status != "completed", published_run()))


def _retained_job_event() -> Any:
    event = aliased(AgentEvent)
    return (
        select(1)
        .where(
            event.session_id == Job.owner_session_id,
            event.account_id == Job.account_id,
            event.run_id == Job.parent_run_id,
            event.seq == Job.event_seq,
            event.event_type == "visualization.job",
            visible_event(event),
        )
        .correlate(Job)
        .exists()
    )


def _job_on_timeline() -> Any:
    return (
        select(1)
        .select_from(AgentSession)
        .join(AgentRun, AgentRun.session_id == AgentSession.id)
        .where(
            AgentSession.id == Job.owner_session_id,
            AgentRun.id == Job.parent_run_id,
            or_(AgentSession.timeline_revision == 0, and_(_retained_parent(), _retained_job_event())),
        )
        .correlate_except(AgentSession, AgentRun)
        .exists()
    )


async def _job_is_retained(db: AsyncSession, job_id: str, *criteria: Any) -> bool:
    return await db.scalar(
        select(Job.id).where(Job.id == job_id, _job_on_timeline(), *criteria)
    ) is not None


async def visual_job_on_timeline(db: AsyncSession, actor: Actor, session_id: str, job_id: str) -> bool:
    """Authorize the timeline projection of an old progress event, not access to its work."""
    return await _job_is_retained(db, job_id, Job.owner_session_id == session_id, *_owner(actor))


async def session_has_pending_work(db: AsyncSession, session_id: str) -> bool:
    """Called under the session lock. Do not lock job rows: workers lock job before session."""
    return bool(
        await db.scalar(
            select(
                exists().where(
                    Job.owner_session_id == session_id,
                    Job.parent_run_id.is_not(None),
                    Job.status.not_in(_TERMINAL),
                )
            )
        )
    )


def _view(job: Job, *, superseded: bool = False) -> dict[str, Any]:
    spec = job.declarative_spec_json or {}
    stage = spec.get("stage", "reading") if job.status == "running" else job.status
    return {
        "id": job.id,
        "sessionId": job.owner_session_id,
        "parentRunId": job.parent_run_id,
        "status": job.status,
        "stage": stage,
        "title": spec["title"],
        "revision": spec["revision"],
        "message": job.message or _MESSAGES[stage],
        "eventSeq": job.event_seq,
        "updatedAt": iso_utc(job.updated_at),
        **(
            {"problemRef": _problem_ref(spec["problemBinding"]), "superseded": superseded}
            if spec.get("problemBinding")
            else {}
        ),
        **({"code": job.code} if job.code in _REASONS else {}),
        **({"renderer": "threejs", "canResume": _can_resume(job) and not superseded} if spec.get("renderer") == "threejs" else {}),
        **({"versionId": job.result_ref} if job.status == "ready" else {}),
    }


async def _publish(db: AsyncSession, job: Job, *, fence: VisualJobClaim | None = None) -> dict[str, Any]:
    """The row change, ordered event, outbox and transactional wakeup have one commit point."""
    assert job.parent_run_id is not None and job.account_id is not None
    job.updated_at = now = datetime.now(UTC)
    seq = await db.scalar(
        update(AgentSession)
        .where(
            AgentSession.id == job.owner_session_id,
            AgentSession.account_id == job.account_id,
            AgentSession.owner_key == job.owner_key,
            AgentSession.school_id == job.school_id,
        )
        .values(next_seq=AgentSession.next_seq + 1, updated_at=now)
        .returning(AgentSession.next_seq)
    )
    if seq is None:
        raise _missing()
    if fence is not None:
        # A competing chat turn can hold the sequence lock longer than the worker's remaining lease.
        # Autoflush is disabled: the stored lease still precedes this transaction's pending transition.
        live = await db.scalar(
            select(Job.id).where(
                *_claim_binding(fence),
                Job.status == "running",
                Job.lease_owner == fence.worker_id,
                Job.lease_until > _clock(db),
            )
        )
        if live is None:
            raise VisualLeaseLost()
    job.event_seq = seq
    view = _view(job)
    event_id = str(uuid4())
    wakeup = {
        "session_id": job.owner_session_id,
        "run_id": job.parent_run_id,
        "seq": seq,
        "event_id": event_id,
    }
    db.add_all(
        [
            AgentEvent(
                id=event_id,
                account_id=job.account_id,
                session_id=job.owner_session_id,
                run_id=job.parent_run_id,
                seq=seq,
                event_type="visualization.job",
                payload={"job": view},
            ),
            AgentOutbox(
                id=str(uuid4()),
                event_id=event_id,
                run_id=job.parent_run_id,
                message_type="agent.event.committed",
                payload=wakeup,
            ),
        ]
    )
    await db.flush()
    await emit_pg_notify(db, SESSION_EVENTS_CHANNEL, wakeup)
    return view


def _ids(values: Sequence[str]) -> list[str]:
    if (
        not isinstance(values, (list, tuple))
        or len(values) > MAX_ATTACHMENTS
        or any(not isinstance(v, str) or not re.fullmatch(r"att_[A-Za-z0-9_-]{1,96}", v) for v in values)
        or len(values) != len(set(values))
    ):
        raise _bad()
    return list(values)


def requested_pages(text: str) -> list[int] | None:
    matches = re.findall(r"第\s*([0-9][0-9\s,，、至到\-–]*)\s*页", text)
    if not matches:
        return None
    pages: list[int] = []
    for group in matches:
        for item in re.split(r"[,，、]", group):
            pair = re.fullmatch(r"\s*(\d{1,2})(?:\s*[-–至到]\s*(\d{1,2}))?\s*", item)
            if not pair:
                raise ApiError("VISUAL_INPUT_PAGES", 422, "请用第 2 页或第 2–3 页这样的格式指定页码。")
            start, end = int(pair[1]), int(pair[2] or pair[1])
            if not 1 <= start <= end <= MAX_PDF_PAGES or end - start >= MAX_FRAMES:
                raise ApiError("VISUAL_INPUT_PAGES", 422, "每次请选择 1 至 6 页。")
            pages.extend(range(start, end + 1))
    unique = list(dict.fromkeys(pages))
    if len(unique) > MAX_FRAMES:
        raise ApiError("VISUAL_INPUT_PAGES", 422, "每次请选择不超过 6 页。")
    return unique


def _quota(name: str, default: int) -> int:
    try:
        return min(max(1, int(os.environ.get(name, str(default)))), 1000)
    except ValueError:
        return default


async def _check_quota(db: AsyncSession, actor: Actor, *, creating: bool) -> None:
    # The caller holds this account's AuthUser row lock, including across different conversations.
    scope = select(func.count()).select_from(Job).where(*_owner(actor))
    active = await db.scalar(scope.where(Job.status.in_(("queued", "running"))))
    if (active or 0) >= _quota("PHYSICSOS_VISUAL_MAX_ACTIVE", 3):
        raise ApiError("VISUAL_ACTIVE_LIMIT", 429, "当前待处理的演示已达上限，请稍后再试。")
    if creating:
        day = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
        today = await db.scalar(scope.where(Job.created_at >= day))
        if (today or 0) >= _quota("PHYSICSOS_VISUAL_MAX_DAILY", 30):
            raise ApiError("VISUAL_DAILY_LIMIT", 429, "当天的演示生成次数已达上限。")


async def _attachments(
    db: AsyncSession,
    actor: Actor,
    session_id: str,
    ids: Sequence[str],
    *,
    bind: bool = False,
) -> None:
    if not ids:
        return
    stmt = (
        select(AgentAttachment)
        .options(load_only(AgentAttachment.id, AgentAttachment.session_id))
        .where(
            AgentAttachment.id.in_(ids),
            AgentAttachment.account_id == actor.account_id,
            AgentAttachment.owner_key == actor.owner_key,
            AgentAttachment.school_id == actor.school_id,
            AgentAttachment.revoked_at.is_(None),
            (
                or_(AgentAttachment.session_id == session_id, AgentAttachment.session_id.is_(None))
                if bind
                else AgentAttachment.session_id == session_id
            ),
        )
        .order_by(AgentAttachment.id)
    )
    rows = list(await db.scalars(stmt.with_for_update() if bind else stmt))
    if len(rows) != len(ids):
        raise ApiError("VISUAL_ATTACHMENT_NOT_FOUND", 404, "未找到本次请求可用的附件。")
    if bind:
        for row in rows:
            row.session_id = session_id


def _work_query(version_id: str) -> Select[tuple[Artifact, Job]]:
    return (
        select(Artifact, Job)
        .join(Job, Job.result_ref == Artifact.id)
        .where(
            Artifact.id == version_id,
            Artifact.publication_policy == _PRIVATE_POLICY,
            Job.status == "ready",
            Job.parent_run_id.is_not(None),
            Artifact.visual_job_id == Job.id,
            Artifact.owner_key == Job.owner_key,
            Artifact.owner_session_id == Job.owner_session_id,
            Artifact.sha256 == Job.result_sha256,
        )
    )


async def _owned_work(
    db: AsyncSession, actor: Actor, version_id: str, *, lock: bool = False
) -> tuple[Artifact, Job]:
    stmt = _work_query(version_id).where(*_owner(actor))
    pair = (await db.execute(stmt.with_for_update(of=Artifact) if lock else stmt)).one_or_none()
    if pair is None:
        raise _missing()
    return pair[0], pair[1]


async def _work_context(
    db: AsyncSession,
    actor: Actor,
    artifact: Artifact,
    job: Job,
    *,
    historical: bool = False,
    allow_retired_origin: bool = False,
) -> dict[str, Any] | None:
    context = await _job_context(
        db, actor, job, historical=historical, allow_retired_origin=allow_retired_origin
    )
    report = job.validation_json or {}
    receipt = report.get("problemAlignment")
    if context is None:
        if receipt is not None:
            raise _source_unavailable()
        await _attachments(
            db, actor, job.owner_session_id, (job.declarative_spec_json or {}).get("attachmentIds", [])
        )
        return None
    # Only completed, source-aligned editions can be reopened. A historical edition is not a new permit.
    definition = _definition(artifact)
    if (
        not isinstance(receipt, dict)
        or not isinstance(definition, dict)
        or not _aligned(receipt, context, definition, report)
        or report.get("definitionSha256") != artifact.sha256
    ):
        raise _source_unavailable()
    return context


def _definition(artifact: Artifact) -> dict[str, Any]:
    raw = artifact.declarative_definition_json
    if not isinstance(raw, dict):
        raise _source_unavailable()
    if "verifiedJson" not in raw:
        return raw  # Pre-handoff definitions.
    wire = raw["verifiedJson"]
    if not isinstance(wire, str) or hashlib.sha256(wire.encode()).hexdigest() != artifact.sha256:
        raise _source_unavailable()
    lesson = json.loads(wire)
    if not isinstance(lesson, dict):
        raise _source_unavailable()
    return lesson


def _code_file(artifact: Artifact) -> dict[str, Any] | None:
    if artifact.renderer_kind != visual_code.KIND:
        return None
    items = artifact.files_json
    if not isinstance(items, list) or len(items) != 1 or not isinstance(items[0], dict):
        raise _source_unavailable()
    entry = items[0]
    if (entry.get("kind") != visual_code.KIND or not isinstance(entry.get("workId"), str)
            or not isinstance(entry.get("files"), dict) or not isinstance(entry.get("build"), dict)):
        raise _source_unavailable()
    return entry


def _same_problem(pin: dict[str, Any] | None) -> Any:
    ref = Job.declarative_spec_json["problemBinding"]
    if pin is None:
        return ref["problemId"].as_string().is_(None)
    return and_(
        ref["problemId"].as_string() == pin["problemId"],
        ref["revision"].as_integer() == pin["revision"],
        ref["digest"].as_string() == pin["digest"],
    )


async def _base_work(
    db: AsyncSession, actor: Actor, version: str, sid: str, pin: dict[str, Any] | None
) -> tuple[Artifact, Job]:
    # Filter in SQL before selecting any checkpoint, not after reading an unrelated problem's solution.
    stmt = _work_query(version).where(
        *_owner(actor), Job.owner_session_id == sid, _same_problem(pin), _job_on_timeline()
    )
    pair = (await db.execute(stmt)).one_or_none()
    if pair is None or (pair[1].declarative_spec_json or {}).get("problemBinding") != pin:
        raise _missing()
    await _work_context(db, actor, pair[0], pair[1])
    return pair[0], pair[1]


async def _check_parent_lease(
    db: AsyncSession, parent: AgentRun, lease: tuple[str, int], *, lock: bool = False
) -> None:
    owner, epoch = lease
    stmt = (
        select(AgentRun.id)
        .join(AgentSession, AgentSession.id == AgentRun.session_id)
        .where(
            AgentRun.id == parent.id,
            AgentRun.session_id == parent.session_id,
            AgentSession.active_run_id == AgentRun.id,
            AgentRun.status == "running",
            AgentRun.lease_owner == owner,
            AgentRun.lease_epoch == epoch,
            AgentRun.lease_until > _clock(db),
        )
    )
    if await db.scalar(stmt.with_for_update(of=AgentRun) if lock else stmt) is None:
        raise _parent_lease_lost()


async def submit_visual_job(
    database: Database,
    actor: Actor,
    *,
    session_id: str,
    parent_run_id: str,
    call_key: str,
    brief: str,
    mode: str,
    attachment_ids: Sequence[str],
    base_version_id: str | None = None,
    pages: Sequence[int] | None = None,
    parent_lease: tuple[str, int] | None = None,
    renderer: str = "lesson",
) -> dict[str, Any]:
    """Queue or replay a durable job; internal callers can require a live parent lease."""
    if renderer not in {"lesson", "threejs"}:
        raise _bad()
    if parent_lease is not None and (
        not isinstance(parent_lease, tuple)
        or len(parent_lease) != 2
        or not isinstance(parent_lease[0], str)
        or not parent_lease[0]
        or type(parent_lease[1]) is not int
        or not 0 <= parent_lease[1] < 2**63
    ):
        raise _parent_lease_lost()
    ids = _ids(attachment_ids)
    if not all(isinstance(v, str) and _ID.fullmatch(v) for v in (session_id, parent_run_id, call_key)):
        raise _bad()
    if base_version_id is not None and (
        not isinstance(base_version_id, str) or not _ID.fullmatch(base_version_id)
    ):
        raise _bad()
    if (
        not isinstance(brief, str)
        or not 1 <= len(brief.strip()) <= 8000
        or not isinstance(mode, str)
        or mode not in _MODES
    ):
        raise _bad()
    if pages is not None and (
        not isinstance(pages, (list, tuple))
        or not 1 <= len(pages) <= MAX_FRAMES
        or any(type(n) is not int or not 1 <= n <= MAX_PDF_PAGES for n in pages)
        or len(pages) != len(set(pages))
    ):
        raise _bad()
    inputs: dict[str, Any] = {
        "brief": brief.strip(),
        "mode": mode,
        "attachmentIds": ids,
        "baseVersionId": base_version_id,
        "pages": list(dict.fromkeys(pages)) if pages is not None else None,
        **({"renderer": renderer} if renderer != "lesson" else {}),
    }
    async with _transaction(database) as db:
        # Lock the conversation before looking for a previous submission of this call.
        parent = await db.scalar(
            select(AgentRun)
            .join(AgentSession, AgentSession.id == AgentRun.session_id)
            .where(
                AgentRun.id == parent_run_id,
                AgentRun.session_id == session_id,
                AgentRun.account_id == actor.account_id,
                AgentRun.owner_key == actor.owner_key,
                AgentRun.school_id == actor.school_id,
                AgentRun.graph_name != _PRESENT,
                AgentSession.account_id == actor.account_id,
                AgentSession.owner_key == actor.owner_key,
                AgentSession.school_id == actor.school_id,
                AgentSession.status == "active",
                AgentSession.archived.is_(False),
                AgentSession.is_legacy_archive.is_(False),
            )
            .with_for_update(of=AgentSession)
        )
        if parent is None:
            raise _parent_lease_lost() if parent_lease is not None else _missing()
        if parent_lease is not None:
            # Match RunRepository.cancel/commit_step: lock the session before the run.
            await _check_parent_lease(db, parent, parent_lease, lock=True)
        await _authorized(db, actor, lock=True)
        context = await _run_context(db, actor, session_id, parent_run_id)
        pin = _pin(context)
        _check_pin(pin, context, pending=True)
        if pin is not None:
            source_ids = [r["attachmentId"] for r in pin["sourceRefs"]]
            if not set(ids).issubset(source_ids) or pages is not None and list(pages) != _pages_for(pin):
                raise ApiError("VISUAL_PROBLEM_SELECTION_CONFLICT", 409, "本请求不得更换原题附件或所选页。")
            # Inherit the *entire* already selected problem, even when this follow-up attached nothing.
            inputs.update(attachmentIds=source_ids, pages=_pages_for(pin), problemBinding=pin)
        else:
            user_text = await db.scalar(
                select(AgentEvent.payload["content"].as_string()).where(
                    AgentEvent.run_id == parent_run_id,
                    AgentEvent.session_id == session_id,
                    AgentEvent.account_id == actor.account_id,
                    AgentEvent.event_type == "user.message",
                    visible_event(),
                )
            )
            # Explicit references without a run binding (e.g. single-turn scope) need an actual choice.
            from physicsos_api.agent.visual_dispatch import refers_to_problem

            if refers_to_problem(user_text or "") or refers_to_problem(brief):
                raise _needs_problem()
            if ids or pages:
                raise ApiError("VISUAL_ATTACHMENT_NOT_FOUND", 404, "请先将附件作为原题提交并选择。")
        digest = canonical_digest(inputs)
        existing = await db.scalar(
            select(Job).where(*_owner(actor), Job.parent_run_id == parent.id, Job.call_key == call_key)
        )
        if existing is not None:
            if existing.request_sha256 != digest:
                raise ApiError("VISUAL_CALL_CONFLICT", 409, "这个请求标识已用于不同的输入。")
            await _job_context(db, actor, existing, pending=True)
            if parent_lease is not None:
                await _check_parent_lease(db, parent, parent_lease)
            return _view(existing)
        if parent_lease is None and parent.status in {"failed", "cancelled", "interrupted"}:
            raise _conflict()
        await _check_quota(db, actor, creating=True)
        base = await _base_work(db, actor, base_version_id, session_id, pin) if base_version_id else None
        pending = pin is not None and (
            not pin["factLock"]
            or len(inputs["attachmentIds"]) > MAX_ATTACHMENTS
            or sum(
                len(r.get("pages", [])) or int(r["mediaType"].startswith("image/")) for r in pin["sourceRefs"]
            )
            > MAX_FRAMES
        )
        job = Job(
            id=f"vjob_{uuid4().hex}",
            account_id=actor.account_id,
            owner_key=actor.owner_key,
            school_id=actor.school_id,
            owner_session_id=session_id,
            parent_run_id=parent.id,
            call_key=call_key,
            status="needs_input" if pending else "queued",
            code="VISUAL_PROBLEM_NEEDS_INPUT" if pending else None,
            message=_REASONS["VISUAL_PROBLEM_NEEDS_INPUT"] if pending else None,
            lease_epoch=0,
            request_sha256=digest,
            attempts_json=[],
            declarative_spec_json={
                **inputs,
                "revision": _view(base[1])["revision"] + 1 if base else 1,
                "title": base[0].title if base else _TITLES[mode],
            },
        )
        db.add(job)
        view = await _publish(db, job)
        if parent_lease is not None:
            # A lease can expire during context checks or publication. Roll back the job, event and outbox.
            await _check_parent_lease(db, parent, parent_lease)
        return view


async def _owned_job(
    db: AsyncSession, actor: Actor, job_id: str, *, lock: bool = False, session_id: str | None = None
) -> Job:
    stmt = select(Job).where(Job.id == job_id, *_owner(actor))
    if session_id is not None:
        stmt = stmt.where(Job.owner_session_id == session_id)
    row = await db.scalar(stmt.with_for_update() if lock else stmt)
    if row is None:
        raise _missing()
    return row


async def get_visual_job(
    database: Database, actor: Actor, job_id: str, *, session_id: str | None = None
) -> dict[str, Any]:
    async with _transaction(database, write=False) as db:
        await _authorized(db, actor)
        return await _visible_job(db, actor, await _owned_job(db, actor, job_id, session_id=session_id))


async def _visible_job(db: AsyncSession, actor: Actor, job: Job) -> dict[str, Any]:
    context = await _job_context(db, actor, job, historical=True, pending=True)
    return _view(job, superseded=bool(context and context["stale"]))


async def list_visual_jobs(
    database: Database,
    actor: Actor,
    *,
    session_id: str | None = None,
    limit: int = 50,
    for_run: str | None = None,
) -> list[dict[str, Any]]:
    async with _transaction(database, write=False) as db:
        await _authorized(db, actor)
        stmt = select(Job).where(*_owner(actor), _job_on_timeline())
        if session_id is not None:
            stmt = stmt.where(Job.owner_session_id == session_id)
        if for_run is not None:
            if session_id is None:
                raise _bad()
            stmt = stmt.where(_same_problem(_pin(await _run_context(db, actor, session_id, for_run))))
        result = []
        for job in await db.scalars(
            stmt.order_by(Job.updated_at.desc(), Job.id).limit(min(max(limit, 1), 100))
        ):
            try:
                result.append(await _visible_job(db, actor, job))
            except ApiError as exc:
                if exc.status != 404:
                    raise
        return result


def _release(job: Job, status: str, message: str | None = None) -> None:
    if job.lease_owner is not None:
        job.declarative_spec_json = {**(job.declarative_spec_json or {}), "lastWorker": job.lease_owner}
    job.status, job.message = status, message
    job.lease_until, job.lease_owner = None, None


def _close_pending(job: Job) -> None:
    now = iso_utc(datetime.now(UTC))
    job.attempts_json = [
        ({**a, "status": "unknown", "finishedAt": now} if a["status"] == "pending" else a)
        for a in job.attempts_json
    ]


async def cancel_visual_job(database: Database, actor: Actor, job_id: str) -> dict[str, Any]:
    async with _transaction(database) as db:
        await _authorized(db, actor)
        job = await _owned_job(db, actor, job_id, lock=True)
        view = await _visible_job(db, actor, job)
        if job.status in _TERMINAL:
            return view
        _close_pending(job)
        job.lease_epoch += 1
        _release(job, "cancelled")
        return await _publish(db, job)


async def supplement_visual_job(
    database: Database,
    actor: Actor,
    job_id: str,
    *,
    text: str,
    attachment_ids: Sequence[str] = (),
) -> dict[str, Any]:
    ids = _ids(attachment_ids)
    if not isinstance(text, str) or not 1 <= len(text.strip()) <= 4000:
        raise _bad()
    async with _transaction(database) as db:
        await _authorized(db, actor, lock=True)
        job = await _owned_job(db, actor, job_id, lock=True)
        if job.status != "needs_input" or not await db.scalar(
            select(_live_session()).select_from(Job).where(Job.id == job.id)
        ):
            raise _conflict()
        spec = dict(job.declarative_spec_json or {})
        context = await _job_context(db, actor, job, pending=True)
        if context is not None:
            raise _needs_problem()  # Confirmation/correction belongs to a NEW immutable revision/run/job.
        from physicsos_api.agent.visual_dispatch import refers_to_problem

        if ids or refers_to_problem(text):
            raise _needs_problem()  # New problem material needs a ledger-bound run.
        merged = spec["attachmentIds"]
        pages = requested_pages(text)
        if pages and not merged:
            raise _bad()
        await _check_quota(db, actor, creating=False)
        await _attachments(db, actor, job.owner_session_id, merged)
        supplements = [*spec.get("supplements", []), text.strip()]
        if len(supplements) > 8 or len("\n\n".join([spec["brief"], *supplements])) > 16_000:
            raise _bad()
        job.declarative_spec_json = {
            **spec,
            "supplements": supplements,
            "attachmentIds": merged,
            "pages": pages or spec.get("pages"),
            "stage": "reading",
        }
        job.code = None
        job.lease_epoch += 1
        _release(job, "queued")
        return await _publish(db, job)


def _has_source(job: Job) -> bool:
    return any(a["round"] == _current_round(job) and a["step"] in _CODE_STEPS
               and a["status"] == "completed" and isinstance(a.get("checkpoint", {}).get("files"), dict)
               for a in job.attempts_json)


def _can_resume(job: Job) -> bool:
    return ((job.declarative_spec_json or {}).get("renderer") == "threejs" and job.status == "failed"
            and job.code in _RESUMABLE_CODE and _has_source(job))


async def resume_visual_job(database: Database, actor: Actor, job_id: str) -> dict[str, Any]:
    async with _transaction(database) as db:
        job = await _owned_job(db, actor, job_id, lock=True)
        await _authorized(db, actor, lock=True)
        await _job_context(db, actor, job)
        if (job.declarative_spec_json or {}).get("renderer") == "threejs" and job.status in {"queued", "running"} and _has_source(job):
            return _view(job)
        if not _can_resume(job) or not await _job_is_retained(db, job.id):
            raise _conflict()
        await _check_quota(db, actor, creating=False)
        job.lease_epoch += 1
        job.code = None
        _release(job, "queued")
        return await _publish(db, job)


async def pin_code_author_route(database: Database, claim: VisualJobClaim, route: dict[str, Any]) -> None:
    async with _transaction(database) as db:
        job = await _fenced(db, claim)
        await _job_context(db, claim.actor, job)
        spec = job.declarative_spec_json or {}
        pinned = spec.get("codeAuthorRoute")
        if claim.renderer != "threejs" or pinned is not None and pinned != route:
            raise ApiError("VISUAL_ROUTE_CHANGED", 409, "作者通道已变更，未再次发送请求。")
        if pinned is None:
            job.declarative_spec_json = {**spec, "codeAuthorRoute": route}


def _current_round(job: Job) -> int:
    return len((job.declarative_spec_json or {}).get("supplements", []))


async def claim_visual_job(
    database: Database,
    worker_id: str,
    *,
    lease_seconds: int = 120,
) -> VisualJobClaim | None:
    if not isinstance(worker_id, str) or not _ID.fullmatch(worker_id):
        raise ValueError("invalid worker_id")
    async with _transaction(database) as db:
        eligible = or_(Job.status == "queued", and_(Job.status == "running", Job.lease_until <= _clock(db)))
        user = _principal(Job.account_id, Job.owner_key, Job.school_id)
        job = await db.scalar(
            select(Job)
            .where(
                Job.parent_run_id.is_not(None),
                eligible,
                _live_session(),
                _job_on_timeline(),
                user.exists(),
            )
            .order_by(Job.created_at, Job.id)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if job is None:
            return None
        if any(a["status"] == "pending" for a in job.attempts_json):
            # The last worker may have sent the paid request. No receipt is not evidence it wasn't sent.
            _close_pending(job)
            _release(job, "failed", _UNKNOWN)
            job.code = "VISUAL_UPSTREAM_UNKNOWN"
            await _publish(db, job)
            return None
        assert job.account_id and job.school_id and job.parent_run_id
        principal = await db.scalar(_principal(job.account_id, job.owner_key, job.school_id))
        if principal is None:
            return None
        actor = Actor(
            account_id=principal.id,
            owner_key=principal.owner_key,
            school_id=principal.school_id,
            role=principal.role,
            username=principal.username,
        )
        spec = dict(job.declarative_spec_json or {})
        base_id = spec.get("baseVersionId")
        try:
            context = await _job_context(db, actor, job)
            if context is None:
                await _attachments(db, actor, job.owner_session_id, spec["attachmentIds"])
            base = (
                await _base_work(db, actor, base_id, job.owner_session_id, spec.get("problemBinding"))
                if base_id
                else None
            )
            base_lesson, base_files = None, None
            if base:
                artifact, source = base
                base_lesson = next(
                    (
                        a.get("checkpoint", {}).get("lesson")
                        for a in source.attempts_json
                        if a["index"] == artifact.attempt and a["status"] == "completed"
                    ),
                    None,
                )
                if not isinstance(base_lesson, dict):
                    raise _missing()
                source_tree = _code_file(artifact)
                if source_tree and spec.get("renderer") == "threejs":
                    base_files = source_tree["files"]
        except ApiError as exc:
            job.code = (
                "VISUAL_PROBLEM_CHANGED"
                if exc.code == "VISUAL_PROBLEM_CHANGED"
                else "VISUAL_SOURCE_UNAVAILABLE"
            )
            _release(job, "failed", _REASONS[job.code])
            await _publish(db, job)
            return None
        job.status, job.message = "running", None
        job.lease_epoch += 1
        job.lease_owner, job.lease_until = worker_id, _deadline(db, lease_seconds)
        job.declarative_spec_json = {**spec, "stage": "reading"}
        await _publish(db, job)
        return VisualJobClaim(
            job_id=job.id,
            worker_id=worker_id,
            lease_epoch=job.lease_epoch,
            actor=actor,
            session_id=job.owner_session_id,
            parent_run_id=job.parent_run_id,
            mode=spec["mode"],
            brief="\n\n".join([spec["brief"], *spec.get("supplements", [])]),
            attachment_ids=spec["attachmentIds"],
            pages=spec.get("pages"),
            base_version_id=base_id,
            base_lesson=base_lesson,
            revision=spec["revision"],
            problem_binding=spec.get("problemBinding"),
            renderer=spec.get("renderer", "lesson"),
            base_files=base_files,
            built_code=spec.get("builtCode"),
            checkpoints={
                a["step"]: a["checkpoint"]
                for a in job.attempts_json
                if a["round"] == _current_round(job)
                and a["status"] == "completed"
                and isinstance(a.get("checkpoint"), dict)
            },
        )


def _claim_binding(claim: VisualJobClaim) -> tuple[Any, ...]:
    actor = claim.actor
    return (
        *_owner(actor),
        Job.id == claim.job_id,
        Job.lease_epoch == claim.lease_epoch,
        Job.owner_session_id == claim.session_id,
        Job.parent_run_id == claim.parent_run_id,
        _live_session(),
        _job_on_timeline(),
        _principal(actor.account_id, actor.owner_key, actor.school_id)
        .where(AuthUser.role == actor.role)
        .exists(),
    )


async def _fenced(db: AsyncSession, claim: VisualJobClaim, *, replay_status: str | None = None) -> Job:
    live = and_(Job.status == "running", Job.lease_owner == claim.worker_id, Job.lease_until > _clock(db))
    if replay_status:
        live = or_(
            live,
            and_(
                Job.status == replay_status,
                Job.declarative_spec_json["lastWorker"].as_string() == claim.worker_id,
            ),
        )
    job = await db.scalar(select(Job).where(*_claim_binding(claim), live).with_for_update())
    if job is None:
        raise VisualLeaseLost()
    spec = job.declarative_spec_json or {}
    if (
        claim.problem_binding != spec.get("problemBinding")
        or claim.attachment_ids != spec["attachmentIds"]
        or claim.pages != spec.get("pages")
        or claim.base_version_id != spec.get("baseVersionId")
        or claim.mode != spec["mode"]
        or claim.renderer != spec.get("renderer", "lesson")
        or claim.brief != "\n\n".join([spec["brief"], *spec.get("supplements", [])])
    ):
        raise VisualLeaseLost()
    return job


async def recheck_visual_claim(database: Database, claim: VisualJobClaim) -> None:
    async with _transaction(database) as db:
        job = await _fenced(db, claim)
        await _job_context(db, claim.actor, job)
        if claim.base_version_id:
            await _base_work(db, claim.actor, claim.base_version_id, claim.session_id, claim.problem_binding)


async def load_author_context(database: Database, claim: VisualJobClaim) -> dict[str, Any] | None:
    async with _transaction(database, write=False) as db:
        await _fenced(db, claim)
    try:
        context = await problems.load_problem_context(
            database, claim.actor, session_id=claim.session_id, run_id=claim.parent_run_id
        )
    except problems.ProblemError as exc:
        raise _source_unavailable() from exc
    _check_pin(claim.problem_binding, context)
    return context


async def renew_visual_lease(database: Database, claim: VisualJobClaim, *, lease_seconds: int = 120) -> bool:
    async with _transaction(database) as db:
        row = await db.scalar(
            update(Job)
            .where(
                *_claim_binding(claim),
                Job.status == "running",
                Job.lease_owner == claim.worker_id,
                Job.lease_until > _clock(db),
            )
            .values(lease_until=_deadline(db, lease_seconds))
            .returning(Job.id)
        )
        return row is not None


def _question(message: str | None) -> str:
    # Never project a provider diagnostic, serialized attachment or prompt as a question to the teacher.
    if (
        not isinstance(message, str)
        or not 1 <= len(message.strip()) <= 520
        or re.search(
            r"[\x00-\x1f\x7f<>{}`]|://|(?:data|file|blob):|base64"
            r"|\b(?:system|developer|prompt|bearer|token|api[_ -]?key)\b"
            r"|(?:系统|内部|开发者)(?:提示|指令)|[A-Za-z0-9+/=_-]{40,}|(?:^|\s)/(?:\w+/)+",
            message,
            re.I,
        )
    ):
        return _MESSAGES["needs_input"]
    return message.strip()


def _history(db: AsyncSession, job: Job, evidence: dict[str, Any]) -> None:
    job.validation_json = evidence
    db.add(
        ValidationHistory(
            id=str(uuid4()),
            job_id=job.id,
            owner_key=job.owner_key,
            lease_epoch=job.lease_epoch,
            validation_json=evidence,
        )
    )


async def transition_visual_job(
    database: Database,
    claim: VisualJobClaim,
    *,
    stage: str,
    message: str | None = None,
    code: str | None = None,
    code_handoff: bool = False,
) -> dict[str, Any]:
    if stage not in {*_STAGES, "needs_input", "failed"}:
        raise _bad()
    async with _transaction(database) as db:
        job = await _fenced(db, claim, replay_status=stage if stage in {"failed", "needs_input"} else None)
        spec = job.declarative_spec_json or {}
        if code_handoff and (
            claim.renderer != "threejs" or stage != "authoring" or spec.get("stage") != "validating"
        ):
            raise _conflict()
        if stage != "failed":
            await _job_context(db, claim.actor, job)
        if job.status == stage or stage == spec.get("stage") and job.status == "running":
            return _view(job)
        if any(a["status"] == "pending" for a in job.attempts_json):
            if stage != "failed":
                raise _conflict()
            _close_pending(job)
            job.code = "VISUAL_UPSTREAM_UNKNOWN"
        if spec.get("stage") == "validating" and stage in {"failed", "authoring"} and not code_handoff:
            _history(
                db,
                job,
                {
                    "jobId": job.id,
                    "leaseEpoch": job.lease_epoch,
                    "passed": False,
                    "code": "VALIDATION_NOT_ACCEPTED",
                    "finishedAt": iso_utc(datetime.now(UTC)),
                },
            )
        if stage in {"failed", "needs_input"}:
            if stage == "failed":
                failure = job.code or _reason(code)
                job.code = failure
                _release(job, stage, _REASONS[failure])
            else:
                if spec.get("problemBinding"):
                    job.code = "VISUAL_PROBLEM_NEEDS_INPUT"
                    message = _REASONS[job.code]
                _release(job, stage, _question(message))
        else:
            previous = str(spec.get("stage") or "reading")
            repair = stage == "authoring" and (previous == "validating" or claim.renderer == "threejs" and previous == "building")
            if _STAGES.index(stage) < _STAGES.index(previous) and not repair:
                raise _conflict()
            job.declarative_spec_json = {**spec, "stage": stage}
            job.message = None
        return await _publish(db, job, fence=claim)


async def begin_visual_attempt(database: Database, claim: VisualJobClaim, *, step: str) -> int:
    """Commit before the upstream side effect; never return another permit for the same input/step."""
    if step not in _SCENE_STEPS and (claim.renderer != "threejs" or step not in _CODE_STEPS):
        raise _bad()
    async with _transaction(database) as db:
        job = await _fenced(db, claim)
        await _job_context(db, claim.actor, job)
        generation = _current_round(job)
        if (job.declarative_spec_json or {}).get("stage") != "authoring" or any(
            a["status"] == "pending" or (a["round"], a["step"]) == (generation, step)
            for a in job.attempts_json
        ):
            raise _conflict()
        index = len(job.attempts_json) + 1
        job.attempts_json = [
            *job.attempts_json,
            {
                "index": index,
                "round": generation,
                "step": step,
                "leaseEpoch": job.lease_epoch,
                "status": "pending",
                "startedAt": iso_utc(datetime.now(UTC)),
            },
        ]
        return index


async def finish_visual_attempt(
    database: Database,
    claim: VisualJobClaim,
    attempt: int,
    *,
    outcome: str = "completed",
    checkpoint: dict[str, Any] | None = None,
    code: str | None = None,
) -> None:
    if outcome not in {"completed", "rejected", "unknown"} or type(attempt) is not int or attempt < 1:
        raise _bad()
    async with _transaction(database) as db:
        stop = "needs_input" if outcome == "rejected" and code in _MATERIAL else "failed"
        job = await _fenced(db, claim, replay_status=stop if outcome != "completed" else None)
        if outcome == "completed":
            try:
                await _job_context(db, claim.actor, job)
            except ApiError as exc:
                # A known result became unauthorized. Do not keep a reusable checkpoint.
                outcome, checkpoint, code, stop = "rejected", None, exc.code, "failed"
        if attempt > len(job.attempts_json):
            raise _conflict()
        current = job.attempts_json[attempt - 1]
        if current["leaseEpoch"] != claim.lease_epoch or current["round"] != _current_round(job):
            raise VisualLeaseLost()
        if current["status"] == outcome and current.get("checkpoint") == checkpoint:
            return
        if current["status"] != "pending":
            raise _conflict()
        attempts = list(job.attempts_json)
        attempts[attempt - 1] = {
            **current,
            "status": outcome,
            "finishedAt": iso_utc(datetime.now(UTC)),
            **({"checkpoint": checkpoint} if checkpoint is not None else {}),
        }
        job.attempts_json = attempts
        if outcome != "completed":
            job.code = "VISUAL_UPSTREAM_UNKNOWN" if outcome == "unknown" else _reason(code)
            _release(job, stop, _REASONS[job.code])
            await _publish(db, job, fence=claim)


def _validated_attempt(job: Job, lesson: dict[str, Any], report: dict[str, Any]) -> int:
    error = ApiError("VISUAL_VALIDATION_MISMATCH", 409, "验收证据与当前任务、候选或租约不匹配。")
    attempt = next((a for a in reversed(job.attempts_json)
                    if a["round"] == _current_round(job) and a["step"] in _SCENE_STEPS), None)
    if not attempt or attempt["status"] != "completed":
        raise error
    source = (attempt.get("checkpoint") or {}).get("lesson")
    if not isinstance(source, dict) or not isinstance(lesson, dict) or not isinstance(report, dict):
        raise error
    if (
        set(lesson) - _WORK_FIELDS
        or not isinstance(lesson.get("engine"), dict)
        or not isinstance(lesson.get("sceneId"), str)
    ):
        raise error
    expected = {
        "jobId": job.id,
        "attemptId": f"{job.id}:{job.lease_epoch}:{attempt['step']}",
        "leaseEpoch": job.lease_epoch,
        "sceneId": lesson["sceneId"],
        "sceneRevision": job.lease_epoch,
        "ownerSha256": hashlib.sha256(job.owner_key.encode()).hexdigest(),
        "sceneSha256": canonical_digest(source),
        "definitionSha256": canonical_digest(lesson),
        "framesSha256": canonical_digest(lesson["engine"]),
        "engineBuildId": ENGINE_BUILD,
        "rendererBuildId": RENDERER_BUILD,
        "workerBuildId": WORKER_BUILD,
        "validationProfile": PROFILE,
    }
    checks = report.get("checks")
    witness = report.get("evidenceSha256")
    if (
        report.get("passed") is not True
        or type(lesson.get("revision")) is not int
        or lesson["revision"] != job.lease_epoch
        or lesson["engine"].get("buildId") != ENGINE_BUILD
        or lesson.get("title") != source.get("title")
        or not isinstance(lesson.get("title"), str)
        or not 1 <= len(lesson["title"]) <= 200
        or any(type(report.get(k)) is not type(v) or report[k] != v for k, v in expected.items())
        or not isinstance(witness, str)
        or not _SHA.fullmatch(witness)
        or not isinstance(checks, list)
        or len(checks) != len(CHECKS)
        or not all(
            isinstance(c, dict)
            and c.get("passed") is True
            and c.get("evidenceSha256") == witness
            and isinstance(c.get("name"), str)
            for c in checks
        )
        or {c["name"] for c in checks} != CHECKS
    ):
        raise error
    return int(attempt["index"])


def _latest_code_source(job: Job) -> dict[str, str]:
    candidate = next((a for a in reversed(job.attempts_json) if a["round"] == _current_round(job)
                      and a["step"] in _CODE_STEPS), None)
    if not candidate or candidate["status"] != "completed":
        raise _conflict()
    files = candidate["checkpoint"].get("files")
    visual_code.source_hash(files)
    return files


async def save_code_build(database: Database, claim: VisualJobClaim, bundle: dict[str, Any]) -> None:
    async with _transaction(database) as db:
        job = await _fenced(db, claim)
        await _job_context(db, claim.actor, job)
        spec = job.declarative_spec_json or {}
        if claim.renderer != "threejs" or spec.get("stage") != "building":
            raise _conflict()
        checked = visual_code.checked_bundle(bundle, visual_code.source_hash(_latest_code_source(job)))
        job.declarative_spec_json = {**spec, "builtCode": checked}


def _verified_code(job: Job, report: dict[str, Any], prior: Artifact | None) -> dict[str, Any]:
    spec = job.declarative_spec_json or {}
    files = _latest_code_source(job)
    build = visual_code.checked_bundle(spec.get("builtCode"), visual_code.source_hash(files))
    proof = report.get("codeArtifact")
    binding = proof.get("binding") if isinstance(proof, dict) else None
    nonce = binding.get("nonce") if isinstance(binding, dict) else None
    if not isinstance(nonce, str) or not re.fullmatch(r"[0-9a-f]{32}", nonce):
        raise _conflict()
    visual_code.check_proof(proof, {
        "schemaVersion": 1,
        "jobId": job.id,
        "attemptId": report["attemptId"],
        "leaseEpoch": job.lease_epoch,
        "definitionSha256": report["definitionSha256"],
        "framesSha256": report["framesSha256"],
        "sourceSha256": build["sourceSha256"],
        "bundleSha256": build["bundleSha256"],
        "nonce": nonce,
    })
    base = _code_file(prior) if prior is not None else None
    return {"kind": visual_code.KIND, "workId": base["workId"] if base else f"vstudio_{uuid4().hex}",
            "files": files, "build": build, **({"parentVersionId": prior.id} if prior is not None else {})}


def _aligned(
    receipt: dict[str, Any], context: dict[str, Any], lesson: dict[str, Any], report: dict[str, Any]
) -> bool:
    variants = (lesson.get("engine") or {}).get("variants", [])
    return bool(
        isinstance(variants, list)
        and variants
        and isinstance(variants[0], dict)
        and variants[0].get("id") == "default"
        and receipt.get("status") == "matched"
        and receipt.get("problemId") == context["problemId"]
        and receipt.get("revision") == context["revision"]
        and receipt.get("problemDigest") == context["digest"]
        and receipt.get("factLock") == context["factBundle"]["factLock"]
        and receipt.get("sceneSha256") == report.get("sceneSha256")
        and receipt.get("sceneDefaultsSha256") == canonical_digest(variants[0])
    )


async def complete_visual_job(
    database: Database,
    claim: VisualJobClaim,
    *,
    lesson: dict[str, Any],
    validation: dict[str, Any],
) -> dict[str, Any]:
    async with _transaction(database) as db:
        job = await _fenced(db, claim, replay_status="ready")
        context = await _job_context(db, claim.actor, job)
        prior = None
        if claim.base_version_id:
            prior, _ = await _base_work(db, claim.actor, claim.base_version_id, claim.session_id, claim.problem_binding)
        if job.status == "ready":
            if job.result_sha256 != canonical_digest(lesson) or canonical(job.validation_json) != canonical(
                validation
            ):
                raise _conflict()
            return _view(job)
        spec = job.declarative_spec_json or {}
        if spec.get("stage") != "validating":
            raise _conflict()
        attempt = _validated_attempt(job, lesson, validation)
        if context is not None:
            from .visual_problem_gate import verify_problem_lesson

            # Recompute independently of the caller and bind both the authored JSON and the compiled default.
            receipt = verify_problem_lesson(context, job.attempts_json[attempt - 1]["checkpoint"]["lesson"])
            if canonical(receipt) != canonical(validation.get("problemAlignment")) or not _aligned(
                receipt, context, lesson, validation
            ):
                raise ApiError("VISUAL_VALIDATION_MISMATCH", 409, "原题校验回执与本次默认场景不匹配。")
        elif "problemAlignment" in validation:
            raise _conflict()
        code = _verified_code(job, validation, prior) if claim.renderer == "threejs" else None
        if code is None and "codeArtifact" in validation:
            raise _conflict()
        vid = f"vwork_{uuid4().hex}"
        job.scene_id, job.scene_revision, job.scene_sha256 = (
            lesson["sceneId"],
            lesson["revision"],
            validation["sceneSha256"],
        )
        job.result_ref, job.result_sha256 = vid, validation["definitionSha256"]
        db.add(
            Artifact(
                id=vid,
                owner_key=job.owner_key,
                owner_session_id=job.owner_session_id,
                child_session_id=None,
                generation_id=job.id,
                visual_job_id=job.id,
                attempt=attempt,
                request_sha256=job.request_sha256,
                publication_policy=_PRIVATE_POLICY,
                scene_id=job.scene_id,
                scene_revision=job.scene_revision,
                scene_sha256=job.scene_sha256,
                sha256=job.result_sha256,
                experiment_id="visual-lesson",
                title=lesson["title"],
                renderer_kind=visual_code.KIND if code else "lesson",
                style_version=RENDERER_BUILD,
                files_json=[code] if code else [],
                # JSONB numeric normalization loses signed zero; preserve the validator's actual bytes.
                declarative_definition_json={"verifiedJson": canonical(lesson).decode()}
                if context or code
                else lesson,
            )
        )
        _history(db, job, validation)
        spec = {key: value for key, value in spec.items() if key != "builtCode"}
        job.declarative_spec_json = {**spec, "title": lesson["title"]}
        _release(job, "ready")
        return await _publish(db, job, fence=claim)


async def claim_visual_delivery(database: Database, *, job_id: str | None = None) -> str | None:
    """Reserve a tool-free system turn only when no teacher turn needs the slot. No user event."""
    async with _transaction(database) as db:
        prior, busy = aliased(AgentRun), aliased(AgentRun)
        # A job has at most one presentation, independently of any teacher-supplied requestId.
        run_id = literal("vpresent_") + Job.id
        stmt = (
            select(Job, AgentSession, AgentRun)
            .join(AgentSession, AgentSession.id == Job.owner_session_id)
            .join(
                AgentRun,
                AgentRun.id == Job.parent_run_id,
            )
            .where(
                Job.status == "ready",
                Job.result_ref.is_not(None),
                Job.declarative_spec_json["deliveryBlocked"].as_boolean().is_not(True),
                AgentSession.active_run_id.is_(None),
                AgentSession.status == "active",
                AgentSession.archived.is_(False),
                AgentSession.is_legacy_archive.is_(False),
                AgentSession.account_id == Job.account_id,
                AgentSession.owner_key == Job.owner_key,
                AgentSession.school_id == Job.school_id,
                AgentRun.session_id == Job.owner_session_id,
                AgentRun.account_id == Job.account_id,
                AgentRun.owner_key == Job.owner_key,
                AgentRun.school_id == Job.school_id,
                or_(AgentSession.timeline_revision == 0, and_(_retained_parent(), _retained_job_event())),
                _principal(Job.account_id, Job.owner_key, Job.school_id).exists(),
                ~exists().where(prior.id == run_id),
                ~exists().where(
                    busy.session_id == AgentSession.id, busy.status.in_(("queued", "running", "waiting"))
                ),
            )
        )
        if job_id is not None:
            stmt = stmt.where(Job.id == job_id)
        row = (
            await db.execute(
                stmt.order_by(Job.updated_at, Job.id)
                .limit(1)
                .with_for_update(of=AgentSession, skip_locked=True)
            )
        ).one_or_none()
        if row is None:
            return None
        job, conversation, parent = row
        rid = "vpresent_" + job.id
        # A separate statement sees runs inserted by the previous session-lock holder (READ COMMITTED).
        if await db.scalar(
            select(AgentRun.id)
            .where(
                AgentRun.session_id == conversation.id,
                or_(
                    AgentRun.id == rid,
                    AgentRun.status.in_(("queued", "running", "waiting")),
                ),
            )
            .limit(1)
        ):
            return None
        # A rewind may have committed after the candidate statement took its snapshot.
        if not await _job_is_retained(db, job.id):
            return None
        principal = await db.scalar(_principal(job.account_id, job.owner_key, job.school_id))
        if principal is None:
            return None
        owner = _actor(principal)
        try:
            assert job.result_ref is not None  # The ready-work query excludes NULL.
            artifact, _ = await _owned_work(db, owner, job.result_ref)
            bound = await problems.authorized_run_problem(db, owner, conversation.id, parent.id, lock=True)
            context = await _work_context(db, owner, artifact, job)
            if (bound is None) != (context is None):
                raise _source_unavailable()
        except (ApiError, problems.ProblemError):
            # Do not starve unrelated ready works behind an undeliverable historical job.
            job.declarative_spec_json = {**(job.declarative_spec_json or {}), "deliveryBlocked": True}
            return None
        state = {
            "jobId": job.id,
            "versionId": job.result_ref,
            "status": job.status,
            "revision": _view(job)["revision"],
            "model_id": (parent.state_json or {}).get("model_id"),
            "reasoning_effort": (parent.state_json or {}).get("reasoning_effort"),
        }
        if conversation.timeline_revision:
            state["timeline_revision"] = conversation.timeline_revision
        run = AgentRun(
            id=rid,
            account_id=job.account_id,
            owner_key=job.owner_key,
            school_id=job.school_id,
            role=principal.role,
            session_id=conversation.id,
            request_id=f"vdeliver_{uuid4().hex}",
            graph_name=_PRESENT,
            input_sha256=canonical_digest(state),
            status="queued",
            cursor="accepted",
            state_json=state,
            lease_epoch=0,
        )
        db.add(run)
        await db.flush()
        if bound is not None:
            # Inherit the parent run's exact ACL and revision on event replay.
            await problems.bind_admission(db, run, problems.Admission(bound.version), bound.scope)
        wakeup = {"run_id": rid, "session_id": conversation.id}
        db.add(
            AgentOutbox(
                id=str(uuid4()),
                event_id=f"{rid}:accepted",
                run_id=rid,
                message_type="agent.run.accepted",
                payload=wakeup,
            )
        )
        await db.flush()
        await emit_pg_notify(db, AGENT_RUNS_CHANNEL, wakeup)
        return rid


def _actor(row: AuthUser) -> Actor:
    return Actor(
        account_id=row.id,
        owner_key=row.owner_key,
        school_id=row.school_id,
        role=row.role,
        username=row.username,
    )


async def authorize_visual_presentation(db: AsyncSession, actor: Actor, run: AgentRun) -> None:
    """Called under the delivery run + session locks, before committing OR replaying its receipt."""
    state = run.state_json or {}
    if (
        run.graph_name != _PRESENT
        or not isinstance(state.get("jobId"), str)
        or run.id != "vpresent_" + state["jobId"]
        or not isinstance(state.get("versionId"), str)
    ):
        raise _missing()
    artifact, job = await _owned_work(db, actor, state["versionId"])
    if (
        job.id != state["jobId"]
        or run.session_id != job.owner_session_id
        or (job.declarative_spec_json or {}).get("deliveryBlocked")
    ):
        raise _missing()
    context = await _work_context(db, actor, artifact, job)
    try:
        bound = await problems.authorized_run_problem(db, actor, run.session_id, run.id, lock=True)
    except problems.ProblemError as exc:
        raise _source_unavailable() from exc
    if (
        (context is None) != (bound is None)
        or bound is not None
        and context is not None
        and (bound.stale or bound.stamp()["problemRef"] != _problem_ref(context))
    ):
        raise _changed()


async def check_visual_delivery(database: Database, actor: Actor, run_id: str) -> None:
    async with _transaction(database) as db:
        await _authorized(db, actor)
        run = await db.scalar(
            select(AgentRun).where(
                AgentRun.id == run_id,
                AgentRun.account_id == actor.account_id,
                AgentRun.owner_key == actor.owner_key,
                AgentRun.school_id == actor.school_id,
            )
        )
        if run is None:
            raise _missing()
        await authorize_visual_presentation(db, actor, run)


def _grant_view(grant: Grant) -> dict[str, Any]:
    return {
        "id": grant.id,
        "accountId": grant.account_id,
        "expiresAt": iso_utc(grant.expires_at),
        "revokedAt": iso_utc(grant.revoked_at) if grant.revoked_at else None,
    }


async def _visible_work(db: AsyncSession, actor: Actor, version_id: str) -> tuple[Artifact, Job, dict[str, Any] | None, bool, bool]:
    await _authorized(db, actor, author=False)
    granted = exists().where(
        Grant.version_id == Artifact.id,
        Grant.account_id == actor.account_id,
        Grant.owner_key == actor.owner_key,
        Grant.school_id == actor.school_id,
        Grant.revoked_at.is_(None),
        Grant.expires_at > _clock(db),
    )
    stmt = _work_query(version_id).where(
        Job.school_id == actor.school_id,
        _principal(Job.account_id, Job.owner_key, Job.school_id).exists(),
        or_(and_(*_owner(actor)), granted),
    )
    pair = (await db.execute(stmt)).one_or_none()
    if pair is None:
        raise _missing()
    artifact, job = pair
    owner = await db.scalar(_principal(job.account_id, job.owner_key, job.school_id))
    if owner is None:
        raise _missing()
    # A work grant is not a grant to read the owner's attachments or source tree.
    context = await _work_context(db, _actor(owner), artifact, job, historical=True, allow_retired_origin=True)
    retained = await _job_is_retained(db, job.id)
    is_owner = job.owner_key == actor.owner_key and job.account_id == actor.account_id
    return artifact, job, context, retained, is_owner


async def get_visual_work(database: Database, actor: Actor, version_id: str) -> dict[str, Any]:
    async with _transaction(database, write=False) as db:
        artifact, job, context, retained, is_owner = await _visible_work(db, actor, version_id)
        stale = bool(context and context["stale"])
        entry = _code_file(artifact)
        return {
            "versionId": artifact.id,
            "jobId": job.id,
            "title": artifact.title,
            "revision": _view(job)["revision"],
            "lesson": _definition(artifact),
            "isOriginal": context is not None,
            "superseded": stale,
            **(
                {"problemRef": _problem_ref(context), "originalFacts": _public_facts(context, "facts")}
                if context is not None and is_owner and retained
                else {}
            ),
            "canShare": is_owner and retained and not stale,
            **({"code": {"workId": entry["workId"], "canReadSource": is_owner and retained,
                         **({"parentVersionId": entry["parentVersionId"]} if is_owner and entry.get("parentVersionId") else {})}}
               if entry and retained and not stale else {}),
            "createdAt": iso_utc(artifact.created_at),
        }


async def get_visual_source(database: Database, actor: Actor, version_id: str) -> dict[str, Any]:
    async with _transaction(database, write=False) as db:
        await _authorized(db, actor)
        artifact, job = await _owned_work(db, actor, version_id)
        await _work_context(db, actor, artifact, job, historical=True, allow_retired_origin=True)
        entry = _code_file(artifact)
        if not entry or not await _job_is_retained(db, job.id):
            raise _missing()
        sha = visual_code.source_hash(entry["files"])
        if sha != entry["build"].get("sourceSha256"):
            raise _source_unavailable()
        return {"workId": entry["workId"], "sourceSha256": sha, "files": entry["files"],
                **({"parentVersionId": entry["parentVersionId"]} if entry.get("parentVersionId") else {})}


async def _visible_code_bundle(db: AsyncSession, actor: Actor, version_id: str) -> dict[str, Any]:
    artifact, job, context, retained, _ = await _visible_work(db, actor, version_id)
    entry = _code_file(artifact)
    if not entry or not retained or context and context["stale"]:
        raise _missing()
    try:
        build = visual_code.checked_bundle(entry["build"], visual_code.source_hash(entry["files"]))
        proof = (job.validation_json or {}).get("codeArtifact") or {}
        binding = proof.get("binding", {})
        definition = _definition(artifact)
        if not proof.get("passed") or any(binding.get(key) != val for key, val in {
            "definitionSha256": artifact.sha256, "framesSha256": canonical_digest(definition["engine"]),
            "sourceSha256": build["sourceSha256"], "bundleSha256": build["bundleSha256"],
            "jobId": job.id, "leaseEpoch": job.lease_epoch,
        }.items()):
            raise _missing()
    except (ApiError, AttributeError, KeyError):
        raise _missing() from None
    return {key: build[key] for key in ("bundleBase64", "bundleSha256")}


async def authorize_code_playback(database: Database, actor: Actor, version_id: str) -> str:
    async with _transaction(database, write=False) as db:
        return (await _visible_code_bundle(db, actor, version_id))["bundleSha256"]


async def read_code_playback(database: Database, claim: dict[str, Any]) -> dict[str, Any]:
    async with _transaction(database, write=False) as db:
        row = await db.scalar(select(AuthUser).where(AuthUser.id == claim["id"]))
        if row is None or visual_code.account_scope(_actor(row)) != claim["scope"]:
            raise _missing()
        bundle = await _visible_code_bundle(db, _actor(row), claim["v"])
        if bundle["bundleSha256"] != claim["b"]:
            raise _missing()
        return bundle


async def grant_visual_work(
    database: Database,
    actor: Actor,
    version_id: str,
    *,
    account_id: str,
    expires_at: datetime,
) -> dict[str, Any]:
    now = datetime.now(UTC)
    if (
        not isinstance(account_id, str)
        or not _ID.fullmatch(account_id)
        or account_id == actor.account_id
        or not isinstance(expires_at, datetime)
        or expires_at.tzinfo is None
        or not now < expires_at <= now + timedelta(days=30)
    ):
        raise _bad()
    async with _transaction(database) as db:
        await _authorized(db, actor)
        artifact, job = await _owned_work(db, actor, version_id, lock=True)
        context = await _work_context(db, actor, artifact, job, historical=True)
        if context is not None and context["stale"]:
            raise _changed()
        target = await db.scalar(_principal(account_id, AuthUser.owner_key, actor.school_id, author=False))
        if target is None:
            raise _missing()
        previous = await db.scalar(
            select(Grant)
            .where(
                Grant.version_id == version_id,
                Grant.account_id == target.id,
                Grant.owner_key == target.owner_key,
                Grant.school_id == actor.school_id,
                Grant.revoked_at.is_(None),
                Grant.expires_at > _clock(db),
            )
            .with_for_update()
        )
        if previous is not None:
            if as_utc(previous.expires_at) == expires_at:
                return _grant_view(previous)
            previous.revoked_at = now
        grant = Grant(
            id=f"vgrant_{uuid4().hex}",
            version_id=version_id,
            school_id=actor.school_id,
            account_id=target.id,
            owner_key=target.owner_key,
            expires_at=expires_at.astimezone(UTC),
        )
        db.add(grant)
        return _grant_view(grant)


async def list_visual_grants(database: Database, actor: Actor, version_id: str) -> list[dict[str, Any]]:
    async with _transaction(database, write=False) as db:
        await _authorized(db, actor)
        await _owned_work(db, actor, version_id)
        return [
            _grant_view(g)
            for g in await db.scalars(
                select(Grant)
                .where(Grant.version_id == version_id)
                .order_by(Grant.created_at.desc(), Grant.id)
            )
        ]


async def revoke_visual_grant(database: Database, actor: Actor, version_id: str, grant_id: str) -> None:
    async with _transaction(database) as db:
        await _authorized(db, actor)
        await _owned_work(db, actor, version_id, lock=True)
        grant = await db.scalar(
            select(Grant).where(Grant.id == grant_id, Grant.version_id == version_id).with_for_update()
        )
        if grant is None:
            raise _missing()
        if grant.revoked_at is None:
            grant.revoked_at = datetime.now(UTC)
