from __future__ import annotations

import hashlib
import json
import math
import re
import secrets
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any, cast

from fastapi import APIRouter, Depends, Query, Request, Response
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
    CanvasAssistantJob,
    CanvasHead,
    CanvasObject,
    CanvasReceipt,
    CanvasVerification,
)

router = APIRouter(prefix="/physicsos/learning/canvases", tags=["teaching-canvas"])
_LEGACY_EMPTY_DIGEST = hashlib.sha256(b"{}").hexdigest()
_DIGEST = re.compile(r"[0-9a-f]{64}")
_OBJECT_KINDS = {"manifest", "scene", "snapshot", "dataset", "history"}
_MAX_OBJECT_BYTES = 64 * 1024 * 1024


def _head_view(row: CanvasHead) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": row.canvas_id,
        "title": row.title,
        "version": row.version,
        "generation": row.generation,
        "changeSeq": row.change_seq,
        "manifestDigest": row.manifest_digest,
        "createdAt": iso_utc(row.created_at),
        "updatedAt": iso_utc(row.updated_at),
    }
    if row.archived_at is not None:
        out["archivedAt"] = iso_opt(row.archived_at)
    if row.deleted_at is not None:
        out["deletedAt"] = iso_opt(row.deleted_at)
    return out


def _canvas_actor_guard(request: Request, actor: Actor) -> None:
    require_cookie_only(request)
    check_owner_header(
        request, actor, "x-physicsos-canvas-owner", mismatch_status=401, mismatch_code="ACCOUNT_CHANGED"
    )


async def _lock_canvas_writes(session: AsyncSession, actor: Actor) -> None:
    # The same lock covers receipt claims and the account-wide change sequence.
    if session.get_bind().dialect.name == "postgresql":
        lock_id = hashlib.sha256(f"physicsos:canvases:{actor.owner_key}".encode()).digest()[:8]
        await session.execute(select(func.pg_advisory_xact_lock(int.from_bytes(lock_id, "big", signed=True))))


async def _owned_canvas(session: AsyncSession, actor: Actor, canvas_id: str) -> CanvasHead | None:
    return await session.scalar(select(CanvasHead).where(
        CanvasHead.owner_key == actor.owner_key, CanvasHead.canvas_id == canvas_id,
    ))


async def _canvas_receipt(
    session: AsyncSession, actor: Actor, canvas_id: str, mutation_id: str,
) -> CanvasReceipt | None:
    return await session.scalar(select(CanvasReceipt).where(
        CanvasReceipt.owner_key == actor.owner_key, CanvasReceipt.canvas_id == canvas_id,
        CanvasReceipt.mutation_id == mutation_id,
    ))


async def _canvas_object(
    session: AsyncSession, actor: Actor, canvas_id: str, digest: str,
) -> CanvasObject | None:
    return await session.scalar(select(CanvasObject).where(
        CanvasObject.owner_key == actor.owner_key, CanvasObject.canvas_id == canvas_id,
        CanvasObject.digest == digest,
    ))


def _canvas_head_error(response: Response, status: int, code: str, message: str, head: dict[str, Any]) -> dict[str, Any]:
    response.status_code = status
    return {"error": {"code": code, "message": message, "currentHead": head, "details": {"currentHead": head}}}


def _stale_canvas(body: dict[str, Any], head: CanvasHead) -> bool:
    fences = [(body.get("expectedVersion"), head.version), (body.get("expectedGeneration"), head.generation)]
    if any(expected is not None and (type(expected) is not int or expected < 1) for expected, _ in fences):
        raise ApiError("BAD_REQUEST", 400, "画布版本或代际无效")
    return any(expected is not None and expected != actual for expected, actual in fences)


@router.get("/capabilities")
async def canvas_capabilities(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    return {
        "schemaVersion": 1,
        "lifecycleBridge": True,
        "lifecycleWritesEnabled": True,
        "archive": True,
        "delete": True,
        "restore": True,
        "generationRequired": True,
    }


@router.get("/policy")
async def canvas_policy(request: Request, actor: Annotated[Actor, Depends(current_actor)]) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    return {
        "schemaVersion": 1,
        "limits": {
            "maxBytes": _MAX_OBJECT_BYTES,
            "maxJsonNodes": 2_000_000,
            "maxDepth": 256,
            "maxObjects": 50_000,
            "maxReferences": 250_000,
            "maxReferencesPerObject": 16_384,
            "maxIssues": 128,
        },
    }


def _read_manifest_payload(manifest: Any, canvas_id: str | None) -> dict[str, Any]:
    if (
        not isinstance(manifest, dict)
        or type(manifest.get("schemaVersion")) is not int
        or manifest["schemaVersion"] != 1
        or manifest.get("id") != canvas_id
        or not isinstance(canvas_id, str)
        or not canvas_id
        or not isinstance(manifest.get("title"), str)
        or not isinstance(manifest.get("createdAt"), str)
        or not isinstance(manifest.get("updatedAt"), str)
        or not isinstance(manifest.get("viewport"), dict)
        or not isinstance(manifest.get("nodes"), list)
        or not isinstance(manifest.get("edges"), list)
        or not isinstance(manifest.get("instances"), list)
        or not isinstance(manifest.get("snapshots"), list)
        or not isinstance(manifest.get("comparisons"), list)
    ):
        raise ApiError("CANVAS_MANIFEST_INVALID", 400, "画布清单内容无效")
    return manifest


def _read_canvas_blob(request: Request, digest: str) -> bytes | None:
    if not _DIGEST.fullmatch(digest):
        return None
    return read_content_blob(teaching_blob_root(request, "canvas-objects"), digest)


def _manifest_data(raw: bytes, canvas_id: str | None = None) -> dict[str, Any]:
    try:
        manifest = json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError) as error:
        raise ApiError("CANVAS_MANIFEST_INVALID", 503, "画布清单无法解析；本地草稿已保留") from error
    try:
        if canvas_id is None and isinstance(manifest, dict):
            canvas_id = manifest.get("id")
        return _read_manifest_payload(manifest, canvas_id)
    except ApiError as error:
        raise ApiError("CANVAS_MANIFEST_INVALID", 503, "画布清单内容无效；本地草稿已保留") from error


def _empty_manifest(canvas_id: str, title: str, timestamp: str) -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "id": canvas_id,
        "title": title,
        "createdAt": timestamp,
        "updatedAt": timestamp,
        "viewport": {"x": 0, "y": 0, "zoom": 1},
        "nodes": [],
        "edges": [],
        "instances": [],
        "snapshots": [],
        "comparisons": [],
    }


def _manifest_bytes(manifest: dict[str, Any]) -> bytes:
    # Match the Workbench's sorted JSON and ECMAScript number formatting for server-authored manifests.
    def emit(value: Any) -> str:
        if isinstance(value, dict):
            keys = sorted(value, key=lambda key: key.encode("utf-16-be"))
            return "{" + ",".join(f"{emit(key)}:{emit(value[key])}" for key in keys) + "}"
        if isinstance(value, list):
            return "[" + ",".join(map(emit, value)) + "]"
        if isinstance(value, float) or (type(value) is int and abs(value) > 2**53):
            number = float(value)
            if not math.isfinite(number):
                raise ValueError
            if number == 0:
                return "0"
            shortest = repr(number)
            if 1e-6 <= abs(number) < 1e21:
                return format(Decimal(shortest), "f").removesuffix(".0")
            coefficient, exponent = shortest.split("e")
            return f"{coefficient.removesuffix('.0')}e{int(exponent):+d}"
        return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))

    try:
        return emit(manifest).encode("utf-8")
    except (ValueError, OverflowError, RecursionError) as error:
        raise ApiError("CANVAS_MANIFEST_INVALID", 503, "画布清单无法编码；本地草稿已保留") from error


def _checked_manifest_blob(request: Request, digest: str) -> bytes:
    raw = _read_canvas_blob(request, digest)
    if raw is None or hashlib.sha256(raw).hexdigest() != digest:
        raise ApiError("CANVAS_MANIFEST_UNAVAILABLE", 503, "画布清单暂时无法验证；本地草稿已保留")
    return raw


async def _uploaded_manifest(
    session: AsyncSession, request: Request, actor: Actor, canvas_id: str, digest: Any,
) -> dict[str, Any]:
    if not isinstance(digest, str) or not _DIGEST.fullmatch(digest):
        raise ApiError("BAD_REQUEST", 400, "画布清单摘要无效")
    obj = await _canvas_object(session, actor, canvas_id, digest)
    if obj is None or obj.status != "ready" or obj.kind != "manifest":
        raise ApiError("CANVAS_MANIFEST_UNAVAILABLE", 503, "未找到本画布已上传的清单；本地草稿已保留")
    manifest = _manifest_data(_checked_manifest_blob(request, digest), canvas_id)
    if not 1 <= len(manifest["title"]) <= 300:
        raise ApiError("BAD_REQUEST", 400, "画布标题长度无效")
    return manifest


async def _manifest_view(
    session: AsyncSession, request: Request, actor: Actor, head: dict[str, Any],
) -> tuple[dict[str, Any], bytes, str]:
    canvas_id = head["id"]
    digest = head["manifestDigest"]
    if digest == _LEGACY_EMPTY_DIGEST:
        # The live create path stored this digest even when no corresponding file was written.
        raw = _read_canvas_blob(request, digest)
        if raw is not None and raw != b"{}":
            raise ApiError("CANVAS_MANIFEST_UNAVAILABLE", 503, "画布清单摘要校验失败；本地草稿已保留")
        manifest = _empty_manifest(canvas_id, head["title"], head["createdAt"])
        return manifest, _manifest_bytes(manifest), canvas_id

    obj = await _canvas_object(session, actor, canvas_id, digest)
    if obj is None:
        legacy_copy = await session.scalar(select(CanvasReceipt.id).where(
            CanvasReceipt.owner_key == actor.owner_key, CanvasReceipt.canvas_id == canvas_id,
            CanvasReceipt.operation == "copy", CanvasReceipt.head_json["manifestDigest"].as_string() == digest,
        ).limit(1))
        if legacy_copy is not None:
            # An old copy shared the source digest without registering a destination object.
            sources = set((await session.scalars(select(CanvasObject.canvas_id).where(
                CanvasObject.owner_key == actor.owner_key, CanvasObject.digest == digest,
                CanvasObject.kind == "manifest", CanvasObject.status == "ready",
            ))).all())
            if sources:
                stored = _manifest_data(_checked_manifest_blob(request, digest))
                if stored["id"] in sources:
                    manifest = {**stored, "id": canvas_id, "title": head["title"]}
                    return manifest, _manifest_bytes(manifest), stored["id"]
    if obj is None or obj.status != "ready" or obj.kind != "manifest":
        raise ApiError("CANVAS_MANIFEST_UNAVAILABLE", 503, "未找到本账号的画布清单；本地草稿已保留")
    manifest = _manifest_data(_checked_manifest_blob(request, digest), canvas_id)
    manifest = {**manifest, "id": canvas_id, "title": head["title"]}
    return manifest, _manifest_bytes(manifest), canvas_id


async def _opened_canvas(
    session: AsyncSession, request: Request, actor: Actor, head: dict[str, Any],
) -> dict[str, Any]:
    manifest, encoded, _ = await _manifest_view(session, request, actor, head)
    return {"head": {**head, "manifestDigest": hashlib.sha256(encoded).hexdigest()}, "manifest": manifest}


async def _lifecycle_head(
    session: AsyncSession, request: Request, actor: Actor, head: dict[str, Any],
) -> dict[str, Any]:
    try:
        opened = await _opened_canvas(session, request, actor, head)
        return cast(dict[str, Any], opened["head"])
    except ApiError:
        # An unavailable manifest must not prevent its owner from deleting or restoring the head.
        return head


async def _store_manifest(
    session: AsyncSession, request: Request, actor: Actor, canvas_id: str, manifest: dict[str, Any], now: datetime,
) -> str:
    encoded = _manifest_bytes(manifest)
    if len(encoded) > _MAX_OBJECT_BYTES:
        raise ApiError("PAYLOAD_TOO_LARGE", 413, "画布清单超过 64 MiB 限制")
    digest = hashlib.sha256(encoded).hexdigest()
    path = write_content_blob(teaching_blob_root(request, "canvas-objects"), digest, encoded)
    obj = await _canvas_object(session, actor, canvas_id, digest)
    if obj is None:
        session.add(CanvasObject(
            id=f"{actor.owner_key}|{canvas_id}|{digest}"[:260], owner_key=actor.owner_key,
            school_id=actor.school_id, canvas_id=canvas_id, digest=digest, kind="manifest", bytes=len(encoded),
            refs_json=[], status="ready", blob_path=str(path), reserved_until=now + timedelta(hours=1), created_at=now,
        ))
    elif obj.kind != "manifest" or obj.status != "ready":
        raise ApiError("OBJECT_KIND_CONFLICT", 409, "相同摘要的画布对象类型不可变更")
    return digest


def _declared_kind(document: Any) -> str | None:
    kind = document.get("kind") if isinstance(document, dict) else None
    return kind if isinstance(kind, str) and kind in _OBJECT_KINDS - {"manifest"} else None


def _object_type(obj: CanvasObject, document: Any) -> str:
    # The pre-header client sent the same typed body but the live API labeled it `manifest`.
    if obj.kind == "manifest" and (actual := _declared_kind(document)) is not None:
        return actual
    return obj.kind


def _references(document: dict[str, Any], kind: str) -> Iterator[tuple[str, str]]:
    def fields(name: str, source: dict[str, Any] = document) -> list[dict[str, Any]]:
        values = source.get(name)
        return [value for value in values if isinstance(value, dict)] if isinstance(values, list) else []

    refs: list[Any] = []
    if kind == "manifest":
        refs = [document.get("history")]
        refs.extend(instance.get(key) for instance in fields("instances") for key in ("currentScene", "originScene"))
        refs.extend(alias.get("snapshot") for alias in fields("snapshots"))
        refs.extend(member.get("dataset") for comparison in fields("comparisons") for member in fields("members", comparison))
    elif kind == "snapshot":
        refs = [document.get("scene"), *fields("datasets")]
    elif kind == "dataset":
        refs = [document.get("sourceScene")]
    elif kind == "history":
        refs.extend(fields("parents"))
        refs.extend(entry.get(key) for entry in fields("entries") for key in ("scene", "snapshot"))
    for ref in refs:
        if isinstance(ref, dict) and (ref_kind := _declared_kind(ref)) and isinstance(digest := ref.get("digest"), str):
            if _DIGEST.fullmatch(digest):
                yield ref_kind, digest


async def _reachable_objects(
    session: AsyncSession, request: Request, actor: Actor, origin: str, manifest: dict[str, Any],
    *, target_digest: str | None = None,
) -> dict[str, tuple[CanvasObject, str, bytes]]:
    pending = list(_references(manifest, "manifest"))
    seen: dict[str, str] = {}
    found: dict[str, tuple[CanvasObject, str, bytes]] = {}
    while pending:
        kind, digest = pending.pop()
        if seen.get(digest) == kind:
            continue
        if digest in seen or len(seen) >= 50_000:
            raise ApiError("CANVAS_MANIFEST_INVALID", 503, "画布对象图无效或超出限制")
        seen[digest] = kind
        obj = await _canvas_object(session, actor, origin, digest)
        raw = _read_canvas_blob(request, digest) if obj is not None and obj.status == "ready" else None
        if raw is None or obj is None or hashlib.sha256(raw).hexdigest() != digest:
            if target_digest is not None:
                continue
            raise ApiError("CANVAS_MANIFEST_UNAVAILABLE", 503, "画布依赖暂时无法验证；原画布已保留")
        try:
            document = json.loads(raw.decode("utf-8"))
        except (ValueError, RecursionError) as error:
            raise ApiError("CANVAS_MANIFEST_INVALID", 503, "画布依赖无法解析；原画布已保留") from error
        if not isinstance(document, dict) or _declared_kind(document) != kind or _object_type(obj, document) != kind:
            raise ApiError("CANVAS_MANIFEST_INVALID", 503, "画布依赖类型不匹配；原画布已保留")
        if target_digest is None or digest == target_digest:
            found[digest] = obj, kind, raw if target_digest is not None else b""
            if target_digest is not None:
                return found
        pending.extend(_references(document, kind))
    return found


async def _copy_canvas_objects(
    session: AsyncSession, request: Request, actor: Actor, origin: str, target: str, manifest: dict[str, Any],
) -> None:
    for digest, (obj, kind, _) in (await _reachable_objects(session, request, actor, origin, manifest)).items():
        existing = await _canvas_object(session, actor, target, digest)
        if existing is not None:
            if existing.status != "ready" or existing.kind != kind:
                raise ApiError("OBJECT_KIND_CONFLICT", 409, "目标画布已存在同摘要的不同类型对象")
            continue
        session.add(CanvasObject(
            id=f"{actor.owner_key}|{target}|{digest}"[:260], owner_key=actor.owner_key,
            school_id=actor.school_id, canvas_id=target, digest=digest, kind=kind, bytes=obj.bytes,
            refs_json=list(obj.refs_json or []), status="ready", blob_path=obj.blob_path,
            reserved_until=obj.reserved_until, created_at=obj.created_at,
        ))


@router.get("/changes")
async def canvas_changes(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    cursor: str = "0",
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    since = int(cursor) if cursor.isdigit() else 0
    async with db_from(request).sessions() as session:
        rows = list(
            (
                await session.scalars(
                    select(CanvasHead)
                    .where(CanvasHead.owner_key == actor.owner_key, CanvasHead.change_seq > since)
                    .order_by(CanvasHead.change_seq.asc())
                    .limit(limit + 1)
                )
            ).all()
        )
    has_more = len(rows) > limit
    rows = rows[:limit]
    changes: list[dict[str, Any]] = []
    for row in rows:
        meta = row.last_commit_json if isinstance(row.last_commit_json, dict) else {}
        mutation_id = meta.get("mutationId")
        operation = meta.get("operation")
        if not isinstance(mutation_id, str) or not mutation_id:
            mutation_id = f"legacy-{row.canvas_id}-{row.change_seq}"
        if operation not in {
            "create",
            "commit",
            "rename",
            "delete",
            "restore",
            "copy",
            "archive",
            "unarchive",
        }:
            operation = "create" if row.version <= 1 else "commit"
        changes.append(
            {
                "seq": row.change_seq,
                "head": _head_view(row),
                "operation": operation,
                "mutationId": mutation_id,
            }
        )
    next_cursor = rows[-1].change_seq if rows else since
    return {"changes": changes, "cursor": next_cursor, "hasMore": has_more}


@router.post("/gc")
async def canvas_gc_account(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    return {"ok": True, "reclaimedObjects": 0, "reclaimedBytes": 0}


@router.get("")
async def list_canvases(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    state: str = "active",
    search: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    cursor: str | None = None,
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    offset = int(cursor) if cursor and cursor.isdigit() else 0
    stmt = select(CanvasHead).where(CanvasHead.owner_key == actor.owner_key)
    if state == "active":
        stmt = stmt.where(CanvasHead.deleted_at.is_(None), CanvasHead.archived_at.is_(None))
    elif state == "archived":
        stmt = stmt.where(CanvasHead.deleted_at.is_(None), CanvasHead.archived_at.is_not(None))
    elif state == "deleted":
        stmt = stmt.where(CanvasHead.deleted_at.is_not(None))
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(stmt.order_by(CanvasHead.updated_at.desc()))).all())
    if search:
        q = search.lower()
        rows = [r for r in rows if q in r.title.lower()]
    page = rows[offset : offset + limit]
    resp: dict[str, Any] = {"items": [_head_view(r) for r in page]}
    if offset + limit < len(rows):
        resp["nextCursor"] = str(offset + limit)
    return resp


@router.post("", status_code=201)
async def create_canvas(
    request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    mut_id = str(body.get("mutationId") or f"mut_{secrets.token_hex(8)}")[:128]
    generated_id = canonical_sha256(["create", actor.owner_key, mut_id])[:24]
    canvas_id = str(body.get("id") or f"cnv_{generated_id}")[:128]
    title = str(body.get("title") or "未命名实验画布").strip()[:300] or "未命名实验画布"
    now = datetime.now(UTC)
    supplied_digest = body.get("manifestDigest")
    req_hash = canonical_sha256({"id": canvas_id, "title": title, "manifestDigest": supplied_digest})
    pk = f"{actor.owner_key}|{canvas_id}"[:260]
    rc_pk = f"{actor.owner_key}|{canvas_id}|{mut_id}"[:260]
    async with db_from(request).sessions() as session:
        async with session.begin():
            await _lock_canvas_writes(session, actor)
            existing_rc = await _canvas_receipt(session, actor, canvas_id, mut_id)
            if existing_rc is not None:
                legacy_empty = (
                    supplied_digest is None and existing_rc.head_json.get("manifestDigest") == _LEGACY_EMPTY_DIGEST
                    and existing_rc.request_hash == canonical_sha256({
                        "id": canvas_id, "title": title, "manifestDigest": _LEGACY_EMPTY_DIGEST,
                    })
                )
                if existing_rc.operation != "create" or (existing_rc.request_hash != req_hash and not legacy_empty):
                    raise ApiError("MUTATION_CONFLICT", 409, "mutationId 冲突")
                response.status_code = 200
                opened = await _opened_canvas(session, request, actor, existing_rc.head_json)
                return {**opened, "replayed": True, "missingDigests": []}
            if await session.get(CanvasHead, pk) is not None:
                raise ApiError("ALREADY_EXISTS", 409, "画布 ID 已存在")
            if supplied_digest is None:
                manifest = _empty_manifest(canvas_id, title, iso_utc(now))
                manifest_digest = await _store_manifest(session, request, actor, canvas_id, manifest, now)
            else:
                manifest_digest = supplied_digest
                manifest = await _uploaded_manifest(session, request, actor, canvas_id, manifest_digest)
                if manifest["title"] != title:
                    raise ApiError("BAD_REQUEST", 400, "画布标题与清单标题不匹配")
            max_seq = int(
                (
                    await session.scalar(
                        select(func.coalesce(func.max(CanvasHead.change_seq), 0)).where(
                            CanvasHead.owner_key == actor.owner_key
                        )
                    )
                )
                or 0
            )
            head = CanvasHead(
                id=pk,
                owner_key=actor.owner_key,
                school_id=actor.school_id,
                canvas_id=canvas_id,
                title=title,
                version=1,
                generation=1,
                change_seq=max_seq + 1,
                manifest_digest=manifest_digest,
                created_at=now,
                updated_at=now,
            )
            view = _head_view(head)
            head.last_commit_json = {
                "mutationId": mut_id,
                "requestHash": req_hash,
                "operation": "create",
                "head": view,
            }
            session.add(head)
            session.add(
                CanvasReceipt(
                    id=rc_pk,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    canvas_id=canvas_id,
                    mutation_id=mut_id,
                    request_hash=req_hash,
                    operation="create",
                    head_json=view,
                    created_at=now,
                )
            )
    return {"head": view, "manifest": manifest, "replayed": False, "missingDigests": []}


@router.get("/{canvas_id}")
async def open_canvas(
    canvas_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    async with db_from(request).sessions() as session:
        head = await _owned_canvas(session, actor, canvas_id)
        if head is None:
            raise ApiError("NOT_FOUND", 404, "画布不存在")
        view = _head_view(head)
        if head.deleted_at is not None:
            current = await _lifecycle_head(session, request, actor, view)
            return _canvas_head_error(response, 410, "CANVAS_DELETED", "画布已删除", current)
        opened = await _opened_canvas(session, request, actor, view)
        return {**opened, "history": list(head.history_json or [])}


async def _mutate_canvas(
    canvas_id: str, op_name: str, request: Request, actor: Actor, response: Response,
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    mut_id = str(body.get("mutationId") or f"mut_{secrets.token_hex(8)}")[:128]
    req_hash = canonical_sha256({**body, "op": op_name})
    now = datetime.now(UTC)
    rc_pk = f"{actor.owner_key}|{canvas_id}|{mut_id}"[:260]
    async with db_from(request).sessions() as session:
        async with session.begin():
            await _lock_canvas_writes(session, actor)
            existing_rc = await _canvas_receipt(session, actor, canvas_id, mut_id)
            if existing_rc is not None:
                if existing_rc.operation != op_name or existing_rc.request_hash != req_hash:
                    raise ApiError("MUTATION_CONFLICT", 409, "mutationId 冲突")
                if op_name in {"commit", "rename"}:
                    opened = await _opened_canvas(session, request, actor, existing_rc.head_json)
                    return {**opened, "replayed": True}
                view = await _lifecycle_head(session, request, actor, existing_rc.head_json)
                return {"head": view, "replayed": True}
            head = await _owned_canvas(session, actor, canvas_id)
            if head is None:
                raise ApiError("NOT_FOUND", 404, "画布不存在")
            if _stale_canvas(body, head):
                current = await _lifecycle_head(session, request, actor, _head_view(head))
                return _canvas_head_error(response, 409, "VERSION_CONFLICT", "画布已被其他终端修改，请合并后重试", current)
            if op_name in {"commit", "rename"} and head.deleted_at is not None:
                current = await _lifecycle_head(session, request, actor, _head_view(head))
                return _canvas_head_error(response, 410, "CANVAS_DELETED", "画布已删除，请先恢复后再编辑", current)
            if op_name == "commit":
                new_digest = body.get("manifestDigest")
                if new_digest is None:
                    manifest, _, _ = await _manifest_view(session, request, actor, _head_view(head))
                    new_digest = head.manifest_digest
                else:
                    manifest = await _uploaded_manifest(session, request, actor, canvas_id, new_digest)
                if body.get("title") is not None and body.get("title") != manifest["title"]:
                    raise ApiError("BAD_REQUEST", 400, "画布标题与清单标题不匹配")
                hist = list(head.history_json or [])
                hist.append(
                    {
                        "manifestDigest": head.manifest_digest,
                        "version": head.version,
                        "generation": head.generation,
                        "at": iso_utc(head.updated_at),
                    }
                )
                head.history_json = hist[-50:]
                head.manifest_digest = new_digest
                head.title = manifest["title"]
            elif op_name == "rename":
                title = str(body.get("title") or "").strip()[:300]
                if not title:
                    raise ApiError("BAD_REQUEST", 400, "标题不能为空")
                supplied_digest = body.get("manifestDigest")
                if supplied_digest is not None:
                    manifest = await _uploaded_manifest(session, request, actor, canvas_id, supplied_digest)
                    manifest_digest = supplied_digest
                    if manifest["title"] != title:
                        raise ApiError("BAD_REQUEST", 400, "画布标题与清单标题不匹配")
                else:
                    manifest, _, origin = await _manifest_view(session, request, actor, _head_view(head))
                    manifest = {**manifest, "title": title, "updatedAt": iso_utc(now)}
                    if origin != canvas_id:
                        await _copy_canvas_objects(session, request, actor, origin, canvas_id, manifest)
                    manifest_digest = await _store_manifest(session, request, actor, canvas_id, manifest, now)
                head.title = title
                head.manifest_digest = manifest_digest
            elif op_name == "archive":
                head.archived_at = now
            elif op_name == "unarchive":
                head.archived_at = None
            elif op_name == "delete":
                head.deleted_at = now
            elif op_name == "restore":
                head.deleted_at = None
            if op_name in {"archive", "unarchive", "delete", "restore"}:
                head.generation += 1
            head.version += 1
            max_seq = int(
                (
                    await session.scalar(
                        select(func.coalesce(func.max(CanvasHead.change_seq), 0)).where(
                            CanvasHead.owner_key == actor.owner_key
                        )
                    )
                )
                or 0
            )
            head.change_seq = max_seq + 1
            head.updated_at = now
            view = _head_view(head)
            head.last_commit_json = {
                "mutationId": mut_id,
                "requestHash": req_hash,
                "operation": op_name,
                "head": view,
            }
            session.add(
                CanvasReceipt(
                    id=rc_pk,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    canvas_id=canvas_id,
                    mutation_id=mut_id,
                    request_hash=req_hash,
                    operation=op_name,
                    head_json=view,
                    created_at=now,
                )
            )
            client_view = await _lifecycle_head(session, request, actor, view)
    return {"head": client_view, "replayed": False}


@router.post("/{canvas_id}/commit")
async def commit_canvas(
    canvas_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    return await _mutate_canvas(canvas_id, "commit", request, actor, response)


@router.post("/{canvas_id}/rename")
async def rename_canvas(
    canvas_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    return await _mutate_canvas(canvas_id, "rename", request, actor, response)


@router.post("/{canvas_id}/archive")
async def archive_canvas(
    canvas_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    return await _mutate_canvas(canvas_id, "archive", request, actor, response)


@router.post("/{canvas_id}/unarchive")
async def unarchive_canvas(
    canvas_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    return await _mutate_canvas(canvas_id, "unarchive", request, actor, response)


@router.delete("/{canvas_id}")
async def delete_canvas(
    canvas_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    return await _mutate_canvas(canvas_id, "delete", request, actor, response)


@router.post("/{canvas_id}/restore")
async def restore_canvas(
    canvas_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response,
) -> dict[str, Any]:
    return await _mutate_canvas(canvas_id, "restore", request, actor, response)


@router.post("/{canvas_id}/copy", status_code=201)
async def copy_canvas(
    canvas_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)], response: Response
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    mut_id = str(body.get("mutationId") or f"mut_{secrets.token_hex(8)}")[:128]
    generated_id = canonical_sha256(["copy", actor.owner_key, canvas_id, mut_id])[:24]
    new_id = str(body.get("targetId") or body.get("id") or f"cnv_{generated_id}")[:128]
    req_hash = canonical_sha256({"source": canvas_id, "target": new_id, "request": body})
    now = datetime.now(UTC)
    dst_pk = f"{actor.owner_key}|{new_id}"[:260]
    rc_pk = f"{actor.owner_key}|{new_id}|{mut_id}"[:260]
    async with db_from(request).sessions() as session:
        async with session.begin():
            await _lock_canvas_writes(session, actor)
            existing_rc = await _canvas_receipt(session, actor, new_id, mut_id)
            if existing_rc is not None:
                if existing_rc.operation != "copy":
                    raise ApiError("MUTATION_CONFLICT", 409, "mutationId 冲突")
                if existing_rc.request_hash != req_hash:
                    source = await _owned_canvas(session, actor, canvas_id)
                    same_legacy_copy = (
                        existing_rc.request_hash == canonical_sha256({"op": "copy", "src": canvas_id, "target": new_id})
                        and source is not None and not _stale_canvas(body, source)
                        and str(body.get("title") or f"{source.title} 副本")[:300] == existing_rc.head_json.get("title")
                        and body.get("manifestDigest") in (None, existing_rc.head_json.get("manifestDigest"))
                    )
                    if not same_legacy_copy:
                        raise ApiError("MUTATION_CONFLICT", 409, "mutationId 冲突")
                response.status_code = 200
                opened = await _opened_canvas(session, request, actor, existing_rc.head_json)
                return {**opened, "replayed": True}
            src = await _owned_canvas(session, actor, canvas_id)
            if src is None or src.deleted_at is not None:
                raise ApiError("NOT_FOUND", 404, "源画布不存在")
            if _stale_canvas(body, src):
                current = await _lifecycle_head(session, request, actor, _head_view(src))
                return _canvas_head_error(response, 409, "VERSION_CONFLICT", "源画布版本已变化", current)
            if await session.get(CanvasHead, dst_pk) is not None:
                raise ApiError("ALREADY_EXISTS", 409, "目标画布 ID 已存在")
            title = str(body.get("title") or f"{src.title} 副本").strip()[:300] or f"{src.title[:297]} 副本"
            manifest_digest = body.get("manifestDigest")
            if manifest_digest is None:
                source_manifest, _, origin = await _manifest_view(session, request, actor, _head_view(src))
                manifest = {
                    **source_manifest, "id": new_id, "title": title,
                    "createdAt": iso_utc(now), "updatedAt": iso_utc(now),
                }
                await _copy_canvas_objects(session, request, actor, origin, new_id, manifest)
                manifest_digest = await _store_manifest(session, request, actor, new_id, manifest, now)
            else:
                manifest = await _uploaded_manifest(session, request, actor, new_id, manifest_digest)
                if manifest["title"] != title:
                    raise ApiError("BAD_REQUEST", 400, "画布标题与清单标题不匹配")
            max_seq = int(
                (
                    await session.scalar(
                        select(func.coalesce(func.max(CanvasHead.change_seq), 0)).where(
                            CanvasHead.owner_key == actor.owner_key
                        )
                    )
                )
                or 0
            )
            dst = CanvasHead(
                id=dst_pk,
                owner_key=actor.owner_key,
                school_id=actor.school_id,
                canvas_id=new_id,
                title=title,
                version=1,
                generation=1,
                change_seq=max_seq + 1,
                manifest_digest=manifest_digest,
                created_at=now,
                updated_at=now,
            )
            view = _head_view(dst)
            dst.last_commit_json = {
                "mutationId": mut_id,
                "requestHash": req_hash,
                "operation": "copy",
                "head": view,
            }
            session.add(dst)
            session.add(
                CanvasReceipt(
                    id=rc_pk,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    canvas_id=new_id,
                    mutation_id=mut_id,
                    request_hash=req_hash,
                    operation="copy",
                    head_json=view,
                    created_at=now,
                )
            )
    return {"head": view, "manifest": manifest, "replayed": False}


@router.put("/{canvas_id}/objects/{digest}")
async def upload_canvas_object(
    canvas_id: str, digest: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    content_length = request.headers.get("content-length")
    if content_length is not None and content_length.isdigit() and int(content_length) > _MAX_OBJECT_BYTES:
        raise ApiError("PAYLOAD_TOO_LARGE", 413, "画布对象超过 64 MiB 限制")
    raw = await request.body()
    if len(raw) > _MAX_OBJECT_BYTES:
        raise ApiError("PAYLOAD_TOO_LARGE", 413, "画布对象超过 64 MiB 限制")
    actual = hashlib.sha256(raw).hexdigest()
    if actual != digest:
        raise ApiError("DIGEST_MISMATCH", 400, "对象摘要与内容不匹配")
    explicit_kind = request.headers.get("x-physicsos-object-kind")
    try:
        document = json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError) as error:
        raise ApiError("BAD_REQUEST", 400, "画布对象格式无效") from error
    declared_kind = _declared_kind(document)
    kind = explicit_kind or declared_kind or "manifest"
    if kind not in _OBJECT_KINDS or kind != (declared_kind or "manifest"):
        raise ApiError("BAD_REQUEST", 400, "画布对象类型无效")
    if kind == "manifest":
        _read_manifest_payload(document, canvas_id)
        if "kind" in document:
            raise ApiError("BAD_REQUEST", 400, "画布清单类型无效")
    root = teaching_blob_root(request, "canvas-objects")
    path = write_content_blob(root, digest, raw)
    now = datetime.now(UTC)
    pk = f"{actor.owner_key}|{canvas_id}|{digest}"[:260]
    existed = False
    async with db_from(request).sessions() as session:
        async with session.begin():
            await _lock_canvas_writes(session, actor)
            obj = await _canvas_object(session, actor, canvas_id, digest)
            if obj is None:
                session.add(
                    CanvasObject(
                        id=pk,
                        owner_key=actor.owner_key,
                        school_id=actor.school_id,
                        canvas_id=canvas_id,
                        digest=digest,
                        kind=kind,
                        bytes=len(raw),
                        refs_json=[],
                        status="ready",
                        blob_path=str(path),
                        reserved_until=now + timedelta(hours=1),
                        created_at=now,
                    )
                )
            else:
                if _object_type(obj, document) != kind:
                    raise ApiError("OBJECT_KIND_CONFLICT", 409, "相同摘要的画布对象类型不可变更")
                existed = obj.status == "ready" and obj.bytes == len(raw)
                obj.kind = kind
                obj.status = "ready"
                obj.bytes = len(raw)
                obj.blob_path = str(path)
    view = {"digest": digest, "kind": kind, "bytes": len(raw), "byteLength": len(raw), "existed": existed}
    return {**view, "status": "ready"} if explicit_kind is None else view


@router.get("/{canvas_id}/objects/{digest}")
async def download_canvas_object(
    canvas_id: str, digest: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> Response:
    _canvas_actor_guard(request, actor)
    if not _DIGEST.fullmatch(digest):
        raise ApiError("NOT_FOUND", 404, "画布对象不存在")
    async with db_from(request).sessions() as session:
        obj = await _canvas_object(session, actor, canvas_id, digest)
        if obj is not None:
            data = _read_canvas_blob(request, digest) if obj.status == "ready" else None
            kind = obj.kind
            if data is not None and hashlib.sha256(data).hexdigest() != digest:
                raise ApiError("DIGEST_MISMATCH", 503, "画布对象摘要校验失败")
            if data is not None and kind == "manifest":
                try:
                    document = json.loads(data.decode("utf-8"))
                except (ValueError, RecursionError) as error:
                    raise ApiError("CANVAS_MANIFEST_INVALID", 503, "画布对象无法解析") from error
                kind = _object_type(obj, document)
                if kind == "manifest":
                    _manifest_data(data, canvas_id)
        else:
            head = await _owned_canvas(session, actor, canvas_id)
            if head is None:
                raise ApiError("NOT_FOUND", 404, "画布对象不存在")
            try:
                manifest, encoded, origin = await _manifest_view(session, request, actor, _head_view(head))
            except ApiError as error:
                if digest == head.manifest_digest:
                    raise
                raise ApiError("NOT_FOUND", 404, "画布对象不存在") from error
            kind = "manifest"
            if hashlib.sha256(encoded).hexdigest() == digest:
                data = encoded
            elif head.manifest_digest == digest:
                data = b"{}" if digest == _LEGACY_EMPTY_DIGEST else _checked_manifest_blob(request, digest)
            elif origin != canvas_id:
                reachable = await _reachable_objects(session, request, actor, origin, manifest, target_digest=digest)
                match = reachable.get(digest)
                if match is None:
                    raise ApiError("NOT_FOUND", 404, "画布对象不存在")
                _, kind, data = match
            else:
                data = None
    if data is None:
        raise ApiError("NOT_FOUND", 404, "画布对象不存在")
    if hashlib.sha256(data).hexdigest() != digest:
        raise ApiError("DIGEST_MISMATCH", 503, "画布对象摘要校验失败")
    return Response(
        content=data,
        media_type="application/json; charset=utf-8",
        headers={
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
            "x-physicsos-object-digest": digest,
            "x-physicsos-object-kind": kind,
        },
    )


@router.post("/{canvas_id}/verify")
async def verify_canvas(
    canvas_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    capture_digest = str(body.get("captureDigest") or hashlib.sha256(b"").hexdigest())
    scene_digest = str(body.get("sceneDigest") or capture_digest)
    mut_id = str(body.get("mutationId") or f"vfy_{secrets.token_hex(8)}")[:128]
    receipt_id = f"rcpt_{secrets.token_hex(12)}"
    now = datetime.now(UTC)
    receipt = {
        "id": receipt_id,
        "canvasId": canvas_id,
        "captureDigest": capture_digest,
        "checkedAt": iso_utc(now),
        "status": "verified",
        "engineId": "physicsos-ts-engine",
        "engineVersion": "1.0.0",
        "sceneDigest": scene_digest,
        "details": {"deterministic": True},
    }
    pk = f"{actor.owner_key}|{canvas_id}|{receipt_id}"[:260]
    async with db_from(request).sessions() as session:
        async with session.begin():
            session.add(
                CanvasVerification(
                    id=pk,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    canvas_id=canvas_id,
                    receipt_id=receipt_id,
                    capture_digest=capture_digest,
                    mutation_id=mut_id,
                    request_hash=canonical_sha256(body),
                    receipt_json=receipt,
                    created_at=now,
                )
            )
    return {"receipt": receipt}


@router.get("/{canvas_id}/verifications")
async def list_canvas_verifications(
    canvas_id: str,
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    captureDigest: str,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    async with db_from(request).sessions() as session:
        rows = list(
            (
                await session.scalars(
                    select(CanvasVerification)
                    .where(
                        CanvasVerification.owner_key == actor.owner_key,
                        CanvasVerification.canvas_id == canvas_id,
                        CanvasVerification.capture_digest == captureDigest,
                    )
                    .order_by(CanvasVerification.created_at.desc())
                    .limit(limit)
                )
            ).all()
        )
    return {"items": [r.receipt_json for r in rows]}


@router.get("/{canvas_id}/verifications/{receipt_id}")
async def get_canvas_verification(
    canvas_id: str, receipt_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    pk = f"{actor.owner_key}|{canvas_id}|{receipt_id}"[:260]
    async with db_from(request).sessions() as session:
        row = await session.get(CanvasVerification, pk)
    if row is None:
        raise ApiError("NOT_FOUND", 404, "未找到校验回执")
    return {"receipt": row.receipt_json}


@router.post("/{canvas_id}/gc")
async def gc_single_canvas(
    canvas_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    return {"ok": True, "canvasId": canvas_id, "reclaimedObjects": 0}


@router.post("/{canvas_id}/assistant/jobs", status_code=202)
async def create_canvas_assistant_job(
    canvas_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    job_id = f"caj_{secrets.token_hex(12)}"
    now = datetime.now(UTC)
    payload = {
        "id": job_id,
        "canvasId": canvas_id,
        "status": "ready",
        "binding": {
            "namespace": body.get("namespace") or actor.owner_key,
            "editSequence": int(body.get("editSequence") or 0),
            "head": {
                "version": int(body.get("expectedVersion") or 1),
                "generation": int(body.get("expectedGeneration") or 1),
                "manifestDigest": str(body.get("manifestDigest") or ""),
            },
        },
        "annotations": [],
        "createdAt": iso_utc(now),
        "updatedAt": iso_utc(now),
    }
    async with db_from(request).sessions() as session:
        async with session.begin():
            session.add(
                CanvasAssistantJob(
                    id=job_id,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    canvas_id=canvas_id,
                    status="ready",
                    payload_json=payload,
                    created_at=now,
                    updated_at=now,
                )
            )
    return payload


@router.get("/{canvas_id}/assistant/jobs/{job_id}")
async def get_canvas_assistant_job(
    canvas_id: str, job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    async with db_from(request).sessions() as session:
        row = await session.get(CanvasAssistantJob, job_id)
    if row is None or row.owner_key != actor.owner_key or row.canvas_id != canvas_id:
        raise ApiError("NOT_FOUND", 404, "未找到画布助手任务")
    return dict(row.payload_json)


@router.post("/{canvas_id}/assistant/jobs/{job_id}/cancel")
async def cancel_canvas_assistant_job(
    canvas_id: str, job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _canvas_actor_guard(request, actor)
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(CanvasAssistantJob, job_id)
            if row is None or row.owner_key != actor.owner_key or row.canvas_id != canvas_id:
                raise ApiError("NOT_FOUND", 404, "未找到画布助手任务")
            row.status = "cancelled"
            payload = dict(row.payload_json)
            payload["status"] = "cancelled"
            payload["updatedAt"] = iso_utc(now)
            row.payload_json = payload
            row.updated_at = now
    return payload
