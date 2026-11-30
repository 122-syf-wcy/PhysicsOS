from __future__ import annotations

import base64
import binascii
import hashlib
import json
import secrets
from datetime import UTC, datetime
from io import BytesIO
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request, Response
from PIL import Image, UnidentifiedImageError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.core.errors import ApiError
from physicsos_api.identity.provider import current_actor
from physicsos_api.schemas import Actor
from physicsos_api.teaching.common import (
    canonical_sha256,
    check_owner_header,
    db_from,
    iso_opt,
    iso_utc,
    read_content_blob,
    require_cookie_only,
    teaching_blob_root,
    write_content_blob,
)
from physicsos_api.teaching.models import (
    Whiteboard,
    WhiteboardImage,
    WhiteboardJob,
    WhiteboardReceipt,
)

router = APIRouter(prefix="/physicsos/whiteboards", tags=["teaching-whiteboard"])


def _wb_guard(request: Request, actor: Actor) -> None:
    require_cookie_only(request)
    check_owner_header(
        request, actor, "x-physicsos-canvas-owner", mismatch_status=401, mismatch_code="ACCOUNT_CHANGED"
    )


def _summary_view(row: Whiteboard) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": row.board_id,
        "title": row.title,
        "revision": row.revision,
        "generation": row.generation,
        "updatedAt": iso_utc(row.updated_at),
    }
    if row.archived_at is not None:
        out["archivedAt"] = iso_opt(row.archived_at)
    if row.deleted_at is not None:
        out["deletedAt"] = iso_opt(row.deleted_at)
    return out


async def _owned_board(session: AsyncSession, actor: Actor, board_id: str) -> Whiteboard | None:
    return await session.scalar(select(Whiteboard).where(
        Whiteboard.owner_key == actor.owner_key, Whiteboard.board_id == board_id,
    ))


async def _lock_board_writes(session: AsyncSession, actor: Actor) -> None:
    if session.get_bind().dialect.name == "postgresql":
        lock_id = hashlib.sha256(f"physicsos:whiteboards:{actor.owner_key}".encode()).digest()[:8]
        await session.execute(select(func.pg_advisory_xact_lock(int.from_bytes(lock_id, "big", signed=True))))


async def _board_receipt(
    session: AsyncSession, actor: Actor, op_id: str, req_hash: str, kind: str, board_id: str | None = None,
) -> dict[str, Any] | None:
    rc = await session.scalar(select(WhiteboardReceipt).where(
        WhiteboardReceipt.owner_key == actor.owner_key, WhiteboardReceipt.operation_id == op_id,
    ))
    if rc is None:
        return None
    if rc.kind != kind or rc.request_hash != req_hash or (board_id is not None and rc.board_id != board_id):
        raise ApiError("WHITEBOARD_CONFLICT", 409, "operationId 冲突")
    return _record_payload(dict(rc.response_json), rc.board_id)


def _board_head_error(
    response: Response, row: Whiteboard, code: str, status: int, message: str,
) -> dict[str, Any]:
    current = _summary_view(row)
    response.status_code = status
    return {"code": code, "currentHead": current,
            "error": {"code": code, "message": message, "details": {"currentHead": current}}}


def _stale_board(body: dict[str, Any], row: Whiteboard) -> bool:
    fences = [(body.get("expectedRevision"), row.revision), (body.get("expectedGeneration"), row.generation)]
    if any(expected is not None and (type(expected) is not int or expected < 1) for expected, _ in fences):
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "画板版本或代际无效")
    return any(expected is not None and expected != actual for expected, actual in fences)


def _record_view(request: Request, row: Whiteboard) -> dict[str, Any]:
    return _record_payload(
        {
            **_summary_view(row),
            "document": _read_doc_json(request, row.document_digest),
        },
        row.board_id,
    )


def _record_payload(payload: dict[str, Any], board_id: str) -> dict[str, Any]:
    document = payload.get("document")
    if not isinstance(document, dict):
        raise ApiError("WHITEBOARD_RECORD_INVALID", 503, "画板记录缺少文档；本地草稿已保留")
    title = payload.get("title", document.get("title"))
    if not isinstance(title, str):
        raise ApiError("WHITEBOARD_RECORD_INVALID", 503, "画板标题无效；本地草稿已保留")
    if type(document.get("schemaVersion")) is int and document in (
        {"schemaVersion": 1, "strokes": []}, {"schemaVersion": 1, "strokes": [], "elements": []},
    ):
        document = _empty_document(board_id, title)
    else:
        # The old copy shared the source document and title-only saves left that blob unchanged.
        # Validate its original shape, then use the authenticated row or receipt identity in the view.
        try:
            _validate_document(document, document.get("id"), document.get("title"))
        except ApiError as error:
            raise ApiError("WHITEBOARD_RECORD_INVALID", 503, "画板记录无效；本地草稿已保留") from error
        document = {**document, "id": board_id, "title": title}
    out: dict[str, Any] = {
        "document": document,
        "revision": int(payload["revision"]),
        "generation": int(payload.get("generation") or 1),
        "updatedAt": str(payload["updatedAt"]),
    }
    if payload.get("archivedAt") is not None:
        out["archivedAt"] = payload["archivedAt"]
    if payload.get("deletedAt") is not None:
        out["deletedAt"] = payload["deletedAt"]
    return out


def _empty_document(board_id: str, title: str) -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "id": board_id,
        "title": title,
        "scene": {"elements": [], "appState": {"scrollX": 0, "scrollY": 0, "zoom": {"value": 1}}},
        "sourceImages": [],
        "appliedGenerationIds": [],
    }


def _read_doc_json(request: Request, digest: str) -> dict[str, Any]:
    if len(digest) != 64 or any(char not in "0123456789abcdef" for char in digest):
        raise ApiError("WHITEBOARD_DOCUMENT_INVALID", 503, "画板文档摘要无效；本地草稿已保留")
    root = teaching_blob_root(request, "whiteboard-docs")
    raw = read_content_blob(root, digest)
    if raw is None or hashlib.sha256(raw).hexdigest() != digest:
        raise ApiError("WHITEBOARD_DOCUMENT_UNAVAILABLE", 503, "画板文档暂时无法验证；本地草稿已保留")
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ApiError("WHITEBOARD_DOCUMENT_INVALID", 503, "画板文档无法解析；本地草稿已保留") from error
    if not isinstance(parsed, dict):
        raise ApiError("WHITEBOARD_DOCUMENT_INVALID", 503, "画板文档格式无效；本地草稿已保留")
    return parsed


def _validate_document(doc: Any, board_id: object, title: object) -> dict[str, Any]:
    if not isinstance(doc, dict):
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "画板文档必须是 JSON 对象")
    if (type(doc.get("schemaVersion")) is not int or doc["schemaVersion"] != 1
            or not isinstance(board_id, str) or not board_id or doc.get("id") != board_id
            or not isinstance(title, str) or not title or doc.get("title") != title):
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "画板文档版本、ID 或标题不匹配")
    scene = doc.get("scene")
    if (
        not isinstance(scene, dict)
        or not isinstance(scene.get("elements"), list)
        or not isinstance(scene.get("appState"), dict)
        or not isinstance(doc.get("sourceImages"), list)
        or not isinstance(doc.get("appliedGenerationIds"), list)
    ):
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "画板文档缺少完整场景、图片或生成记录")
    return doc


def _store_doc_json(request: Request, doc: Any) -> tuple[str, int]:
    encoded = json.dumps(
        doc if isinstance(doc, dict) else {}, ensure_ascii=False, separators=(",", ":")
    ).encode("utf-8")
    digest = hashlib.sha256(encoded).hexdigest()
    root = teaching_blob_root(request, "whiteboard-docs")
    write_content_blob(root, digest, encoded)
    return digest, len(encoded)


def _image_dimensions(raw: bytes, mime: str) -> tuple[int, int]:
    expected = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP"}.get(mime)
    if expected is None:
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "仅支持 PNG/JPEG/WEBP 图片")
    try:
        with Image.open(BytesIO(raw)) as image:
            if image.format != expected:
                raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "图片内容与声明的格式不匹配")
            width, height = image.size
            if width < 1 or height < 1 or width * height > 50_000_000:
                raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "图片尺寸超出安全限制")
            image.verify()
            return width, height
    except ApiError:
        raise
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as error:
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "图片文件无法验证") from error


def _generation_view(payload: dict[str, Any]) -> dict[str, Any]:
    return {
        key: payload[key]
        for key in ("id", "whiteboardId", "imageId", "generation", "currentHead", "status", "result", "error")
        if key in payload
    }


async def _copied_image(
    session: AsyncSession, actor: Actor, board_id: str, raw_document: dict[str, Any], image_id: str,
) -> WhiteboardImage | None:
    # Old copy rows shared the document but did not create destination image rows.
    source_id = raw_document.get("id")
    if not isinstance(source_id, str) or source_id == board_id:
        return None
    source_images = raw_document.get("sourceImages")
    if not isinstance(source_images, list):
        return None
    digest = next((image.get("sha256") for image in source_images
                   if isinstance(image, dict) and image.get("id") == image_id), None)
    if not isinstance(digest, str) or len(digest) != 64:
        return None
    return await session.scalar(select(WhiteboardImage).where(
        WhiteboardImage.owner_key == actor.owner_key,
        WhiteboardImage.board_id == source_id,
        WhiteboardImage.image_id == image_id,
        WhiteboardImage.source_json["sha256"].as_string() == digest,
    ).limit(1))


@router.get("/capabilities")
async def whiteboard_capabilities(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _wb_guard(request, actor)
    return {
        "schemaVersion": 1,
        "lifecycleBridge": True,
        "lifecycleWritesEnabled": True,
        "archive": True,
        "delete": True,
        "restore": True,
        "generationRequired": True,
    }


@router.get("")
async def list_whiteboards(
    request: Request, actor: Annotated[Actor, Depends(current_actor)], state: str = "active"
) -> list[dict[str, Any]]:
    _wb_guard(request, actor)
    stmt = select(Whiteboard).where(Whiteboard.owner_key == actor.owner_key)
    if state == "active":
        stmt = stmt.where(Whiteboard.deleted_at.is_(None), Whiteboard.archived_at.is_(None))
    elif state == "archived":
        stmt = stmt.where(Whiteboard.deleted_at.is_(None), Whiteboard.archived_at.is_not(None))
    elif state == "deleted":
        stmt = stmt.where(Whiteboard.deleted_at.is_not(None))
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(stmt.order_by(Whiteboard.updated_at.desc()))).all())
    return [_summary_view(r) for r in rows]


@router.post("")
async def create_whiteboard(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _wb_guard(request, actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "请求必须是 JSON 对象")
    op_id = str(body.get("operationId") or f"wbop_{secrets.token_hex(8)}")
    if len(op_id) > 160:
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "operationId 过长")
    req_hash = canonical_sha256(body)
    board_id = str(body.get("id") or f"wb_{secrets.token_hex(12)}")[:160]
    title = str(body.get("title") or "物理板书").strip()[:200] or "物理板书"
    now = datetime.now(UTC)
    pk = f"{actor.owner_key}|{board_id}"[:260]
    rc_pk = f"{actor.owner_key}|{op_id}"[:260]
    async with db_from(request).sessions() as session:
        async with session.begin():
            await _lock_board_writes(session, actor)
            replay = await _board_receipt(session, actor, op_id, req_hash, "create")
            if replay is not None:
                return replay
            if await session.get(Whiteboard, pk) is not None:
                raise ApiError("WHITEBOARD_CONFLICT", 409, "画板 ID 已存在")
            raw_document = body.get("document")
            doc = _validate_document(
                _empty_document(board_id, title) if raw_document is None else raw_document, board_id, title
            )
            digest, nbytes = _store_doc_json(request, doc)
            row = Whiteboard(
                id=pk,
                owner_key=actor.owner_key,
                school_id=actor.school_id,
                board_id=board_id,
                title=title,
                revision=1,
                generation=1,
                document_digest=digest,
                document_bytes=nbytes,
                updated_at=now,
            )
            session.add(row)
            resp = _record_view(request, row)
            session.add(
                WhiteboardReceipt(
                    id=rc_pk,
                    owner_key=actor.owner_key,
                    board_id=board_id,
                    operation_id=op_id,
                    request_hash=req_hash,
                    kind="create",
                    response_json=resp,
                    created_at=now,
                )
            )
    return resp


@router.get("/{board_id}")
async def read_whiteboard(
    board_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    _wb_guard(request, actor)
    async with db_from(request).sessions() as session:
        row = await _owned_board(session, actor, board_id)
    if row is None:
        raise ApiError("WHITEBOARD_NOT_FOUND", 404, "画板不存在或已删除")
    if row.deleted_at is not None:
        return _board_head_error(response, row, "WHITEBOARD_NOT_FOUND", 404, "画板不存在或已删除")
    return _record_view(request, row)


@router.get("/{board_id}/retained")
async def read_retained_whiteboard(
    board_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _wb_guard(request, actor)
    async with db_from(request).sessions() as session:
        row = await _owned_board(session, actor, board_id)
    if row is None:
        raise ApiError("WHITEBOARD_NOT_FOUND", 404, "画板不存在")
    return _record_view(request, row)


async def _mutate_wb(
    board_id: str, kind: str, request: Request, actor: Actor, response: Response,
) -> dict[str, Any]:
    _wb_guard(request, actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "请求必须是 JSON 对象")
    op_id = str(body.get("operationId") or f"wbop_{secrets.token_hex(8)}")
    if len(op_id) > 160:
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "operationId 过长")
    req_hash = canonical_sha256({"kind": kind, **body})
    now = datetime.now(UTC)
    rc_pk = f"{actor.owner_key}|{op_id}"[:260]
    async with db_from(request).sessions() as session:
        async with session.begin():
            await _lock_board_writes(session, actor)
            replay = await _board_receipt(session, actor, op_id, req_hash, kind, board_id)
            if replay is not None:
                return replay
            row = await _owned_board(session, actor, board_id)
            if row is None:
                raise ApiError("WHITEBOARD_NOT_FOUND", 404, "画板不存在")
            if _stale_board(body, row):
                return _board_head_error(response, row, "WHITEBOARD_CONFLICT", 409, "画板版本已变化，草稿已保留")
            if kind == "save":
                if row.deleted_at is not None:
                    return _board_head_error(response, row, "WHITEBOARD_DELETED", 410, "画板已删除")
                if "document" in body:
                    document = body["document"]
                    if not isinstance(document, dict):
                        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "画板文档必须是 JSON 对象")
                    document_title = str(document.get("title") or "").strip()[:200]
                    if body.get("title") and str(body["title"]).strip() != document_title:
                        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "画板标题必须与文档标题一致")
                    document = _validate_document(document, row.board_id, document_title)
                    row.title = document_title
                    row.document_digest, row.document_bytes = _store_doc_json(request, document)
                elif body.get("title"):
                    document_title = str(body["title"]).strip()[:200]
                    document = _record_view(request, row)["document"]
                    document["title"] = document_title
                    document = _validate_document(document, row.board_id, document_title)
                    row.title = document_title
                    row.document_digest, row.document_bytes = _store_doc_json(request, document)
            elif kind == "archive":
                row.archived_at = now
            elif kind == "unarchive":
                row.archived_at = None
            elif kind == "delete":
                row.deleted_at = now
            elif kind == "restore":
                row.deleted_at = None
            if kind in {"archive", "unarchive", "delete", "restore"}:
                row.generation += 1
            row.revision += 1
            row.updated_at = now
            resp = _record_view(request, row)
            session.add(
                WhiteboardReceipt(
                    id=rc_pk,
                    owner_key=actor.owner_key,
                    board_id=board_id,
                    operation_id=op_id,
                    request_hash=req_hash,
                    kind=kind,
                    response_json=resp,
                    created_at=now,
                )
            )
    return resp


@router.put("/{board_id}")
async def save_whiteboard(
    board_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    return await _mutate_wb(board_id, "save", request, actor, response)


@router.post("/{board_id}/archive")
async def archive_whiteboard(
    board_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    return await _mutate_wb(board_id, "archive", request, actor, response)


@router.post("/{board_id}/unarchive")
async def unarchive_whiteboard(
    board_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    return await _mutate_wb(board_id, "unarchive", request, actor, response)


@router.delete("/{board_id}")
async def delete_whiteboard(
    board_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    return await _mutate_wb(board_id, "delete", request, actor, response)


@router.post("/{board_id}/restore")
async def restore_whiteboard(
    board_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    return await _mutate_wb(board_id, "restore", request, actor, response)


@router.post("/{board_id}/copy")
async def copy_whiteboard(
    board_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    _wb_guard(request, actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "请求必须是 JSON 对象")
    now = datetime.now(UTC)
    new_id = str(body.get("targetId") or f"wb_{secrets.token_hex(12)}")[:160]
    dst_pk = f"{actor.owner_key}|{new_id}"[:260]
    op_id = str(body.get("operationId") or f"wbop_{secrets.token_hex(8)}")
    if len(op_id) > 160:
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "operationId 过长")
    req_hash = canonical_sha256({"source": board_id, "request": body})
    async with db_from(request).sessions() as session:
        async with session.begin():
            await _lock_board_writes(session, actor)
            replay = await _board_receipt(session, actor, op_id, req_hash, "copy")
            if replay is not None:
                return replay
            src = await _owned_board(session, actor, board_id)
            if src is None or src.deleted_at is not None:
                raise ApiError("WHITEBOARD_NOT_FOUND", 404, "源画板不存在")
            if _stale_board(body, src):
                return _board_head_error(response, src, "WHITEBOARD_CONFLICT", 409, "源画板版本已变化")
            if new_id == board_id or await session.get(Whiteboard, dst_pk) is not None:
                raise ApiError("WHITEBOARD_CONFLICT", 409, "目标画板 ID 已存在")
            title = str(body.get("title") or f"{src.title} 副本").strip()[:200] or f"{src.title[:197]} 副本"
            document = body.get("document")
            raw_source_document = _read_doc_json(request, src.document_digest)
            source_document = _record_payload({**_summary_view(src), "document": raw_source_document}, board_id)["document"]
            if document is None:
                document = {**source_document, "id": new_id, "title": title}
            elif isinstance(document, dict) and document.get("id") == board_id:
                _validate_document(document, board_id, document.get("title"))
                document = {**document, "id": new_id, "title": title}
            document = _validate_document(document, new_id, title)
            images = list(
                (
                    await session.scalars(
                        select(WhiteboardImage).where(
                            WhiteboardImage.owner_key == actor.owner_key,
                            WhiteboardImage.board_id == board_id,
                        )
                    )
                ).all()
            )
            image_ids = {image.image_id for image in images}
            required_image_ids = {
                str(source.get("id"))
                for source in document.get("sourceImages", [])
                if isinstance(source, dict)
            }
            for image_id in sorted(required_image_ids - image_ids):
                image = await _copied_image(session, actor, board_id, raw_source_document, image_id)
                if image is None:
                    raise ApiError("WHITEBOARD_IMAGE_UNAVAILABLE", 503, "画板图片暂时无法完整复制；原画板已保留")
                images.append(image)
            digest, nbytes = _store_doc_json(request, document)
            dst = Whiteboard(
                id=dst_pk,
                owner_key=actor.owner_key,
                school_id=actor.school_id,
                board_id=new_id,
                title=title,
                revision=1,
                generation=1,
                document_digest=digest,
                document_bytes=nbytes,
                updated_at=now,
            )
            session.add(dst)
            for image in images:
                session.add(
                    WhiteboardImage(
                        id=f"{actor.owner_key}|{new_id}|{image.image_id}"[:260],
                        owner_key=actor.owner_key,
                        school_id=actor.school_id,
                        board_id=new_id,
                        image_id=image.image_id,
                        source_json=dict(image.source_json or {}),
                        attachment_json=dict(image.attachment_json or {}),
                        blob_path=image.blob_path,
                        created_at=image.created_at,
                    )
                )
            record = _record_view(request, dst)
            session.add(WhiteboardReceipt(
                id=f"{actor.owner_key}|{op_id}"[:260], owner_key=actor.owner_key, board_id=new_id,
                operation_id=op_id, request_hash=req_hash, kind="copy", response_json=record, created_at=now,
            ))
    return record


@router.post("/{board_id}/images")
async def upload_whiteboard_image(
    board_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _wb_guard(request, actor)
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("base64"), str):
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "缺少图片 base64 数据")
    mime = str(body.get("mimeType") or "image/png")
    if mime not in {"image/png", "image/jpeg", "image/webp"}:
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "仅支持 PNG/JPEG/WEBP 图片")
    try:
        raw = base64.b64decode(body["base64"], validate=True)
    except (ValueError, binascii.Error) as error:
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "图片 base64 数据无效") from error
    if not raw or len(raw) > 10 * 1024 * 1024:
        raise ApiError("PAYLOAD_TOO_LARGE", 413, "图片大小超出限制")
    width, height = _image_dimensions(raw, mime)
    digest = hashlib.sha256(raw).hexdigest()
    root = teaching_blob_root(request, "whiteboard-images")
    path = write_content_blob(root, digest, raw)
    image_id = f"img_{secrets.token_hex(12)}"
    now = datetime.now(UTC)
    source = {
        "id": image_id,
        "mimeType": mime,
        "width": width,
        "height": height,
        "viewBox": {"x": 0, "y": 0, "width": width, "height": height},
        "byteLength": len(raw),
        "sha256": digest,
        "createdAt": iso_utc(now),
    }
    pk = f"{actor.owner_key}|{board_id}|{image_id}"[:260]
    async with db_from(request).sessions() as session:
        async with session.begin():
            session.add(
                WhiteboardImage(
                    id=pk,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    board_id=board_id,
                    image_id=image_id,
                    source_json=source,
                    attachment_json={},
                    blob_path=str(path),
                    created_at=now,
                )
            )
    return source


@router.get("/{board_id}/images/{image_id}")
async def read_whiteboard_image(
    board_id: str, image_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _wb_guard(request, actor)
    async with db_from(request).sessions() as session:
        row = await session.scalar(select(WhiteboardImage).where(
            WhiteboardImage.owner_key == actor.owner_key, WhiteboardImage.board_id == board_id,
            WhiteboardImage.image_id == image_id,
        ))
        if row is None and (board := await _owned_board(session, actor, board_id)) is not None:
            document = _read_doc_json(request, board.document_digest)
            row = await _copied_image(session, actor, board_id, document, image_id)
    if row is None:
        raise ApiError("WHITEBOARD_NOT_FOUND", 404, "画板图片不存在")
    digest = str(row.source_json.get("sha256") or "")
    if len(digest) != 64 or any(char not in "0123456789abcdef" for char in digest):
        raise ApiError("WHITEBOARD_NOT_FOUND", 404, "图片摘要无效")
    root = teaching_blob_root(request, "whiteboard-images")
    raw = read_content_blob(root, digest)
    if raw is None or hashlib.sha256(raw).hexdigest() != digest:
        raise ApiError("WHITEBOARD_NOT_FOUND", 404, "图片内容缺失或摘要不匹配")
    source = dict(row.source_json)
    width, height = _image_dimensions(raw, str(source.get("mimeType") or ""))
    source.update(
        width=width,
        height=height,
        viewBox={"x": 0, "y": 0, "width": width, "height": height},
        byteLength=len(raw),
        sha256=digest,
    )
    return {"source": source, "base64": base64.b64encode(raw).decode("ascii")}


@router.post("/{board_id}/generations")
async def start_whiteboard_generation(
    board_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _wb_guard(request, actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("WHITEBOARD_BAD_REQUEST", 400, "请求必须是 JSON 对象")
    job_id = f"wbj_{secrets.token_hex(12)}"
    image_id = str(body.get("imageId") or "")
    now = datetime.now(UTC)
    payload = {
        "id": job_id,
        "whiteboardId": board_id,
        "imageId": image_id,
        "generation": int(body.get("expectedGeneration") or 1),
        "status": "error",
        "error": "画板图像识别服务尚未配置；原图与草稿已保留。",
        "createdAt": iso_utc(now),
        "updatedAt": iso_utc(now),
    }
    async with db_from(request).sessions() as session:
        async with session.begin():
            session.add(
                WhiteboardJob(
                    id=job_id,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    board_id=board_id,
                    image_id=image_id,
                    status="error",
                    payload_json=payload,
                    created_at=now,
                    updated_at=now,
                )
            )
    return _generation_view(payload)


@router.get("/{board_id}/generations/{job_id}")
async def read_whiteboard_generation(
    board_id: str, job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _wb_guard(request, actor)
    async with db_from(request).sessions() as session:
        row = await session.get(WhiteboardJob, job_id)
    if row is None or row.owner_key != actor.owner_key or row.board_id != board_id:
        raise ApiError("WHITEBOARD_NOT_FOUND", 404, "未找到画板生成任务")
    return _generation_view(dict(row.payload_json))


@router.post("/{board_id}/generations/{job_id}/cancel")
async def cancel_whiteboard_generation(
    board_id: str, job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _wb_guard(request, actor)
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(WhiteboardJob, job_id)
            if row is None or row.owner_key != actor.owner_key or row.board_id != board_id:
                raise ApiError("WHITEBOARD_NOT_FOUND", 404, "未找到画板生成任务")
            row.status = "cancelled"
            payload = dict(row.payload_json)
            payload["status"] = "cancelled"
            payload["updatedAt"] = iso_utc(now)
            row.payload_json = payload
            row.updated_at = now
    return _generation_view(payload)
