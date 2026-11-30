from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import select

from physicsos_api.core.errors import ApiError
from physicsos_api.identity.provider import current_actor
from physicsos_api.schemas import Actor
from physicsos_api.teaching.activity_ranking import query_school_ranking
from physicsos_api.teaching.common import (
    SHANGHAI_TZ,
    as_utc,
    canonical_sha256,
    check_owner_header,
    db_from,
    iso_utc,
    require_cookie_only,
    shanghai_day,
)
from physicsos_api.teaching.models import (
    ActivityBucket,
    ExperimentRun,
    LearningAttempt,
    PersonalProductState,
    SavedScene,
    SessionProjectAssignment,
    UsageEvent,
    UsageReceipt,
)

_RUN_CAPABILITY_GENERATION = str(uuid.uuid4())
_VALID_ACTIVITY_MODULES = {
    "app",
    "home",
    "lab",
    "canvas",
    "whiteboard",
    "courseware",
    "projects",
    "papers",
    "community",
    "profile",
    "sessions",
}

router = APIRouter(tags=["teaching-learning"])


# ---------------------------------------------------------------------------
# 1. /physicsos/learning (attempts, scenes, capabilities, personal product state)
# ---------------------------------------------------------------------------


@router.get("/physicsos/learning/capabilities")
async def learning_capabilities(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
) -> dict[str, Any]:
    check_owner_header(request, actor, "x-physicsos-learning-owner", mismatch_code="LEARNING_OWNER_MISMATCH")
    return {
        "schemaVersion": 1,
        "lifecycleBridge": True,
        "teachingToolsMode": "enabled",
        "productStateEnabled": True,
    }


def _attempt_view(row: LearningAttempt) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": row.attempt_id,
        "questionId": row.question_id,
        "questionTitle": row.question_title,
        "selfCheckId": row.self_check_id,
        "prompt": row.prompt,
        "answerId": row.answer_id,
        "answerLabel": row.answer_label,
        "correct": row.correct,
        "knowledge": list(row.knowledge_json or []),
        "at": iso_utc(row.at),
    }
    if row.mistake_type:
        out["mistakeType"] = row.mistake_type
    if row.experiment_id:
        out["experimentId"] = row.experiment_id
    return out


@router.get("/physicsos/learning/attempts")
async def list_attempts(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    cursor: str | None = None,
) -> dict[str, Any]:
    check_owner_header(request, actor, "x-physicsos-learning-owner", mismatch_code="LEARNING_OWNER_MISMATCH")
    offset = int(cursor) if cursor and cursor.isdigit() else 0
    async with db_from(request).sessions() as session:
        rows = list(
            (
                await session.scalars(
                    select(LearningAttempt)
                    .where(LearningAttempt.owner_key == actor.owner_key)
                    .order_by(LearningAttempt.at.desc(), LearningAttempt.attempt_id.desc())
                    .offset(offset)
                    .limit(limit + 1)
                )
            ).all()
        )
    has_more = len(rows) > limit
    items = [_attempt_view(r) for r in rows[:limit]]
    resp: dict[str, Any] = {"items": items}
    if has_more:
        resp["nextCursor"] = str(offset + limit)
    return resp


@router.put("/physicsos/learning/attempts/{attempt_id}")
async def put_attempt(
    attempt_id: str,
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
) -> dict[str, Any]:
    check_owner_header(request, actor, "x-physicsos-learning-owner", mismatch_code="LEARNING_OWNER_MISMATCH")
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    if body.get("id") and body["id"] != attempt_id:
        raise ApiError("BAD_REQUEST", 400, "路径 id 与请求体不匹配")
    now = datetime.now(UTC)
    at_raw = body.get("at")
    try:
        at_dt = datetime.fromisoformat(str(at_raw).replace("Z", "+00:00")) if at_raw else now
    except ValueError:
        at_dt = now
    pk = f"{actor.owner_key}|{attempt_id}"[:240]
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(LearningAttempt, pk)
            if row is None:
                row = LearningAttempt(
                    id=pk,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    attempt_id=attempt_id,
                    question_id=str(body.get("questionId") or "unknown")[:200],
                    self_check_id=str(body.get("selfCheckId") or "default")[:200],
                    answer_id=str(body.get("answerId") or "")[:200],
                    correct=bool(body.get("correct", False)),
                )
                session.add(row)
            row.question_id = str(body.get("questionId") or row.question_id)[:200]
            row.question_title = str(body.get("questionTitle") or "")[:500]
            row.self_check_id = str(body.get("selfCheckId") or row.self_check_id)[:200]
            row.prompt = str(body.get("prompt") or "")[:4000]
            row.answer_id = str(body.get("answerId") or "")[:200]
            row.answer_label = str(body.get("answerLabel") or "")[:1000]
            row.correct = bool(body.get("correct", False))
            row.mistake_type = body.get("mistakeType")
            row.knowledge_json = [str(k)[:64] for k in (body.get("knowledge") or [])[:64]]
            row.experiment_id = body.get("experimentId")
            row.grading_source = "self-reported"
            row.at = at_dt
            row.updated_at = now
    return {"item": _attempt_view(row)}


def _scene_view(row: SavedScene) -> dict[str, Any]:
    out: dict[str, Any] = {
        "sceneId": row.scene_id,
        "title": row.title,
        "domain": row.domain,
        "kind": row.kind,
        "updatedAt": iso_utc(row.updated_at),
        "scene": row.scene_json or {},
    }
    if row.origin_scene_json is not None:
        out["originScene"] = row.origin_scene_json
    if row.build_mode:
        out["buildMode"] = True
    return out


@router.get("/physicsos/learning/scenes")
async def list_scenes(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    cursor: str | None = None,
) -> dict[str, Any]:
    check_owner_header(request, actor, "x-physicsos-learning-owner", mismatch_code="LEARNING_OWNER_MISMATCH")
    offset = int(cursor) if cursor and cursor.isdigit() else 0
    async with db_from(request).sessions() as session:
        rows = list(
            (
                await session.scalars(
                    select(SavedScene)
                    .where(SavedScene.owner_key == actor.owner_key, SavedScene.deleted_at.is_(None))
                    .order_by(SavedScene.updated_at.desc(), SavedScene.scene_id.desc())
                    .offset(offset)
                    .limit(limit + 1)
                )
            ).all()
        )
    has_more = len(rows) > limit
    resp: dict[str, Any] = {"items": [_scene_view(r) for r in rows[:limit]]}
    if has_more:
        resp["nextCursor"] = str(offset + limit)
    return resp


@router.put("/physicsos/learning/scenes/{scene_id}")
async def put_scene(
    scene_id: str,
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
) -> dict[str, Any]:
    check_owner_header(request, actor, "x-physicsos-learning-owner", mismatch_code="LEARNING_OWNER_MISMATCH")
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("scene"), dict):
        raise ApiError("BAD_REQUEST", 400, "缺少合法 scene 数据")
    now = datetime.now(UTC)
    pk = f"{actor.owner_key}|{scene_id}"[:240]
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(SavedScene, pk)
            if row is None:
                row = SavedScene(
                    id=pk,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    scene_id=scene_id,
                    revision=1,
                )
                session.add(row)
            else:
                row.revision += 1
            row.title = str(body.get("title") or scene_id)[:300]
            row.domain = str(body.get("domain") or "mechanics")[:64]
            row.kind = str(body.get("kind") or "experiment")[:32]
            row.scene_json = body["scene"]
            row.origin_scene_json = (
                body.get("originScene") if isinstance(body.get("originScene"), dict) else None
            )
            row.build_mode = bool(body.get("buildMode") is True)
            row.deleted_at = None
            row.saved_at = now
            row.updated_at = now
    return {"item": _scene_view(row)}


@router.delete("/physicsos/learning/scenes/{scene_id}")
async def delete_scene(
    scene_id: str,
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
) -> dict[str, Any]:
    check_owner_header(request, actor, "x-physicsos-learning-owner", mismatch_code="LEARNING_OWNER_MISMATCH")
    now = datetime.now(UTC)
    pk = f"{actor.owner_key}|{scene_id}"[:240]
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(SavedScene, pk)
            if row is not None:
                row.deleted_at = now
                row.updated_at = now
    return {"ok": True}


def _product_state_view(kind: str, row: PersonalProductState) -> dict[str, Any]:
    if kind == "recent_scene":
        out: dict[str, Any] = {
            "sceneId": row.resource_id,
            "recentGeneration": row.generation,
            "recentVersion": row.version,
            "recentState": row.state,
        }
        if row.restore_state:
            out["recentRestoreState"] = row.restore_state
        return out
    out = {
        "projectId": row.resource_id,
        "generation": row.generation,
        "version": row.version,
        "state": row.state,
        "updatedAt": iso_utc(row.updated_at),
    }
    if row.restore_state:
        out["restoreState"] = row.restore_state
    return out


async def _mutate_product_state(
    request: Request, actor: Actor, kind: str, resource_id: str
) -> tuple[PersonalProductState, dict[str, Any] | None]:
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    action = str(body.get("action") or "")
    if action not in {"delete", "restore", "archive", "unarchive", "reopen"}:
        raise ApiError("BAD_REQUEST", 400, "不支持的生命周期动作")
    exp_gen = int(body.get("expectedGeneration", -1))
    exp_ver = int(body.get("expectedVersion", -1))
    op_id = str(body.get("operationId") or "")
    if not op_id:
        raise ApiError("BAD_REQUEST", 400, "缺少 operationId")
    req_hash = canonical_sha256({"action": action, "expectedGeneration": exp_gen, "expectedVersion": exp_ver})
    now = datetime.now(UTC)
    pk = f"{actor.owner_key}|{kind}|{resource_id}"[:260]
    scene_item: dict[str, Any] | None = None

    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PersonalProductState, pk)
            if row is None:
                row = PersonalProductState(
                    id=pk,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    resource_kind=kind,
                    resource_id=resource_id,
                    generation=0,
                    version=0,
                    state="live",
                    updated_at=now,
                )
                session.add(row)
            last_op = row.last_operation_json
            if isinstance(last_op, dict) and last_op.get("id") == op_id:
                if last_op.get("hash") != req_hash:
                    raise ApiError("OPERATION_CONFLICT", 409, "相同 operationId 请求内容不一致")
                return row, scene_item
            if row.generation != exp_gen or row.version != exp_ver:
                raise ApiError(
                    "CONFLICT",
                    409,
                    "资源状态已变更，请刷新后重试",
                    {"current": _product_state_view(kind, row)},
                )
            if action == "archive":
                row.state = "archived"
            elif action in {"unarchive", "reopen"}:
                row.state = "live"
                row.restore_state = None
            elif action == "delete":
                row.restore_state = "archived" if row.state == "archived" else "live"
                row.state = "deleted"
                row.generation += 1
            elif action == "restore":
                row.state = row.restore_state or "live"
                row.restore_state = None
                row.generation += 1
            row.version += 1
            row.last_operation_json = {"id": op_id, "hash": req_hash}
            row.updated_at = now
            if kind == "recent_scene":
                sc = await session.get(SavedScene, f"{actor.owner_key}|{resource_id}"[:240])
                if sc is not None:
                    scene_item = _scene_view(sc)
    return row, scene_item


@router.get("/physicsos/learning/product-state/recent-scenes")
async def list_product_recent_scenes(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    state: str = "live",
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    cursor: str | None = None,
) -> dict[str, Any]:
    require_cookie_only(request)
    check_owner_header(
        request, actor, "x-physicsos-learning-owner", required=True, mismatch_code="LEARNING_OWNER_MISMATCH"
    )
    offset = int(cursor) if cursor and cursor.isdigit() else 0
    async with db_from(request).sessions() as session:
        scenes = list(
            (
                await session.scalars(
                    select(SavedScene)
                    .where(SavedScene.owner_key == actor.owner_key, SavedScene.deleted_at.is_(None))
                    .order_by(SavedScene.updated_at.desc())
                )
            ).all()
        )
        states = {
            r.resource_id: r
            for r in (
                await session.scalars(
                    select(PersonalProductState).where(
                        PersonalProductState.owner_key == actor.owner_key,
                        PersonalProductState.resource_kind == "recent_scene",
                    )
                )
            ).all()
        }
    filtered: list[dict[str, Any]] = []
    for sc in scenes:
        st = states.get(sc.scene_id)
        cur_state = st.state if st is not None else "live"
        if state != "all" and cur_state != state:
            continue
        item = _scene_view(sc)
        item["recentGeneration"] = st.generation if st is not None else 0
        item["recentVersion"] = st.version if st is not None else 0
        item["recentState"] = cur_state
        if st and st.restore_state:
            item["recentRestoreState"] = st.restore_state
        filtered.append(item)
    page = filtered[offset : offset + limit]
    resp: dict[str, Any] = {"items": page}
    if offset + limit < len(filtered):
        resp["nextCursor"] = str(offset + limit)
    return resp


@router.get("/physicsos/learning/product-state/recent-scenes/{scene_id}")
async def get_product_recent_scene(
    scene_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    require_cookie_only(request)
    check_owner_header(
        request, actor, "x-physicsos-learning-owner", required=True, mismatch_code="LEARNING_OWNER_MISMATCH"
    )
    pk = f"{actor.owner_key}|recent_scene|{scene_id}"[:260]
    async with db_from(request).sessions() as session:
        row = await session.get(PersonalProductState, pk)
    if row is None:
        return {
            "state": {
                "sceneId": scene_id,
                "recentGeneration": 0,
                "recentVersion": 0,
                "recentState": "live",
            }
        }
    return {"state": _product_state_view("recent_scene", row)}


@router.post("/physicsos/learning/product-state/recent-scenes/{scene_id}")
async def post_product_recent_scene(
    scene_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    require_cookie_only(request)
    check_owner_header(
        request, actor, "x-physicsos-learning-owner", required=True, mismatch_code="LEARNING_OWNER_MISMATCH"
    )
    row, item = await _mutate_product_state(request, actor, "recent_scene", scene_id)
    resp: dict[str, Any] = {"state": _product_state_view("recent_scene", row)}
    if item is not None:
        resp["item"] = item
    return resp


@router.get("/physicsos/learning/product-state/projects")
async def list_product_projects(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    state: str = "all",
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    cursor: str | None = None,
) -> dict[str, Any]:
    require_cookie_only(request)
    check_owner_header(
        request, actor, "x-physicsos-learning-owner", required=True, mismatch_code="LEARNING_OWNER_MISMATCH"
    )
    offset = int(cursor) if cursor and cursor.isdigit() else 0
    stmt = select(PersonalProductState).where(
        PersonalProductState.owner_key == actor.owner_key,
        PersonalProductState.resource_kind == "project",
    )
    if state != "all":
        stmt = stmt.where(PersonalProductState.state == state)
    async with db_from(request).sessions() as session:
        rows = list(
            (
                await session.scalars(
                    stmt.order_by(PersonalProductState.updated_at.desc()).offset(offset).limit(limit + 1)
                )
            ).all()
        )
    resp: dict[str, Any] = {"items": [_product_state_view("project", r) for r in rows[:limit]]}
    if len(rows) > limit:
        resp["nextCursor"] = str(offset + limit)
    return resp


@router.get("/physicsos/learning/product-state/projects/{project_id}")
async def get_product_project(
    project_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    require_cookie_only(request)
    check_owner_header(
        request, actor, "x-physicsos-learning-owner", required=True, mismatch_code="LEARNING_OWNER_MISMATCH"
    )
    pk = f"{actor.owner_key}|project|{project_id}"[:260]
    async with db_from(request).sessions() as session:
        row = await session.get(PersonalProductState, pk)
    if row is None:
        return {
            "state": {
                "projectId": project_id,
                "generation": 0,
                "version": 0,
                "state": "live",
                "updatedAt": iso_utc(datetime.now(UTC)),
            }
        }
    return {"state": _product_state_view("project", row)}


@router.post("/physicsos/learning/product-state/projects/{project_id}")
async def post_product_project(
    project_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    require_cookie_only(request)
    check_owner_header(
        request, actor, "x-physicsos-learning-owner", required=True, mismatch_code="LEARNING_OWNER_MISMATCH"
    )
    row, _ = await _mutate_product_state(request, actor, "project", project_id)
    return {"state": _product_state_view("project", row)}


@router.get("/physicsos/learning/product-state/session-projects")
async def list_session_projects(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    cursor: str | None = None,
) -> dict[str, Any]:
    require_cookie_only(request)
    check_owner_header(
        request, actor, "x-physicsos-learning-owner", required=True, mismatch_code="LEARNING_OWNER_MISMATCH"
    )
    offset = int(cursor) if cursor and cursor.isdigit() else 0
    async with db_from(request).sessions() as session:
        rows = list(
            (
                await session.scalars(
                    select(SessionProjectAssignment)
                    .where(SessionProjectAssignment.owner_key == actor.owner_key)
                    .order_by(SessionProjectAssignment.updated_at.desc())
                    .offset(offset)
                    .limit(limit + 1)
                )
            ).all()
        )
    items = [
        {
            "assigned": r.project_id is not None,
            "sessionId": r.session_id,
            "projectId": r.project_id,
            "version": r.version,
            "updatedAt": iso_utc(r.updated_at),
        }
        for r in rows[:limit]
    ]
    resp: dict[str, Any] = {"items": items}
    if len(rows) > limit:
        resp["nextCursor"] = str(offset + limit)
    return resp


@router.get("/physicsos/learning/product-state/session-projects/{session_id}")
async def get_session_project(
    session_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    require_cookie_only(request)
    check_owner_header(
        request, actor, "x-physicsos-learning-owner", required=True, mismatch_code="LEARNING_OWNER_MISMATCH"
    )
    pk = f"{actor.owner_key}|{session_id}"[:260]
    async with db_from(request).sessions() as session:
        row = await session.get(SessionProjectAssignment, pk)
    if row is None:
        return {
            "assignment": {
                "assigned": False,
                "sessionId": session_id,
                "projectId": None,
                "version": 0,
                "updatedAt": iso_utc(datetime.now(UTC)),
            }
        }
    return {
        "assignment": {
            "assigned": row.project_id is not None,
            "sessionId": row.session_id,
            "projectId": row.project_id,
            "version": row.version,
            "updatedAt": iso_utc(row.updated_at),
        }
    }


@router.post("/physicsos/learning/product-state/session-projects/{session_id}")
async def assign_session_project(
    session_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    require_cookie_only(request)
    check_owner_header(
        request, actor, "x-physicsos-learning-owner", required=True, mismatch_code="LEARNING_OWNER_MISMATCH"
    )
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    project_id = body.get("projectId")
    exp_ver = int(body.get("expectedVersion", -1))
    op_id = str(body.get("operationId") or "")
    if not op_id:
        raise ApiError("BAD_REQUEST", 400, "缺少 operationId")
    req_hash = canonical_sha256({"projectId": project_id, "expectedVersion": exp_ver})
    now = datetime.now(UTC)
    pk = f"{actor.owner_key}|{session_id}"[:260]
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(SessionProjectAssignment, pk)
            if row is None:
                row = SessionProjectAssignment(
                    id=pk,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    session_id=session_id,
                    project_id=None,
                    version=0,
                    updated_at=now,
                )
                session.add(row)
            if isinstance(row.last_operation_json, dict) and row.last_operation_json.get("id") == op_id:
                if row.last_operation_json.get("hash") != req_hash:
                    raise ApiError("OPERATION_CONFLICT", 409, "operationId 冲突")
            else:
                if row.version != exp_ver:
                    raise ApiError("CONFLICT", 409, "会话归属版本冲突")
                row.project_id = str(project_id) if project_id else None
                row.version += 1
                row.last_operation_json = {"id": op_id, "hash": req_hash}
                row.updated_at = now
    return {
        "assignment": {
            "assigned": row.project_id is not None,
            "sessionId": row.session_id,
            "projectId": row.project_id,
            "version": row.version,
            "updatedAt": iso_utc(row.updated_at),
        }
    }


# ---------------------------------------------------------------------------
# 2. /physicsos/usage + /physicsos/admin/usage
# ---------------------------------------------------------------------------


def _empty_tokens() -> dict[str, int]:
    return {
        "inputTokens": 0,
        "outputTokens": 0,
        "cacheReadTokens": 0,
        "cacheWriteTokens": 0,
        "reasoningTokens": 0,
        "totalTokens": 0,
    }


def _add_tokens(dst: dict[str, int], usage: dict[str, Any] | None) -> None:
    if not isinstance(usage, dict):
        return
    inp = int(usage.get("inputTokens") or 0)
    out = int(usage.get("outputTokens") or 0)
    cr = int(usage.get("cacheReadTokens") or 0)
    cw = int(usage.get("cacheWriteTokens") or 0)
    rs = int(usage.get("reasoningTokens") or 0)
    tot = int(usage.get("totalTokens") or (inp + out))
    dst["inputTokens"] += inp
    dst["outputTokens"] += out
    dst["cacheReadTokens"] += cr
    dst["cacheWriteTokens"] += cw
    dst["reasoningTokens"] += rs
    dst["totalTokens"] += tot


async def _build_usage_summary(
    request: Request,
    *,
    scope: str,
    owner_key: str | None,
    school_id: str | None,
    date_from: str,
    date_to: str,
) -> dict[str, Any]:
    ev_stmt = select(UsageEvent).where(UsageEvent.date >= date_from, UsageEvent.date <= date_to)
    rc_stmt = select(UsageReceipt).where(UsageReceipt.date >= date_from, UsageReceipt.date <= date_to)
    if owner_key is not None:
        ev_stmt = ev_stmt.where(UsageEvent.owner_key == owner_key)
        rc_stmt = rc_stmt.where(UsageReceipt.owner_key == owner_key)
    elif school_id is not None:
        ev_stmt = ev_stmt.where(UsageEvent.school_id == school_id)
        rc_stmt = rc_stmt.where(UsageReceipt.school_id == school_id)
    async with db_from(request).sessions() as session:
        events = list((await session.scalars(ev_stmt)).all())
        receipts = list((await session.scalars(rc_stmt)).all())

    daily_map: dict[str, dict[str, Any]] = {}
    total_visits = total_uses = reported = missing = 0
    total_tokens = _empty_tokens()
    sys_tokens = _empty_tokens()
    sys_reported = sys_missing = 0

    for ev in events:
        d = daily_map.setdefault(
            ev.date,
            {
                "date": ev.date,
                "visits": 0,
                "uses": 0,
                "reportedCalls": 0,
                "missingCalls": 0,
                "tokens": _empty_tokens(),
            },
        )
        if ev.kind == "visit":
            d["visits"] += 1
            total_visits += 1
        else:
            d["uses"] += 1
            total_uses += 1

    for rc in receipts:
        if rc.scope == "system":
            if rc.usage_json:
                sys_reported += 1
                _add_tokens(sys_tokens, rc.usage_json)
            else:
                sys_missing += 1
            continue
        d = daily_map.setdefault(
            rc.date,
            {
                "date": rc.date,
                "visits": 0,
                "uses": 0,
                "reportedCalls": 0,
                "missingCalls": 0,
                "tokens": _empty_tokens(),
            },
        )
        if rc.usage_json:
            d["reportedCalls"] += 1
            reported += 1
            _add_tokens(d["tokens"], rc.usage_json)
            _add_tokens(total_tokens, rc.usage_json)
        else:
            d["missingCalls"] += 1
            missing += 1

    daily = [daily_map[k] for k in sorted(daily_map)]
    return {
        "scope": scope,
        "timezone": "Asia/Shanghai",
        "from": date_from,
        "to": date_to,
        "visits": total_visits,
        "uses": total_uses,
        "activeDays": len(daily),
        "tokens": total_tokens,
        "coverage": {"reportedCalls": reported, "missingCalls": missing, "unavailableSessions": 0},
        "system": {"reportedCalls": sys_reported, "missingCalls": sys_missing, "tokens": sys_tokens},
        "daily": daily,
        "updatedAt": iso_utc(datetime.now(UTC)),
    }


@router.get("/physicsos/usage")
async def get_usage_summary(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    from_date: Annotated[str | None, Query(alias="from")] = None,
    to_date: Annotated[str | None, Query(alias="to")] = None,
) -> dict[str, Any]:
    check_owner_header(request, actor, "x-physicsos-usage-owner", mismatch_status=401)
    today = shanghai_day()
    default_from = (datetime.now(SHANGHAI_TZ) - timedelta(days=29)).strftime("%Y-%m-%d")
    return await _build_usage_summary(
        request,
        scope="account",
        owner_key=actor.owner_key,
        school_id=None,
        date_from=from_date or default_from,
        date_to=to_date or today,
    )


@router.get("/physicsos/admin/usage")
async def get_admin_usage_summary(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    from_date: Annotated[str | None, Query(alias="from")] = None,
    to_date: Annotated[str | None, Query(alias="to")] = None,
    schoolId: str | None = None,
) -> dict[str, Any]:
    check_owner_header(request, actor, "x-physicsos-usage-owner", mismatch_status=401)
    if actor.role not in {"SUPER_ADMIN", "SCHOOL_ADMIN"}:
        raise ApiError("FORBIDDEN", 403, "仅管理员可查看汇总用量")
    today = shanghai_day()
    default_from = (datetime.now(SHANGHAI_TZ) - timedelta(days=29)).strftime("%Y-%m-%d")
    target_school = actor.school_id if actor.role == "SCHOOL_ADMIN" else schoolId
    scope = "school" if target_school else "platform"
    return await _build_usage_summary(
        request,
        scope=scope,
        owner_key=None,
        school_id=target_school,
        date_from=from_date or default_from,
        date_to=to_date or today,
    )


@router.post("/physicsos/usage/events")
async def record_usage_event(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    check_owner_header(request, actor, "x-physicsos-usage-owner", mismatch_status=401)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    ev_id = str(body.get("id") or "")
    kind = str(body.get("kind") or "")
    surface = str(body.get("surface") or "")
    action = str(body["action"]) if body.get("action") else None
    if not ev_id or kind not in {"visit", "use"} or not surface:
        raise ApiError("BAD_REQUEST", 400, "用量事件字段无效")
    req_hash = canonical_sha256({"id": ev_id, "kind": kind, "surface": surface, "action": action})
    now = datetime.now(UTC)
    pk = f"{actor.owner_key}|{ev_id}"[:260]
    async with db_from(request).sessions() as session:
        async with session.begin():
            existing = await session.get(UsageEvent, pk)
            if existing is not None:
                if existing.request_hash != req_hash:
                    raise ApiError("CONFLICT", 409, "重复用量事件内容不一致")
                at_str = iso_utc(existing.at)
            else:
                session.add(
                    UsageEvent(
                        id=pk,
                        owner_key=actor.owner_key,
                        school_id=actor.school_id,
                        event_id=ev_id,
                        kind=kind,
                        surface=surface[:64],
                        action=action[:64] if action else None,
                        date=shanghai_day(now),
                        request_hash=req_hash,
                        at=now,
                    )
                )
                at_str = iso_utc(now)
    out: dict[str, Any] = {"id": ev_id, "kind": kind, "surface": surface, "at": at_str}
    if action:
        out["action"] = action
    return out


# ---------------------------------------------------------------------------
# 3. /physicsos/activity/v1 + /physicsos/admin/activity/v1
# ---------------------------------------------------------------------------


@router.get("/physicsos/activity/v1/capabilities")
async def activity_capabilities(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    require_cookie_only(request)
    check_owner_header(request, actor, "x-physicsos-activity-owner", mismatch_status=401)
    return {
        "schemaVersion": 1,
        "mode": "enabled",
        "collectionEnabled": True,
        "queryCapacityVerified": True,
    }


@router.post("/physicsos/activity/v1/events")
async def record_activity_event(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    require_cookie_only(request)
    check_owner_header(request, actor, "x-physicsos-activity-owner", mismatch_status=401)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "活跃事件必须是 JSON 对象")
    kind = str(body.get("kind") or "")
    ev_id = str(body.get("id") or "")
    page_id = str(body.get("pageInstanceId") or "")
    module = str(body.get("module") or "")
    if kind not in {"visit", "open"} or not ev_id or not page_id or module not in _VALID_ACTIVITY_MODULES:
        raise ApiError("BAD_REQUEST", 400, "活跃事件参数无效")
    now = datetime.now(UTC)
    day_str = shanghai_day(now)
    op_hash = canonical_sha256({"kind": kind, "id": ev_id})
    req_hash = canonical_sha256({"kind": kind, "id": ev_id, "pageInstanceId": page_id, "module": module})
    pk = f"{actor.owner_key}|{day_str}|0"[:260]
    status_str = "recorded"
    async with db_from(request).sessions() as session:
        async with session.begin():
            bucket = await session.get(ActivityBucket, pk)
            if bucket is None:
                bucket = ActivityBucket(
                    id=pk,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    day=day_str,
                    shard=0,
                    visits=0,
                    opens=0,
                    uses=0,
                    modules_json=[],
                    dedup_json={},
                )
                session.add(bucket)
            dedup = dict(bucket.dedup_json or {})
            if op_hash in dedup:
                if dedup[op_hash] != req_hash:
                    raise ApiError("ACTIVITY_CONFLICT", 409, "活跃事件重复但内容不一致")
                status_str = "duplicate"
            else:
                dedup[op_hash] = req_hash
                bucket.dedup_json = dedup
                if kind == "visit":
                    bucket.visits += 1
                else:
                    bucket.opens += 1
                mods = [dict(m) for m in (bucket.modules_json or [])]
                mod_row = next((m for m in mods if m.get("module") == module), None)
                if mod_row is None:
                    mod_row = {"module": module, "visits": 0, "opens": 0, "uses": 0}
                    mods.append(mod_row)
                if kind == "visit":
                    mod_row["visits"] = int(mod_row.get("visits", 0)) + 1
                else:
                    mod_row["opens"] = int(mod_row.get("opens", 0)) + 1
                bucket.modules_json = mods
    return {"status": status_str, "occurredAt": iso_utc(now)}


def _activity_window(days: int, to_str: str | None) -> tuple[str, str, dict[str, Any]]:
    now = datetime.now(SHANGHAI_TZ)
    end_day = to_str or now.strftime("%Y-%m-%d")
    try:
        end_dt = datetime.strptime(end_day, "%Y-%m-%d")
    except ValueError as exc:
        raise ApiError("BAD_REQUEST", 400, "日期格式无效") from exc
    start_day = (end_dt - timedelta(days=max(days, 1) - 1)).strftime("%Y-%m-%d")
    now_iso = iso_utc(datetime.now(UTC))
    envelope = {
        "version": 1,
        "timezone": "Asia/Shanghai",
        "from": start_day,
        "to": end_day,
        "collectionStartedAt": start_day + "T00:00:00+08:00",
        "updatedAt": now_iso,
        "integrity": {
            "state": "complete",
            "codes": [],
            "pendingReceipts": 0,
            "sources": [
                {"source": src, "caughtUp": True, "lastCheckedAt": now_iso}
                for src in ("experiment-run", "canvas-edit", "whiteboard-edit", "courseware-session")
            ],
        },
        "rankingExclusions": {"schoolIds": [], "accounts": []},
    }
    return start_day, end_day, envelope


@router.get("/physicsos/admin/activity/v1/users")
async def admin_activity_user_detail(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    schoolId: str,
    username: str,
    days: int = 7,
    to: str | None = None,
) -> dict[str, Any]:
    require_cookie_only(request)
    check_owner_header(request, actor, "x-physicsos-activity-owner", mismatch_status=401)
    if actor.role not in {"SUPER_ADMIN", "SCHOOL_ADMIN"}:
        raise ApiError("FORBIDDEN", 403, "仅管理员可查看用户活跃明细")
    if actor.role == "SCHOOL_ADMIN" and schoolId != actor.school_id:
        raise ApiError("FORBIDDEN", 403, "无权查看其他学校数据")
    start_day, end_day, envelope = _activity_window(days, to)
    target_key = f"{schoolId}:{username}"
    async with db_from(request).sessions() as session:
        rows = list(
            (
                await session.scalars(
                    select(ActivityBucket).where(
                        ActivityBucket.owner_key == target_key,
                        ActivityBucket.day >= start_day,
                        ActivityBucket.day <= end_day,
                    )
                )
            ).all()
        )
    visits = sum(r.visits for r in rows)
    opens = sum(r.opens for r in rows)
    uses = sum(r.uses for r in rows)
    mod_totals: dict[str, dict[str, Any]] = {}
    for r in rows:
        for m in r.modules_json or []:
            mn = str(m.get("module") or "app")
            agg = mod_totals.setdefault(mn, {"module": mn, "visits": 0, "opens": 0, "uses": 0})
            agg["visits"] += int(m.get("visits") or 0)
            agg["opens"] += int(m.get("opens") or 0)
            agg["uses"] += int(m.get("uses") or 0)
    return {
        **envelope,
        "schoolId": schoolId,
        "username": username,
        "visits": visits,
        "opens": opens,
        "uses": uses,
        "modules": list(mod_totals.values()),
    }


@router.get("/physicsos/admin/activity/v1/schools")
async def admin_activity_school_ranking(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    schoolId: str | None = None,
    days: int = 7,
    to: str | None = None,
    q: str | None = None,
    page: Annotated[int, Query(ge=1)] = 1,
    pageSize: Annotated[int, Query(ge=1, le=100)] = 20,
    sort: str = "uses",
    order: str = "desc",
) -> dict[str, Any]:
    require_cookie_only(request)
    check_owner_header(request, actor, "x-physicsos-activity-owner", mismatch_status=401)
    if actor.role not in {"SUPER_ADMIN", "SCHOOL_ADMIN"}:
        raise ApiError("FORBIDDEN", 403, "仅管理员可查看学校活跃排行")
    if actor.role == "SCHOOL_ADMIN" and schoolId is not None and schoolId != actor.school_id:
        raise ApiError("FORBIDDEN", 403, "无权查看其他学校数据")
    start_day, end_day, envelope = _activity_window(days, to)
    async with db_from(request).sessions() as session:
        ranking = await query_school_ranking(
            session, school_id=actor.school_id if actor.role == "SCHOOL_ADMIN" else schoolId,
            start_day=start_day, end_day=end_day, as_of=envelope["updatedAt"],
            public_url=request.app.state.settings.public_url,
            q=q, page=page, page_size=pageSize, sort=sort, order=order,
        )
    return {**envelope, **ranking}


# ---------------------------------------------------------------------------
# 4. /physicsos/experiment-runs/v1 (capabilities, prepare, record)
# ---------------------------------------------------------------------------


@router.get("/physicsos/experiment-runs/v1/capabilities")
async def experiment_run_capabilities(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    require_cookie_only(request, code="RUN_COOKIE_ONLY")
    check_owner_header(
        request,
        actor,
        "x-physicsos-experiment-run-owner",
        required=True,
        mismatch_status=401,
        mismatch_code="ACCOUNT_CHANGED",
    )
    return {
        "schemaVersion": 1,
        "capability": "experiment-run-v1",
        "mode": "enabled",
        "recordingEnabled": True,
        "capabilityGeneration": _RUN_CAPABILITY_GENERATION,
        "provenance": "client-observed",
        "boundary": "platform-engine-first-step",
        "scope": "lab-workspace",
        "permitTtlMs": 60_000,
    }


@router.post("/physicsos/experiment-runs/v1/prepare")
async def prepare_experiment_run(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    require_cookie_only(request, code="RUN_COOKIE_ONLY")
    check_owner_header(
        request,
        actor,
        "x-physicsos-experiment-run-owner",
        required=True,
        mismatch_status=401,
        mismatch_code="ACCOUNT_CHANGED",
    )
    if request.headers.get("x-physicsos-experiment-run-capability") != "experiment-run-v1":
        raise ApiError("RUN_CAPABILITY_REQUIRED", 426, "请更新实验运行记录客户端")
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    run_id = str(body.get("runId") or "")
    exp_id = str(body.get("experimentId") or "")
    cap_gen = str(body.get("expectedCapabilityGeneration") or "")
    if not run_id or not exp_id or cap_gen != _RUN_CAPABILITY_GENERATION:
        raise ApiError("RUN_GENERATION_MISMATCH", 409, "运行能力代际已更新，请重新获取")
    permit = secrets.token_urlsafe(32)
    permit_hash = hashlib.sha256(permit.encode("ascii")).hexdigest()
    prep_hash = canonical_sha256({"runId": run_id, "experimentId": exp_id, "cap": cap_gen})
    now = datetime.now(UTC)
    expires = now + timedelta(seconds=60)
    async with db_from(request).sessions() as session:
        async with session.begin():
            existing = await session.get(ExperimentRun, run_id)
            if existing is not None:
                if existing.owner_key != actor.owner_key or existing.prepare_hash != prep_hash:
                    raise ApiError("RUN_CONFLICT", 409, "运行 ID 已存在")
                existing.permit_hash = permit_hash
                existing.expires_at = expires
            else:
                session.add(
                    ExperimentRun(
                        run_id=run_id,
                        owner_key=actor.owner_key,
                        school_id=actor.school_id,
                        experiment_id=exp_id[:128],
                        state="prepared",
                        capability_generation=cap_gen,
                        prepare_hash=prep_hash,
                        permit_hash=permit_hash,
                        prepared_at=now,
                        expires_at=expires,
                    )
                )
    return {
        "runId": run_id,
        "experimentId": exp_id,
        "expectedCapabilityGeneration": cap_gen,
        "permit": permit,
        "expiresAt": iso_utc(expires),
    }


@router.post("/physicsos/experiment-runs/v1/record")
async def record_experiment_run(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    require_cookie_only(request, code="RUN_COOKIE_ONLY")
    check_owner_header(
        request,
        actor,
        "x-physicsos-experiment-run-owner",
        required=True,
        mismatch_status=401,
        mismatch_code="ACCOUNT_CHANGED",
    )
    if request.headers.get("x-physicsos-experiment-run-capability") != "experiment-run-v1":
        raise ApiError("RUN_CAPABILITY_REQUIRED", 426, "请更新实验运行记录客户端")
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    run_id = str(body.get("runId") or "")
    exp_id = str(body.get("experimentId") or "")
    permit = str(body.get("permit") or "")
    permit_hash = hashlib.sha256(permit.encode("ascii")).hexdigest()
    now = datetime.now(UTC)
    replayed = False
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(ExperimentRun, run_id)
            if row is None or row.owner_key != actor.owner_key or row.experiment_id != exp_id:
                raise ApiError("RUN_NOT_FOUND", 404, "未找到对应的实验运行许可")
            if row.permit_hash != permit_hash:
                raise ApiError("RUN_PERMIT_INVALID", 403, "运行许可无效")
            if row.state == "recorded":
                replayed = True
                recorded_at = row.recorded_at or now
            else:
                if as_utc(row.expires_at) < now:
                    raise ApiError("RUN_PERMIT_EXPIRED", 410, "运行许可已过期")
                row.state = "recorded"
                row.recorded_at = now
                row.stable_hash = canonical_sha256({"runId": run_id, "experimentId": exp_id})
                recorded_at = now
    return {
        "runId": run_id,
        "experimentId": exp_id,
        "recordedAt": iso_utc(recorded_at),
        "provenance": "client-observed",
        "boundary": "platform-engine-first-step",
        "scope": "lab-workspace",
        "replayed": replayed,
    }
