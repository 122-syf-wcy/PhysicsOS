from __future__ import annotations

import base64
import hashlib
import io
import re
import secrets
import time
from collections import deque
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, Depends, Query, Request, Response
from PIL import Image, UnidentifiedImageError
from sqlalchemy import func, select

from physicsos_api.core.errors import ApiError
from physicsos_api.identity.provider import current_actor
from physicsos_api.ops.models import (
    NoticeAnnouncement,
    NoticeFeedback,
    PlatformNotice,
    PlatformNoticeAck,
    WebsiteAuditLog,
    WebsiteContent,
    WebsiteFeedback,
)
from physicsos_api.schemas import Actor
from physicsos_api.teaching.common import db_from, iso_opt, iso_utc, require_cookie_only

router = APIRouter(prefix="/physicsos/notice", tags=["notice-website"])

_FEEDBACK_KINDS = {"bug", "content", "idea", "other"}
_FEEDBACK_STATUSES = {"open", "answered", "closed"}
_WEBSITE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,100}$")
_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_ALLOWED_IMG_MIMES = {
    "image/png": "PNG",
    "image/jpeg": "JPEG",
    "image/webp": "WEBP",
    "image/gif": "GIF",
}
_MAX_IMG_BYTES = 5 * 1024 * 1024

# Bounded in-memory sliding-window rate limiter for public website feedback (3/10min per IP, 60/hr global).
_ip_hits: dict[str, deque[float]] = {}
_global_hits: deque[float] = deque()


def _check_public_rate_limit(client_ip: str) -> None:
    now = time.monotonic()
    while _global_hits and now - _global_hits[0] > 3600.0:
        _global_hits.popleft()
    if len(_global_hits) >= 60:
        raise ApiError("RATE_LIMITED", 429, "提交过于频繁，请稍后再试")
    bucket = _ip_hits.setdefault(client_ip, deque())
    while bucket and now - bucket[0] > 600.0:
        bucket.popleft()
    if len(bucket) >= 3:
        raise ApiError("RATE_LIMITED", 429, "提交过于频繁，请稍后再试")
    bucket.append(now)
    _global_hits.append(now)
    if len(_ip_hits) > 10_000:
        oldest = next(iter(_ip_hits))
        _ip_hits.pop(oldest, None)


def _img_dir(request: Request) -> Path:
    base = Path(request.app.state.settings.blob_storage_dir)
    d = base / "website-feedback-images"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _validate_http_url(raw: str) -> str:
    val = raw.strip()
    if not val:
        return ""
    if len(val) > 2048:
        raise ApiError("BAD_REQUEST", 400, "链接长度超过 2048 字符")
    parsed = urlsplit(val)
    if (
        parsed.scheme.lower() not in {"http", "https"}
        or not parsed.hostname
        or parsed.username
        or parsed.password
    ):
        raise ApiError("BAD_REQUEST", 400, "链接必须是无凭据的完整 HTTP(S) 地址")
    return val


def _validate_testimonials(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list) or len(raw) > 12:
        raise ApiError("BAD_REQUEST", 400, "展示反馈须为不超过 12 条的数组")
    seen: set[str] = set()
    cleaned: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            raise ApiError("BAD_REQUEST", 400, "展示反馈格式无效")
        tid = str(item.get("id") or "")
        name = str(item.get("name") or "").strip()
        quote_txt = str(item.get("quote") or "").strip()
        color = str(item.get("color") or "")
        if not _WEBSITE_ID_RE.fullmatch(tid) or tid in seen:
            raise ApiError("BAD_REQUEST", 400, "展示反馈 ID 无效或重复")
        seen.add(tid)
        if not 1 <= len(name) <= 40 or not 1 <= len(quote_txt) <= 280 or not _HEX_COLOR_RE.fullmatch(color):
            raise ApiError("BAD_REQUEST", 400, "展示反馈姓名、评价或色值无效")
        entry: dict[str, Any] = {
            "id": tid,
            "name": name,
            "role": str(item.get("role") or "").strip()[:60],
            "quote": quote_txt,
            "topic": str(item.get("topic") or "").strip()[:32],
            "color": color,
            "order": max(0, int(item.get("order") or 0)),
            "enabled": bool(item.get("enabled", True)),
        }
        if item.get("sourceFeedbackId"):
            sfid = str(item["sourceFeedbackId"])
            if not _WEBSITE_ID_RE.fullmatch(sfid):
                raise ApiError("BAD_REQUEST", 400, "sourceFeedbackId 无效")
            entry["sourceFeedbackId"] = sfid
        cleaned.append(entry)
    return cleaned


def _validate_contributors(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list) or len(raw) > 12:
        raise ApiError("BAD_REQUEST", 400, "贡献者项目须为不超过 12 条的数组")
    seen: set[str] = set()
    cleaned: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            raise ApiError("BAD_REQUEST", 400, "贡献者条目格式无效")
        cid = str(item.get("id") or "")
        name = str(item.get("name") or "").strip()
        project = str(item.get("project") or "").strip()
        color = str(item.get("color") or "")
        if not _WEBSITE_ID_RE.fullmatch(cid) or cid in seen:
            raise ApiError("BAD_REQUEST", 400, "贡献者 ID 无效或重复")
        seen.add(cid)
        if not 1 <= len(name) <= 40 or not 1 <= len(project) <= 70 or not _HEX_COLOR_RE.fullmatch(color):
            raise ApiError("BAD_REQUEST", 400, "贡献者姓名、项目名或色值无效")
        cleaned.append(
            {
                "id": cid,
                "name": name,
                "role": str(item.get("role") or "").strip()[:60],
                "project": project,
                "description": str(item.get("description") or "").strip()[:220],
                "url": _validate_http_url(str(item.get("url") or "")),
                "avatar": _validate_http_url(str(item.get("avatar") or "")),
                "color": color,
                "order": max(0, int(item.get("order") or 0)),
                "enabled": bool(item.get("enabled", True)),
            }
        )
    return cleaned


def _require_super_admin(actor: Actor) -> None:
    if actor.role != "SUPER_ADMIN":
        raise ApiError("FORBIDDEN", 403, "仅平台超级管理员可管理官网与全站公告")


def _website_content_view(row: WebsiteContent | None) -> dict[str, Any]:
    if row is None:
        return {
            "version": 0,
            "testimonials": [],
            "contributors": [],
            "updatedAt": "",
            "updatedBy": "",
        }
    return {
        "version": row.version,
        "testimonials": list(row.testimonials_json or []),
        "contributors": list(row.contributors_json or []),
        "updatedAt": iso_utc(row.updated_at),
        "updatedBy": row.updated_by,
    }


def _website_feedback_view(row: WebsiteFeedback) -> dict[str, Any]:
    imgs = []
    for im in row.images_json or []:
        if not isinstance(im, dict):
            continue
        iid = str(im.get("id") or "")
        raw_att = im.get("attachment")
        att: dict[str, Any] = raw_att if isinstance(raw_att, dict) else im
        url_path = f"/physicsos/notice/website-feedback/{quote(row.id, safe='')}/images/{quote(iid, safe='')}"
        imgs.append(
            {
                "id": iid,
                "name": str(att.get("name") or f"{iid}.png"),
                "mediaType": str(att.get("mediaType") or "image/png"),
                "url": url_path,
            }
        )
    out: dict[str, Any] = {
        "id": row.id,
        "kind": row.kind,
        "body": row.body,
        "status": row.status,
        "createdAt": iso_utc(row.created_at),
        "images": imgs,
    }
    if row.contact:
        out["contact"] = row.contact
    if row.context:
        out["context"] = row.context
    if row.reply:
        out["reply"] = row.reply
    if row.replied_by:
        out["repliedBy"] = row.replied_by
    if row.replied_at:
        out["repliedAt"] = iso_opt(row.replied_at)
    return out


# ---------------------------------------------------------------------------
# 1. Public Official Website Endpoints (NO Auth; contacts & images NEVER public)
# ---------------------------------------------------------------------------


@router.get("/public/website")
async def get_public_website_content(request: Request) -> dict[str, Any]:
    async with db_from(request).sessions() as session:
        row = await session.get(WebsiteContent, "website-content")
    if row is None:
        return {"version": 0, "testimonials": [], "contributors": [], "updatedAt": ""}
    testimonials = sorted(
        [
            {
                "id": t["id"],
                "name": t["name"],
                "role": t.get("role", ""),
                "quote": t["quote"],
                "topic": t.get("topic", ""),
                "color": t["color"],
                "order": int(t.get("order", 0)),
            }
            for t in (row.testimonials_json or [])
            if isinstance(t, dict) and t.get("enabled") is True
        ],
        key=lambda x: x["order"],
    )
    contributors = sorted(
        [
            {
                "id": c["id"],
                "name": c["name"],
                "role": c.get("role", ""),
                "project": c["project"],
                "description": c.get("description", ""),
                "url": c.get("url", ""),
                "avatar": c.get("avatar", ""),
                "color": c["color"],
                "order": int(c.get("order", 0)),
            }
            for c in (row.contributors_json or [])
            if isinstance(c, dict) and c.get("enabled") is True
        ],
        key=lambda x: x["order"],
    )
    return {
        "version": row.version,
        "testimonials": testimonials,
        "contributors": contributors,
        "updatedAt": iso_utc(row.updated_at),
    }


@router.post("/public/website-feedback", status_code=201)
async def submit_public_website_feedback(request: Request) -> dict[str, Any]:
    xff = request.headers.get("x-forwarded-for") or ""
    client_ip = (xff.split(",")[0].strip() if xff else "") or (
        request.client.host if request.client else "unknown"
    )
    _check_public_rate_limit(client_ip)

    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    kind = str(body.get("kind") or "other")
    text_body = str(body.get("body") or "").strip()
    if kind not in _FEEDBACK_KINDS or not 5 <= len(text_body) <= 2000:
        raise ApiError("BAD_REQUEST", 400, "反馈类型无效或内容须在 5–2000 字之间")
    contact = str(body.get("contact") or "").strip()[:100] or None
    context = str(body.get("context") or "").strip()[:400] or None

    raw_images = body.get("images") or []
    if not isinstance(raw_images, list) or len(raw_images) > 3:
        raise ApiError("BAD_REQUEST", 400, "最多上传 3 张截图")

    fb_id = f"wfb_{secrets.token_hex(12)}"
    stored_images: list[dict[str, Any]] = []
    img_root = _img_dir(request)

    for idx, im in enumerate(raw_images):
        if not isinstance(im, dict) or not isinstance(im.get("data"), str):
            raise ApiError("BAD_REQUEST", 400, "截图格式无效")
        mime = str(im.get("mediaType") or "")
        expected_fmt = _ALLOWED_IMG_MIMES.get(mime)
        if expected_fmt is None:
            raise ApiError("BAD_REQUEST", 400, "仅支持 PNG/JPEG/WebP/GIF 图片")
        data_str = im["data"]
        if "," in data_str and data_str.startswith("data:"):
            data_str = data_str.split(",", 1)[1]
        try:
            raw_bytes = base64.b64decode(data_str, validate=True)
        except Exception as exc:
            raise ApiError("BAD_REQUEST", 400, "图片 base64 编码无效") from exc
        if not raw_bytes or len(raw_bytes) > _MAX_IMG_BYTES:
            raise ApiError("PAYLOAD_TOO_LARGE", 413, "单张图片不能超过 5 MiB")
        try:
            with Image.open(io.BytesIO(raw_bytes)) as pil_img:
                pil_img.verify()
            with Image.open(io.BytesIO(raw_bytes)) as pil_img2:
                width, height = pil_img2.size
                detected = (pil_img2.format or "").upper()
        except (UnidentifiedImageError, Exception) as exc:
            raise ApiError("INVALID_IMAGE", 422, "无法解码上传的图片文件") from exc
        if detected != expected_fmt and not (expected_fmt == "JPEG" and detected == "JPG"):
            raise ApiError("INVALID_IMAGE", 422, "图片声明格式与实际二进制内容不一致")

        img_id = f"img_{idx + 1}_{secrets.token_hex(6)}"
        digest = hashlib.sha256(raw_bytes).hexdigest()
        sub = img_root / digest[:2]
        sub.mkdir(parents=True, exist_ok=True)
        fpath = sub / digest
        if not fpath.exists():
            fpath.write_bytes(raw_bytes)
        stored_images.append(
            {
                "id": img_id,
                "digest": digest,
                "mediaType": mime,
                "bytes": len(raw_bytes),
                "width": width,
                "height": height,
                "name": str(im.get("name") or f"screenshot-{idx + 1}").strip()[:255],
            }
        )

    now = datetime.now(UTC)
    row = WebsiteFeedback(
        id=fb_id,
        kind=kind,
        body=text_body,
        contact=contact,
        context=context,
        status="open",
        images_json=stored_images,
        created_at=now,
    )
    async with db_from(request).sessions() as session:
        async with session.begin():
            session.add(row)
    return {"id": fb_id, "status": "open", "createdAt": iso_utc(now), "images": len(stored_images)}


# ---------------------------------------------------------------------------
# 2. MANDATORY Admin 「官网管理」 Endpoints (SUPER_ADMIN + Cookie-only writes + Audit)
# ---------------------------------------------------------------------------


@router.get("/website")
async def get_admin_website_content(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    async with db_from(request).sessions() as session:
        row = await session.get(WebsiteContent, "website-content")
    return {"content": _website_content_view(row)}


@router.put("/website")
async def update_admin_website_content(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    require_cookie_only(request, code="TOKEN_SCOPE_REQUIRED")
    _require_super_admin(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    exp_ver = int(body.get("expectedVersion", -1))
    if exp_ver < 0:
        raise ApiError("BAD_REQUEST", 400, "缺少合法 expectedVersion")
    testimonials = _validate_testimonials(body.get("testimonials"))
    contributors = _validate_contributors(body.get("contributors"))
    now = datetime.now(UTC)

    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(WebsiteContent, "website-content")
            cur_ver = row.version if row is not None else 0
            if cur_ver != exp_ver:
                raise ApiError(
                    "VERSION_CONFLICT",
                    409,
                    "官网配置已被其他管理员修改，请刷新后重试",
                    {"currentVersion": cur_ver},
                )
            if row is None:
                row = WebsiteContent(
                    id="website-content",
                    version=1,
                    testimonials_json=testimonials,
                    contributors_json=contributors,
                    updated_at=now,
                    updated_by=actor.owner_key,
                )
                session.add(row)
            else:
                row.version += 1
                row.testimonials_json = testimonials
                row.contributors_json = contributors
                row.updated_at = now
                row.updated_by = actor.owner_key
            session.add(
                WebsiteAuditLog(
                    id=f"waud_{secrets.token_hex(10)}",
                    actor_key=actor.owner_key,
                    action="notice.website.put",
                    target="/website",
                    status_code=200,
                    created_at=now,
                )
            )
    return {"content": _website_content_view(row)}


@router.get("/website-feedback")
async def list_admin_website_feedback(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    status: str | None = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> dict[str, Any]:
    _require_super_admin(actor)
    stmt = select(WebsiteFeedback)
    cnt_stmt = select(func.count()).select_from(WebsiteFeedback)
    if status in _FEEDBACK_STATUSES:
        stmt = stmt.where(WebsiteFeedback.status == status)
        cnt_stmt = cnt_stmt.where(WebsiteFeedback.status == status)
    async with db_from(request).sessions() as session:
        total = int((await session.scalar(cnt_stmt)) or 0)
        rows = list(
            (
                await session.scalars(
                    stmt.order_by(WebsiteFeedback.created_at.desc()).offset(offset).limit(limit)
                )
            ).all()
        )
    return {"feedback": [_website_feedback_view(r) for r in rows], "total": total}


@router.post("/website-feedback/{fb_id}/reply")
async def reply_admin_website_feedback(
    fb_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    require_cookie_only(request, code="TOKEN_SCOPE_REQUIRED")
    _require_super_admin(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    reply_txt = str(body.get("reply") or "").strip()
    next_status = str(body.get("status") or "answered")
    if not 1 <= len(reply_txt) <= 2000 or next_status not in {"answered", "closed"}:
        raise ApiError("BAD_REQUEST", 400, "回复内容或状态无效")
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(WebsiteFeedback, fb_id)
            if row is None:
                raise ApiError("NOT_FOUND", 404, "未找到该官网反馈")
            row.reply = reply_txt
            row.status = next_status
            row.replied_by = actor.owner_key
            row.replied_at = now
            session.add(
                WebsiteAuditLog(
                    id=f"waud_{secrets.token_hex(10)}",
                    actor_key=actor.owner_key,
                    action="notice.website.post",
                    target=f"/website-feedback/{fb_id}/reply",
                    status_code=200,
                    created_at=now,
                )
            )
    return {"feedback": _website_feedback_view(row)}


@router.get("/website-feedback/{fb_id}/images/{img_id}")
async def read_admin_website_feedback_image(
    fb_id: str, img_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> Response:
    _require_super_admin(actor)
    async with db_from(request).sessions() as session:
        row = await session.get(WebsiteFeedback, fb_id)
    if row is None:
        raise ApiError("NOT_FOUND", 404, "未找到反馈记录")
    entry = next(
        (im for im in (row.images_json or []) if isinstance(im, dict) and im.get("id") == img_id), None
    )
    if entry is None:
        raise ApiError("NOT_FOUND", 404, "未找到截图")
    digest = str(entry.get("digest") or "")
    raw_att = entry.get("attachment")
    att: dict[str, Any] = raw_att if isinstance(raw_att, dict) else entry
    mime = str(att.get("mediaType") or "image/png")
    candidates = []
    if digest:
        candidates.append(_img_dir(request) / digest[:2] / digest)
    att_id = str(att.get("attachmentId") or "")
    if att_id:
        base_parent = Path(request.app.state.settings.blob_storage_dir).parent
        candidates.extend(
            [
                base_parent / "attachments" / att_id,
                base_parent / "attachments" / att_id[:2] / att_id,
            ]
        )
    target = next((p for p in candidates if p.is_file() and not p.is_symlink()), None)
    if target is None:
        raise ApiError("NOT_FOUND", 404, "截图文件不可用")
    return Response(
        content=target.read_bytes(),
        media_type=mime,
        headers={
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; sandbox",
        },
    )


# ---------------------------------------------------------------------------
# 3. Tenant Feedback, Announcements & Versioned Platform Notice
# ---------------------------------------------------------------------------


def _fb_view(row: NoticeFeedback) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": row.id,
        "schoolId": row.school_id,
        "authorKey": row.author_key,
        "kind": row.kind,
        "body": row.body,
        "status": row.status,
        "createdAt": iso_utc(row.created_at),
    }
    if row.contact:
        out["contact"] = row.contact
    if row.context:
        out["context"] = row.context
    if row.reply:
        out["reply"] = row.reply
    if row.replied_by:
        out["repliedBy"] = row.replied_by
    if row.replied_at:
        out["repliedAt"] = iso_opt(row.replied_at)
    return out


def _ann_view(row: NoticeAnnouncement) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": row.id,
        "schoolId": row.school_id,
        "title": row.title,
        "body": row.body,
        "authorKey": row.author_key,
        "createdAt": iso_utc(row.created_at),
    }
    if row.published_at:
        out["publishedAt"] = iso_opt(row.published_at)
    if row.retired_at:
        out["retiredAt"] = iso_opt(row.retired_at)
    return out


@router.post("/feedback", status_code=201)
async def submit_feedback(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    kind = str(body.get("kind") or "other")
    txt = str(body.get("body") or "").strip()
    if kind not in _FEEDBACK_KINDS or not 1 <= len(txt) <= 2000:
        raise ApiError("BAD_REQUEST", 400, "反馈类型或内容无效")
    row = NoticeFeedback(
        id=f"fb_{secrets.token_hex(10)}",
        school_id=actor.school_id,
        author_key=actor.owner_key,
        kind=kind,
        body=txt,
        contact=str(body.get("contact") or "").strip()[:200] or None,
        context=str(body.get("context") or "").strip()[:500] or None,
        status="open",
        created_at=datetime.now(UTC),
    )
    async with db_from(request).sessions() as session:
        async with session.begin():
            session.add(row)
    return {"item": _fb_view(row)}


@router.get("/feedback")
async def list_feedback(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    status: str | None = None,
) -> dict[str, Any]:
    stmt = select(NoticeFeedback).order_by(NoticeFeedback.created_at.desc())
    if actor.role == "STUDENT":
        stmt = stmt.where(NoticeFeedback.author_key == actor.owner_key)
    elif actor.role != "SUPER_ADMIN":
        stmt = stmt.where(NoticeFeedback.school_id == actor.school_id)
    if status in _FEEDBACK_STATUSES:
        stmt = stmt.where(NoticeFeedback.status == status)
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(stmt.limit(200))).all())
    return {"items": [_fb_view(r) for r in rows]}


@router.get("/feedback/stats")
async def feedback_stats(request: Request, actor: Annotated[Actor, Depends(current_actor)]) -> dict[str, int]:
    stmt = select(NoticeFeedback)
    if actor.role == "STUDENT":
        stmt = stmt.where(NoticeFeedback.author_key == actor.owner_key)
    elif actor.role != "SUPER_ADMIN":
        stmt = stmt.where(NoticeFeedback.school_id == actor.school_id)
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(stmt)).all())
    counts = {"open": 0, "answered": 0, "closed": 0}
    for r in rows:
        if r.status in counts:
            counts[r.status] += 1
    return counts


@router.post("/feedback/{fb_id}/reply")
async def reply_feedback(
    fb_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    if actor.role == "STUDENT":
        raise ApiError("FORBIDDEN", 403, "仅教师或管理员可回复反馈")
    body = await request.json()
    if not isinstance(body, dict) or not str(body.get("reply") or "").strip():
        raise ApiError("BAD_REQUEST", 400, "回复内容不能为空")
    next_status = str(body.get("status") or "answered")
    if next_status not in {"answered", "closed"}:
        raise ApiError("BAD_REQUEST", 400, "状态无效")
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(NoticeFeedback, fb_id)
            if row is None or (actor.role != "SUPER_ADMIN" and row.school_id != actor.school_id):
                raise ApiError("NOT_FOUND", 404, "反馈不存在")
            row.reply = str(body["reply"]).strip()[:2000]
            row.status = next_status
            row.replied_by = actor.owner_key
            row.replied_at = now
    return {"item": _fb_view(row)}


@router.get("/announcements")
async def list_announcements(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    async with db_from(request).sessions() as session:
        rows = list(
            (
                await session.scalars(
                    select(NoticeAnnouncement)
                    .where(NoticeAnnouncement.retired_at.is_(None))
                    .order_by(NoticeAnnouncement.created_at.desc())
                )
            ).all()
        )
    visible = [
        _ann_view(r)
        for r in rows
        if r.school_id is None or r.school_id == actor.school_id or actor.role == "SUPER_ADMIN"
    ]
    return {"items": visible}


@router.post("/announcements", status_code=201)
async def publish_announcement(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    if actor.role not in {"SUPER_ADMIN", "SCHOOL_ADMIN"}:
        raise ApiError("FORBIDDEN", 403, "仅管理员可发布公告")
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    title = str(body.get("title") or "").strip()[:200]
    content = str(body.get("body") or "").strip()[:4000]
    if not title or not content:
        raise ApiError("BAD_REQUEST", 400, "标题与正文不能为空")
    target_school = body.get("schoolId") if actor.role == "SUPER_ADMIN" else actor.school_id
    now = datetime.now(UTC)
    row = NoticeAnnouncement(
        id=f"ann_{secrets.token_hex(10)}",
        school_id=str(target_school) if target_school else None,
        title=title,
        body=content,
        author_key=actor.owner_key,
        published_at=now,
        created_at=now,
    )
    async with db_from(request).sessions() as session:
        async with session.begin():
            session.add(row)
    return {"item": _ann_view(row)}


@router.post("/announcements/{ann_id}/retire")
async def retire_announcement(
    ann_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    if actor.role not in {"SUPER_ADMIN", "SCHOOL_ADMIN"}:
        raise ApiError("FORBIDDEN", 403, "仅管理员可下架公告")
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(NoticeAnnouncement, ann_id)
            if row is None or (actor.role != "SUPER_ADMIN" and row.school_id != actor.school_id):
                raise ApiError("NOT_FOUND", 404, "公告不存在")
            row.retired_at = datetime.now(UTC)
    return {"item": _ann_view(row)}


@router.get("/platform-notice")
async def get_platform_notice(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    async with db_from(request).sessions() as session:
        notice = await session.get(PlatformNotice, "platform-notice")
        ack = await session.get(PlatformNoticeAck, actor.owner_key)
    notice_dto = (
        {
            "title": notice.title,
            "body": notice.body,
            "version": notice.version,
            "enabled": notice.enabled,
            "updatedAt": iso_utc(notice.updated_at),
            "updatedBy": notice.updated_by,
        }
        if notice is not None
        else {"title": "", "body": "", "version": 0, "enabled": False, "updatedAt": "", "updatedBy": ""}
    )
    return {"notice": notice_dto, "acknowledgedVersion": ack.version if ack is not None else None}


@router.post("/platform-notice/ack")
async def ack_platform_notice(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, int]:
    body = await request.json()
    ver = int((body or {}).get("version") or 1) if isinstance(body, dict) else 1
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            ack = await session.get(PlatformNoticeAck, actor.owner_key)
            if ack is None:
                session.add(PlatformNoticeAck(user_key=actor.owner_key, version=ver, acknowledged_at=now))
            else:
                ack.version = max(ack.version, ver)
                ack.acknowledged_at = now
    return {"acknowledgedVersion": ver}


@router.put("/platform-notice")
async def update_platform_notice(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    title = str(body.get("title") or "").strip()[:80]
    content = str(body.get("body") or "").strip()[:2000]
    enabled = bool(body.get("enabled", False))
    if not title or not content:
        raise ApiError("BAD_REQUEST", 400, "标题与正文不能为空")
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PlatformNotice, "platform-notice")
            if row is None:
                row = PlatformNotice(
                    id="platform-notice",
                    title=title,
                    body=content,
                    version=1,
                    enabled=enabled,
                    updated_at=now,
                    updated_by=actor.owner_key,
                )
                session.add(row)
            else:
                row.title = title
                row.body = content
                row.version += 1
                row.enabled = enabled
                row.updated_at = now
                row.updated_by = actor.owner_key
    return {
        "notice": {
            "title": row.title,
            "body": row.body,
            "version": row.version,
            "enabled": row.enabled,
            "updatedAt": iso_utc(row.updated_at),
            "updatedBy": row.updated_by,
        }
    }
