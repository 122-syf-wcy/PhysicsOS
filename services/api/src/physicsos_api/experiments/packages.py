from __future__ import annotations

import base64
import hashlib
import io
import json
import re
import secrets
import time
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import select

from physicsos_api.core.db import Database
from physicsos_api.core.errors import ApiError
from physicsos_api.experiments.catalog import (
    build_experiment_template_zip,
    get_experiment_profile,
    load_experiment_catalog,
    render_experiment_developer_prompt,
)
from physicsos_api.experiments.models import (
    ExperimentActiveRelease,
    ExperimentPackage,
    ExperimentReleaseLog,
)
from physicsos_api.identity.provider import current_actor
from physicsos_api.schemas import Actor

ASSET_PREFIX = "/physicsos/experiment-assets"
ZIP_LIMIT_BYTES = 20 * 1024 * 1024
AVATAR_LIMIT_BYTES = 256 * 1024
PREVIEW_TTL_SECONDS = 600
_EXP_ID_RE = re.compile(r"^[a-z0-9-]{1,100}$")
_PKG_ID_RE = re.compile(r"^exp_[a-f0-9]{32}$")
_SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
_SEMVER_RE = re.compile(r"^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$")
_GITHUB_RE = re.compile(r"^https://github\.com/[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$")

_ALLOWED_CONTENT_TYPES: dict[str, str] = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".wasm": "application/wasm",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
}

# Short-lived preview capability tokens: token -> (package_id, expires_monotonic)
_PREVIEW_TOKENS: dict[str, tuple[str, float]] = {}


def _content_type_for(filename: str) -> str | None:
    suffix = Path(filename).suffix.lower()
    return _ALLOWED_CONTENT_TYPES.get(suffix)


def _safe_rel_path(raw: str) -> str | None:
    cleaned = raw.replace("\\", "/")
    if cleaned.startswith("/") or ".." in cleaned.split("/") or "\x00" in cleaned:
        return None
    parts = [p for p in cleaned.split("/") if p]
    if not parts or any(p in {".", ".."} or p.startswith(".") for p in parts):
        return None
    return "/".join(parts)


def _packages_root(request: Request) -> Path:
    settings = request.app.state.settings
    base = Path(settings.blob_storage_dir)
    # Also check legacy experiment-packages sibling if present (shared volume in prod)
    legacy_sibling = base.parent / "experiment-packages"
    if legacy_sibling.is_dir():
        return legacy_sibling
    target = base / "experiment-packages"
    target.mkdir(parents=True, exist_ok=True)
    return target


def _write_package_root(request: Request) -> Path:
    settings = request.app.state.settings
    target = Path(settings.blob_storage_dir) / "experiment-packages"
    target.mkdir(parents=True, exist_ok=True)
    return target


def _find_package_file(request: Request, package_id: str, rel_path: str) -> Path | None:
    safe = _safe_rel_path(rel_path)
    if safe is None:
        return None
    settings = request.app.state.settings
    base = Path(settings.blob_storage_dir)
    candidates = [
        base / "experiment-packages" / package_id / safe,
        base.parent / "experiment-packages" / package_id / safe,
    ]
    for path in candidates:
        if path.is_file() and not path.is_symlink():
            return path
    return None


def _db_from(request: Request) -> Database:
    db: Database | None = getattr(request.app.state, "database", None)
    if db is None:
        raise HTTPException(status_code=503, detail="database unavailable")
    return db


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return dt.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _package_view(pkg: ExperimentPackage) -> dict[str, Any]:
    author = dict(pkg.author_json or {})
    if pkg.avatar_path and pkg.status == "approved":
        author["avatarUrl"] = f"{ASSET_PREFIX}/packages/{pkg.id}/{pkg.avatar_path}"
    view: dict[str, Any] = {
        "id": pkg.id,
        "experimentId": pkg.experiment_id,
        "version": pkg.version,
        "schemaVersion": pkg.schema_version,
        "protocolVersion": pkg.protocol_version,
        "sha256": pkg.sha256,
        "status": pkg.status,
        "author": author,
        "createdAt": _iso(pkg.created_at),
    }
    if pkg.note:
        view["note"] = pkg.note
    if pkg.published_at is not None:
        view["publishedAt"] = _iso(pkg.published_at)
    if pkg.rejection_reason:
        view["rejectionReason"] = pkg.rejection_reason
    if pkg.status == "approved":
        view["entryUrl"] = f"{ASSET_PREFIX}/embed/packages/{pkg.id}/{pkg.entry}"
    return view


_EMBED_STYLE = (
    "html,body{width:100%;height:100%;margin:0;overflow:hidden;background:#faf6ee}"
    "iframe{display:block;width:100%;height:100%;border:0}"
)


def _csp_sha256(text: str) -> str:
    digest = base64.b64encode(hashlib.sha256(text.encode("utf-8")).digest()).decode("ascii")
    return f"'sha256-{digest}'"


def _embed_bootstrap_js(protocol_version: int) -> str:
    pv = protocol_version if protocol_version in {1, 2, 3} else 3
    return "\n".join(
        [
            "(() => {",
            "  'use strict';",
            f"  const protocolVersion = {pv};",
            "  const inner = document.getElementById('experiment');",
            "  const query = new URLSearchParams(location.search);",
            "  const hostOrigin = query.get('hostOrigin'), channel = query.get('channel');",
            "  if (!inner || !hostOrigin || !channel || !/^[a-zA-Z0-9-]{16,80}$/.test(channel)) return;",
            "  let raw;",
            "  try {",
            "    const host = new URL(hostOrigin);",
            "    if (!['http:', 'https:'].includes(host.protocol) || host.origin !== hostOrigin) return;",
            "    raw = new URL(inner.dataset.rawEntry);",
            "    if (raw.origin !== location.origin) return;",
            "  } catch { return; }",
            "  raw.searchParams.set('hostOrigin', location.origin);",
            "  raw.searchParams.set('channel', channel);",
            "  let ready = false, connected = false;",
            "  const receive = (event) => {",
            "    const data = event.data;",
            "    if (!data || typeof data !== 'object' || Array.isArray(data)",
            "      || data.protocolVersion !== protocolVersion || data.channel !== channel) return;",
            "    if (event.source === inner.contentWindow && event.origin === 'null'",
            "      && data.type === 'experiment/ready') {",
            "      if (ready || connected) return;",
            "      ready = true;",
            "      parent.postMessage({ type: 'experiment/ready', protocolVersion, channel }, hostOrigin);",
            "      return;",
            "    }",
            "    if (event.source !== parent || event.origin !== hostOrigin",
            "      || data.type !== 'experiment/connect' || !ready || connected",
            "      || event.ports?.length !== 1) return;",
            "    connected = true;",
            "    removeEventListener('message', receive);",
            "    const mode = data.presentation;",
            "    const embedded = protocolVersion === 3 && mode && typeof mode === 'object'",
            "      && !Array.isArray(mode) && Object.keys(mode).length === 1",
            "      && mode.mode === 'embedded';",
            "    inner.contentWindow.postMessage(",
            "      { type: 'experiment/connect', protocolVersion, channel,",
            "        ...(embedded ? { presentation: { mode: 'embedded' } } : {}) },",
            "      '*', [event.ports[0]]);",
            "  };",
            "  addEventListener('message', receive);",
            "  inner.src = raw.href;",
            "})();",
        ]
    )


def _embed_wrapper_html(raw_url: str, protocol_version: int) -> tuple[bytes, str]:
    parsed = urlsplit(raw_url)
    origin = f"{parsed.scheme}://{parsed.netloc}"
    bootstrap = _embed_bootstrap_js(protocol_version)
    escaped = (
        raw_url.replace("&", "&amp;")
        .replace('"', "&quot;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
    )
    html_doc = (
        '<!doctype html><html><head><meta charset="utf-8">'
        '<meta name="referrer" content="no-referrer">'
        f"<title>PhysicsOS experiment</title><style>{_EMBED_STYLE}</style></head><body>"
        '<iframe id="experiment" title="实验三维视图区" sandbox="allow-scripts" '
        f'referrerpolicy="no-referrer" data-raw-entry="{escaped}"></iframe>'
        f"<script>{bootstrap}</script></body></html>"
    ).encode()
    csp = "; ".join(
        [
            "sandbox allow-scripts allow-same-origin",
            "default-src 'none'",
            f"script-src {_csp_sha256(bootstrap)}",
            f"style-src {_csp_sha256(_EMBED_STYLE)}",
            f"frame-src {origin}{parsed.path}",
            "connect-src 'none'",
            "object-src 'none'",
            "base-uri 'none'",
            "form-action 'none'",
        ]
    )
    return html_doc, csp


def _decode_avatar(data_url: str | None) -> tuple[str, bytes] | None:
    if data_url is None:
        return None
    match = re.fullmatch(r"data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/]*={0,2})", data_url)
    if match is None:
        raise ApiError("BAD_REQUEST", 400, "头像格式不受支持")
    fmt, b64 = match.group(1), match.group(2)
    try:
        raw = base64.b64decode(b64, validate=True)
    except Exception as exc:
        raise ApiError("BAD_REQUEST", 400, "头像编码无效") from exc
    if not raw or len(raw) > AVATAR_LIMIT_BYTES:
        raise ApiError("BODY_TOO_LARGE", 413, "头像超过大小限制")
    if fmt == "png" and not (len(raw) >= 24 and raw[:8] == b"\x89PNG\r\n\x1a\n"):
        raise ApiError("BAD_REQUEST", 400, "PNG 头像文件头无效")
    if fmt == "jpeg" and not (len(raw) >= 4 and raw[:2] == b"\xff\xd8" and raw[-2:] == b"\xff\xd9"):
        raise ApiError("BAD_REQUEST", 400, "JPEG 头像文件头无效")
    if fmt == "webp" and not (len(raw) >= 16 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"):
        raise ApiError("BAD_REQUEST", 400, "WEBP 头像文件头无效")
    ext = "jpg" if fmt == "jpeg" else fmt
    return f"dist/__author-avatar.{ext}", raw


def _validate_and_unpack_zip(
    zip_bytes: bytes, experiment_id: str
) -> tuple[dict[str, Any], dict[str, tuple[bytes, str]]]:
    if not zip_bytes or len(zip_bytes) > ZIP_LIMIT_BYTES:
        raise ApiError("BODY_TOO_LARGE", 413, "实验包超过 20MB 限制")
    try:
        zf = zipfile.ZipFile(io.BytesIO(zip_bytes), "r")
    except zipfile.BadZipFile as exc:
        raise ApiError("INVALID_ARCHIVE", 400, "上传文件不是合法 ZIP 压缩包") from exc

    files: dict[str, tuple[bytes, str]] = {}
    total_uncompressed = 0
    with zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            safe = _safe_rel_path(info.filename)
            if safe is None:
                raise ApiError("INVALID_ARCHIVE", 400, f"非法包内路径：{info.filename}")
            ctype = _content_type_for(safe)
            if ctype is None:
                raise ApiError("INVALID_ARCHIVE", 400, f"不支持的文件类型：{safe}")
            data = zf.read(info)
            total_uncompressed += len(data)
            if total_uncompressed > 40 * 1024 * 1024:
                raise ApiError("BODY_TOO_LARGE", 413, "解压后体积超过限制")
            files[safe] = (data, ctype)

    if "experiment.json" not in files or "dist/index.html" not in files:
        raise ApiError("INVALID_ARCHIVE", 400, "实验包必须包含 experiment.json 与 dist/index.html")
    try:
        manifest = json.loads(files["experiment.json"][0].decode("utf-8"))
    except Exception as exc:
        raise ApiError("INVALID_ARCHIVE", 400, "experiment.json 不是合法 JSON") from exc
    if not isinstance(manifest, dict):
        raise ApiError("INVALID_ARCHIVE", 400, "experiment.json 格式错误")
    if manifest.get("experimentId") != experiment_id:
        raise ApiError("INVALID_ARCHIVE", 400, "experiment.json 中的 experimentId 与当前实验不匹配")
    version = str(manifest.get("version") or "")
    if not _SEMVER_RE.fullmatch(version):
        raise ApiError("INVALID_ARCHIVE", 400, "experiment.json 中的 version 必须为 X.Y.Z 语义版本")
    schema_v = int(manifest.get("schemaVersion") or 3)
    proto_v = int(manifest.get("protocolVersion") or schema_v)
    if schema_v not in (2, 3) or proto_v != schema_v:
        raise ApiError("INVALID_ARCHIVE", 400, "仅接受协议版本 2 或 3 且两者一致的实验包")
    return manifest, files


router = APIRouter(tags=["experiments"])


@router.get("/physicsos/experiments/catalog")
async def list_experiment_catalog() -> dict[str, Any]:
    return {"items": list(load_experiment_catalog())}


@router.get("/physicsos/experiments/{experiment_id}/template")
async def download_experiment_template(experiment_id: str) -> Response:
    if not _EXP_ID_RE.fullmatch(experiment_id) or get_experiment_profile(experiment_id) is None:
        raise ApiError("NOT_FOUND", 404, "实验模板未注册")
    archive_bytes, filename, digest = build_experiment_template_zip(experiment_id)
    return Response(
        content=archive_bytes,
        media_type="application/zip",
        headers={
            "content-disposition": f'attachment; filename="{filename}"',
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            "etag": f'"{digest}"',
        },
    )


@router.get("/physicsos/experiments/{experiment_id}/developer-prompt")
async def download_experiment_prompt(experiment_id: str) -> Response:
    if not _EXP_ID_RE.fullmatch(experiment_id) or get_experiment_profile(experiment_id) is None:
        raise ApiError("NOT_FOUND", 404, "实验模板未注册")
    text = render_experiment_developer_prompt(experiment_id)
    return Response(
        content=text.encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers={
            "content-disposition": 'attachment; filename="AGENTS.md"',
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
        },
    )


@router.get("/physicsos/experiments/review-queue")
async def get_review_queue(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    if actor.role != "SUPER_ADMIN":
        raise ApiError("FORBIDDEN", 403, "仅平台管理员可查看实验审核队列")
    async with _db_from(request).sessions() as session:
        pkgs = list(
            (
                await session.scalars(select(ExperimentPackage).order_by(ExperimentPackage.created_at.desc()))
            ).all()
        )
        releases = list((await session.scalars(select(ExperimentActiveRelease))).all())
    by_id = {p.id: p for p in pkgs}
    active_by_exp = {
        rel.experiment_id: (
            _package_view(by_id[rel.active_package_id])
            if rel.active_package_id and rel.active_package_id in by_id
            else None
        )
        for rel in releases
    }
    return {
        "items": [_package_view(p) for p in pkgs],
        "canReview": True,
        "activeByExperiment": active_by_exp,
    }


@router.get("/physicsos/experiments/{experiment_id}")
async def list_experiment_packages(
    experiment_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    if not _EXP_ID_RE.fullmatch(experiment_id) or get_experiment_profile(experiment_id) is None:
        raise ApiError("NOT_FOUND", 404, "实验未注册")
    can_review = actor.role == "SUPER_ADMIN"
    async with _db_from(request).sessions() as session:
        pkgs = list(
            (
                await session.scalars(
                    select(ExperimentPackage)
                    .where(ExperimentPackage.experiment_id == experiment_id)
                    .order_by(ExperimentPackage.created_at.desc())
                )
            ).all()
        )
        rel = await session.get(ExperimentActiveRelease, experiment_id)
    visible = [p for p in pkgs if p.status == "approved" or can_review or p.author_key == actor.owner_key]
    active_pkg = next(
        (p for p in visible if rel and p.id == rel.active_package_id and p.status == "approved"), None
    )
    return {
        "active": _package_view(active_pkg) if active_pkg is not None else None,
        "items": [_package_view(p) for p in visible],
        "canReview": can_review,
    }


@router.post("/physicsos/experiments/{experiment_id}/packages", status_code=201)
async def upload_experiment_package(
    experiment_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    if not _EXP_ID_RE.fullmatch(experiment_id) or get_experiment_profile(experiment_id) is None:
        raise ApiError("NOT_FOUND", 404, "实验未注册")
    payload = await request.json()
    if not isinstance(payload, dict):
        raise ApiError("BAD_REQUEST", 400, "投稿资料格式无效")
    zip_b64 = payload.get("zipBase64")
    author = payload.get("author")
    if not isinstance(zip_b64, str) or not zip_b64 or not isinstance(author, dict):
        raise ApiError("BAD_REQUEST", 400, "缺少实验包或作者信息")
    name = str(author.get("name") or "").strip()
    if not 1 <= len(name) <= 80:
        raise ApiError("BAD_REQUEST", 400, "作者姓名无效")
    github = author.get("github")
    if github is not None and (not isinstance(github, str) or not _GITHUB_RE.fullmatch(github)):
        raise ApiError("BAD_REQUEST", 400, "GitHub 链接格式无效")
    bio = str(author.get("bio") or "")[:300] or None
    note = str(payload.get("note") or "")[:500] or None
    try:
        zip_bytes = base64.b64decode(zip_b64, validate=True)
    except Exception as exc:
        raise ApiError("BAD_REQUEST", 400, "zipBase64 编码无效") from exc

    manifest, files = _validate_and_unpack_zip(zip_bytes, experiment_id)
    avatar = _decode_avatar(author.get("avatarDataUrl"))
    if avatar is not None:
        avatar_path, avatar_bytes = avatar
        files[avatar_path] = (avatar_bytes, _content_type_for(avatar_path) or "image/png")
    else:
        avatar_path = None

    pkg_id = f"exp_{secrets.token_hex(16)}"
    pkg_sha = hashlib.sha256(zip_bytes).hexdigest()
    root = _write_package_root(request) / pkg_id
    root.mkdir(parents=True, exist_ok=True)
    (root / "package.zip").write_bytes(zip_bytes)

    assets_meta: list[dict[str, Any]] = []
    for rel_name, (content_bytes, ctype) in sorted(files.items()):
        dest = root / rel_name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(content_bytes)
        assets_meta.append(
            {
                "name": rel_name,
                "sha256": hashlib.sha256(content_bytes).hexdigest(),
                "size": len(content_bytes),
                "contentType": ctype,
            }
        )

    author_record: dict[str, Any] = {"name": name}
    if bio:
        author_record["bio"] = bio
    if github:
        author_record["github"] = github

    now = datetime.now(UTC)
    pkg = ExperimentPackage(
        id=pkg_id,
        experiment_id=experiment_id,
        version=str(manifest["version"]),
        schema_version=int(manifest.get("schemaVersion") or 3),
        protocol_version=int(manifest.get("protocolVersion") or 3),
        sha256=pkg_sha,
        author_key=actor.owner_key,
        author_json=author_record,
        note=note,
        status="pending",
        entry="dist/index.html",
        avatar_path=avatar_path,
        assets_json=assets_meta,
        created_at=now,
    )
    async with _db_from(request).sessions() as session:
        async with session.begin():
            session.add(pkg)
            await session.flush()
    return {"item": _package_view(pkg)}


@router.get("/physicsos/experiments/packages/{package_id}/archive")
async def download_package_archive(
    package_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> Response:
    if not _PKG_ID_RE.fullmatch(package_id):
        raise ApiError("NOT_FOUND", 404, "实验包不存在")
    async with _db_from(request).sessions() as session:
        pkg = await session.get(ExperimentPackage, package_id)
    if pkg is None or (
        pkg.status != "approved" and actor.role != "SUPER_ADMIN" and pkg.author_key != actor.owner_key
    ):
        raise ApiError("NOT_FOUND", 404, "实验包不存在")
    archive_path = _find_package_file(request, package_id, "package.zip")
    if archive_path is None:
        raise ApiError("NOT_FOUND", 404, "实验包归档文件不可用")
    raw = archive_path.read_bytes()
    filename = f"physicsos-{pkg.experiment_id}-{pkg.version}.zip"
    return Response(
        content=raw,
        media_type="application/zip",
        headers={
            "content-disposition": f'attachment; filename="{filename}"',
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
        },
    )


@router.get("/physicsos/experiments/packages/{package_id}/preview")
async def preview_package(
    package_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    if not _PKG_ID_RE.fullmatch(package_id):
        raise ApiError("NOT_FOUND", 404, "实验包不存在")
    async with _db_from(request).sessions() as session:
        pkg = await session.get(ExperimentPackage, package_id)
    if pkg is None or (
        pkg.status != "approved" and actor.role != "SUPER_ADMIN" and pkg.author_key != actor.owner_key
    ):
        raise ApiError("NOT_FOUND", 404, "实验包不存在")
    if pkg.status == "approved":
        return {"entryUrl": f"{ASSET_PREFIX}/embed/packages/{pkg.id}/{pkg.entry}"}
    token = secrets.token_urlsafe(32)
    _PREVIEW_TOKENS[token] = (pkg.id, time.monotonic() + PREVIEW_TTL_SECONDS)
    return {"entryUrl": f"{ASSET_PREFIX}/embed/previews/{token}/{pkg.entry}"}


@router.post("/physicsos/experiments/packages/{package_id}/review")
async def review_package(
    package_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    if actor.role != "SUPER_ADMIN":
        raise ApiError("FORBIDDEN", 403, "仅平台管理员可审核实验包")
    if not _PKG_ID_RE.fullmatch(package_id):
        raise ApiError("NOT_FOUND", 404, "实验包不存在")
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "审核参数无效")
    action = body.get("action")
    expected_sha = body.get("expectedSha256")
    reason = str(body.get("reason") or "").strip()[:500] or None
    if (
        action not in {"approve", "reject"}
        or not isinstance(expected_sha, str)
        or not _SHA256_RE.fullmatch(expected_sha)
    ):
        raise ApiError("BAD_REQUEST", 400, "审核动作或摘要格式无效")

    async with _db_from(request).sessions() as session:
        async with session.begin():
            pkg = await session.get(ExperimentPackage, package_id)
            if pkg is None:
                raise ApiError("NOT_FOUND", 404, "实验包不存在")
            if pkg.sha256 != expected_sha:
                raise ApiError("DIGEST_MISMATCH", 409, "实验包摘要不匹配")
            now = datetime.now(UTC)
            if action == "approve":
                pkg.status = "approved"
                pkg.published_at = now
                pkg.rejection_reason = None
                rel = await session.get(ExperimentActiveRelease, pkg.experiment_id)
                if rel is None:
                    rel = ExperimentActiveRelease(
                        experiment_id=pkg.experiment_id, active_package_id=pkg.id, sequence=1, updated_at=now
                    )
                    session.add(rel)
                else:
                    rel.active_package_id = pkg.id
                    rel.sequence += 1
                    rel.updated_at = now
                session.add(
                    ExperimentReleaseLog(
                        id=f"rel_{secrets.token_hex(12)}",
                        sequence=rel.sequence,
                        experiment_id=pkg.experiment_id,
                        package_id=pkg.id,
                        action="approve",
                        actor_key=actor.owner_key,
                        created_at=now,
                    )
                )
            else:
                pkg.status = "rejected"
                pkg.rejection_reason = reason or "未通过审核"
            await session.flush()
            return {"item": _package_view(pkg)}


@router.post("/physicsos/experiments/{experiment_id}/rollback")
async def rollback_experiment(
    experiment_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    if actor.role != "SUPER_ADMIN":
        raise ApiError("FORBIDDEN", 403, "仅平台管理员可执行回滚")
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "回滚参数无效")
    package_id = str(body.get("packageId") or "")
    expected_active = str(body.get("expectedActiveId") or "")
    if not _PKG_ID_RE.fullmatch(package_id) or not expected_active:
        raise ApiError("BAD_REQUEST", 400, "回滚参数无效")

    async with _db_from(request).sessions() as session:
        async with session.begin():
            rel = await session.get(ExperimentActiveRelease, experiment_id)
            if rel is None or rel.active_package_id != expected_active:
                raise ApiError("ACTIVE_MISMATCH", 409, "当前线上版本已变更，请刷新后再回滚")
            target = await session.get(ExperimentPackage, package_id)
            if target is None or target.experiment_id != experiment_id or target.status != "approved":
                raise ApiError("NOT_FOUND", 404, "目标回滚版本不存在或未审核通过")
            now = datetime.now(UTC)
            rel.active_package_id = target.id
            rel.sequence += 1
            rel.updated_at = now
            session.add(
                ExperimentReleaseLog(
                    id=f"rel_{secrets.token_hex(12)}",
                    sequence=rel.sequence,
                    experiment_id=experiment_id,
                    package_id=target.id,
                    action="rollback",
                    actor_key=actor.owner_key,
                    created_at=now,
                )
            )
            await session.flush()
            return {"item": _package_view(target)}


@router.get("/physicsos/experiment-assets/{asset_path:path}")
async def serve_experiment_asset(asset_path: str, request: Request) -> Response:
    embedded = asset_path.startswith("embed/")
    raw_path = asset_path[len("embed/") :] if embedded else asset_path

    pkg_id: str | None = None
    rel_file: str | None = None
    immutable = False
    protocol_version = 3

    if raw_path.startswith("packages/"):
        parts = raw_path.split("/", 2)
        if len(parts) == 3 and _PKG_ID_RE.fullmatch(parts[1]):
            pkg_id, rel_file = parts[1], parts[2]
            async with _db_from(request).sessions() as session:
                pkg = await session.get(ExperimentPackage, pkg_id)
            if pkg is None or pkg.status != "approved":
                raise ApiError("NOT_FOUND", 404, "not found")
            immutable = True
            protocol_version = pkg.protocol_version
    elif raw_path.startswith("previews/"):
        parts = raw_path.split("/", 2)
        if len(parts) == 3:
            entry = _PREVIEW_TOKENS.get(parts[1])
            if entry is None or entry[1] < time.monotonic():
                _PREVIEW_TOKENS.pop(parts[1], None)
                raise ApiError("NOT_FOUND", 404, "not found")
            pkg_id, rel_file = entry[0], parts[2]

    if pkg_id is None or rel_file is None:
        raise ApiError("NOT_FOUND", 404, "not found")

    if embedded:
        if rel_file != "dist/index.html":
            raise ApiError("NOT_FOUND", 404, "not found")
        forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",", 1)[0].strip().lower()
        proto = forwarded_proto if forwarded_proto in {"http", "https"} else (request.url.scheme or "https")
        host = request.headers.get("host") or "physics.dongsiwei.com"
        parsed_origin = urlsplit(f"{proto}://{host}")
        raw_url = f"{parsed_origin.scheme}://{parsed_origin.netloc}{ASSET_PREFIX}/{raw_path}"
        html_bytes, csp = _embed_wrapper_html(raw_url, protocol_version)
        return Response(
            content=html_bytes,
            media_type="text/html; charset=utf-8",
            headers={
                "content-security-policy": csp,
                "cache-control": "no-store",
                "x-content-type-options": "nosniff",
                "referrer-policy": "no-referrer",
            },
        )

    ctype = _content_type_for(rel_file)
    if ctype is None:
        raise ApiError("NOT_FOUND", 404, "not found")
    if ctype.startswith("text/html"):
        if (
            request.headers.get("sec-fetch-dest") != "iframe"
            or request.headers.get("sec-fetch-site") != "same-origin"
        ):
            raise ApiError("RAW_DOCUMENT_REFUSED", 403, "请通过平台隔离预览入口打开实验")

    file_path = _find_package_file(request, pkg_id, rel_file)
    if file_path is None:
        raise ApiError("NOT_FOUND", 404, "not found")
    data = file_path.read_bytes()
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme or "https"
    host = request.headers.get("host") or "physics.dongsiwei.com"
    origin = f"{urlsplit(f'{proto}://{host}').scheme}://{urlsplit(f'{proto}://{host}').netloc}"
    scope = f"{origin}{ASSET_PREFIX}/{'packages/' + pkg_id if immutable else 'previews'}/"
    csp = (
        f"sandbox allow-scripts; default-src 'none'; script-src {scope}; script-src-attr 'none'; "
        f"style-src {scope} 'unsafe-inline'; img-src {scope} data: blob:; font-src {scope}; "
        f"media-src {scope}; connect-src {scope}; worker-src 'none'; frame-src 'none'; "
        "object-src 'none'; base-uri 'none'; form-action 'none'"
    )
    return Response(
        content=data,
        media_type=ctype,
        headers={
            "content-security-policy": csp,
            "cache-control": "public, max-age=31536000, immutable" if immutable else "no-store",
            "x-content-type-options": "nosniff",
            "referrer-policy": "no-referrer",
            "access-control-allow-origin": "*",
            "cross-origin-resource-policy": "cross-origin",
            "etag": f'"{hashlib.sha256(data).hexdigest()}"',
        },
    )
