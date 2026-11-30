from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Path, Request
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.api.deps import get_db_session, require_cookie_writer
from physicsos_api.conversations.problems import (
    ProblemError,
    ProblemPatch,
    get_problem,
    list_problems,
    patch_problem,
)
from physicsos_api.db.models import AgentAttachment
from physicsos_api.identity.provider import current_actor
from physicsos_api.schemas import Actor, OpaqueId

router = APIRouter(prefix="/physicsos/v1", tags=["conversation problems"])
Db = Annotated[AsyncSession, Depends(get_db_session)]
Reader = Annotated[Actor, Depends(current_actor)]
Writer = Annotated[Actor, Depends(require_cookie_writer)]


def problem_http_error(error: ProblemError) -> HTTPException:
    return HTTPException(status_code=error.status, detail={"code": error.code, "message": str(error)})


@router.get("/sessions/{session_id}/problems")
async def index(session_id: OpaqueId, actor: Reader, db: Db) -> dict[str, list[dict[str, Any]]]:
    try:
        return {"problems": await list_problems(db, actor, session_id)}
    except ProblemError as exc:
        raise problem_http_error(exc) from exc


@router.get("/sessions/{session_id}/problems/{problem_id}")
async def detail(session_id: OpaqueId, problem_id: OpaqueId, actor: Reader, db: Db) -> dict[str, Any]:
    try:
        return await get_problem(db, actor, session_id, problem_id)
    except ProblemError as exc:
        raise problem_http_error(exc) from exc


@router.get("/sessions/{session_id}/problems/{problem_id}/revisions/{revision}")
async def revision_detail(
    session_id: OpaqueId,
    problem_id: OpaqueId,
    revision: Annotated[int, Path(ge=1, le=2_147_483_647)],
    actor: Reader,
    db: Db,
) -> dict[str, Any]:
    try:
        return await get_problem(db, actor, session_id, problem_id, revision)
    except ProblemError as exc:
        raise problem_http_error(exc) from exc


@router.patch("/sessions/{session_id}/problems/{problem_id}")
async def revise(
    session_id: OpaqueId, problem_id: OpaqueId, body: ProblemPatch, request: Request, actor: Writer, db: Db
) -> dict[str, Any]:
    try:
        result = await patch_problem(db, actor, session_id, problem_id, body)
    except ProblemError as exc:
        raise problem_http_error(exc) from exc
    hub = getattr(request.app.state, "event_hub", None)
    if hub is not None:
        hub.publish_committed(session_id)
    return result


@router.delete("/attachments/{attachment_id}", status_code=204)
async def withdraw(attachment_id: OpaqueId, actor: Writer, db: Db) -> None:
    async with db.begin():
        row = await db.scalar(
            select(AgentAttachment)
            .where(
                AgentAttachment.id == attachment_id,
                AgentAttachment.account_id == actor.account_id,
                AgentAttachment.owner_key == actor.owner_key,
                AgentAttachment.school_id == actor.school_id,
            )
            .with_for_update()
        )
        if row is None:
            raise HTTPException(404, "attachment not found")
        if row.revoked_at is None:
            row.revoked_at = func.now()
