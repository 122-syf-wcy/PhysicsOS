from __future__ import annotations

import base64
import binascii
import hashlib
import json
import secrets
from datetime import UTC, datetime, timedelta
from io import BytesIO
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request, Response
from PIL import Image, UnidentifiedImageError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.core.errors import ApiError
from physicsos_api.identity.models import AuthAccountDeletion, AuthSchool, AuthUser
from physicsos_api.identity.provider import current_actor
from physicsos_api.schemas import Actor
from physicsos_api.teaching.common import (
    as_utc,
    canonical_sha256,
    check_owner_header,
    db_from,
    iso_utc,
    read_content_blob,
    require_cookie_only,
    teaching_blob_root,
    write_content_blob,
)
from physicsos_api.teaching.courseware_embed import (
    DIGEST, MAX_HTML_BYTES, TICKET_TOKEN, Playback, approved_catalog,
    content_csp, iframe_headers, playback_for, private_headers, request_origin, wrapper_html,
)
from physicsos_api.teaching.models import (
    CoursewareDeck,
    CoursewareLesson,
    CoursewareReceipt,
    CoursewareTicket,
)

router = APIRouter(prefix="/physicsos/courseware", tags=["teaching-courseware"])

_MAX_COVER_BYTES = 2 * 1024 * 1024
_BLOB_DIR = "courseware-blobs"
_COVER_DIR = "courseware-covers"
_EMPTY_INK = {"schemaVersion": 1, "primitives": []}


def _cw_guard(request: Request, actor: Actor, *, mutation: bool = False) -> None:
    require_cookie_only(request)
    check_owner_header(
        request, actor, "x-physicsos-canvas-owner", mismatch_status=401, mismatch_code="ACCOUNT_CHANGED"
    )
    if mutation and request.headers.get("x-physicsos-courseware-capability") != "courseware-v1":
        raise ApiError("CAPABILITY_REQUIRED", 426, "请更新课件客户端后再修改")


def _is_teacher_or_admin(actor: Actor) -> bool:
    return actor.role in {"TEACHER", "SCHOOL_ADMIN", "SUPER_ADMIN"}


def _require_teacher(actor: Actor) -> None:
    if not _is_teacher_or_admin(actor):
        raise ApiError("TEACHER_REQUIRED", 403, "仅教师与管理员可管理课件和授课")


def _encoded_limit(raw_limit: int) -> int:
    return 4 * ((raw_limit + 2) // 3)


async def _upload_json(request: Request) -> dict[str, Any]:
    limit = _encoded_limit(MAX_HTML_BYTES) + _encoded_limit(_MAX_COVER_BYTES) + 16_384
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > limit:
            raise ApiError("FILE_LIMIT", 413, "课件上传请求过大")
        data.extend(chunk)
    try:
        body = json.loads(data)
    except (ValueError, RecursionError) as error:
        raise ApiError("BAD_REQUEST", 400, "请求必须是有效的 JSON 对象") from error
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    return body


def _decode_upload(value: object, limit: int, label: str) -> bytes:
    if not isinstance(value, str) or not value:
        raise ApiError("BAD_REQUEST", 400, f"缺少{label}文件")
    if len(value) > _encoded_limit(limit):
        raise ApiError("FILE_LIMIT", 413, f"{label}文件超过大小限制")
    try:
        decoded = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error) as error:
        raise ApiError("BAD_REQUEST", 400, f"{label}文件编码无效") from error
    if not 0 < len(decoded) <= limit:
        raise ApiError("FILE_LIMIT", 413, f"{label}文件超过大小限制")
    return decoded


def _cover_png(raw: bytes) -> tuple[bytes, dict[str, Any]]:
    try:
        with Image.open(BytesIO(raw), formats=["PNG"]) as image:
            width, height = image.size
            if image.n_frames != 1 or not 0 < width <= 1920 or not 0 < height <= 1080 or width * 9 != height * 16:
                raise ApiError("INVALID_COVER", 400, "封面须为单帧 16:9 PNG，最大 1920×1080")
            image.verify()
        with Image.open(BytesIO(raw), formats=["PNG"]) as image:
            image.load()
            mode = "RGBA" if "A" in image.getbands() or "transparency" in image.info else "RGB"
            pixels = image.convert(mode)
            pixels.info.clear()
            with BytesIO() as output:
                pixels.save(output, format="PNG")
                encoded = output.getvalue()
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError, Image.DecompressionBombError) as error:
        raise ApiError("INVALID_COVER", 400, "无法读取 PNG 封面") from error
    if len(encoded) > _MAX_COVER_BYTES:
        raise ApiError("FILE_LIMIT", 413, "封面文件超过 2 MiB")
    return encoded, {"digest": hashlib.sha256(encoded).hexdigest(), "bytes": len(encoded),
                     "width": width, "height": height}


def _version(deck: CoursewareDeck, version_id: str) -> dict[str, Any] | None:
    return next((item for item in (deck.versions_json or ()) if item.get("id") == version_id), None)


def _version_for_reader(deck: CoursewareDeck, version_id: str, actor: Actor) -> dict[str, Any] | None:
    if deck.lifecycle == "deleted" or not _can_read_deck(deck, actor):
        return None
    if deck.owner_key != actor.owner_key and version_id != deck.active_version_id:
        return None
    return _version(deck, version_id)


def _deck_summary(deck: CoursewareDeck, actor: Actor) -> dict[str, Any]:
    mine = deck.owner_key == actor.owner_key
    is_teacher = _is_teacher_or_admin(actor)
    active = _version(deck, deck.active_version_id)
    cover = active.get("cover") if active and deck.lifecycle != "deleted" else None
    return {
        "id": deck.id,
        "title": deck.title,
        "description": deck.description,
        "lifecycle": deck.lifecycle,
        "restoreLifecycle": deck.restore_lifecycle,
        "sharing": deck.sharing,
        "activeVersionId": deck.active_version_id,
        "revision": deck.revision,
        "mine": mine,
        "canManage": mine and is_teacher,
        "canTeach": is_teacher,
        "schoolId": deck.school_id,
        "versionCount": len(deck.versions_json or []) if mine else 1,
        **({"cover": {"width": cover["width"], "height": cover["height"]}} if cover else {}),
        "createdAt": iso_utc(deck.created_at),
        "updatedAt": iso_utc(deck.updated_at),
    }


def _deck_record(deck: CoursewareDeck, actor: Actor) -> dict[str, Any]:
    versions = (item for item in (deck.versions_json or ())
                if deck.owner_key == actor.owner_key or item["id"] == deck.active_version_id)
    return {
        "deck": _deck_summary(deck, actor),
        "versions": [{**item, **playback_for(item).presentation()} for item in versions],
    }


def _can_read_deck(deck: CoursewareDeck, actor: Actor) -> bool:
    if deck.owner_key == actor.owner_key:
        return True
    return deck.sharing == "school" and deck.school_id == actor.school_id and deck.lifecycle == "active"


def _lesson_view(lesson: CoursewareLesson, slide_ids: list[str] | None = None) -> dict[str, Any]:
    blanks = list(lesson.blank_pages_json or [])
    base_slides = list(slide_ids) if slide_ids is not None else []
    return {
        "id": lesson.id,
        "deckId": lesson.deck_id,
        "versionId": lesson.version_id,
        "revision": lesson.revision,
        "blankPages": blanks,
        "pageIds": [*base_slides, *blanks],
        "pageRevisions": {
            k: int(v.get("revision", 0)) for k, v in (lesson.pages_json or {}).items() if isinstance(v, dict)
        },
        "createdAt": iso_utc(lesson.created_at),
        "updatedAt": iso_utc(lesson.updated_at),
    }


# ---------------------------------------------------------------------------
# 1. Cookie-free capability iframe routes (/embed/{token}, /content/{token})
# ---------------------------------------------------------------------------


async def _authorized_ticket(request: Request, token: str) -> tuple[CoursewareTicket, Playback, str]:
    if not TICKET_TOKEN.fullmatch(token):
        raise ApiError("NOT_FOUND", 404, "课件播放令牌无效")
    async with db_from(request).sessions() as session:
        ticket = await session.get(CoursewareTicket, token)
        if ticket is None or as_utc(ticket.expires_at) <= datetime.now(UTC):
            raise ApiError("TICKET_EXPIRED", 410, "课件播放令牌已失效，请重新打开")
        deck = await session.get(CoursewareDeck, ticket.deck_id)
        if deck is None or deck.lifecycle == "deleted":
            raise ApiError("NOT_FOUND", 404, "课件不可播放")
        user = await session.get(AuthUser, ticket.owner_key)
        school = await session.get(AuthSchool, user.school_id) if user else None
        erased = await session.scalar(select(AuthAccountDeletion.owner_key).where(
            AuthAccountDeletion.owner_key == ticket.owner_key).limit(1))
        if (user is None or user.status != "active" or user.school_id != deck.school_id
                or school is None or school.status != "active" or erased is not None):
            raise ApiError("NOT_FOUND", 404, "课件不可播放")
        if ticket.owner_key != deck.owner_key and (
            deck.sharing != "school" or deck.lifecycle != "active" or ticket.version_id != deck.active_version_id
        ):
            raise ApiError("NOT_FOUND", 404, "课件不可播放")
        version = _version(deck, ticket.version_id)
        if version is None or ticket.content_digest != (version.get("content") or {}).get("digest"):
            raise ApiError("NOT_FOUND", 404, "课件版本不存在")
    return ticket, playback_for(version), deck.title


@router.get("/embed/{token}")
async def courseware_embed_wrapper(token: str, request: Request) -> Response:
    ticket, playback, title = await _authorized_ticket(request, token)
    body, csp = wrapper_html(request_origin(request), token, ticket.nonce, playback, title)
    return Response(content=body, media_type="text/html; charset=utf-8", headers=iframe_headers(csp))


@router.get("/content/{token}")
async def courseware_embed_content(
    token: str,
    request: Request,
    cwNonce: str | None = None,
    parentOrigin: str | None = None,
) -> Response:
    if (
        request.headers.get("sec-fetch-dest") != "iframe"
        or request.headers.get("sec-fetch-mode") != "navigate"
        or request.headers.get("sec-fetch-site") != "same-origin"
    ):
        raise ApiError("EMBED_CONTEXT_REQUIRED", 403, "课件内容只能在受控同源 iframe 中执行")
    ticket, playback, _ = await _authorized_ticket(request, token)
    if cwNonce != ticket.nonce or parentOrigin != request_origin(request):
        raise ApiError("EMBED_CONTEXT_REQUIRED", 403, "课件嵌入上下文校验失败")
    digest = ticket.content_digest
    raw = read_content_blob(teaching_blob_root(request, _BLOB_DIR), digest) if DIGEST.fullmatch(digest) else None
    if raw is None or hashlib.sha256(raw).hexdigest() != digest:
        raise ApiError("NOT_FOUND", 404, "课件内容不存在")
    if playback.script_hashes and approved_catalog().get((digest, len(raw))) != playback:
        raise ApiError("NOT_FOUND", 404, "课件内容未通过发布校验")
    return Response(content=raw, media_type="text/html; charset=utf-8",
                    headers=iframe_headers(content_csp(playback)))


# ---------------------------------------------------------------------------
# 2. Authenticated Cookie-only Courseware REST API
# ---------------------------------------------------------------------------


@router.get("/capabilities")
async def courseware_capabilities(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _cw_guard(request, actor)
    is_teacher = _is_teacher_or_admin(actor)
    return {
        "capability": "courseware-v1",
        "schemaVersion": 1,
        "enabled": True,
        "writesEnabled": True,
        "canImport": is_teacher,
        "canTeach": is_teacher,
        "limits": {
            "maxFileBytes": MAX_HTML_BYTES,
            "maxCoverBytes": _MAX_COVER_BYTES,
            "maxAnnotationBytes": 4 * 1024 * 1024,
            "maxVersionsPerDeck": 20,
        },
    }


@router.get("")
async def list_courseware(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    search: str | None = None,
    lifecycle: str = "active",
    scope: str = "all",
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    cursor: str | None = None,
) -> dict[str, Any]:
    _cw_guard(request, actor)
    offset = int(cursor) if cursor and cursor.isdigit() else 0
    async with db_from(request).sessions() as session:
        rows = list(
            (
                await session.scalars(
                    select(CoursewareDeck)
                    .where(CoursewareDeck.school_id == actor.school_id)
                    .order_by(CoursewareDeck.updated_at.desc())
                )
            ).all()
        )
    filtered: list[CoursewareDeck] = []
    for d in rows:
        if not _can_read_deck(d, actor):
            continue
        if scope == "mine" and d.owner_key != actor.owner_key:
            continue
        if scope == "school" and d.sharing != "school":
            continue
        if lifecycle != "all" and d.lifecycle != lifecycle:
            continue
        if search and search.lower() not in f"{d.title} {d.description}".lower():
            continue
        filtered.append(d)
    page = filtered[offset : offset + limit]
    resp: dict[str, Any] = {"items": [_deck_summary(d, actor) for d in page]}
    if offset + limit < len(filtered):
        resp["nextCursor"] = str(offset + limit)
    return resp


async def _import_receipt(session: AsyncSession, owner: str, key: str, request_hash: str) -> dict[str, Any] | None:
    receipt = await session.scalar(select(CoursewareReceipt).where(
        CoursewareReceipt.owner_key == owner, CoursewareReceipt.operation_hash == key))
    if receipt is None:
        return None
    saved = dict(receipt.payload_json)
    previous_hash = saved.pop("requestHash", None)
    if previous_hash is not None and previous_hash != request_hash:
        raise ApiError("OPERATION_REUSED", 409, "此导入操作已用于不同的课件文件或封面")
    return saved


async def _import_deck_or_version(request: Request, actor: Actor, deck_id: str | None) -> dict[str, Any]:
    _cw_guard(request, actor, mutation=True)
    _require_teacher(actor)
    body = await _upload_json(request)
    raw = _decode_upload(body.get("htmlBase64"), MAX_HTML_BYTES, "HTML")
    try:
        raw.decode("utf-8", errors="strict")
    except UnicodeDecodeError as error:
        raise ApiError("INVALID_HTML", 400, "课件 HTML 必须为 UTF-8") from error
    cover_bytes = None
    cover = None
    if "coverBase64" in body:
        cover_bytes, cover = _cover_png(_decode_upload(body["coverBase64"], _MAX_COVER_BYTES, "封面"))

    op_id = body.get("operationId", f"cwop_{secrets.token_hex(8)}")
    if not isinstance(op_id, str) or not 1 <= len(op_id) <= 160:
        raise ApiError("BAD_REQUEST", 400, "导入操作标识无效")
    expected = body.get("expectedActiveId")
    title = str(body.get("title") or "").strip()[:200]
    description = str(body.get("description") or "")[:2000]
    digest = hashlib.sha256(raw).hexdigest()
    play = approved_catalog().get((digest, len(raw)), Playback(("slide-1",)))
    operation_hash = canonical_sha256({"opId": op_id, "deckId": deck_id})
    request_hash = canonical_sha256({"html": digest, "cover": cover, "title": title,
                                     "description": description, "expected": expected})
    receipt_id = "cw_" + canonical_sha256({"owner": actor.owner_key, "operation": operation_hash})
    now = datetime.now(UTC)
    ver_id = f"ver_{secrets.token_hex(12)}"
    database = db_from(request)
    try:
        async with database.sessions() as session:
            async with session.begin():
                replay = await _import_receipt(session, actor.owner_key, operation_hash, request_hash)
                if replay is not None:
                    return replay
                if deck_id is None:
                    deck = CoursewareDeck(id=f"cw_{secrets.token_hex(12)}", owner_key=actor.owner_key,
                                          school_id=actor.school_id, title=title or "物理互动课件",
                                          description=description, lifecycle="active", restore_lifecycle="active",
                                          sharing="private", active_version_id=ver_id, versions_json=[],
                                          revision=1, created_at=now, updated_at=now)
                    session.add(deck)
                else:
                    existing = await session.get(CoursewareDeck, deck_id, with_for_update=True)
                    if existing is None or existing.owner_key != actor.owner_key:
                        raise ApiError("NOT_FOUND", 404, "课件不存在或无权限修改")
                    deck = existing
                    replay = await _import_receipt(session, actor.owner_key, operation_hash, request_hash)
                    if replay is not None:
                        return replay
                    if deck.lifecycle != "active":
                        raise ApiError("CONFLICT", 409, "请先恢复课件再导入新版本")
                    if expected != deck.active_version_id:
                        raise ApiError("CONFLICT", 409, "课件当前版本已变更，请刷新后重试")
                    if len(deck.versions_json or ()) >= 20:
                        raise ApiError("VERSION_LIMIT", 409, "课件已达到版本上限")
                    deck.active_version_id = ver_id
                    if title:
                        deck.title = title
                    if "description" in body:
                        deck.description = description
                    deck.revision += 1
                    deck.updated_at = now
                versions = list(deck.versions_json or ())
                file_meta = {"digest": digest, "bytes": len(raw)}
                versions.append({"id": ver_id, "number": max((int(v["number"]) for v in versions), default=0) + 1,
                                 "createdAt": iso_utc(now), "source": file_meta, "content": file_meta,
                                 "csp": content_csp(play), "securityVersion": 1, **play.presentation(),
                                 **({"cover": cover} if cover else {})})
                deck.versions_json = versions
                write_content_blob(teaching_blob_root(request, _BLOB_DIR), digest, raw)
                if cover_bytes is not None and cover is not None:
                    write_content_blob(teaching_blob_root(request, _COVER_DIR), cover["digest"], cover_bytes)
                record = _deck_record(deck, actor)
                session.add(CoursewareReceipt(id=receipt_id, owner_key=actor.owner_key,
                                              operation_hash=operation_hash, kind="replace" if deck_id else "import",
                                              deck_id=deck.id, payload_json={**record, "requestHash": request_hash},
                                              created_at=now))
        return record
    except IntegrityError:
        # The receipt's uniqueness also covers concurrent initial imports.
        async with database.sessions() as session:
            replay = await _import_receipt(session, actor.owner_key, operation_hash, request_hash)
        if replay is None:
            raise
        return replay


@router.post("")
async def import_courseware(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    return await _import_deck_or_version(request, actor, None)


@router.get("/{deck_id}")
async def read_courseware(
    deck_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _cw_guard(request, actor)
    async with db_from(request).sessions() as session:
        deck = await session.get(CoursewareDeck, deck_id)
    if deck is None or not _can_read_deck(deck, actor):
        raise ApiError("NOT_FOUND", 404, "课件不存在或无访问权限")
    return _deck_record(deck, actor)


@router.get("/{deck_id}/cover/{version_id}", response_class=Response, responses={200: {"content": {"image/png": {}}}})
async def read_courseware_cover(
    deck_id: str, version_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> Response:
    _cw_guard(request, actor)
    async with db_from(request).sessions() as session:
        deck = await session.get(CoursewareDeck, deck_id)
        version = _version_for_reader(deck, version_id, actor) if deck else None
    cover = version.get("cover") if version else None
    digest = cover.get("digest", "") if cover else ""
    raw = read_content_blob(teaching_blob_root(request, _COVER_DIR), digest) if DIGEST.fullmatch(digest) else None
    if raw is None or len(raw) != cover["bytes"] or hashlib.sha256(raw).hexdigest() != digest:
        raise ApiError("NOT_FOUND", 404, "课件封面不存在")
    return Response(content=raw, media_type="image/png", headers=private_headers())


@router.post("/{deck_id}/versions")
async def upload_courseware_version(
    deck_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    return await _import_deck_or_version(request, actor, deck_id)


@router.post("/{deck_id}/activate")
async def activate_courseware_version(
    deck_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _cw_guard(request, actor, mutation=True)
    _require_teacher(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    version_id = str(body.get("versionId") or "")
    exp_active = str(body.get("expectedActiveId") or "")
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            deck = await session.get(CoursewareDeck, deck_id, with_for_update=True)
            if deck is None or deck.owner_key != actor.owner_key:
                raise ApiError("NOT_FOUND", 404, "课件不存在")
            if deck.lifecycle != "active" or deck.active_version_id != exp_active:
                raise ApiError("CONFLICT", 409, "课件激活版本已变化")
            if not any(v.get("id") == version_id for v in (deck.versions_json or [])):
                raise ApiError("NOT_FOUND", 404, "指定课件版本不存在")
            deck.active_version_id = version_id
            deck.revision += 1
            deck.updated_at = now
    return _deck_record(deck, actor)


@router.post("/{deck_id}/manage")
async def manage_courseware(
    deck_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _cw_guard(request, actor, mutation=True)
    _require_teacher(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    action = str(body.get("action") or "")
    exp_rev = body.get("expectedRevision")
    if type(exp_rev) is not int:
        raise ApiError("BAD_REQUEST", 400, "缺少预期课件修订号")
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            deck = await session.get(CoursewareDeck, deck_id, with_for_update=True)
            if deck is None or deck.owner_key != actor.owner_key:
                raise ApiError("NOT_FOUND", 404, "课件不存在")
            if deck.revision != exp_rev:
                raise ApiError("CONFLICT", 409, "课件修订号已变化", {"currentRevision": deck.revision})
            if action == "publish" and deck.lifecycle != "active":
                raise ApiError("CONFLICT", 409, "仅正常课件可发布")
            if action == "rename":
                if body.get("title"):
                    deck.title = str(body["title"]).strip()[:200]
                if "description" in body:
                    deck.description = str(body.get("description") or "")[:2000]
            elif action == "publish":
                deck.sharing = "school"
            elif action == "unpublish":
                deck.sharing = "private"
            elif action == "archive":
                deck.lifecycle = "archived"
                deck.sharing = "private"
            elif action == "unarchive":
                deck.lifecycle = "active"
            elif action == "delete":
                deck.restore_lifecycle = "archived" if deck.lifecycle == "archived" else "active"
                deck.lifecycle = "deleted"
                deck.sharing = "private"
            elif action == "restore":
                deck.lifecycle = deck.restore_lifecycle or "active"
            else:
                raise ApiError("BAD_REQUEST", 400, "不支持的课件管理操作")
            deck.revision += 1
            deck.updated_at = now
    return _deck_record(deck, actor)


@router.post("/{deck_id}/tickets")
async def issue_courseware_ticket(
    deck_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _cw_guard(request, actor, mutation=True)
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("versionId"), str):
        raise ApiError("BAD_REQUEST", 400, "缺少 versionId")
    version_id = body["versionId"]
    now = datetime.now(UTC)
    expires = now + timedelta(minutes=2)
    async with db_from(request).sessions() as session:
        async with session.begin():
            deck = await session.get(CoursewareDeck, deck_id)
            ver = _version_for_reader(deck, version_id, actor) if deck else None
            if deck is None or ver is None:
                raise ApiError("NOT_FOUND", 404, "课件版本不可播放")
            playback = playback_for(ver)
            token = secrets.token_urlsafe(32)  # exact 43 chars [A-Za-z0-9_-]{43}
            nonce = secrets.token_urlsafe(24)
            content_digest = str((ver.get("content") or {}).get("digest") or "")
            session.add(
                CoursewareTicket(
                    token=token,
                    nonce=nonce,
                    owner_key=actor.owner_key,
                    deck_id=deck.id,
                    version_id=version_id,
                    content_digest=content_digest,
                    csp=content_csp(playback),
                    expires_at=expires,
                    created_at=now,
                )
            )
    return {
        "wrapperUrl": f"/physicsos/courseware/embed/{token}",
        "nonce": nonce,
        "expiresAt": iso_utc(expires),
        "presentation": playback.presentation(),
    }


@router.get("/{deck_id}/source/{version_id}")
async def download_courseware_source(
    deck_id: str, version_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> Response:
    _cw_guard(request, actor)
    async with db_from(request).sessions() as session:
        deck = await session.get(CoursewareDeck, deck_id)
    if deck is None or deck.owner_key != actor.owner_key or deck.lifecycle == "deleted":
        raise ApiError("NOT_FOUND", 404, "无法下载课件源文件")
    ver = next((v for v in (deck.versions_json or []) if v.get("id") == version_id), None)
    if ver is None:
        raise ApiError("NOT_FOUND", 404, "课件版本不存在")
    digest = str((ver.get("source") or {}).get("digest") or "")
    root = teaching_blob_root(request, "courseware-blobs")
    raw = read_content_blob(root, digest)
    if raw is None:
        raise ApiError("NOT_FOUND", 404, "原始 HTML 文件不存在")
    return Response(
        content=raw,
        media_type="application/octet-stream",
        headers={
            "content-disposition": 'attachment; filename="courseware-original.html"',
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
        },
    )


@router.get("/{deck_id}/lessons")
async def list_courseware_lessons(
    deck_id: str,
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    versionId: str,
) -> list[dict[str, Any]]:
    _cw_guard(request, actor)
    async with db_from(request).sessions() as session:
        rows = list(
            (
                await session.scalars(
                    select(CoursewareLesson)
                    .where(
                        CoursewareLesson.owner_key == actor.owner_key,
                        CoursewareLesson.deck_id == deck_id,
                        CoursewareLesson.version_id == versionId,
                    )
                    .order_by(CoursewareLesson.updated_at.desc())
                )
            ).all()
        )
    return [_lesson_view(r) for r in rows]


@router.post("/{deck_id}/lessons")
async def start_courseware_lesson(
    deck_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _cw_guard(request, actor, mutation=True)
    _require_teacher(actor)
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("versionId"), str):
        raise ApiError("BAD_REQUEST", 400, "缺少 versionId")
    lesson_id = f"les_{secrets.token_hex(12)}"
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            deck = await session.get(CoursewareDeck, deck_id)
            version = _version_for_reader(deck, body["versionId"], actor) if deck else None
            if deck is None or version is None or deck.lifecycle != "active":
                raise ApiError("NOT_FOUND", 404, "课件版本不可授课")
            lesson = CoursewareLesson(
                id=lesson_id,
                owner_key=actor.owner_key,
                school_id=actor.school_id,
                deck_id=deck_id,
                version_id=body["versionId"],
                revision=1,
                blank_pages_json=[],
                pages_json={},
                created_at=now,
                updated_at=now,
            )
            session.add(lesson)
    return _lesson_view(lesson, list(playback_for(version).slide_ids))


@router.get("/{deck_id}/lessons/{lesson_id}")
async def read_courseware_lesson(
    deck_id: str, lesson_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _cw_guard(request, actor)
    async with db_from(request).sessions() as session:
        lesson = await session.get(CoursewareLesson, lesson_id)
    if lesson is None or lesson.owner_key != actor.owner_key or lesson.deck_id != deck_id:
        raise ApiError("NOT_FOUND", 404, "授课记录不存在")
    return _lesson_view(lesson)


@router.post("/{deck_id}/lessons/{lesson_id}/blank-pages")
async def add_courseware_blank_page(
    deck_id: str, lesson_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _cw_guard(request, actor, mutation=True)
    _require_teacher(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    exp_rev = int(body.get("expectedRevision", -1))
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            lesson = await session.get(CoursewareLesson, lesson_id, with_for_update=True)
            if lesson is None or lesson.owner_key != actor.owner_key or lesson.deck_id != deck_id:
                raise ApiError("NOT_FOUND", 404, "授课记录不存在")
            deck = await session.get(CoursewareDeck, deck_id)
            version = _version_for_reader(deck, lesson.version_id, actor) if deck else None
            if deck is None or version is None or deck.lifecycle != "active":
                raise ApiError("NOT_FOUND", 404, "课件版本不可授课")
            if lesson.revision != exp_rev:
                raise ApiError("CONFLICT", 409, "授课记录版本冲突")
            blanks = list(lesson.blank_pages_json or [])
            blanks.append(f"blank-{len(blanks) + 1}")
            lesson.blank_pages_json = blanks
            lesson.revision += 1
            lesson.updated_at = now
    return _lesson_view(lesson, list(playback_for(version).slide_ids))


@router.get("/{deck_id}/lessons/{lesson_id}/pages/{slide_id}")
async def read_courseware_annotation(
    deck_id: str,
    lesson_id: str,
    slide_id: str,
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
) -> dict[str, Any]:
    _cw_guard(request, actor)
    async with db_from(request).sessions() as session:
        lesson = await session.get(CoursewareLesson, lesson_id)
    if lesson is None or lesson.owner_key != actor.owner_key or lesson.deck_id != deck_id:
        raise ApiError("NOT_FOUND", 404, "授课记录不存在")
    page_meta = (lesson.pages_json or {}).get(slide_id)
    if not isinstance(page_meta, dict):
        return {
            "revision": 0,
            "updatedAt": iso_utc(lesson.updated_at),
            "scene": _EMPTY_INK,
        }
    digest = str((page_meta.get("blob") or {}).get("digest") or "")
    root = teaching_blob_root(request, "courseware-annotations")
    raw = read_content_blob(root, digest)
    scene = json.loads(raw.decode("utf-8")) if raw else _EMPTY_INK
    return {
        "revision": int(page_meta.get("revision") or 0),
        "updatedAt": str(page_meta.get("updatedAt") or iso_utc(lesson.updated_at)),
        "scene": scene,
    }


@router.put("/{deck_id}/lessons/{lesson_id}/pages/{slide_id}")
async def save_courseware_annotation(
    deck_id: str,
    lesson_id: str,
    slide_id: str,
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
) -> dict[str, Any]:
    _cw_guard(request, actor, mutation=True)
    _require_teacher(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    exp_rev = body.get("expectedRevision")
    if type(exp_rev) is not int or exp_rev < 0:
        raise ApiError("BAD_REQUEST", 400, "批注修订号无效")
    op_id = str(body.get("operationId") or f"ann_{secrets.token_hex(8)}")
    scene = body.get("scene")
    if not isinstance(scene, dict) or scene.get("schemaVersion") != 1 or not isinstance(scene.get("primitives"), list):
        raise ApiError("BAD_REQUEST", 400, "批注场景格式无效")
    encoded = json.dumps(scene, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(encoded) > 4 * 1024 * 1024:
        raise ApiError("FILE_LIMIT", 413, "批注已超过大小限制")
    digest = hashlib.sha256(encoded).hexdigest()
    now = datetime.now(UTC)
    now_iso = iso_utc(now)
    async with db_from(request).sessions() as session:
        async with session.begin():
            lesson = await session.get(CoursewareLesson, lesson_id, with_for_update=True)
            if lesson is None or lesson.owner_key != actor.owner_key or lesson.deck_id != deck_id:
                raise ApiError("NOT_FOUND", 404, "授课记录不存在")
            deck = await session.get(CoursewareDeck, deck_id)
            version = _version_for_reader(deck, lesson.version_id, actor) if deck else None
            if deck is None or version is None or deck.lifecycle != "active":
                raise ApiError("NOT_FOUND", 404, "课件版本不可授课")
            if slide_id not in (*playback_for(version).slide_ids, *(lesson.blank_pages_json or ())):
                raise ApiError("NOT_FOUND", 404, "批注页不属于本次授课")
            pages = dict(lesson.pages_json or {})
            cur = pages.get(slide_id) if isinstance(pages.get(slide_id), dict) else None
            cur_rev = int(cur.get("revision", 0)) if cur else 0
            if cur_rev != exp_rev:
                raise ApiError("CONFLICT", 409, "批注版本已变化，请合并后保存", {"currentRevision": cur_rev})
            next_rev = cur_rev + 1
            pages[slide_id] = {
                "revision": next_rev,
                "updatedAt": now_iso,
                "blob": {"digest": digest, "bytes": len(encoded)},
            }
            write_content_blob(teaching_blob_root(request, "courseware-annotations"), digest, encoded)
            lesson.pages_json = pages
            lesson.updated_at = now
    return {
        "operationId": op_id,
        "appliedRevision": next_rev,
        "page": {"revision": next_rev, "updatedAt": now_iso, "scene": scene},
    }
