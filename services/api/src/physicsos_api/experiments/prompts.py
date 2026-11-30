from __future__ import annotations

import base64
import hashlib
import json
import re
import secrets
from datetime import UTC, datetime
from typing import Annotated, Any
from urllib.parse import urljoin, urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import PlainTextResponse, RedirectResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.core.db import Database
from physicsos_api.core.errors import ApiError
from physicsos_api.experiments.models import DeveloperPromptState, DeveloperPromptVersion
from physicsos_api.identity.provider import current_actor
from physicsos_api.schemas import Actor

PROMPT_KEY = "convex-lens"
PROMPT_BODY_LIMIT = 64 * 1024
PROMPT_IMPORT_LIMIT = 128 * 1024
PROMPT_VERSION_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
PROMPT_ID_RE = re.compile(r"^prompt_[a-f0-9]{32}$")
DIGEST_RE = re.compile(r"^[a-f0-9]{64}$")
RESERVED_RE = re.compile(r"<!--\s*physicsos:", re.IGNORECASE)
CONTROL_CHAR_RE = re.compile(r"[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]")

_START = "<!-- physicsos:editable:start -->"
_END = "<!-- physicsos:editable:end -->"
_FIXED_START = "<!-- physicsos:contract:start -->"
_FIXED_END = "<!-- physicsos:contract:end -->"

PROMPT_SEED: dict[str, Any] = {
    "body": (
        "## 任务与事实\n\n"
        "你正在独立制作一个可上传到 PhysicsOS 的三维实验文件包。"
        "工作目录是下载的实验模板，不是 PhysicsOS 主仓库。"
        "先阅读包内 AGENTS.md、README.md、PACKAGE_SPEC.md、HOST_PROTOCOL.md 和模板源码。"
        "交付目标是 convex-lens 的实验 ZIP。\n\n"
        "## 统一代码风格（必须）\n\n"
        "- TypeScript / ESM，strict 为 true；禁止 any 扩散与跳过校验。\n"
        "- 物理结果由平台确定性引擎提供，渲染器只消费快照，不自行实现第二套 solver。\n"
        "- 统一 Warm Lab 视觉与三维交互规范，卸载时彻底释放 Three.js 资源。\n"
    ),
    "binding": {
        "release": {
            "schemaVersion": 2,
            "experimentId": "convex-lens",
            "url": (
                "/physicsos/developers/downloads/physicsos-experiment-template-v2-"
                "f9165baa152c62ad73c1d51f9e62e68abe53e480d642bd5a655393f25061b936.zip"
            ),
            "sha256": "f9165baa152c62ad73c1d51f9e62e68abe53e480d642bd5a655393f25061b936",
            "bytes": 232146,
        },
        "contractMarkdown": (
            "## 固定 V2 契约（必须）\n\n"
            "- experimentId 固定为 convex-lens；schemaVersion 与 protocolVersion 都是 2，"
            "engine 固定 optics / contractVersion 1。\n"
            "- parameters.json 必须保留三个 cm 参数与固定安全范围 [1,200] cm；cases.json 保留五个必需用例。\n"
            "- V2 接收带 frameId/revision 的快照，必须等待真实绘制成功后回复 experiment/rendered。\n"
        ),
    },
}


def _canonical_binding(binding: dict[str, Any]) -> dict[str, Any]:
    rel = binding["release"]
    return {
        "release": {
            "schemaVersion": rel["schemaVersion"],
            "experimentId": rel["experimentId"],
            "url": rel["url"],
            "sha256": rel["sha256"],
            "bytes": rel["bytes"],
        },
        "contractMarkdown": binding["contractMarkdown"],
    }


def _json_hash(value: Any) -> str:
    encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def prompt_content_hash(version: str, body: str, binding: dict[str, Any]) -> str:
    return _json_hash({"version": version, "body": body, "binding": _canonical_binding(binding)})


def _normalize_text(text: str) -> str:
    value = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    if CONTROL_CHAR_RE.search(value):
        raise ApiError("INVALID_PROMPT", 400, "Markdown 不能包含无效 Unicode 或禁止的控制字符。")
    return value


def validate_prompt_body(text: str) -> str:
    body = _normalize_text(text)
    if not body.strip() or len(body.encode("utf-8")) > PROMPT_BODY_LIMIT or RESERVED_RE.search(body):
        raise ApiError(
            "INVALID_PROMPT",
            400,
            "正文须为 1–64 KiB 的有效 Markdown 文本，不能包含控制字符或平台保留标记。",
        )
    return body


def import_prompt_markdown(text: str) -> str:
    normalized = _normalize_text(text)
    if not RESERVED_RE.search(normalized):
        return validate_prompt_body(normalized)
    markers = (_START, _END, _FIXED_START, _FIXED_END)
    positions = [normalized.find(m) for m in markers]
    if any(p == -1 for p in positions):
        raise ApiError("INVALID_PROMPT", 400, "完整提示词的可编辑区域标记残缺或重复。")
    if any(normalized.find(m, p + len(m)) != -1 for m, p in zip(markers, positions, strict=True)):
        raise ApiError("INVALID_PROMPT", 400, "完整提示词的可编辑区域标记残缺或重复。")
    if any(positions[i] <= positions[i - 1] for i in range(1, len(positions))):
        raise ApiError("INVALID_PROMPT", 400, "完整提示词的可编辑区域标记顺序错误。")
    stripped = normalized
    for m in markers:
        stripped = stripped.replace(m, "", 1)
    if RESERVED_RE.search(stripped):
        raise ApiError("INVALID_PROMPT", 400, "Markdown 含未知平台标记。")
    framed = normalized[positions[0] + len(_START) : positions[1]]
    if framed.startswith("\n"):
        framed = framed[1:]
    if framed.endswith("\n"):
        framed = framed[:-1]
    return validate_prompt_body(framed)


def render_prompt_markdown(doc: dict[str, Any], origin: str) -> str:
    body = validate_prompt_body(str(doc["body"]))
    release = doc["binding"]["release"]
    template_url = urljoin(origin.rstrip("/") + "/", release["url"])
    return (
        "# PhysicsOS 实验开发提示词\n\n"
        f"提示词版本：{doc['version']}\n"
        "目标实验：convex-lens。将完整文件保存为独立模板目录的 AGENTS.md。\n"
        "以下可编辑说明优先于模板中的初始开发说明；系统固定契约始终适用。\n\n"
        f"{_START}\n{body}\n{_END}\n\n"
        f"{_FIXED_START}\n{str(doc['binding']['contractMarkdown']).strip()}\n\n"
        "## 可信模板发布身份\n\n"
        f"模板 URL：{template_url}\n"
        f"SHA-256：{release['sha256']}\n"
        f"字节数：{release['bytes']}\n"
        "核对实际下载字节后开发，执行 npm run release，提交生成的 ZIP 与真实检查报告。\n"
        f"{_FIXED_END}"
    )


def _request_origin(request: Request) -> str:
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme or "https"
    if proto not in ("http", "https"):
        proto = "https"
    host = request.headers.get("host") or request.url.netloc or "physics.dongsiwei.com"
    parsed = urlsplit(f"{proto}://{host}")
    return f"{parsed.scheme}://{parsed.netloc}"


def _project_version(row: DeveloperPromptVersion) -> dict[str, Any]:
    return {
        "id": row.id,
        "version": row.version,
        "body": row.body,
        "sha256": row.sha256,
        "binding": row.binding_json,
        "publishedAt": row.published_at.astimezone(UTC).isoformat().replace("+00:00", "Z"),
    }


def _project_version_record(row: DeveloperPromptVersion) -> dict[str, Any]:
    return {
        **_project_version(row),
        "note": row.note,
        "publishedBy": row.published_by,
    }


def _default_doc() -> dict[str, Any]:
    body = validate_prompt_body(PROMPT_SEED["body"])
    binding = _canonical_binding(PROMPT_SEED["binding"])
    return {
        "id": "system-default",
        "version": "1.0.0",
        "body": body,
        "binding": binding,
        "sha256": prompt_content_hash("1.0.0", body, binding),
        "publishedAt": None,
    }


async def _load_state_and_versions(
    session: AsyncSession,
) -> tuple[DeveloperPromptState | None, list[DeveloperPromptVersion]]:
    state = await session.get(DeveloperPromptState, PROMPT_KEY)
    rows = list(
        (
            await session.scalars(
                select(DeveloperPromptVersion)
                .where(DeveloperPromptVersion.prompt_key == PROMPT_KEY)
                .order_by(DeveloperPromptVersion.published_at.desc())
            )
        ).all()
    )
    return state, rows


async def _current_doc(session: AsyncSession) -> dict[str, Any]:
    state, rows = await _load_state_and_versions(session)
    if state is not None and state.active_id:
        for row in rows:
            if row.id == state.active_id:
                return _project_version(row)
    return _default_doc()


def _admin_view(state: DeveloperPromptState | None, rows: list[DeveloperPromptVersion]) -> dict[str, Any]:
    active = next((row for row in rows if state and row.id == state.active_id), None)
    current = _project_version(active) if active is not None else _default_doc()
    draft = state.draft_json if state is not None else None
    seed_fp = _json_hash(_canonical_binding(PROMPT_SEED["binding"]))
    return {
        "revision": state.revision if state is not None else 0,
        "current": current,
        "draft": draft,
        "versions": [_project_version_record(row) for row in rows],
        "seed": PROMPT_SEED,
        "bindingChanged": draft is not None and draft.get("bindingFingerprint") != seed_fp,
    }


def _require_super_admin(actor: Actor) -> None:
    if actor.role != "SUPER_ADMIN":
        raise ApiError("FORBIDDEN", 403, "仅平台管理员可管理开发提示词。")


def _db_from(request: Request) -> Database:
    db: Database | None = getattr(request.app.state, "database", None)
    if db is None:
        raise HTTPException(status_code=503, detail="database unavailable")
    return db


router = APIRouter(tags=["developer-prompts"])


@router.get("/physicsos/developer-prompts/template")
async def redirect_template(request: Request) -> RedirectResponse:
    async with _db_from(request).sessions() as session:
        doc = await _current_doc(session)
    return RedirectResponse(url=doc["binding"]["release"]["url"], status_code=302)


@router.get("/physicsos/developer-prompts/current.md")
@router.get("/physicsos/developers/downloads/AGENTS.md")
async def download_current_prompt_md(request: Request) -> Response:
    async with _db_from(request).sessions() as session:
        doc = await _current_doc(session)
    body = render_prompt_markdown(doc, _request_origin(request))
    return PlainTextResponse(
        body,
        media_type="text/markdown; charset=utf-8",
        headers={
            "content-disposition": 'attachment; filename="AGENTS.md"',
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
        },
    )


@router.get("/physicsos/developer-prompts/current")
async def get_current_prompt(request: Request) -> dict[str, Any]:
    async with _db_from(request).sessions() as session:
        return await _current_doc(session)


@router.get("/physicsos/developer-prompts/versions/{version_id}")
async def get_published_prompt(version_id: str, request: Request) -> Response:
    wants_md = version_id.endswith(".md")
    lookup = version_id[:-3] if wants_md else version_id
    async with _db_from(request).sessions() as session:
        row = await session.get(DeveloperPromptVersion, lookup)
        if row is None:
            raise ApiError("NOT_FOUND", 404, "未找到已发布的提示词版本。")
        doc = _project_version(row)
    if wants_md:
        return PlainTextResponse(
            render_prompt_markdown(doc, _request_origin(request)),
            media_type="text/markdown; charset=utf-8",
            headers={
                "content-disposition": 'attachment; filename="AGENTS.md"',
                "cache-control": "no-store",
            },
        )
    return Response(
        content=json.dumps(doc, ensure_ascii=False),
        media_type="application/json; charset=utf-8",
        headers={"cache-control": "no-store"},
    )


@router.get("/physicsos/developer-prompts/admin")
async def get_prompt_admin(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    async with _db_from(request).sessions() as session:
        state, rows = await _load_state_and_versions(session)
        return _admin_view(state, rows)


async def _ensure_state_with_cas(session: AsyncSession, expected_revision: int) -> DeveloperPromptState:
    state = await session.get(DeveloperPromptState, PROMPT_KEY)
    if state is None:
        if expected_revision != 0:
            raise ApiError("REVISION_CONFLICT", 409, "其他管理员已更新提示词；请刷新服务器版本后再保存。")
        state = DeveloperPromptState(
            prompt_key=PROMPT_KEY, revision=0, active_id=None, draft_json=None, releases_json=[]
        )
        session.add(state)
    elif state.revision != expected_revision:
        raise ApiError("REVISION_CONFLICT", 409, "其他管理员已更新提示词；请刷新服务器版本后再保存。")
    return state


@router.post("/physicsos/developer-prompts/admin/{action}")
async def mutate_prompt_admin(
    action: str,
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
) -> dict[str, Any]:
    _require_super_admin(actor)
    if action not in {"draft", "import", "publish", "activate"}:
        raise ApiError("NOT_FOUND", 404, "not found")
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("expectedRevision"), int):
        raise ApiError("INVALID_PROMPT", 400, "缺少有效的 expectedRevision。")
    expected_rev = int(body["expectedRevision"])

    async with _db_from(request).sessions() as session:
        async with session.begin():
            state = await _ensure_state_with_cas(session, expected_rev)
            rows = list(
                (
                    await session.scalars(
                        select(DeveloperPromptVersion)
                        .where(DeveloperPromptVersion.prompt_key == PROMPT_KEY)
                        .order_by(DeveloperPromptVersion.published_at.desc())
                    )
                ).all()
            )
            now = datetime.now(UTC)
            now_iso = now.isoformat().replace("+00:00", "Z")
            seed_fp = _json_hash(_canonical_binding(PROMPT_SEED["binding"]))

            if action == "draft":
                version = str(body.get("version") or "").strip()
                if not PROMPT_VERSION_RE.fullmatch(version):
                    raise ApiError("INVALID_PROMPT", 400, "版本号须为语义版本 X.Y.Z。")
                if any(r.version == version for r in rows):
                    raise ApiError("VERSION_EXISTS", 409, "该版本号已发布，请使用新的语义版本。")
                validated_body = validate_prompt_body(str(body.get("body") or ""))
                note = str(body.get("note") or "")[:500]
                state.draft_json = {
                    "version": version,
                    "body": validated_body,
                    "note": note,
                    "updatedAt": now_iso,
                    "updatedBy": actor.owner_key,
                    "bindingFingerprint": seed_fp,
                }
            elif action == "import":
                version = str(body.get("version") or "").strip()
                if not PROMPT_VERSION_RE.fullmatch(version):
                    raise ApiError("INVALID_PROMPT", 400, "版本号须为语义版本 X.Y.Z。")
                if any(r.version == version for r in rows):
                    raise ApiError("VERSION_EXISTS", 409, "该版本号已发布，请使用新的语义版本。")
                raw_b64 = str(body.get("base64") or "")
                try:
                    raw_bytes = base64.b64decode(raw_b64, validate=True)
                except Exception as exc:
                    raise ApiError("INVALID_PROMPT", 400, "导入文件内容不是有效的 Base64。") from exc
                if len(raw_bytes) > PROMPT_IMPORT_LIMIT:
                    raise ApiError("BODY_TOO_LARGE", 413, "提示词导入文件过大。")
                imported_body = import_prompt_markdown(raw_bytes.decode("utf-8"))
                state.draft_json = {
                    "version": version,
                    "body": imported_body,
                    "note": str(body.get("note") or "")[:500],
                    "updatedAt": now_iso,
                    "updatedBy": actor.owner_key,
                    "bindingFingerprint": seed_fp,
                }
            elif action == "publish":
                draft = state.draft_json
                if not isinstance(draft, dict):
                    raise ApiError("NO_DRAFT", 400, "当前没有可发布的草稿。")
                version = str(draft.get("version") or "")
                if any(r.version == version for r in rows):
                    raise ApiError("VERSION_EXISTS", 409, "草稿版本号已被占用。")
                validated_body = validate_prompt_body(str(draft.get("body") or ""))
                binding = _canonical_binding(PROMPT_SEED["binding"])
                pid = f"prompt_{secrets.token_hex(16)}"
                new_ver = DeveloperPromptVersion(
                    id=pid,
                    prompt_key=PROMPT_KEY,
                    version=version,
                    body=validated_body,
                    sha256=prompt_content_hash(version, validated_body, binding),
                    binding_json=binding,
                    note=str(draft.get("note") or "")[:500],
                    published_by=actor.owner_key,
                    published_at=now,
                )
                session.add(new_ver)
                rows.insert(0, new_ver)
                state.active_id = pid
                state.draft_json = None
                releases = list(state.releases_json or [])
                releases.append(
                    {
                        "revision": state.revision + 1,
                        "id": pid,
                        "action": "publish",
                        "actorKey": actor.owner_key,
                        "createdAt": now_iso,
                    }
                )
                state.releases_json = releases
            elif action == "activate":
                target_id = str(body.get("id") or "")
                expected_sha = str(body.get("expectedSha256") or "")
                if not PROMPT_ID_RE.fullmatch(target_id) or not DIGEST_RE.fullmatch(expected_sha):
                    raise ApiError("INVALID_PROMPT", 400, "激活版本参数无效。")
                found = next((r for r in rows if r.id == target_id), None)
                if found is None:
                    raise ApiError("NOT_FOUND", 404, "未找到目标提示词版本。")
                if found.sha256 != expected_sha:
                    raise ApiError("DIGEST_MISMATCH", 409, "目标版本摘要与服务器不一致。")
                state.active_id = found.id
                releases = list(state.releases_json or [])
                releases.append(
                    {
                        "revision": state.revision + 1,
                        "id": found.id,
                        "action": "activate",
                        "actorKey": actor.owner_key,
                        "createdAt": now_iso,
                    }
                )
                state.releases_json = releases

            state.revision += 1
            state.updated_at = now
            await session.flush()
            return _admin_view(state, rows)
