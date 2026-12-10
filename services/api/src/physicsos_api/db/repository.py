from __future__ import annotations

import hashlib
import json
from collections.abc import Awaitable, Callable
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from uuid import uuid4

from sqlalchemy import Interval, and_, case, delete, func, literal, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from physicsos_api.agent.context_budget import (
    AUTOMATIC_CONTEXT_STRATEGY,
    count_context_tokens,
    history_budget_tokens,
)
from physicsos_api.agent.context_history_models import AgentContextCompaction
from physicsos_api.agent.pi_contract import (
    EXAM_SOURCE_PIN,
    PI_DIALOGUE_TEXT_ONLY,
    PI_GRAPH,
    PI_GRAPH_V2,
    PI_GRAPH_V4,
    PI_GRAPH_V5,
    PI_GRAPHS,
    PI_TEACHING_POLICY,
)
from physicsos_api.agent.turn_router import (
    TeachingFeatures,
    TurnRoute,
    explicit_public_search_intent,
    original_intent,
    public_search_intent,
    requires_legacy_tools,
    select_exam_original,
    select_public_search,
    select_turn,
)
from physicsos_api.conversations import problems
from physicsos_api.conversations.exam_references import (
    ORIGINAL_CARD,
    ORIGINAL_EVENT,
    ORIGINAL_RESULT,
    ORIGINAL_STEP,
    exam_sources,
    parse_original,
)
from physicsos_api.conversations.problem_models import ProblemSceneSource
from physicsos_api.conversations.pubsub import AGENT_RUNS_CHANNEL, SESSION_EVENTS_CHANNEL, emit_pg_notify
from physicsos_api.conversations.timeline import retained_prompt, visible_event
from physicsos_api.core.errors import ApiError
from physicsos_api.db.models import (
    AgentAttachment,
    AgentEvent,
    AgentOutbox,
    AgentRun,
    AgentScene,
    AgentSession,
    AgentSessionRewind,
    AgentStepReceipt,
)
from physicsos_api.schemas import (
    Actor,
    AgentRequest,
    ExistingProblemRef,
    NewProblemRef,
    RunReceipt,
    RunStatus,
    SessionEvent,
    SessionRewindInput,
    SessionSummary,
)

_DEFAULT_TEACHING_FEATURES = TeachingFeatures()


class RunConflict(Exception):
    """An idempotency key or run transition was reused with conflicting input."""


class LeaseLost(Exception):
    """A worker no longer owns the current, unexpired run lease."""


class SessionNotFound(Exception):
    """The authenticated owner does not have access to this session."""


@dataclass(frozen=True, slots=True)
class ClaimedRun:
    run_id: str
    account_id: str
    owner_key: str
    school_id: str
    role: str
    session_id: str
    request_id: str
    graph_name: str
    input_sha256: str
    cursor: str
    step_index: int
    created_at: datetime
    lease_epoch: int
    lease_owner: str
    lease_until: datetime
    state: dict[str, Any]
    workflow_state: dict[str, Any] | None


def canonical_digest(value: object) -> str:
    encoded = json.dumps(
        value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":")
    ).encode()
    return hashlib.sha256(encoded).hexdigest()


class RunRepository:
    """PostgreSQL authority for session/run identity, receipts, events and outbox."""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session
        self.interrupted_run_ids: list[str] = []
        # None means no new run was committed; False means a background run was committed.
        self.admitted_in_process: bool | None = None

    def _lease_clock(self) -> Any:
        if self.session.get_bind().dialect.name == "sqlite":
            return func.current_timestamp()
        return func.clock_timestamp()

    def _lease_deadline(self, seconds: int) -> Any:
        if not 1 <= seconds <= 300:
            raise ValueError("lease_seconds must be between 1 and 300")
        if self.session.get_bind().dialect.name == "sqlite":
            return func.datetime("now", f"+{seconds} seconds")
        return self._lease_clock() + literal(timedelta(seconds=seconds), type_=Interval())

    async def create_session(
        self,
        actor: Actor,
        title: str = "新对话",
        *,
        mode: str = "tutor",
        workspace_id: str | None = None,
        model_id: str | None = None,
        parent_session_id: str | None = None,
        legacy_summary: str | None = None,
        commit: bool = True,
    ) -> str:
        if not commit and not self.session.in_transaction():
            raise RuntimeError("session creation requires a caller transaction")
        session_id = str(uuid4())
        async with self.session.begin() if commit else nullcontext():
            self.session.add(
                AgentSession(
                    id=session_id,
                    account_id=actor.account_id,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    title=title.strip()[:512] or "新对话",
                    status="active",
                    archived=False,
                    workspace_id=workspace_id,
                    mode=mode[:32] or "tutor",
                    model_id=model_id,
                    parent_session_id=parent_session_id,
                    legacy_summary=legacy_summary,
                    next_seq=0,
                )
            )
            await self.session.flush()
        return session_id

    async def enqueue(
        self,
        actor: Actor,
        request: AgentRequest,
        graph_name: str,
        *,
        in_process: bool | Callable[[], bool] = False,
        pi_collision_enabled: bool = False,
        context_history_enabled: bool = False,
        pi_dialogue_enabled: bool = False,
        pi_author_enabled: bool = False,
        pi_goals_enabled: bool = False,
        teaching_features: TeachingFeatures = _DEFAULT_TEACHING_FEATURES,
        validate_admission: Callable[[AgentSession, bool, bool], str | None] | None = None,
        scheduled_study: bool = False,
        commit: bool = True,
    ) -> RunReceipt:
        if not commit and not self.session.in_transaction():
            raise RuntimeError("enqueue requires a caller transaction")
        payload = request.model_dump(mode="json", by_alias=True)
        # Preserve the current digest format for new runs and existing candidate runs.
        if request.problem_ref is None:
            payload.pop("problemRef", None)
        if request.memory_mode == "auto":
            payload.pop("memoryMode", None)
        if request.timeline_revision is None:
            payload.pop("timelineRevision", None)
        if request.exam_source_event_id is None:
            payload.pop("examSourceEventId", None)
        for context_item in payload.get("contextItems", ()):
            if context_item.get("memoryVersion") is None:
                context_item.pop("memoryVersion", None)
        digest = canonical_digest(payload)

        def matches_digest(stored: str) -> bool:
            if stored == digest:
                return True
            if (
                request.context_window_tokens is not None or request.problem_ref is not None
                or request.memory_mode != "auto"
                or any(item.memory_version is not None for item in request.context_items)
            ):
                return False
            # The 0008 live image dumped all other aliases, defaults and nulls.
            live_payload = {k: v for k, v in payload.items() if k != "contextWindowTokens"}
            return stored == canonical_digest(live_payload)

        self.interrupted_run_ids = []
        self.admitted_in_process = None
        try:
            async with self.session.begin() if commit else nullcontext():
                session = await problems.lock_problem_session(self.session, actor, request.session_id)
                if session is None:
                    raise SessionNotFound("session is unavailable")
                existing = await self.session.scalar(
                    select(AgentRun)
                    .where(
                        AgentRun.account_id == actor.account_id,
                        AgentRun.session_id == request.session_id,
                        AgentRun.request_id == request.request_id,
                    )
                    .with_for_update()
                )
                if existing is not None:
                    if not matches_digest(existing.input_sha256):
                        raise RunConflict("requestId was already used with different input")
                    await problems.authorized_run_problem(self.session, actor, session.id, existing.id)
                    return self._receipt(existing)

                if (request.timeline_revision or 0) != session.timeline_revision:
                    raise ApiError("SESSION_TIMELINE_CHANGED", 409, "会话已回溯，请刷新后重试。")
                exam = None if scheduled_study else original_intent(request, teaching_features)
                if (
                    exam is not None
                    and not exam.followup
                    and request.search_enabled
                    and teaching_features.public_search
                ):
                    from physicsos_api.papers.models import OriginalStatus, PaperOriginalRevision

                    has_approved = await self.session.scalar(
                        select(PaperOriginalRevision.source_id)
                        .where(
                            PaperOriginalRevision.school_id == actor.school_id,
                            PaperOriginalRevision.status == OriginalStatus.APPROVED,
                        )
                        .limit(1)
                    )
                    if has_approved is None:
                        # Fall back to Pi-driven public search + page reading when no approved originals exist.
                        exam = None
                search_only = not scheduled_study and exam is None and public_search_intent(
                    request, teaching_features, workspace=session.workspace_id,
                )
                admitted_model_id = None
                admission_validated = False
                if not (pi_goals_enabled or search_only or exam) and validate_admission is not None:
                    admitted_model_id = validate_admission(session, False, False)
                    admission_validated = True
                in_process = in_process() if callable(in_process) else in_process
                run_id = str(uuid4())
                problem_request = request
                if request.scene_id is not None and request.scene_revision is not None:
                    if session.timeline_revision and not await self._scene_retained(
                        session.id, actor.account_id, request.scene_id, request.scene_revision
                    ):
                        raise ApiError("SESSION_TIMELINE_CHANGED", 409, "此场景不在当前会话时间线中。")
                    original = await problems.scene_problem_stamp(
                        self.session, actor, session.id, request.scene_id, request.scene_revision
                    )
                    if original:
                        ref = original["problemRef"]
                        selected = request.problem_ref
                        if original["superseded"] or (
                            selected is not None
                            and (
                                not isinstance(selected, ExistingProblemRef)
                                or selected.problem_id != ref["problemId"]
                                or selected.revision not in (None, ref["revision"])
                            )
                        ):
                            raise problems.ProblemError(
                                "PROBLEM_REVISION_CONFLICT",
                                409,
                                "场景与当前原题版本不符，请按当前题面重新求解。",
                            )
                        problem_request = request.model_copy(
                            update={
                                "problem_ref": ExistingProblemRef(
                                    problem_id=ref["problemId"], revision=ref["revision"]
                                )
                            }
                        )
                # An authored exercise brief is not an original problem, even when it names quantities.
                admission = None if scheduled_study else await problems.prepare_problem(
                    self.session, actor, session, problem_request, run_id
                )
                if search_only and admission is not None and not explicit_public_search_intent(
                    request, teaching_features
                ):
                    search_only = False
                goals = False
                if pi_goals_enabled and not (scheduled_study or search_only or exam):
                    from physicsos_api.agent.physics_goal_turn import goal_candidate

                    goals = goal_candidate(request, admission.version.stem if admission else request.content)
                    if goals and admission is None and problem_request.problem_ref is None:
                        admission = await problems.prepare_problem(
                            self.session, actor, session,
                            problem_request.model_copy(update={"problem_ref": NewProblemRef(new=True)}), run_id,
                        )
                    goals = goals and admission is not None
                exam_pin = None
                if exam is not None:
                    route = select_exam_original(
                        request, exam, workspace=session.workspace_id, bound=admission is not None,
                        web_enabled=teaching_features.public_search,
                    )
                    if exam.followup:
                        before = session.next_seq + 1
                        source = await exam_sources(
                            self.session, actor, session.id, before_seq=before,
                            event_id=request.exam_source_event_id,
                        )
                        if source is not None:
                            exam_pin = source.pin(before).model_dump(mode="json", by_alias=True)
                        elif request.exam_source_event_id is not None:
                            raise ApiError("EXAM_SOURCE_CHANGED", 409, "该来源在当前对话中已不可用。")
                elif search_only:
                    route = select_public_search(request, workspace=session.workspace_id, bound=admission is not None)
                elif goals:
                    route = TurnRoute(PI_GRAPH_V5)
                else:
                    route = select_turn(
                        request, graph_name, role=actor.role, workspace=session.workspace_id, admission=admission,
                        collision=pi_collision_enabled, dialogue=pi_dialogue_enabled, author=pi_author_enabled,
                        history=context_history_enabled, features=teaching_features, scheduled_study=scheduled_study,
                    )
                command = None
                if route.teaching is not None and not scheduled_study:
                    from physicsos_api.agent.memory_turn import memory_command

                    command = memory_command(request.content, request.slash_command)
                    if (search_only or exam or command is None) and await requires_legacy_tools(
                        self.session, actor, request.content, session.workspace_id
                    ):
                        if exam:
                            raise ApiError(
                                "EXAM_SOURCE_NOT_ALLOWED", 422, "请在不需要其他工具的独立对话中查看原题。",
                            )
                        if search_only:
                            if explicit_public_search_intent(request, teaching_features):
                                raise ApiError(
                                    "PUBLIC_SEARCH_NOT_ALLOWED", 422, "当前对话需要其他工具，不能同时检索公开网页。",
                                )
                            search_only = False
                        route = TurnRoute(graph_name)
                if not goals and not admission_validated and validate_admission is not None:
                    # V5 runs without a model. Validate only after pinning the route for other turns.
                    admitted_model_id = validate_admission(session, search_only, exam is not None)
                automatic_budget = (
                    route.snapshot
                    and request.context_window_tokens is None
                    and admission is None
                    and not session.is_legacy_archive
                    and request.project_id in (None, session.workspace_id)
                    and not (
                        scheduled_study or request.problem_ref or request.attachments or request.scene_id
                        or request.context_items or request.active_skill_ids
                        or request.slash_command or request.content.startswith("/")
                    )
                    and (
                        (route.graph == PI_GRAPH_V2 and route.text_only and session.workspace_id is None)
                        or (
                            route.graph == PI_GRAPH_V4 and command is None and route.teaching is not None
                            and not any(route.teaching.get(k) for k in (
                                "lookup", "publicSearch", "physics", "work", "examOriginal",
                            ))
                        )
                    )
                )
                if route.graph != PI_GRAPH_V4 and any(item.kind == "memory" for item in request.context_items):
                    raise ApiError("CONTEXT_MEMORY_UNSUPPORTED", 422, "当前对话路径不支持引用记忆，请移除引用后重试。")
                if request.interrupt:
                    pending = await self.session.scalars(
                        select(AgentRun)
                        .where(
                            AgentRun.session_id == session.id,
                            AgentRun.account_id == actor.account_id,
                            AgentRun.status.in_(
                                (RunStatus.RUNNING.value, RunStatus.QUEUED.value, RunStatus.WAITING.value)
                            ),
                        )
                        .order_by(AgentRun.id)
                        .with_for_update()
                    )
                    for pending_run in pending:
                        await self._cancel_locked(session, pending_run)
                        self.interrupted_run_ids.append(pending_run.id)
                sequence = session.next_seq + 1
                event_id = str(uuid4())
                run = AgentRun(
                    id=run_id,
                    account_id=actor.account_id,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    role=actor.role,
                    session_id=request.session_id,
                    request_id=request.request_id,
                    graph_name=route.graph,
                    input_sha256=digest,
                    status=RunStatus.QUEUED.value,
                    cursor="accepted",
                    state_json={
                        "mode": request.mode,
                        "scene_id": request.scene_id,
                        "scene_revision": request.scene_revision,
                        "attachment_ids": list(request.attachments),
                        "model_id": admitted_model_id or request.model_id or session.model_id,
                        **({"timeline_revision": session.timeline_revision} if session.timeline_revision else {}),
                        "search_enabled": bool(request.search_enabled),
                        "context_scope": request.context_scope,
                        **({"memory_mode": "off"} if request.memory_mode == "off" else {}),
                        **(
                            {"context_window_tokens": request.context_window_tokens}
                            if request.context_window_tokens is not None
                            else {}
                        ),
                        "autonomy_mode": request.autonomy_mode,
                        "reasoning_effort": request.reasoning_effort,
                        **({"scheduled_study": True} if scheduled_study else {}),
                        **({"slash_command": request.slash_command} if request.slash_command else {}),
                        **(
                            {"active_skill_ids": list(request.active_skill_ids)}
                            if request.active_skill_ids
                            else {}
                        ),
                        **({"project_id": request.project_id} if request.project_id else {}),
                        **(
                            {
                                "context_items": payload["contextItems"]
                            }
                            if request.context_items
                            else {}
                        ),
                        **({"in_process": True} if in_process else {}),
                        **({PI_DIALOGUE_TEXT_ONLY: True} if route.text_only else {}),
                        **({"context_policy": "snapshot-v1"} if route.snapshot else {}),
                        **({"context_budget_strategy": AUTOMATIC_CONTEXT_STRATEGY} if automatic_budget else {}),
                        **({PI_TEACHING_POLICY: route.teaching} if route.teaching is not None else {}),
                        **({EXAM_SOURCE_PIN: exam_pin} if exam_pin else {}),
                    },
                    lease_epoch=0,
                )
                session.next_seq = sequence
                session.updated_at = func.now()
                self.session.add(run)
                await self.session.flush()
                stamp = (
                    await problems.bind_admission(self.session, run, admission, request.context_scope)
                    if admission
                    else {}
                )
                self.session.add_all(
                    [
                        AgentEvent(
                            id=event_id,
                            run_id=run_id,
                            account_id=actor.account_id,
                            session_id=request.session_id,
                            seq=sequence,
                            event_type="user.message",
                            payload={
                                "request_id": request.request_id,
                                "content": request.content,
                                "attachments": list(request.attachments),
                                "mode": request.mode,
                                **stamp,
                            },
                        ),
                        AgentOutbox(
                            id=str(uuid4()),
                            event_id=event_id,
                            run_id=run_id,
                            message_type="agent.run.accepted",
                            payload={"run_id": run_id, "session_id": request.session_id, "seq": sequence},
                        ),
                    ]
                )
                await self.session.flush()
                if admission and admission.previous_revision is not None:
                    await problems.record_revision(
                        self.session, session, admission.version, admission.previous_revision, run_id=run_id
                    )
                await emit_pg_notify(
                    self.session,
                    SESSION_EVENTS_CHANNEL,
                    {"session_id": request.session_id, "run_id": run_id, "seq": sequence},
                )
                if not in_process:
                    await emit_pg_notify(
                        self.session,
                        AGENT_RUNS_CHANNEL,
                        {"session_id": request.session_id, "run_id": run_id},
                    )
                receipt = self._receipt(run)
            self.admitted_in_process = in_process
            return receipt
        except IntegrityError as error:
            self.interrupted_run_ids.clear()
            if not commit:
                raise
            await self.session.rollback()
            existing = await self.session.scalar(
                select(AgentRun).where(
                    AgentRun.account_id == actor.account_id,
                    AgentRun.owner_key == actor.owner_key,
                    AgentRun.school_id == actor.school_id,
                    AgentRun.session_id == request.session_id,
                    AgentRun.request_id == request.request_id,
                )
            )
            if existing is None:
                raise
            if not matches_digest(existing.input_sha256):
                raise RunConflict("requestId was already used with different input") from error
            await problems.authorized_run_problem(self.session, actor, request.session_id, existing.id)
            return self._receipt(existing)

    async def claim_next(self, worker_id: str, lease_seconds: int = 45) -> ClaimedRun | None:
        lease_deadline = self._lease_deadline(lease_seconds)
        # Give the in-process worker a 12s head start before background crash recovery.
        bind = self.session.get_bind()
        if bind is not None and bind.dialect.name == "postgresql":
            in_process_flag = AgentRun.state_json["in_process"].as_string()
            queued_ready = and_(
                AgentRun.status == RunStatus.QUEUED.value,
                or_(
                    in_process_flag.is_(None),
                    in_process_flag != "true",
                    AgentRun.created_at
                    <= self._lease_clock() - literal(timedelta(seconds=12), type_=Interval()),
                ),
            )
        else:
            queued_ready = AgentRun.status == RunStatus.QUEUED.value
        eligible_status = or_(
            queued_ready,
            and_(AgentRun.status == RunStatus.RUNNING.value, AgentRun.lease_until <= self._lease_clock()),
        )
        async with self.session.begin():
            eligible = (
                select(AgentRun.id)
                .join(AgentSession, AgentSession.id == AgentRun.session_id)
                .where(
                    eligible_status,
                    or_(~AgentRun.graph_name.startswith("physicsos.tutor.pi."), AgentRun.graph_name.in_(PI_GRAPHS)),
                    AgentSession.status == "active",
                    AgentSession.archived.is_(False),
                    or_(AgentSession.active_run_id.is_(None), AgentSession.active_run_id == AgentRun.id),
                )
                .order_by(
                    case((AgentRun.graph_name == "visualization.present", 1), else_=0),
                    AgentRun.created_at,
                    AgentRun.id,
                )
                .limit(1)
                .with_for_update(of=AgentSession, skip_locked=True)
                .scalar_subquery()
            )
            # Recheck on the locked run row. A heartbeat may have renewed it since the subquery.
            statement = (
                update(AgentRun)
                .where(AgentRun.id == eligible, eligible_status)
                .values(
                    status=RunStatus.RUNNING.value,
                    lease_owner=worker_id,
                    lease_epoch=AgentRun.lease_epoch + 1,
                    lease_until=lease_deadline,
                    updated_at=func.now(),
                )
                .returning(AgentRun)
            )
            run = (await self.session.execute(statement)).scalar_one_or_none()
            if run is None:
                return None
            session = await self.session.scalar(
                select(AgentSession).where(AgentSession.id == run.session_id).with_for_update()
            )
            if session is None or session.account_id != run.account_id:
                raise SessionNotFound("run session is unavailable")
            session.active_run_id = run.id
            session.updated_at = func.now()
            await self.session.flush()
            lease_until = run.lease_until
            if lease_until is None:
                raise LeaseLost("database did not return the claimed lease")
            return ClaimedRun(
                run_id=run.id,
                account_id=run.account_id,
                owner_key=run.owner_key,
                school_id=run.school_id,
                role=run.role,
                session_id=run.session_id,
                request_id=run.request_id,
                graph_name=run.graph_name,
                input_sha256=run.input_sha256,
                cursor=run.cursor,
                step_index=run.step_index,
                created_at=run.created_at,
                lease_epoch=run.lease_epoch,
                lease_owner=worker_id,
                lease_until=lease_until,
                state=dict(run.state_json),
                workflow_state=run.workflow_state_json,
            )

    async def _scene_retained(
        self, session_id: str, account_id: str, scene_id: str, revision: int
    ) -> bool:
        return await self.session.scalar(select(AgentEvent.id).where(
            AgentEvent.session_id == session_id, AgentEvent.account_id == account_id,
            AgentEvent.payload["scene"]["id"].as_string() == scene_id,
            AgentEvent.payload["scene"]["revision"].as_integer() == revision,
            visible_event(),
        ).limit(1)) is not None

    async def load_scene(
        self, actor: Actor, session_id: str, scene_id: str, revision: int
    ) -> AgentScene | None:
        owner = await self.get_session(actor, session_id)
        if owner is None or (owner.timeline_revision and not await self._scene_retained(
            session_id, actor.account_id, scene_id, revision,
        )):
            return None
        try:
            stamp = await problems.scene_problem_stamp(self.session, actor, session_id, scene_id, revision)
        except problems.ProblemAccessDenied:
            return None
        if stamp.get("superseded"):
            return None
        return await self.session.scalar(
            select(AgentScene)
            .join(AgentSession, AgentSession.id == AgentScene.session_id)
            .where(
                AgentScene.session_id == session_id,
                AgentScene.scene_id == scene_id,
                AgentScene.revision == revision,
                AgentSession.account_id == actor.account_id,
                AgentSession.owner_key == actor.owner_key,
                AgentSession.school_id == actor.school_id,
            )
        )

    async def _store_scene(self, session_id: str, snapshot: dict[str, Any]) -> None:
        scene_id = snapshot.get("id")
        revision = snapshot.get("revision")
        if not isinstance(scene_id, str) or not 1 <= len(scene_id) <= 200:
            raise RunConflict("physics runtime returned an invalid scene ID")
        if type(revision) is not int or not 0 <= revision <= 2_147_483_647:
            raise RunConflict("physics runtime returned an invalid scene revision")
        digest = canonical_digest(snapshot)
        existing = await self.session.get(AgentScene, (session_id, scene_id, revision))
        if existing is not None:
            if existing.sha256 != digest:
                raise RunConflict("the scene revision already has different contents")
            return
        self.session.add(
            AgentScene(
                session_id=session_id, scene_id=scene_id, revision=revision, sha256=digest, snapshot=snapshot
            )
        )

    async def load_user_input(self, run_id: str, account_id: str) -> dict[str, Any]:
        event = await self.session.scalar(
            select(AgentEvent).where(
                AgentEvent.run_id == run_id,
                AgentEvent.account_id == account_id,
                AgentEvent.event_type == "user.message",
                visible_event(),
            )
        )
        if event is None:
            raise RunConflict("accepted input event is missing")
        return dict(event.payload)

    async def recent_dialogue(
        self,
        claim: ClaimedRun,
        *,
        scope: str = "auto",
        context_window_tokens: int | None = None,
        current_text: str = "",
        image_count: int = 0,
        max_output_tokens: int = 4_096,
    ) -> list[tuple[str, str | None]]:
        """Read recent turns within the requested context window and same conversation."""
        if scope == "single":
            return []
        turn_limit = 20 if scope == "full" else 8
        remaining_bytes = 48_000 if scope == "full" else 16_000
        remaining_tokens: int | None = None
        if context_window_tokens is not None:
            remaining_tokens = history_budget_tokens(
                context_window_tokens=context_window_tokens,
                max_output_tokens=max_output_tokens,
                current_text=current_text,
                image_count=image_count,
            )
            if remaining_tokens <= 0:
                return []
            if scope == "full":
                turn_limit = min(500, max(20, remaining_tokens // 32))
        prompt = aliased(AgentEvent)
        answer = aliased(AgentEvent)
        current_seq = (
            select(AgentEvent.seq)
            .where(AgentEvent.run_id == claim.run_id, AgentEvent.event_type == "user.message", visible_event())
            .scalar_subquery()
        )
        statement = (
            select(prompt.payload, answer.payload)
            .select_from(AgentRun)
            .join(prompt, prompt.run_id == AgentRun.id)
            .join(answer, answer.run_id == AgentRun.id)
            .where(
                AgentRun.session_id == claim.session_id,
                AgentRun.account_id == claim.account_id,
                AgentRun.owner_key == claim.owner_key,
                AgentRun.school_id == claim.school_id,
                AgentRun.status == RunStatus.COMPLETED.value,
                prompt.event_type == "user.message",
                prompt.seq < current_seq,
                answer.seq < current_seq,
                answer.event_type == "assistant.message",
                visible_event(prompt),
                visible_event(answer),
            )
            .order_by(prompt.seq.desc())
            .limit(turn_limit)
        )
        rows = (await self.session.execute(statement)).tuples().all()
        turns: list[tuple[str, str | None]] = []
        problem_ref = claim.state.get("problem_ref")
        if problem_ref:
            bound = await problems.authorized_run_problem(
                self.session, self._claim_actor(claim), claim.session_id, claim.run_id
            )
            if bound is None or bound.stale:
                return []
        if claim.state.get("timeline_revision") and not problem_ref:
            retained = await retained_prompt(self.session, claim.session_id, claim.account_id, current_seq)
            if retained is not None:
                text = retained.payload["content"]
                size = count_context_tokens(text) + 8
                if len(text.encode()) <= remaining_bytes and (remaining_tokens is None or size <= remaining_tokens):
                    turns.append((text, None))
                    remaining_bytes -= len(text.encode())
                    if remaining_tokens is not None:
                        remaining_tokens -= size
        for prompt_data, answer_data in rows:
            if prompt_data.get("problemRef") != problem_ref or answer_data.get("problemRef") != problem_ref:
                continue
            if answer_data.get("sourceRefs") or (prompt_data.get("attachments") and not problem_ref):
                continue
            if answer_data.get("memoryAction") or answer_data.get("recalledMemories") or any(
                isinstance(artifact, dict) and artifact.get("kind") == "memory_saved"
                for artifact in answer_data.get("artifacts", []) or []
            ):
                continue
            question, response = prompt_data.get("content"), answer_data.get("content")
            if not isinstance(question, str) or not isinstance(response, str):
                continue
            size = len(question.encode()) + len(response.encode())
            if remaining_tokens is not None:
                turn_tokens = count_context_tokens(question) + count_context_tokens(response) + 8
                if turn_tokens > remaining_tokens:
                    break
                turns.append((question, response))
                remaining_tokens -= turn_tokens
            else:
                if size > remaining_bytes:
                    continue
                turns.append((question, response))
                remaining_bytes -= size
        return list(reversed(turns))

    async def load_session_context_excerpt(self, actor: Actor, ref_session_id: str) -> str | None:
        """Load a bounded excerpt of another conversation owned by the same actor."""
        sess = await self.session.scalar(
            select(AgentSession).where(
                AgentSession.id == ref_session_id,
                AgentSession.account_id == actor.account_id,
                AgentSession.owner_key == actor.owner_key,
                AgentSession.school_id == actor.school_id,
            )
        )
        if sess is None:
            return None
        rows = list(
            (
                await self.session.scalars(
                    select(AgentEvent)
                    .where(
                        AgentEvent.session_id == ref_session_id,
                        AgentEvent.account_id == actor.account_id,
                        AgentEvent.event_type.in_(("user.message", "assistant.message")),
                        visible_event(),
                    )
                    .order_by(AgentEvent.seq.desc())
                    .limit(6)
                )
            ).all()
        )
        parts: list[str] = []
        if sess.compaction_summary:
            parts.append(f"摘要：{sess.compaction_summary[:600]}")
        for ev in reversed(rows):
            if any(ev.payload.get(key) for key in ("problemRef", "sourceRefs", "attachments", "memoryAction", "recalledMemories")):
                continue
            text = ev.payload.get("content")
            if isinstance(text, str) and text.strip():
                who = "用户" if ev.event_type == "user.message" else "助教"
                parts.append(f"{who}：{text.strip()[:300]}")
        return "\n".join(parts)[:1_600] if parts else None

    async def begin_model_step(self, claim: ClaimedRun, operation_id: str) -> None:
        """Record an external call intent before sending it. A reclaim can identify an unknown outcome."""
        async with self.session.begin():
            run = await self.session.scalar(
                select(AgentRun)
                .where(
                    AgentRun.id == claim.run_id,
                    AgentRun.status == RunStatus.RUNNING.value,
                    AgentRun.lease_owner == claim.lease_owner,
                    AgentRun.lease_epoch == claim.lease_epoch,
                    AgentRun.lease_until > self._lease_clock(),
                    AgentRun.cursor == claim.cursor,
                    AgentRun.step_index == claim.step_index,
                )
                .with_for_update()
            )
            if run is None:
                raise LeaseLost("worker no longer owns the current step")
            if "pending_model_step" in run.state_json:
                raise RunConflict("the outcome of this model call is unknown")
            run.state_json = {**run.state_json, "pending_model_step": operation_id}

    @staticmethod
    def _claim_actor(run: ClaimedRun | AgentRun) -> Actor:
        return Actor(
            account_id=run.account_id,
            owner_key=run.owner_key,
            school_id=run.school_id,
            role=run.role,
            username=run.owner_key.split(":")[-1] or run.account_id,
        )

    async def commit_step(
        self,
        *,
        run_id: str,
        worker_id: str,
        lease_epoch: int,
        expected_cursor: str,
        expected_step: int,
        step_key: str,
        operation_id: str,
        input_sha256: str,
        output: dict[str, Any],
        next_cursor: str,
        event_type: str,
        event_payload: dict[str, Any],
        workflow_state: dict[str, Any],
        scene_snapshot: dict[str, Any] | None = None,
        terminal_status: RunStatus | None = None,
        validate_publication: Callable[[AsyncSession], Awaitable[None]] | None = None,
    ) -> AgentStepReceipt:
        async with self.session.begin():
            if self.session.get_bind().dialect.name == "sqlite":
                await self.session.execute(
                    update(AgentSession)
                    .where(
                        AgentSession.id
                        == select(AgentRun.session_id).where(AgentRun.id == run_id).scalar_subquery()
                    )
                    .values(next_seq=AgentSession.next_seq, updated_at=AgentSession.updated_at)
                )
            identity = await self.session.execute(
                select(AgentRun.session_id, AgentRun.account_id).where(AgentRun.id == run_id)
            )
            row = identity.one_or_none()
            if row is None:
                raise RunConflict("run no longer exists")
            session_id, account_id = row
            session = await self.session.scalar(
                select(AgentSession)
                .where(AgentSession.id == session_id, AgentSession.account_id == account_id)
                .with_for_update()
            )
            run = await self.session.scalar(select(AgentRun).where(AgentRun.id == run_id).with_for_update())
            if session is None or run is None:
                raise RunConflict("run session no longer exists")
            bound = await problems.authorized_run_problem(
                self.session, self._claim_actor(run), session_id, run_id, lock=True
            )
            if (run.graph_name in (PI_GRAPH, PI_GRAPH_V5) and bound is None) or (
                run.graph_name in (PI_GRAPH, PI_GRAPH_V4, PI_GRAPH_V5) and bound is not None and bound.stale
            ):
                raise problems.ProblemError("PROBLEM_SOURCE_CHANGED", 409, "原题版本已变更。")
            if run.graph_name == "visualization.present":
                from physicsos_api.generation.visual_jobs import authorize_visual_presentation

                await authorize_visual_presentation(self.session, self._claim_actor(run), run)
            existing = await self.session.scalar(
                select(AgentStepReceipt).where(
                    AgentStepReceipt.run_id == run_id,
                    AgentStepReceipt.step_key == step_key,
                )
            )
            if existing is not None:
                if existing.input_sha256 != input_sha256 or existing.operation_id != operation_id:
                    raise RunConflict("logical step receipt conflicts with the retry")
                return existing
            if (
                run.status != RunStatus.RUNNING.value
                or run.lease_owner != worker_id
                or run.state_json.get("timeline_revision", 0) != session.timeline_revision
                or run.lease_epoch != lease_epoch
                or run.cursor != expected_cursor
                or run.step_index != expected_step
                or session.active_run_id != run.id
            ):
                raise LeaseLost("worker no longer owns the run")
            live_lease = await self.session.scalar(
                select(AgentRun.id).where(AgentRun.id == run_id, AgentRun.lease_until > self._lease_clock())
            )
            if live_lease is None:
                raise LeaseLost("run lease expired")
            if validate_publication is not None:
                await validate_publication(self.session)
                if await self.session.scalar(
                    select(AgentRun.id).where(AgentRun.id == run_id, AgentRun.lease_until > self._lease_clock())
                ) is None:
                    raise LeaseLost("run lease expired during publication checks")

            # Never trust a model/worker supplied binding. Its outputs belong to the admission-time revision.
            internal = {"problemRef", "superseded", ORIGINAL_CARD, ORIGINAL_RESULT, ORIGINAL_STEP, ORIGINAL_EVENT}
            event_payload = {k: v for k, v in event_payload.items() if k not in internal}
            event_id = str(uuid4())
            if run.graph_name == PI_GRAPH_V4 and step_key == "pi.final" and ORIGINAL_RESULT in output:
                ref = parse_original(output[ORIGINAL_RESULT])
                if (
                    ref is None or event_type != "assistant.message"
                    or terminal_status != RunStatus.COMPLETED or bound is not None
                ):
                    raise RunConflict("invalid original publication")
                # Older APIs replay the stored payload verbatim. The source binding is private.
                event_payload[ORIGINAL_CARD] = {"version": 1, "kind": ref.kind, "status": "unavailable"}
                output = {**output, ORIGINAL_EVENT: event_id}
            if bound:
                event_payload.update(bound.stamp())

            if scene_snapshot is not None:
                await self._store_scene(run.session_id, scene_snapshot)
                if bound:
                    await self.session.flush()
                    key = (session_id, scene_snapshot["id"], scene_snapshot["revision"], run_id)
                    if await self.session.get(ProblemSceneSource, key) is None:
                        self.session.add(
                            ProblemSceneSource(
                                session_id=session_id, scene_id=key[1], scene_revision=key[2], run_id=run_id
                            )
                        )
            receipt = AgentStepReceipt(
                id=str(uuid4()),
                run_id=run_id,
                step_key=step_key,
                operation_id=operation_id,
                input_sha256=input_sha256,
                result=output,
            )
            run.cursor = next_cursor
            run.step_index += 1
            run.state_json = {
                key: value for key, value in run.state_json.items() if key != "pending_model_step"
            }
            run.workflow_state_json = workflow_state if terminal_status is None else None
            run.updated_at = func.now()
            session.next_seq += 1
            session.updated_at = func.now()
            run.lease_owner = None
            run.lease_until = None
            if terminal_status is not None:
                run.status = terminal_status.value
                run.completed_at = func.now()
                session.active_run_id = None
            else:
                run.status = RunStatus.QUEUED.value
                session.active_run_id = run.id
            self.session.add_all(
                [
                    receipt,
                    AgentEvent(
                        id=event_id,
                        run_id=run_id,
                        account_id=run.account_id,
                        session_id=run.session_id,
                        seq=session.next_seq,
                        event_type=event_type,
                        payload=event_payload,
                    ),
                    AgentOutbox(
                        id=str(uuid4()),
                        event_id=event_id,
                        run_id=run_id,
                        message_type="agent.event.committed",
                        payload={
                            "session_id": run.session_id,
                            "run_id": run_id,
                            "seq": session.next_seq,
                            "event_id": event_id,
                        },
                    ),
                ]
            )
            await self.session.flush()
            await emit_pg_notify(
                self.session,
                SESSION_EVENTS_CHANNEL,
                {"session_id": run.session_id, "run_id": run_id, "seq": session.next_seq},
            )
        return receipt

    async def fail_run(
        self,
        run_id: str,
        worker_id: str,
        lease_epoch: int,
        code: str,
    ) -> bool:
        async with self.session.begin():
            identity = await self.session.execute(
                select(AgentRun.session_id, AgentRun.account_id).where(AgentRun.id == run_id)
            )
            row = identity.one_or_none()
            if row is None:
                return False
            session_id, account_id = row
            session = await self.session.scalar(
                select(AgentSession)
                .where(AgentSession.id == session_id, AgentSession.account_id == account_id)
                .with_for_update()
            )
            run = await self.session.scalar(select(AgentRun).where(AgentRun.id == run_id).with_for_update())
            if session is None or run is None:
                return False
            live = await self.session.scalar(
                select(AgentRun.id).where(
                    AgentRun.id == run_id,
                    AgentRun.status == RunStatus.RUNNING.value,
                    AgentRun.lease_owner == worker_id,
                    AgentRun.lease_epoch == lease_epoch,
                    AgentRun.lease_until > self._lease_clock(),
                )
            )
            if live is None:
                return False
            await self._settle_interrupted_attempts(run)
            run.status = RunStatus.FAILED.value
            run.error_code = code[:100]
            run.completed_at = func.now()
            run.lease_owner = None
            run.lease_until = None
            run.updated_at = func.now()
            if session.active_run_id == run.id:
                session.active_run_id = None
            session.next_seq += 1
            event_id = str(uuid4())
            self.session.add_all(
                [
                    AgentEvent(
                        id=event_id,
                        run_id=run.id,
                        account_id=run.account_id,
                        session_id=run.session_id,
                        seq=session.next_seq,
                        event_type="run.failed",
                        payload={"request_id": run.request_id, "code": code[:100]},
                    ),
                    AgentOutbox(
                        id=str(uuid4()),
                        event_id=event_id,
                        run_id=run.id,
                        message_type="agent.event.committed",
                        payload={
                            "session_id": run.session_id,
                            "run_id": run.id,
                            "seq": session.next_seq,
                            "event_id": event_id,
                        },
                    ),
                ]
            )
            await self.session.flush()
            await emit_pg_notify(
                self.session,
                SESSION_EVENTS_CHANNEL,
                {"session_id": run.session_id, "run_id": run.id, "seq": session.next_seq},
            )
        return True

    async def _settle_interrupted_attempts(self, run: AgentRun) -> None:
        from physicsos_api.agent.model_metering import settle_interrupted_attempts

        await settle_interrupted_attempts(
            self.session,
            run_id=run.id,
            session_id=run.session_id,
            owner_key=run.owner_key,
            school_id=run.school_id,
        )

    async def renew_lease(
        self, run_id: str, worker_id: str, lease_epoch: int, lease_seconds: int = 45
    ) -> bool:
        lease_deadline = self._lease_deadline(lease_seconds)
        async with self.session.begin():
            result = await self.session.execute(
                update(AgentRun)
                .where(
                    AgentRun.id == run_id,
                    AgentRun.status == RunStatus.RUNNING.value,
                    AgentRun.lease_owner == worker_id,
                    AgentRun.lease_epoch == lease_epoch,
                    AgentRun.lease_until > self._lease_clock(),
                )
                .values(lease_until=lease_deadline, updated_at=func.now())
            )
        return bool(getattr(result, "rowcount", 0) == 1)

    async def cancel(self, actor: Actor, run_id: str) -> bool:
        async with self.session.begin():
            identity = await self.session.execute(
                select(AgentRun.session_id).where(
                    AgentRun.id == run_id,
                    AgentRun.account_id == actor.account_id,
                    AgentRun.owner_key == actor.owner_key,
                    AgentRun.school_id == actor.school_id,
                )
            )
            session_id = identity.scalar_one_or_none()
            if session_id is None:
                return False
            session = await self.session.scalar(
                select(AgentSession)
                .where(AgentSession.id == session_id, AgentSession.account_id == actor.account_id)
                .with_for_update()
            )
            run = await self.session.scalar(
                select(AgentRun)
                .where(AgentRun.id == run_id, AgentRun.account_id == actor.account_id)
                .with_for_update()
            )
            if session is None or run is None:
                return False
            if run.status in {RunStatus.COMPLETED.value, RunStatus.FAILED.value, RunStatus.CANCELLED.value}:
                return True
            await self._cancel_locked(session, run)
        return True

    async def _cancel_locked(self, session: AgentSession, run: AgentRun) -> None:
        run.status = RunStatus.CANCELLED.value
        run.lease_epoch += 1
        run.lease_owner = run.lease_until = None
        run.completed_at = run.updated_at = func.now()
        if session.active_run_id == run.id:
            session.active_run_id = None
        session.next_seq += 1
        session.updated_at = func.now()
        eid = str(uuid4())
        notice = {"session_id": run.session_id, "run_id": run.id, "seq": session.next_seq}
        self.session.add_all(
            [
                AgentEvent(
                    id=eid,
                    run_id=run.id,
                    account_id=run.account_id,
                    session_id=run.session_id,
                    seq=session.next_seq,
                    event_type="run.cancelled",
                    payload={"request_id": run.request_id},
                ),
                AgentOutbox(
                    id=str(uuid4()),
                    event_id=eid,
                    run_id=run.id,
                    message_type="agent.event.committed",
                    payload={**notice, "event_id": eid},
                ),
            ]
        )
        await self.session.flush()
        await emit_pg_notify(self.session, SESSION_EVENTS_CHANNEL, notice)

    async def list_sessions(
        self, actor: Actor, limit: int = 50, *, include_archived: bool = False
    ) -> list[SessionSummary]:
        bounded_limit = min(max(limit, 1), 100)
        stmt = select(AgentSession).where(
            AgentSession.account_id == actor.account_id,
            AgentSession.owner_key == actor.owner_key,
            AgentSession.school_id == actor.school_id,
        )
        if not include_archived:
            stmt = stmt.where(AgentSession.archived.is_(False))
        rows = await self.session.scalars(
            stmt.order_by(AgentSession.updated_at.desc(), AgentSession.id).limit(bounded_limit)
        )
        return [self._session_summary(row) for row in rows]

    async def get_session(self, actor: Actor, session_id: str) -> SessionSummary | None:
        row = await self.session.scalar(
            select(AgentSession).where(
                AgentSession.id == session_id,
                AgentSession.account_id == actor.account_id,
                AgentSession.owner_key == actor.owner_key,
                AgentSession.school_id == actor.school_id,
            )
        )
        return self._session_summary(row) if row else None

    async def get_session_record(self, actor: Actor, session_id: str) -> AgentSession | None:
        return await self.session.scalar(
            select(AgentSession).where(
                AgentSession.id == session_id,
                AgentSession.account_id == actor.account_id,
                AgentSession.owner_key == actor.owner_key,
                AgentSession.school_id == actor.school_id,
            )
        )

    async def update_session(
        self,
        actor: Actor,
        session_id: str,
        *,
        fields: dict[str, Any],
    ) -> SessionSummary | None:
        async with self.session.begin():
            row = await self.session.scalar(
                select(AgentSession)
                .where(
                    AgentSession.id == session_id,
                    AgentSession.account_id == actor.account_id,
                    AgentSession.owner_key == actor.owner_key,
                    AgentSession.school_id == actor.school_id,
                )
                .with_for_update()
            )
            if row is None:
                return None
            title = fields.get("title")
            if row.is_legacy_archive and (
                title is not None or any(key in fields for key in ("archived", "mode", "model_id"))
            ):
                raise RunConflict("legacy archived sessions are read-only; fork to continue")
            if title is not None:
                if row.archived:
                    raise RunConflict("archived sessions must be restored before renaming")
                row.title = str(title).strip()[:512] or row.title
            if "archived" in fields and fields["archived"] is not None:
                row.archived = bool(fields["archived"])
                row.status = "archived" if row.archived else "active"
            if "workspace_id" in fields:
                row.workspace_id = fields["workspace_id"]
            if "mode" in fields and fields["mode"] is not None:
                row.mode = str(fields["mode"])[:32]
            if "model_id" in fields:
                row.model_id = fields["model_id"]
            row.updated_at = func.now()
            await self.session.flush()
            await self.session.refresh(row)
            return self._session_summary(row)

    async def delete_session(self, actor: Actor, session_id: str) -> bool:
        async with self.session.begin():
            row = await self.session.scalar(
                select(AgentSession)
                .where(
                    AgentSession.id == session_id,
                    AgentSession.account_id == actor.account_id,
                    AgentSession.owner_key == actor.owner_key,
                    AgentSession.school_id == actor.school_id,
                )
                .with_for_update()
            )
            if row is None:
                return False
            # The legacy attachment FK uses SET NULL. A deleted session must not reopen first-use grants.
            await self.session.execute(
                update(AgentAttachment)
                .where(
                    AgentAttachment.session_id == row.id,
                    AgentAttachment.revoked_at.is_(None),
                )
                .values(revoked_at=func.now())
            )
            await self.session.delete(row)
            await self.session.flush()
            return True

    async def rewind_session(
        self, actor: Actor, session_id: str, request: SessionRewindInput
    ) -> SessionSummary | None:
        async with self.session.begin():
            row = await problems.lock_problem_session(self.session, actor, session_id)
            if row is None:
                owned = await self.get_session(actor, session_id)
                if owned is None:
                    return None
                raise ApiError("SESSION_REWIND_UNAVAILABLE", 409, "请先恢复会话再回溯。")
            try:
                await problems._active_owner(self.session, actor)
            except problems.ProblemAccessDenied:
                return None
            if row.is_legacy_archive:
                raise ApiError("SESSION_REWIND_UNAVAILABLE", 409, "旧版归档会话不可回溯。")
            receipt = await self.session.scalar(select(AgentSessionRewind).where(
                AgentSessionRewind.session_id == row.id, AgentSessionRewind.request_id == request.request_id,
            ))
            if receipt is not None:
                if (receipt.event_id, receipt.through_seq, receipt.revision) != (
                    request.event_id, request.expected_seq, request.timeline_revision + 1,
                ):
                    raise ApiError("SESSION_TIMELINE_CHANGED", 409, "同一请求不能用于不同的回溯位置。")
                return self._session_summary(row)
            if (row.timeline_revision, row.next_seq) != (request.timeline_revision, request.expected_seq):
                raise ApiError("SESSION_TIMELINE_CHANGED", 409, "会话内容已更新，请重新确认回溯位置。")
            pending = await self.session.scalar(select(AgentRun.id).where(
                AgentRun.session_id == row.id,
                AgentRun.status.in_((RunStatus.QUEUED.value, RunStatus.RUNNING.value, RunStatus.WAITING.value)),
            ).limit(1))
            from physicsos_api.generation.visual_jobs import session_has_pending_work

            if pending is not None or await session_has_pending_work(self.session, row.id):
                raise ApiError("SESSION_BUSY", 409, "会话仍有任务在运行，请完成或取消后再回溯。")
            try:
                await problems._active_owner(self.session, actor, lock=True)
            except problems.ProblemAccessDenied:
                return None
            target = await self.session.scalar(select(AgentEvent.seq).where(
                AgentEvent.id == request.event_id, AgentEvent.session_id == row.id,
                AgentEvent.account_id == actor.account_id, AgentEvent.seq < row.next_seq,
                AgentEvent.event_type.in_(("user.message", "assistant.message")), visible_event(),
            ))
            if target is None:
                raise ApiError("SESSION_REWIND_TARGET_INVALID", 409, "这条消息不能作为回溯位置。")
            has_suffix = await self.session.scalar(select(AgentEvent.id).where(
                AgentEvent.session_id == row.id, AgentEvent.seq > target,
                AgentEvent.event_type != "session.rewound", visible_event(),
            ).limit(1))
            if has_suffix is None:
                raise ApiError("SESSION_REWIND_TARGET_INVALID", 409, "这条消息后没有可回溯的内容。")
            from physicsos_api.agent_os.memory import lock_memory_writes

            # Cross-session memory publication uses the same owner lock when revalidating its sources.
            await lock_memory_writes(self.session, actor)
            row.timeline_revision += 1
            self.session.add(AgentSessionRewind(
                session_id=row.id, revision=row.timeline_revision, request_id=request.request_id,
                event_id=request.event_id, retained_seq=target, through_seq=row.next_seq,
            ))
            row.next_seq += 1
            row.updated_at = func.now()
            row.compaction_summary = None
            row.compacted_up_to_seq = 0
            row.active_run_id = None
            self.session.add(AgentEvent(
                id=str(uuid4()), account_id=row.account_id, session_id=row.id, seq=row.next_seq,
                event_type="session.rewound", payload={"timelineRevision": row.timeline_revision, "retainedSeq": target},
            ))
            await self.session.flush()
            await self.session.execute(delete(AgentContextCompaction).where(AgentContextCompaction.session_id == row.id))
            await problems.rewind_problem_heads(self.session, row, actor)
            await emit_pg_notify(self.session, SESSION_EVENTS_CHANNEL, {"session_id": row.id, "seq": row.next_seq})
            await self.session.refresh(row)
            return self._session_summary(row)

    async def fork_session(
        self,
        actor: Actor,
        source_session_id: str,
        *,
        title: str | None = None,
        workspace_id: str | None = None,
        mode: str | None = None,
    ) -> SessionSummary | None:
        async with self.session.begin():
            source = await self.session.scalar(
                select(AgentSession).where(
                    AgentSession.id == source_session_id,
                    AgentSession.account_id == actor.account_id,
                    AgentSession.owner_key == actor.owner_key,
                    AgentSession.school_id == actor.school_id,
                )
                .with_for_update(read=True)
            )
            if source is None:
                return None
            recent_events = list(
                (
                    await self.session.scalars(
                        select(AgentEvent)
                        .where(
                            AgentEvent.account_id == actor.account_id,
                            AgentEvent.session_id == source_session_id,
                            AgentEvent.event_type.in_(("user.message", "assistant.message")),
                            visible_event(),
                        )
                        .order_by(AgentEvent.seq.desc())
                        .limit(12)
                    )
                ).all()
            )
            recent_events.reverse()
            summary_lines: list[str] = []
            if source.legacy_summary:
                summary_lines.append(source.legacy_summary.strip())
            if source.compaction_summary:
                summary_lines.append(source.compaction_summary.strip())
            for item in recent_events:
                if (
                    item.payload.get("problemRef")
                    or item.payload.get("sourceRefs")
                    or item.payload.get("attachments")
                    or item.payload.get("memoryAction")
                    or item.payload.get("recalledMemories")
                ):
                    continue
                content = item.payload.get("content")
                if isinstance(content, str) and content.strip():
                    speaker = "学生/教师" if item.event_type == "user.message" else "助教"
                    summary_lines.append(f"- {speaker}：{content.strip()[:280]}")
            inherited_summary = "\n".join(summary_lines)[:6_000] or f"继承自会话《{source.title}》。"

            new_id = str(uuid4())
            next_title = (title or f"{source.title} · 继续").strip()[:512]
            created = AgentSession(
                id=new_id,
                account_id=actor.account_id,
                owner_key=actor.owner_key,
                school_id=actor.school_id,
                title=next_title,
                status="active",
                archived=False,
                workspace_id=workspace_id if workspace_id is not None else source.workspace_id,
                mode=(mode or source.mode or "tutor")[:32],
                model_id=source.model_id,
                parent_session_id=source.id,
                is_legacy_archive=False,
                legacy_summary=inherited_summary,
                next_seq=1,
            )
            self.session.add(created)
            await self.session.flush()
            self.session.add(
                AgentEvent(
                    id=str(uuid4()),
                    run_id=None,
                    account_id=actor.account_id,
                    session_id=new_id,
                    seq=1,
                    event_type="session.forked",
                    payload={
                        "parentSessionId": source.id,
                        "parentTitle": source.title,
                        "fromLegacyArchive": source.is_legacy_archive,
                        "summary": inherited_summary,
                    },
                )
            )
            await self.session.flush()
            await self.session.refresh(created)
            return self._session_summary(created)

    async def save_compaction(
        self, actor: Actor, session_id: str, summary: str, up_to_seq: int, *, timeline_revision: int = 0,
    ) -> None:
        async with self.session.begin():
            row = await self.session.scalar(
                select(AgentSession)
                .where(
                    AgentSession.id == session_id,
                    AgentSession.account_id == actor.account_id,
                    AgentSession.owner_key == actor.owner_key,
                )
                .with_for_update()
            )
            if row is None or row.timeline_revision != timeline_revision:
                return
            row.compaction_summary = summary[:8_000]
            row.compacted_up_to_seq = max(row.compacted_up_to_seq, up_to_seq)
            row.updated_at = func.now()
            await self.session.flush()

    async def cancel_session_runs(self, actor: Actor, session_id: str) -> list[str]:
        if self.session.in_transaction():
            await self.session.rollback()
        active_ids = list(
            (
                await self.session.scalars(
                    select(AgentRun.id).where(
                        AgentRun.session_id == session_id,
                        AgentRun.account_id == actor.account_id,
                        AgentRun.owner_key == actor.owner_key,
                        AgentRun.school_id == actor.school_id,
                        AgentRun.status.in_(
                            (RunStatus.QUEUED.value, RunStatus.RUNNING.value, RunStatus.WAITING.value)
                        ),
                    )
                )
            ).all()
        )
        await self.session.rollback()
        cancelled: list[str] = []
        for run_id in active_ids:
            if await self.cancel(actor, run_id):
                cancelled.append(run_id)
        return cancelled

    async def claim_specific_run(
        self, run_id: str, worker_id: str, lease_seconds: int = 45
    ) -> ClaimedRun | None:
        lease_deadline = self._lease_deadline(lease_seconds)
        async with self.session.begin():
            session = await self.session.scalar(
                select(AgentSession)
                .where(
                    AgentSession.id
                    == select(AgentRun.session_id).where(AgentRun.id == run_id).scalar_subquery(),
                    AgentSession.status == "active",
                    AgentSession.archived.is_(False),
                )
                .with_for_update()
            )
            if session is None or (session.active_run_id is not None and session.active_run_id != run_id):
                return None
            run = await self.session.scalar(
                select(AgentRun)
                .where(AgentRun.id == run_id, AgentRun.status == RunStatus.QUEUED.value)
                .with_for_update()
            )
            if run is None:
                return None
            run.status = RunStatus.RUNNING.value
            run.lease_owner = worker_id
            run.lease_epoch += 1
            run.lease_until = lease_deadline
            run.updated_at = func.now()
            session.active_run_id = run.id
            session.updated_at = func.now()
            await self.session.flush()
            await self.session.refresh(run)
            if run.lease_until is None:
                raise LeaseLost("database did not return claimed lease")
            return ClaimedRun(
                run_id=run.id,
                account_id=run.account_id,
                owner_key=run.owner_key,
                school_id=run.school_id,
                role=run.role,
                session_id=run.session_id,
                request_id=run.request_id,
                graph_name=run.graph_name,
                input_sha256=run.input_sha256,
                cursor=run.cursor,
                step_index=run.step_index,
                created_at=run.created_at,
                lease_epoch=run.lease_epoch,
                lease_owner=worker_id,
                lease_until=run.lease_until,
                state=dict(run.state_json),
                workflow_state=run.workflow_state_json,
            )

    async def recover_interrupted_in_process_runs(self) -> int:
        """Mark stale in-process runs interrupted after an API restart so clients can recover."""
        async with self.session.begin():
            stale = list(
                (
                    await self.session.scalars(
                        select(AgentRun)
                        .where(
                            AgentRun.status == RunStatus.RUNNING.value,
                            AgentRun.lease_owner.like("api-%"),
                            AgentRun.lease_until <= self._lease_clock(),
                        )
                        .with_for_update(skip_locked=True)
                    )
                ).all()
            )
            recovered = 0
            for run in stale:
                is_pi = run.graph_name in PI_GRAPHS
                if is_pi and "pending_model_step" not in run.state_json:
                    # The background worker can replay settled callbacks or start the first unsent round.
                    continue
                session = await self.session.scalar(
                    select(AgentSession).where(AgentSession.id == run.session_id).with_for_update()
                )
                if session is None:
                    continue
                await self._settle_interrupted_attempts(run)
                code = "MODEL_OUTCOME_UNKNOWN" if is_pi else "SERVER_RESTARTED"
                run.status = RunStatus.INTERRUPTED.value
                run.error_code = code
                run.lease_owner = None
                run.lease_until = None
                run.completed_at = func.now()
                run.updated_at = func.now()
                if session.active_run_id == run.id:
                    session.active_run_id = None
                session.next_seq += 1
                session.updated_at = func.now()
                event_id = str(uuid4())
                self.session.add(
                    AgentEvent(
                        id=event_id,
                        run_id=run.id,
                        account_id=run.account_id,
                        session_id=run.session_id,
                        seq=session.next_seq,
                        event_type="run.interrupted",
                        payload={"request_id": run.request_id, "code": code},
                    )
                )
                recovered += 1
            await self.session.flush()
            return recovered

    async def load_attachments_for_run(
        self, actor: Actor, attachment_ids: list[str], *, session_id: str | None = None
    ) -> list[AgentAttachment]:
        if not attachment_ids:
            return []
        rows = list(
            (
                await self.session.scalars(
                    select(AgentAttachment).where(
                        AgentAttachment.id.in_(attachment_ids),
                        AgentAttachment.account_id == actor.account_id,
                        AgentAttachment.owner_key == actor.owner_key,
                        AgentAttachment.school_id == actor.school_id,
                        AgentAttachment.revoked_at.is_(None),
                        or_(AgentAttachment.session_id.is_(None), AgentAttachment.session_id == session_id),
                    )
                )
            ).all()
        )
        by_id = {row.id: row for row in rows}
        return [by_id[item] for item in attachment_ids if item in by_id]

    async def events_after(
        self, actor: Actor, session_id: str, after: int, limit: int = 200
    ) -> list[SessionEvent] | None:
        if await self.get_session(actor, session_id) is None:
            return None
        bounded_limit = min(max(limit, 1), 500)
        rows = await self.session.scalars(
            select(AgentEvent)
            .where(
                AgentEvent.account_id == actor.account_id,
                AgentEvent.session_id == session_id,
                AgentEvent.seq > max(after, 0),
                visible_event(),
            )
            .order_by(AgentEvent.seq)
            .limit(bounded_limit)
        )
        return [self._session_event(row) for row in rows]

    async def events_before(
        self, actor: Actor, session_id: str, before: int | None, limit: int = 50
    ) -> tuple[list[SessionEvent], bool] | None:
        if await self.get_session(actor, session_id) is None:
            return None
        bounded_limit = min(max(limit, 1), 200)
        stmt = select(AgentEvent).where(
            AgentEvent.account_id == actor.account_id,
            AgentEvent.session_id == session_id,
            visible_event(),
        )
        if before is not None:
            stmt = stmt.where(AgentEvent.seq < before)
        rows = list(
            (await self.session.scalars(stmt.order_by(AgentEvent.seq.desc()).limit(bounded_limit + 1))).all()
        )
        has_more = len(rows) > bounded_limit
        page = list(reversed(rows[:bounded_limit]))
        return [self._session_event(row) for row in page], has_more

    async def get_run(self, actor: Actor, run_id: str) -> RunReceipt | None:
        run = await self.session.scalar(
            select(AgentRun).where(
                AgentRun.id == run_id,
                AgentRun.account_id == actor.account_id,
                AgentRun.owner_key == actor.owner_key,
                AgentRun.school_id == actor.school_id,
            )
        )
        return self._receipt(run) if run else None

    async def get_run_by_request(self, actor: Actor, session_id: str, request_id: str) -> RunReceipt | None:
        run = await self.session.scalar(
            select(AgentRun).where(
                AgentRun.session_id == session_id,
                AgentRun.request_id == request_id,
                AgentRun.account_id == actor.account_id,
                AgentRun.owner_key == actor.owner_key,
                AgentRun.school_id == actor.school_id,
            )
        )
        return self._receipt(run) if run else None

    @staticmethod
    def _session_event(row: AgentEvent) -> SessionEvent:
        return SessionEvent(
            session_id=row.session_id,
            seq=row.seq,
            event_id=row.id,
            run_id=row.run_id,
            event_type=row.event_type,
            at=row.created_at,
            data=row.payload,
        )

    @staticmethod
    def _session_summary(row: AgentSession) -> SessionSummary:
        return SessionSummary(
            id=row.id,
            title=row.title,
            created_at=row.created_at,
            updated_at=row.updated_at,
            seq=row.next_seq,
            timeline_revision=row.timeline_revision,
            status="archived" if row.archived else "active",
            archived=bool(row.archived),
            workspace_id=row.workspace_id,
            mode=row.mode or "tutor",
            model_id=row.model_id,
            parent_session_id=row.parent_session_id,
            is_legacy_archive=bool(row.is_legacy_archive),
            legacy_summary=row.legacy_summary,
            active_run_id=row.active_run_id,
        )

    @staticmethod
    def _receipt(run: AgentRun) -> RunReceipt:
        return RunReceipt(
            run_id=run.id,
            session_id=run.session_id,
            request_id=run.request_id,
            status=RunStatus(run.status),
            queued=run.status == RunStatus.QUEUED.value,
            created_at=run.created_at,
        )
