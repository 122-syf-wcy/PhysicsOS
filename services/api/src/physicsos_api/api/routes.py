from __future__ import annotations

import asyncio
import re
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Annotated, Any
from urllib.parse import quote
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Header, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import Response, StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent.pi_contract import CHECKING_STAGE, CHECKING_TEXT
from physicsos_api.agent.turn_router import TeachingFeatures
from physicsos_api.api.deps import get_db_session, require_cookie_writer
from physicsos_api.conversations.attachments import AttachmentError, store_attachment_bytes
from physicsos_api.conversations.exam_references import (
    ORIGINAL_CARD,
    ORIGINAL_EVENT,
    ORIGINAL_RESULT,
    ORIGINAL_STEP,
    exam_sources,
    stored_original_kind,
)
from physicsos_api.conversations.problem_routes import problem_http_error
from physicsos_api.conversations.problems import (
    ProblemAccessDenied,
    ProblemError,
    authorized_run_problem,
    replay_stamp,
    verified_attachment_bytes,
)
from physicsos_api.conversations.pubsub import DeltaFrame
from physicsos_api.conversations.repository import ConversationExtrasRepository
from physicsos_api.core.config import Settings
from physicsos_api.core.errors import ApiError
from physicsos_api.db.models import AgentRun, AgentSession
from physicsos_api.db.repository import RunConflict, RunRepository, SessionNotFound
from physicsos_api.identity.provider import current_actor
from physicsos_api.knowledge.retrieval import KnowledgeRetriever
from physicsos_api.papers.originals import OriginalView, file_spec, read_original_asset, resolve_original
from physicsos_api.schemas import (
    Actor,
    AgentRequest,
    AttachmentSummary,
    Citation,
    ForkSessionInput,
    MessageFeedbackInput,
    MessageFeedbackItem,
    ModelCatalogResponse,
    OpaqueId,
    ProjectCreate,
    ProjectSummary,
    ProjectUpdate,
    ReasoningEffort,
    RunReceipt,
    SceneRegenerateRequest,
    SessionCreate,
    SessionEvent,
    SessionModelSelect,
    SessionRewindInput,
    SessionSummary,
    SessionUpdate,
)

router = APIRouter(prefix="/physicsos/v1")
projects_router = APIRouter(prefix="/physicsos/projects", tags=["projects"])
DbSession = Annotated[AsyncSession, Depends(get_db_session)]
ReadActor = Annotated[Actor, Depends(current_actor)]
WriteActor = Annotated[Actor, Depends(require_cookie_writer)]
Cursor = Annotated[int, Query(ge=0, le=9_223_372_036_854_775_807)]
SceneRevision = Annotated[int, Query(ge=0, le=2_147_483_647)]


@router.get("/me")
async def who_am_i(actor: ReadActor) -> dict[str, Actor]:
    return {"actor": actor}


@router.get("/models", response_model=ModelCatalogResponse, response_model_exclude_none=True)
async def list_models(request: Request, _actor: ReadActor) -> ModelCatalogResponse:
    catalog: ModelCatalogResponse = request.app.state.model_gateway.list_models()
    return catalog


def _session_capabilities(request: Request, summary: SessionSummary) -> SessionSummary:
    enabled = getattr(request.app.state.settings, "session_rewind_enabled", False)
    return summary.model_copy(update={"rewind_enabled": enabled and not (summary.archived or summary.is_legacy_archive)})


@router.post("/sessions", response_model=SessionSummary, status_code=status.HTTP_201_CREATED)
async def create_session(body: SessionCreate, request: Request, actor: WriteActor, session: DbSession) -> SessionSummary:
    repo = RunRepository(session)
    if body.parent_session_id is not None:
        forked = await repo.fork_session(
            actor,
            body.parent_session_id,
            title=body.title,
            workspace_id=body.workspace_id,
            mode=body.mode,
        )
        if forked is None:
            raise HTTPException(status_code=404, detail="parent session not found")
        return _session_capabilities(request, forked)
    session_id = await repo.create_session(
        actor,
        body.title,
        mode=body.mode,
        workspace_id=body.workspace_id,
        model_id=body.model_id,
    )
    result = await repo.get_session(actor, session_id)
    if result is None:
        raise HTTPException(status_code=500, detail="session creation failed")
    return _session_capabilities(request, result)


@router.get("/sessions", response_model=list[SessionSummary])
async def list_sessions(
    request: Request,
    actor: ReadActor,
    session: DbSession,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    include_archived: Annotated[bool, Query(alias="includeArchived")] = False,
) -> list[SessionSummary]:
    summaries = await RunRepository(session).list_sessions(actor, limit=limit, include_archived=include_archived)
    return [_session_capabilities(request, summary) for summary in summaries]


@router.get("/sessions/{session_id}", response_model=SessionSummary)
async def get_session(session_id: OpaqueId, request: Request, actor: ReadActor, session: DbSession) -> SessionSummary:
    result = await RunRepository(session).get_session(actor, session_id)
    if result is None:
        raise HTTPException(status_code=404, detail="session not found")
    return _session_capabilities(request, result)


@router.post("/sessions/{session_id}/rewind", response_model=SessionSummary)
async def rewind_session(
    session_id: OpaqueId, body: SessionRewindInput, request: Request, actor: WriteActor, session: DbSession,
) -> SessionSummary:
    if not request.app.state.settings.session_rewind_enabled:
        raise ApiError("SESSION_REWIND_UNAVAILABLE", 409, "会话回溯暂不可用。")
    result = await RunRepository(session).rewind_session(actor, session_id, body)
    if result is None:
        raise HTTPException(status_code=404, detail="session not found")
    hub = getattr(request.app.state, "event_hub", None)
    if hub is not None:
        hub.publish_committed(session_id)
    return _session_capabilities(request, result)


@router.patch("/sessions/{session_id}", response_model=SessionSummary)
async def update_session(
    session_id: OpaqueId, body: SessionUpdate, request: Request, actor: WriteActor, session: DbSession
) -> SessionSummary:
    fields = {name: getattr(body, name) for name in body.model_fields_set}
    try:
        updated = await RunRepository(session).update_session(actor, session_id, fields=fields)
    except RunConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    if updated is None:
        raise HTTPException(status_code=404, detail="session not found")
    return _session_capabilities(request, updated)


@router.patch("/sessions/{session_id}/model", response_model=SessionSummary)
async def select_session_model(
    session_id: OpaqueId,
    body: SessionModelSelect,
    request: Request,
    actor: WriteActor,
    session: DbSession,
) -> SessionSummary:
    catalog = request.app.state.model_gateway.list_models()
    if catalog.models and body.model not in {m.id for m in catalog.models}:
        raise HTTPException(status_code=422, detail="requested model is not in the allowed catalog")
    try:
        updated = await RunRepository(session).update_session(
            actor, session_id, fields={"model_id": body.model}
        )
    except RunConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    if updated is None:
        raise HTTPException(status_code=404, detail="session not found")
    return _session_capabilities(request, updated)


@router.delete("/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_session(
    session_id: OpaqueId, request: Request, actor: WriteActor, session: DbSession
) -> None:
    repo = RunRepository(session)
    cancelled = await repo.cancel_session_runs(actor, session_id)
    coordinator = getattr(request.app.state, "run_coordinator", None)
    if coordinator is not None:
        for run_id in cancelled:
            coordinator.cancel_local(run_id)
    if not await repo.delete_session(actor, session_id):
        raise HTTPException(status_code=404, detail="session not found")


@router.post(
    "/sessions/{session_id}/fork",
    response_model=SessionSummary,
    status_code=status.HTTP_201_CREATED,
)
async def fork_session(
    session_id: OpaqueId,
    body: ForkSessionInput,
    request: Request,
    actor: WriteActor,
    session: DbSession,
) -> SessionSummary:
    """Create a new writable session carrying context from an active session or read-only legacy archive."""
    forked = await RunRepository(session).fork_session(
        actor,
        session_id,
        title=body.title,
        workspace_id=body.workspace_id,
        mode=body.mode,
    )
    if forked is None:
        raise HTTPException(status_code=404, detail="session not found")
    return _session_capabilities(request, forked)


@router.post("/sessions/{session_id}/runs", response_model=RunReceipt, status_code=status.HTTP_202_ACCEPTED)
async def enqueue_run(
    session_id: OpaqueId,
    body: AgentRequest,
    request: Request,
    actor: WriteActor,
    session: DbSession,
) -> RunReceipt:
    if body.session_id != session_id:
        raise HTTPException(status_code=422, detail="session ID in path and body must match")
    if body.mode == "experiment" and body.scene_id is None:
        raise HTTPException(
            status_code=422, detail="experiment runs require a bound sceneId and sceneRevision"
        )
    repo = RunRepository(session)

    def validate_admission(owned_session: AgentSession, public_search: bool, exam: bool) -> str | None:
        requested_window = body.context_window_tokens
        if not (public_search or exam) and requested_window is None and body.model_id is None:
            return None

        gateway = request.app.state.model_gateway
        if public_search or exam:
            if public_search and not exam and not request.app.state.search_client.enabled:
                raise ApiError("PUBLIC_SEARCH_UNAVAILABLE", 409, "公网搜索服务暂不可用，本轮未发起搜索。")
            model_id = gateway.resolve_model_id(body.model_id or owned_session.model_id)
            window = gateway.public_search_context_window
            if model_id is None or window(model_id, reasoning_effort=body.reasoning_effort) is None:
                choices: tuple[tuple[ReasoningEffort, str], ...] = (
                    ("low", "低"), ("medium", "中"), ("high", "高"), ("extra_high", "超高"),
                )
                available = [
                    (effort, label) for effort, label in choices
                    if model_id is not None and window(
                        model_id, reasoning_effort=effort, requested_window=requested_window,
                    ) is not None
                ]
                hint = (
                    f"当前模型在此窗口可用的搜索思考档：{'、'.join(label for _, label in available)}。"
                    if available else "请改用支持联网工具的模型，或选择更小的上下文窗口。"
                )
                raise ApiError(
                    "MODEL_ROUTE_UNAVAILABLE", 409,
                    f"所选模型和思考档没有匹配的工具通道，本轮未发起搜索。{hint}",
                    {"availableReasoningEfforts": [effort for effort, _ in available]},
                )
            if requested_window is not None and window(
                model_id, reasoning_effort=body.reasoning_effort, requested_window=requested_window,
            ) is None:
                raise ApiError("CONTEXT_WINDOW_EXCEEDED", 422, "所选上下文窗口超过公网搜索通道的容量。")
            return model_id

        def model_unavailable(detail: str) -> ApiError | HTTPException:
            if requested_window is not None:
                return ApiError("MODEL_CONTEXT_UNAVAILABLE", 422, "所选模型的上下文容量不可用。")
            return HTTPException(status_code=422, detail=detail)

        catalog = gateway.list_models()
        requested_model = body.model_id or owned_session.model_id
        target_model = requested_model or catalog.default_model
        resolver = getattr(gateway, "resolve_model_id", None)
        try:
            model_id = resolver(requested_model) if callable(resolver) else target_model
        except ValueError:
            raise model_unavailable("requested model is not in the allowed catalog") from None
        if model_id is None or target_model is None:
            raise model_unavailable("no eligible model is configured")
        model = next((entry for entry in catalog.models if entry.id == model_id), None)
        if model_id != target_model or model is None:
            raise model_unavailable("requested model is not in the allowed catalog")
        if requested_window is None:
            return None
        model_window = model.context_window_tokens
        if model_window is None:
            raise model_unavailable("context window is not configured for this model")
        if requested_window > model_window:
            raise ApiError("CONTEXT_WINDOW_EXCEEDED", 422, "所选上下文窗口超过模型容量。")
        return model_id

    coordinator = getattr(request.app.state, "run_coordinator", None)
    try:
        receipt = await repo.enqueue(
            actor,
            body,
            graph_name=f"physicsos.{body.mode}.v1",
            in_process=lambda: bool(coordinator is not None and coordinator.can_handle(body.mode)),
            pi_collision_enabled=request.app.state.settings.pi_collision_enabled,
            context_history_enabled=request.app.state.settings.context_history_enabled,
            pi_dialogue_enabled=request.app.state.settings.pi_dialogue_enabled,
            pi_author_enabled=request.app.state.settings.pi_author_enabled,
            pi_goals_enabled=request.app.state.settings.pi_goals_enabled,
            teaching_features=TeachingFeatures.from_settings(request.app.state.settings),
            validate_admission=validate_admission,
        )
    except ProblemError as error:
        raise problem_http_error(error) from error
    except SessionNotFound as error:
        raise HTTPException(status_code=404, detail="session not found") from error
    except RunConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error

    if repo.admitted_in_process is None:
        return receipt
    hub = getattr(request.app.state, "event_hub", None)
    if coordinator is not None:
        for cid in repo.interrupted_run_ids:
            coordinator.cancel_local(cid)
    if hub is not None:
        hub.publish_committed(session_id)
    if repo.admitted_in_process and coordinator is not None and receipt.queued:
        coordinator.launch(receipt.run_id, session_id, body.mode)
    return receipt


@router.post("/sessions/{session_id}/cancel", status_code=status.HTTP_202_ACCEPTED)
async def cancel_session(
    session_id: OpaqueId, request: Request, actor: WriteActor, session: DbSession
) -> dict[str, Any]:
    repo = RunRepository(session)
    if await repo.get_session(actor, session_id) is None:
        raise HTTPException(status_code=404, detail="session not found")
    cancelled = await repo.cancel_session_runs(actor, session_id)
    coordinator = getattr(request.app.state, "run_coordinator", None)
    if coordinator is not None:
        for run_id in cancelled:
            coordinator.cancel_local(run_id)
    hub = getattr(request.app.state, "event_hub", None)
    if hub is not None:
        hub.publish_committed(session_id)
    return {"accepted": True, "cancelledRunIds": cancelled}


@router.get("/sessions/{session_id}/receipts/{request_id}", response_model=RunReceipt)
async def get_run_receipt(
    session_id: OpaqueId, request_id: OpaqueId, actor: ReadActor, session: DbSession
) -> RunReceipt:
    receipt = await RunRepository(session).get_run_by_request(actor, session_id, request_id)
    if receipt is None:
        raise HTTPException(status_code=404, detail="run receipt not found")
    return receipt


@router.get("/runs/{run_id}", response_model=RunReceipt)
async def get_run(run_id: OpaqueId, actor: ReadActor, session: DbSession) -> RunReceipt:
    receipt = await RunRepository(session).get_run(actor, run_id)
    if receipt is None:
        raise HTTPException(status_code=404, detail="run not found")
    return receipt


@router.get("/runs/{run_id}/metering")
async def run_metering(run_id: OpaqueId, actor: ReadActor, session: DbSession) -> dict[str, Any]:
    """Only safe billing metadata for an owned run, including its attributed background attempts."""
    from physicsos_api.agent.model_metering import read_run_metering

    row = (
        await session.execute(
            select(AgentRun.session_id, AgentRun.created_at, AgentRun.completed_at, AgentRun.status)
            .join(AgentSession, AgentSession.id == AgentRun.session_id)
            .where(
                AgentRun.id == run_id,
                AgentRun.account_id == actor.account_id,
                AgentRun.owner_key == actor.owner_key,
                AgentRun.school_id == actor.school_id,
                AgentSession.account_id == actor.account_id,
                AgentSession.owner_key == actor.owner_key,
                AgentSession.school_id == actor.school_id,
            )
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="run not found")
    sid, start, end, run_status = row
    start = start.replace(tzinfo=start.tzinfo or UTC)
    if end is not None:
        end = end.replace(tzinfo=end.tzinfo or UTC)
    measured_until = end or (datetime.now(UTC) if run_status in {"queued", "running", "waiting"} else None)
    wall = max(0, round((measured_until - start).total_seconds() * 1000)) if measured_until else None
    data = await read_run_metering(
        session,
        run_id=run_id,
        session_id=sid,
        owner_key=actor.owner_key,
        school_id=actor.school_id,
        task_wall_ms=wall,
    )
    return {**data, "createdAt": start.isoformat(), "completedAt": end.isoformat() if end else None}


@router.post("/runs/{run_id}/cancel", status_code=status.HTTP_202_ACCEPTED)
async def cancel_run(
    run_id: OpaqueId, request: Request, actor: WriteActor, session: DbSession
) -> dict[str, bool]:
    repo = RunRepository(session)
    existing = await repo.get_run(actor, run_id)
    await session.rollback()
    if not await repo.cancel(actor, run_id):
        raise HTTPException(status_code=404, detail="run not found")
    coordinator = getattr(request.app.state, "run_coordinator", None)
    if coordinator is not None:
        coordinator.cancel_local(run_id)
    hub = getattr(request.app.state, "event_hub", None)
    if hub is not None and existing is not None:
        hub.publish_committed(existing.session_id)
    return {"accepted": True}


@router.get("/sessions/{session_id}/scenes/{scene_id}")
async def get_scene(
    session_id: OpaqueId, scene_id: OpaqueId, revision: SceneRevision, actor: ReadActor, session: DbSession
) -> dict[str, Any]:
    scene = await RunRepository(session).load_scene(actor, session_id, scene_id, revision)
    if scene is None:
        raise HTTPException(status_code=404, detail="scene revision not found")
    return {"scene": scene.snapshot, "sha256": scene.sha256}


@router.post(
    "/sessions/{session_id}/scenes/{scene_id}/regenerate",
    response_model=RunReceipt,
    status_code=status.HTTP_202_ACCEPTED,
)
async def regenerate_scene_experiment(
    session_id: OpaqueId,
    scene_id: OpaqueId,
    revision: SceneRevision,
    body: SceneRegenerateRequest,
    request: Request,
    actor: WriteActor,
    session: DbSession,
) -> RunReceipt:
    repo = RunRepository(session)
    snapshot = await repo.get_session(actor, session_id)
    scene = await repo.load_scene(actor, session_id, scene_id, revision)
    await session.rollback()
    if snapshot is None or scene is None:
        raise HTTPException(status_code=404, detail="scene revision not found")
    prompt = (
        body.instructions
        or f"请基于已验证物理场景 {scene_id}（修订 {revision}）重新生成交互实验展示，保留物理求解与验证结果。"
    )
    req = AgentRequest(
        request_id=body.request_id or f"regen-{uuid4().hex}",
        session_id=session_id,
        content=prompt,
        mode="tutor",
        scene_id=scene_id,
        scene_revision=revision,
        timeline_revision=snapshot.timeline_revision or None,
    )
    coordinator = getattr(request.app.state, "run_coordinator", None)
    try:
        receipt = await repo.enqueue(
            actor,
            req,
            graph_name="physicsos.tutor.v1",
            in_process=lambda: bool(coordinator is not None and coordinator.can_handle("tutor")),
        )
    except ProblemError as error:
        raise problem_http_error(error) from error
    except SessionNotFound as error:
        raise HTTPException(status_code=404, detail="session not found") from error
    except RunConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    if repo.admitted_in_process is None:
        return receipt
    hub = getattr(request.app.state, "event_hub", None)
    if hub is not None:
        hub.publish_committed(session_id)
    if repo.admitted_in_process and coordinator is not None and receipt.queued:
        coordinator.launch(receipt.run_id, session_id, "tutor")
    return receipt


@router.post("/attachments", response_model=AttachmentSummary, status_code=status.HTTP_201_CREATED)
async def upload_attachment(
    request: Request,
    actor: WriteActor,
    session: DbSession,
    file: Annotated[UploadFile, File(...)],
    session_id: Annotated[OpaqueId | None, Query(alias="sessionId")] = None,
) -> AttachmentSummary:
    if session_id is not None:
        found_session = await RunRepository(session).get_session(actor, session_id)
        await session.rollback()
        if found_session is None:
            raise HTTPException(status_code=404, detail="session not found")
    data = await file.read()
    root = request.app.state.settings.blob_storage_dir
    try:
        stored = await asyncio.to_thread(
            store_attachment_bytes,
            root,
            filename=file.filename,
            declared_media_type=file.content_type,
            data=data,
        )
    except AttachmentError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return await ConversationExtrasRepository(session).create_attachment(
        actor,
        filename=stored.filename,
        media_type=stored.media_type,
        byte_size=stored.byte_size,
        sha256=stored.sha256,
        storage_path=stored.storage_path,
        extracted_text=stored.extracted_text,
        session_id=session_id,
    )


@router.get("/web-figures/{digest}")
async def download_web_figure(digest: str, actor: ReadActor, request: Request) -> Response:
    _ = actor
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise HTTPException(status_code=404, detail="figure not found")
    base = request.app.state.settings.blob_storage_dir / "web-figures"
    for ext, mime in (
        ("png", "image/png"),
        ("jpg", "image/jpeg"),
        ("webp", "image/webp"),
        ("gif", "image/gif"),
    ):
        path = base / f"{digest}.{ext}"
        if path.is_file():
            return Response(
                path.read_bytes(),
                media_type=mime,
                headers={
                    "X-Content-Type-Options": "nosniff",
                    "Cache-Control": "private, max-age=3600",
                },
            )
    raise HTTPException(status_code=404, detail="figure not found")


@router.get("/attachments/{attachment_id}")
async def download_attachment(attachment_id: OpaqueId, actor: ReadActor, session: DbSession) -> Response:
    row = await ConversationExtrasRepository(session).get_attachment(actor, attachment_id)
    if row is None:
        raise HTTPException(status_code=404, detail="attachment not found")
    try:
        content = await verified_attachment_bytes(row)
    except ProblemAccessDenied as exc:
        raise HTTPException(status_code=404, detail="attachment not found") from exc
    return Response(
        content,
        media_type=row.media_type,
        headers={
            "Content-Security-Policy": "sandbox",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(row.filename, safe='')}",
        },
    )


@router.get("/sessions/{session_id}/feedback", response_model=list[MessageFeedbackItem])
async def list_message_feedback(
    session_id: OpaqueId, actor: ReadActor, session: DbSession
) -> list[MessageFeedbackItem]:
    if await RunRepository(session).get_session(actor, session_id) is None:
        raise HTTPException(status_code=404, detail="session not found")
    return await ConversationExtrasRepository(session).list_feedback(actor, session_id)


@router.put("/sessions/{session_id}/feedback", response_model=MessageFeedbackItem)
async def put_message_feedback(
    session_id: OpaqueId, body: MessageFeedbackInput, actor: WriteActor, session: DbSession
) -> MessageFeedbackItem:
    found = await RunRepository(session).get_session(actor, session_id)
    await session.rollback()
    if found is None:
        raise HTTPException(status_code=404, detail="session not found")
    return await ConversationExtrasRepository(session).put_feedback(actor, session_id, body)


@router.delete("/sessions/{session_id}/feedback/{message_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_message_feedback(
    session_id: OpaqueId, message_id: OpaqueId, actor: WriteActor, session: DbSession
) -> None:
    if not await ConversationExtrasRepository(session).delete_feedback(actor, session_id, message_id):
        raise HTTPException(status_code=404, detail="feedback not found")


async def _public_event(
    session: AsyncSession, actor: Actor, event: SessionEvent, retriever: KnowledgeRetriever,
    *, settings: Settings | None = None,
) -> SessionEvent:
    data = dict(event.data)
    kind = stored_original_kind(data.pop(ORIGINAL_CARD, None))
    for key in (ORIGINAL_EVENT, ORIGINAL_RESULT, ORIGINAL_STEP):
        data.pop(key, None)
    data.pop("examFollowupAvailable", None)
    if event.event_type == "assistant.message" and isinstance(session, AsyncSession):
        if kind is not None or (settings and settings.pi_tutor_originals_enabled and data.get("webCitations")):
            source = await exam_sources(session, actor, event.session_id, event_id=event.event_id)
            available = source is not None
            if kind is not None:
                ref = source.original if source else None
                available = ref is not None and await resolve_original(
                    session, actor, ref, settings=settings, verify_assets=False,
                ) is not None
                data[ORIGINAL_CARD] = {
                    "version": 1, "kind": kind, "status": "available" if available else "unavailable",
                }
            if available and settings and settings.pi_tutor_originals_enabled:
                data["examFollowupAvailable"] = True
    if event.event_type == "visualization.job" and isinstance(session, AsyncSession):
        from physicsos_api.generation.visual_jobs import visual_job_on_timeline

        job = data.get("job")
        if not isinstance(job, dict) or not isinstance(job.get("id"), str) or not await visual_job_on_timeline(
            session, actor, event.session_id, job["id"],
        ):
            return event.model_copy(update={"data": {}})
    if "problemRef" in data or (event.run_id and isinstance(session, AsyncSession)):
        try:
            data.update(
                await replay_stamp(session, actor, event.session_id, event.run_id, event.event_type, data)
            )
        except ProblemAccessDenied:
            return event.model_copy(update={"data": {"code": "PROBLEM_SOURCE_CHANGED"}})
    if data.get("superseded") is True and "physicsContract" in data:
        from physicsos_api.agent.physics_claim_gate import stale_event

        data = {**stale_event(data), "superseded": True, "runId": event.run_id, "stage": "done"}
    if "sourceRefs" not in data:
        return event.model_copy(update={"data": data})
    refs = data.pop("sourceRefs")
    try:
        if not isinstance(refs, list):
            raise ValueError("invalid source reference list")
        citations = [Citation.model_validate(item) for item in refs]
        for offset in range(0, len(citations), 12):
            batch = citations[offset : offset + 12]
            resolved = await retriever.resolve_citations(session, actor, batch)
            if len(resolved) != len(batch):
                raise ValueError("source access changed")
    except ValueError:
        data = {"code": "KNOWLEDGE_SOURCE_CHANGED"}
    return event.model_copy(update={"data": data})


async def _event_original(
    session: AsyncSession, actor: Actor, session_id: str, event_id: str, settings: Settings,
    *, verify_assets: bool = True,
) -> OriginalView:
    source = await exam_sources(session, actor, session_id, event_id=event_id)
    if source is None or source.original is None:
        raise ApiError("EXAM_SOURCE_NOT_FOUND", 404, "该消息没有可展示的原件。")
    view = await resolve_original(
        session, actor, source.original, settings=settings, verify_assets=verify_assets,
    )
    if view is None:
        raise ApiError("EXAM_SOURCE_UNAVAILABLE", 410, "原件已撤回、过期或文件不可用。")
    return view


@router.get("/sessions/{session_id}/originals/{event_id}")
async def session_original(
    session_id: OpaqueId, event_id: OpaqueId, request: Request, actor: ReadActor, session: DbSession,
) -> dict[str, Any]:
    view = await _event_original(session, actor, session_id, event_id, request.app.state.settings)
    return view.public_dict()


@router.get("/sessions/{session_id}/originals/{event_id}/files/{asset}", response_class=Response)
async def session_original_file(
    session_id: OpaqueId, event_id: OpaqueId, asset: OpaqueId, request: Request,
    actor: ReadActor, session: DbSession,
) -> Response:
    settings = request.app.state.settings
    view = await _event_original(session, actor, session_id, event_id, settings, verify_assets=False)
    spec = file_spec(view, asset)
    if spec is None:
        raise ApiError("EXAM_SOURCE_NOT_FOUND", 404, "该原件不包含此展示文件。")
    data = await read_original_asset(settings, spec)
    if data is None or await resolve_original(
        session, actor, view.ref, settings=settings, verify_assets=False,
    ) is None:
        raise ApiError("EXAM_SOURCE_UNAVAILABLE", 410, "原件文件已不可用。")
    return Response(data, media_type=spec.media_type, headers={
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
        "Content-Disposition": "attachment" if spec.media_type == "application/pdf" else "inline",
    })


@router.get("/sessions/{session_id}/history", response_model=list[SessionEvent])
async def session_history(
    session_id: OpaqueId,
    request: Request,
    actor: ReadActor,
    session: DbSession,
    after: Cursor = 0,
    before: Annotated[int | None, Query(ge=1, le=9_223_372_036_854_775_807)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[SessionEvent]:
    repo = RunRepository(session)
    if before is not None:
        paged = await repo.events_before(actor, session_id, before=before, limit=limit)
        if paged is None:
            raise HTTPException(status_code=404, detail="session not found")
        events = paged[0]
    else:
        found = await repo.events_after(actor, session_id, after, limit)
        if found is None:
            raise HTTPException(status_code=404, detail="session not found")
        events = found
    retriever = request.app.state.knowledge_retriever
    settings = request.app.state.settings
    return [await _public_event(session, actor, event, retriever, settings=settings) for event in events]


@router.get("/sessions/{session_id}/events", response_class=StreamingResponse)
async def session_events(
    session_id: OpaqueId,
    request: Request,
    actor: ReadActor,
    after: Cursor = 0,
    last_event_id: Annotated[str | None, Header(alias="Last-Event-ID", max_length=19)] = None,
) -> StreamingResponse:
    database = request.app.state.database
    hub = request.app.state.event_hub
    if last_event_id is not None:
        if not last_event_id.isascii() or not last_event_id.isdecimal():
            raise HTTPException(status_code=400, detail="invalid event cursor")
        after = max(after, int(last_event_id))
    async with database.sessions() as session:
        exists = await RunRepository(session).get_session(actor, session_id)
    if exists is None:
        raise HTTPException(status_code=404, detail="session not found")
    if after > exists.seq:
        raise HTTPException(status_code=409, detail="event cursor is ahead of this session")

    async def stream() -> AsyncIterator[str]:
        cursor = after
        clock = asyncio.get_running_loop().time
        deadline = clock() + 300

        async with hub.subscribe(session_id) as queue:
            # Flush SSE headers immediately once subscribed so new sessions catch the very first token deltas.
            yield ": connected\n\n"
            while clock() < deadline and not await request.is_disconnected():
                try:
                    current = await current_actor(request)
                except HTTPException:
                    return
                if current != actor:
                    return
                async with database.sessions() as session:
                    events = await RunRepository(session).events_after(actor, session_id, cursor, limit=100)
                    if events is None:
                        return
                if events:
                    for event in events:
                        if event.run_id or "problemRef" in event.data or "sourceRefs" in event.data or "examOriginal" in event.data:
                            try:
                                current = await current_actor(request)
                            except HTTPException:
                                return
                            if current != actor:
                                return
                            async with database.sessions() as session:
                                event = await _public_event(
                                    session, actor, event, request.app.state.knowledge_retriever,
                                    settings=request.app.state.settings,
                                )
                        cursor = event.seq
                        data = event.model_dump_json(by_alias=True)
                        yield f"id: {event.seq}\nevent: {event.event_type}\ndata: {data}\n\n"
                    continue

                # Event-driven wait on PG LISTEN/NOTIFY or in-process deltas (zero polling).
                wait_timeout = min(15.0, max(0.1, deadline - clock()))
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=wait_timeout)
                except TimeoutError:
                    yield ": heartbeat\n\n"
                    continue

                if isinstance(item, DeltaFrame):
                    # Uncommitted frames cannot carry replayable source/version proofs. Protected runs publish
                    # by durable event only, including tool/status payloads that could contain source text.
                    try:
                        current = await current_actor(request)
                        if current != actor or item.session_id != session_id:
                            return
                        async with database.sessions() as session:
                            bound = await authorized_run_problem(session, actor, session_id, item.run_id)
                        if bound is None:
                            yield f"event: delta\ndata: {item.to_sse_data()}\n\n"
                        elif not bound.stale and (item.stage, item.status_text) == (CHECKING_STAGE, CHECKING_TEXT):
                            # On a bound problem, reconstruct only the server's fixed verification status.
                            progress = DeltaFrame(session_id, item.run_id, item.revision, stage=CHECKING_STAGE,
                                                  status_text=CHECKING_TEXT)
                            yield f"event: delta\ndata: {progress.to_sse_data()}\n\n"
                    except HTTPException:
                        return
                    except ProblemAccessDenied:
                        pass
                    continue
                # CommitWakeup falls through to next iteration to read durable committed events.

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"X-Accel-Buffering": "no"})


# --- Projects API (mounted at both /physicsos/projects and /physicsos/v1/projects) ---


@projects_router.get("")
async def list_projects(actor: ReadActor, session: DbSession) -> dict[str, list[ProjectSummary]]:
    return {"projects": await ConversationExtrasRepository(session).list_projects(actor)}


@projects_router.post("", status_code=status.HTTP_201_CREATED)
async def create_project(
    body: ProjectCreate, actor: WriteActor, session: DbSession
) -> dict[str, ProjectSummary]:
    return {"project": await ConversationExtrasRepository(session).create_project(actor, body.title)}


@projects_router.patch("/{project_id}")
async def rename_project(
    project_id: OpaqueId, body: ProjectUpdate, actor: WriteActor, session: DbSession
) -> dict[str, ProjectSummary]:
    project = await ConversationExtrasRepository(session).rename_project(actor, project_id, body.title)
    if project is None:
        raise HTTPException(status_code=404, detail="project not found")
    return {"project": project}


@projects_router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_project(project_id: OpaqueId, actor: WriteActor, session: DbSession) -> None:
    if not await ConversationExtrasRepository(session).delete_project(actor, project_id):
        raise HTTPException(status_code=404, detail="project not found")


@router.get("/projects", response_model=list[ProjectSummary])
async def list_v1_projects(actor: ReadActor, session: DbSession) -> list[ProjectSummary]:
    return await ConversationExtrasRepository(session).list_projects(actor)


@router.post("/projects", response_model=ProjectSummary, status_code=status.HTTP_201_CREATED)
async def create_v1_project(body: ProjectCreate, actor: WriteActor, session: DbSession) -> ProjectSummary:
    return await ConversationExtrasRepository(session).create_project(actor, body.title)


@router.patch("/projects/{project_id}", response_model=ProjectSummary)
async def rename_v1_project(
    project_id: OpaqueId, body: ProjectUpdate, actor: WriteActor, session: DbSession
) -> ProjectSummary:
    project = await ConversationExtrasRepository(session).rename_project(actor, project_id, body.title)
    if project is None:
        raise HTTPException(status_code=404, detail="project not found")
    return project


@router.delete("/projects/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_v1_project(project_id: OpaqueId, actor: WriteActor, session: DbSession) -> None:
    if not await ConversationExtrasRepository(session).delete_project(actor, project_id):
        raise HTTPException(status_code=404, detail="project not found")
