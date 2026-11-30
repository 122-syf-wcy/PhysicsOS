from __future__ import annotations

import hashlib
import re
import time
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.core.db import Database
from physicsos_api.core.errors import ApiError
from physicsos_api.identity.provider import current_actor
from physicsos_api.schemas import Actor

VM_ID_RE = re.compile(r"^vmat_[a-f0-9]{32}$")
SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
_PNG_SIG = b"\x89PNG\r\n\x1a\n"

_BASE_HEADERS = {
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "same-origin",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
    "vary": "Cookie",
}


def _db_from(request: Request) -> Database:
    db: Database | None = getattr(request.app.state, "database", None)
    if db is None:
        raise HTTPException(status_code=503, detail="database unavailable")
    return db


def _vm_schema(request: Request) -> str:
    settings = request.app.state.settings
    schema = str(getattr(settings, "legacy_database_schema", "physicsos") or "physicsos")
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,62}", schema):
        raise ApiError("CONFIG_INVALID", 500, "Invalid visual material schema")
    return schema


def _tbl(schema: str, name: str, is_pg: bool) -> str:
    return f'"{schema}"."{name}"' if is_pg else f'"{name}"'


def _is_pg(session: AsyncSession) -> bool:
    bind = session.get_bind()
    return bind is not None and bind.dialect.name == "postgresql"


def _row_to_descriptor(row: dict[str, Any]) -> dict[str, Any]:
    tags = row.get("tags")
    tag_list = list(tags) if isinstance(tags, list | tuple) else []
    desc: dict[str, Any] = {
        "id": row["id"],
        "revision": int(row["revision"]),
        "sha256": row["sha256"],
        "byteLength": int(row["byte_length"]),
        "mediaType": row["media_type"],
        "width": int(row["width"]),
        "height": int(row["height"]),
        "kind": row["kind"],
        "theme": row["theme"],
        "purpose": row["purpose"],
        "tags": tag_list,
        "model": row["model"],
        "lifecycle": row["lifecycle"],
        "visibility": row["visibility"],
        "createdAt": int(row["created_at"]),
        "updatedAt": int(row["updated_at"]),
        "metadataTrust": "untrusted",
    }
    if row.get("style"):
        desc["style"] = row["style"]
    return desc


def _blob_path_for(request: Request, sha256_hex: str) -> Path | None:
    settings = request.app.state.settings
    base = Path(settings.blob_storage_dir)
    candidates = [
        base / "visual-materials" / sha256_hex[:2] / f"{sha256_hex}.png",
        base / "visual-materials" / "blobs" / sha256_hex[:2] / f"{sha256_hex}.png",
        base.parent / "visual-materials" / sha256_hex[:2] / f"{sha256_hex}.png",
        base.parent / "visual-materials" / "blobs" / sha256_hex[:2] / f"{sha256_hex}.png",
    ]
    for path in candidates:
        if path.is_file() and not path.is_symlink():
            return path
    return None


router = APIRouter(prefix="/physicsos/visual-materials", tags=["visual-materials"])


@router.get("")
async def search_visual_materials(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    query: str | None = None,
    theme: str | None = None,
    purpose: str | None = None,
    kind: str | None = None,
    style: str | None = None,
    minWidth: int | None = None,
    minHeight: int | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 24,
) -> dict[str, Any]:
    if kind is not None and kind not in {"environment", "material"}:
        raise ApiError("INPUT_INVALID", 400, "Invalid visual material kind.")
    schema = _vm_schema(request)
    async with _db_from(request).sessions() as session:
        pg = _is_pg(session)
        mat_tbl = _tbl(schema, "physicsos_visual_materials", pg)
        clauses = [
            "lifecycle = 'ready'",
            "(owner_key = :owner_key OR (visibility = 'school' AND school_id = :school_id))",
        ]
        params: dict[str, Any] = {
            "owner_key": actor.owner_key,
            "school_id": actor.school_id,
            "limit": limit,
        }
        if kind:
            clauses.append("kind = :kind")
            params["kind"] = kind
        if theme:
            clauses.append("LOWER(theme) LIKE :theme")
            params["theme"] = f"%{theme.strip().lower()}%"
        if purpose:
            clauses.append("LOWER(purpose) LIKE :purpose")
            params["purpose"] = f"%{purpose.strip().lower()}%"
        if style:
            clauses.append("LOWER(COALESCE(style, '')) LIKE :style")
            params["style"] = f"%{style.strip().lower()}%"
        if query:
            clauses.append("(LOWER(theme) LIKE :q OR LOWER(purpose) LIKE :q)")
            params["q"] = f"%{query.strip().lower()}%"
        if minWidth is not None:
            clauses.append("width >= :min_w")
            params["min_w"] = minWidth
        if minHeight is not None:
            clauses.append("height >= :min_h")
            params["min_h"] = minHeight

        sql = (
            f"SELECT id, revision, sha256, byte_length, media_type, width, height, kind, theme, "
            f"purpose, style, tags, model, lifecycle, visibility, created_at, updated_at "
            f"FROM {mat_tbl} WHERE {' AND '.join(clauses)} "
            f"ORDER BY created_at DESC, id DESC LIMIT :limit"
        )
        try:
            result = await session.execute(text(sql), params)
            items = [_row_to_descriptor(dict(row._mapping)) for row in result.fetchall()]
        except Exception:
            items = []
    return {"items": items}


@router.get("/owned")
async def list_owned_visual_materials(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    lifecycle: str = "all",
    limit: Annotated[int, Query(ge=1, le=100)] = 24,
) -> dict[str, Any]:
    if lifecycle not in {"all", "pending", "ready", "deleted", "canceled", "failed"}:
        raise ApiError("INPUT_INVALID", 400, "Invalid lifecycle filter.")
    schema = _vm_schema(request)
    async with _db_from(request).sessions() as session:
        pg = _is_pg(session)
        mat_tbl = _tbl(schema, "physicsos_visual_materials", pg)
        clauses = ["owner_key = :owner_key"]
        params: dict[str, Any] = {"owner_key": actor.owner_key, "limit": limit}
        if lifecycle != "all":
            clauses.append("lifecycle = :lifecycle")
            params["lifecycle"] = lifecycle
        sql = (
            f"SELECT id, revision, sha256, byte_length, media_type, width, height, kind, theme, "
            f"purpose, style, tags, model, lifecycle, visibility, created_at, updated_at "
            f"FROM {mat_tbl} WHERE {' AND '.join(clauses)} "
            f"ORDER BY created_at DESC, id DESC LIMIT :limit"
        )
        try:
            result = await session.execute(text(sql), params)
            items = [_row_to_descriptor(dict(row._mapping)) for row in result.fetchall()]
        except Exception:
            items = []
    return {"items": items}


@router.get("/quota")
async def get_visual_material_quota(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    schema = _vm_schema(request)
    empty = {"bytes": 0, "count": 0, "operations": 0, "activeCount": 0, "stageBytes": 0}
    async with _db_from(request).sessions() as session:
        pg = _is_pg(session)
        quota_tbl = _tbl(schema, "physicsos_visual_material_quotas", pg)
        try:
            rows = (
                await session.execute(
                    text(
                        f"SELECT scope, subject, bytes, count, operations, active_count, stage_bytes "
                        f"FROM {quota_tbl} WHERE (scope = 'global' AND subject = '') "
                        f"OR (scope = 'owner' AND subject = :owner_key)"
                    ),
                    {"owner_key": actor.owner_key},
                )
            ).fetchall()
        except Exception:
            rows = []
    account_usage = dict(empty)
    global_usage = dict(empty)
    for row in rows:
        m = row._mapping
        usage = {
            "bytes": int(m["bytes"]),
            "count": int(m["count"]),
            "operations": int(m["operations"]),
            "activeCount": int(m["active_count"]),
            "stageBytes": int(m["stage_bytes"]),
        }
        if m["scope"] == "global":
            global_usage = usage
        else:
            account_usage = usage
    return {"account": account_usage, "global": global_usage}


async def _fetch_visible_material(
    session: AsyncSession, schema: str, actor: Actor, material_id: str
) -> dict[str, Any]:
    if not VM_ID_RE.fullmatch(material_id):
        raise ApiError("NOT_FOUND", 404, "Visual material not found.")
    pg = _is_pg(session)
    mat_tbl = _tbl(schema, "physicsos_visual_materials", pg)
    row = (
        await session.execute(
            text(
                f"SELECT id, owner_key, school_id, revision, sha256, byte_length, media_type, width, height, "
                f"kind, theme, purpose, style, tags, model, lifecycle, visibility, created_at, updated_at "
                f"FROM {mat_tbl} WHERE id = :id"
            ),
            {"id": material_id},
        )
    ).fetchone()
    if row is None:
        raise ApiError("NOT_FOUND", 404, "Visual material not found.")
    data = dict(row._mapping)
    is_owner = data["owner_key"] == actor.owner_key
    is_school = (
        data["visibility"] == "school"
        and data["school_id"] == actor.school_id
        and data["lifecycle"] == "ready"
    )
    if not (is_owner or is_school or actor.role == "SUPER_ADMIN"):
        raise ApiError("NOT_FOUND", 404, "Visual material not found.")
    return data


@router.get("/{material_id}/content")
@router.get("/{material_id}/preview.png")
async def get_visual_material_content(
    material_id: str,
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    sha256: str | None = None,
) -> Response:
    if sha256 is not None and not SHA256_RE.fullmatch(sha256):
        raise ApiError("INPUT_INVALID", 400, "Invalid sha256 digest.")
    schema = _vm_schema(request)
    async with _db_from(request).sessions() as session:
        mat = await _fetch_visible_material(session, schema, actor, material_id)
    if sha256 is not None and mat["sha256"] != sha256:
        raise ApiError("DIGEST_MISMATCH", 409, "Visual material digest mismatch.")
    blob_path = _blob_path_for(request, str(mat["sha256"]))
    if blob_path is None:
        raise ApiError("NOT_FOUND", 404, "Visual material bytes unavailable.")
    raw = blob_path.read_bytes()
    if not raw.startswith(_PNG_SIG) or hashlib.sha256(raw).hexdigest() != mat["sha256"]:
        raise ApiError("INTEGRITY_MISMATCH", 409, "Visual material integrity check failed.")
    return Response(
        content=raw,
        media_type="image/png",
        headers={
            **_BASE_HEADERS,
            "content-disposition": f'inline; filename="{material_id}.png"',
        },
    )


@router.get("/{material_id}")
async def describe_visual_material(
    material_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    schema = _vm_schema(request)
    async with _db_from(request).sessions() as session:
        mat = await _fetch_visible_material(session, schema, actor, material_id)
    return {"material": _row_to_descriptor(mat)}


async def _manage_material(
    material_id: str,
    request: Request,
    actor: Actor,
    *,
    force_softdelete: bool = False,
    force_restore: bool = False,
) -> dict[str, Any]:
    if not VM_ID_RE.fullmatch(material_id):
        raise ApiError("NOT_FOUND", 404, "Visual material not found.")
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("expectedRevision"), int):
        raise ApiError("INPUT_INVALID", 400, "expectedRevision is required.")
    expected_rev = int(body["expectedRevision"])
    softdelete = force_softdelete or bool(body.get("softdelete"))
    restore = force_restore or bool(body.get("restore"))
    visibility = body.get("visibility")
    if visibility is not None and visibility not in {"private", "school"}:
        raise ApiError("INPUT_INVALID", 400, "Invalid visibility.")
    tags = body.get("updateTags")
    if tags is not None and (not isinstance(tags, list) or len(tags) > 32):
        raise ApiError("INPUT_INVALID", 400, "Invalid updateTags.")

    schema = _vm_schema(request)
    now_ms = int(time.time() * 1000)
    async with _db_from(request).sessions() as session:
        async with session.begin():
            pg = _is_pg(session)
            mat_tbl = _tbl(schema, "physicsos_visual_materials", pg)
            row = (
                await session.execute(
                    text(
                        "SELECT id, owner_key, school_id, revision, sha256, byte_length, media_type, "
                        "width, height, kind, theme, purpose, style, tags, model, lifecycle, "
                        f"visibility, created_at, updated_at FROM {mat_tbl} WHERE id = :id"
                    ),
                    {"id": material_id},
                )
            ).fetchone()
            if row is None or (row._mapping["owner_key"] != actor.owner_key and actor.role != "SUPER_ADMIN"):
                raise ApiError("NOT_FOUND", 404, "Visual material not found.")
            current = dict(row._mapping)
            if int(current["revision"]) != expected_rev:
                raise ApiError("REVISION_CONFLICT", 409, "Visual material revision mismatch.")
            next_lifecycle = "deleted" if softdelete else ("ready" if restore else current["lifecycle"])
            next_visibility = visibility or current["visibility"]
            next_tags = (
                [str(t).strip()[:48] for t in tags if str(t).strip()] if tags is not None else current["tags"]
            )
            next_rev = int(current["revision"]) + 1
            await session.execute(
                text(
                    f"UPDATE {mat_tbl} SET lifecycle = :lifecycle, visibility = :visibility, "
                    f"revision = :revision, updated_at = :updated_at WHERE id = :id"
                ),
                {
                    "id": material_id,
                    "lifecycle": next_lifecycle,
                    "visibility": next_visibility,
                    "revision": next_rev,
                    "updated_at": now_ms,
                },
            )
            current.update(
                {
                    "lifecycle": next_lifecycle,
                    "visibility": next_visibility,
                    "tags": next_tags,
                    "revision": next_rev,
                    "updated_at": now_ms,
                }
            )
            return {"material": _row_to_descriptor(current)}


@router.patch("/{material_id}")
async def patch_visual_material(
    material_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    return await _manage_material(material_id, request, actor)


@router.delete("/{material_id}")
async def delete_visual_material(
    material_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    return await _manage_material(material_id, request, actor, force_softdelete=True)


@router.post("/{material_id}/restore")
async def restore_visual_material(
    material_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    return await _manage_material(material_id, request, actor, force_restore=True)
