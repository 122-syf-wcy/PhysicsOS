"""Private business API. Worker state, author input and source attachments never cross this boundary."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import AwareDatetime, Field, StrictInt

from physicsos_api.core.errors import ApiError
from physicsos_api.core.permissions import require_cookie_writer
from physicsos_api.identity.provider import current_actor
from physicsos_api.schemas import Actor, OpaqueId, StrictModel
from physicsos_api.teaching.common import db_from

from . import visual_code, visual_jobs as jobs
from .visual_inputs import MAX_ATTACHMENTS, MAX_FRAMES

ReadActor = Annotated[Actor, Depends(current_actor)]
WriteActor = Annotated[Actor, Depends(require_cookie_writer)]


def _private(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(
    prefix="/physicsos/v1/visualizations", tags=["visualizations"], dependencies=[Depends(_private)]
)


class Submit(StrictModel):
    session_id: OpaqueId
    parent_run_id: OpaqueId
    call_key: OpaqueId
    brief: str = Field(min_length=1, max_length=8000)
    mode: Literal["auto", "3d", "animation", "experiment"] = "auto"
    attachment_ids: list[OpaqueId] = Field(default_factory=list, max_length=MAX_ATTACHMENTS)
    pages: list[StrictInt] | None = Field(default=None, min_length=1, max_length=MAX_FRAMES)
    base_version_id: OpaqueId | None = None
    renderer: Literal["lesson", "threejs"] = "lesson"


class Supplement(StrictModel):
    text: str = Field(min_length=1, max_length=4000)
    attachment_ids: list[OpaqueId] = Field(default_factory=list, max_length=MAX_ATTACHMENTS)


class Grant(StrictModel):
    account_id: OpaqueId
    expires_at: AwareDatetime


@router.post("/jobs")
async def submit(body: Submit, request: Request, actor: WriteActor) -> dict[str, Any]:
    if body.renderer == "threejs" and not visual_code.enabled(request.app.state.settings):
        raise ApiError("VISUAL_CODE_DISABLED", 503, "Three.js 作品服务暂不可用。")
    return {"job": await jobs.submit_visual_job(db_from(request), actor, **body.model_dump())}


@router.get("/code/capability")
async def code_capability(request: Request, actor: ReadActor) -> dict[str, bool]:
    return {"enabled": actor.role in jobs._AUTHORS and visual_code.enabled(request.app.state.settings)}


@router.get("/jobs")
async def list_jobs(
    request: Request,
    actor: ReadActor,
    sessionId: OpaqueId | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> dict[str, Any]:
    return {"jobs": await jobs.list_visual_jobs(db_from(request), actor, session_id=sessionId, limit=limit)}


@router.get("/jobs/{jobId}")
async def job(jobId: OpaqueId, request: Request, actor: ReadActor) -> dict[str, Any]:
    return {"job": await jobs.get_visual_job(db_from(request), actor, jobId)}


@router.post("/jobs/{jobId}/cancel")
async def cancel(jobId: OpaqueId, request: Request, actor: WriteActor) -> dict[str, Any]:
    return {"job": await jobs.cancel_visual_job(db_from(request), actor, jobId)}


@router.post("/jobs/{jobId}/resume")
async def resume(jobId: OpaqueId, request: Request, actor: WriteActor) -> dict[str, Any]:
    if not visual_code.enabled(request.app.state.settings):
        raise ApiError("VISUAL_CODE_DISABLED", 503, "Three.js 作品服务暂不可用。")
    return {"job": await jobs.resume_visual_job(db_from(request), actor, jobId)}


@router.post("/jobs/{jobId}/supplement")
async def supplement(
    jobId: OpaqueId, body: Supplement, request: Request, actor: WriteActor
) -> dict[str, Any]:
    return {"job": await jobs.supplement_visual_job(db_from(request), actor, jobId, **body.model_dump())}


@router.get("/works/{versionId}")
async def work(versionId: OpaqueId, request: Request, actor: ReadActor) -> dict[str, Any]:
    return {"work": await jobs.get_visual_work(db_from(request), actor, versionId)}


@router.get("/works/{versionId}/source")
async def source(versionId: OpaqueId, request: Request, actor: ReadActor) -> dict[str, Any]:
    return await jobs.get_visual_source(db_from(request), actor, versionId)


@router.post("/works/{versionId}/playback")
async def playback(versionId: OpaqueId, request: Request, actor: WriteActor) -> dict[str, str]:
    settings = request.app.state.settings
    if not visual_code.enabled(settings):
        raise ApiError("VISUAL_CODE_DISABLED", 503, "Three.js 作品服务暂不可用。")
    sha = await jobs.authorize_code_playback(db_from(request), actor, versionId)
    return visual_code.issue_playback(settings, actor, versionId, sha)


@router.get("/runtime/{ticket}", include_in_schema=False)
async def runtime(ticket: str, request: Request, response: Response) -> dict[str, Any]:
    # This private JSON endpoint is reached by the runtime gateway, never by the iframe.
    settings = request.app.state.settings
    hosts = request.headers.getlist("x-visual-playback-host")
    if (
        not visual_code.enabled(settings)
        or len(hosts) != 1
        or request.headers.get("cookie") is not None
        or settings.environment == "production" and request.url.hostname != "python-api"
    ):
        raise ApiError("VISUAL_NOT_FOUND", 404, "未找到该资源。")
    claim = visual_code.decode_playback(settings, hosts[0], ticket)
    response.headers["X-Content-Type-Options"] = "nosniff"
    return await jobs.read_code_playback(db_from(request), claim)


@router.get("/works/{versionId}/grants")
async def list_grants(versionId: OpaqueId, request: Request, actor: ReadActor) -> dict[str, Any]:
    return {"grants": await jobs.list_visual_grants(db_from(request), actor, versionId)}


@router.post("/works/{versionId}/grants")
async def grant(versionId: OpaqueId, body: Grant, request: Request, actor: WriteActor) -> dict[str, Any]:
    return {"grant": await jobs.grant_visual_work(db_from(request), actor, versionId, **body.model_dump())}


@router.delete("/works/{versionId}/grants/{grantId}", status_code=204)
async def revoke(versionId: OpaqueId, grantId: OpaqueId, request: Request, actor: WriteActor) -> None:
    await jobs.revoke_visual_grant(db_from(request), actor, versionId, grantId)
