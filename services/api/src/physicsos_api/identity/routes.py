from __future__ import annotations

import secrets
from datetime import UTC, datetime, timedelta
from json import JSONDecodeError
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import ValidationError
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent_os.memory import erase_memory_data, lock_memory_writes
from physicsos_api.agent_os.scheduler import lock_automation_owner
from physicsos_api.core.crypto import (
    generate_totp_secret,
    hash_password,
    new_api_token,
    verify_password,
    verify_totp_code,
)
from physicsos_api.core.errors import ApiError
from physicsos_api.core.permissions import require_cookie_writer
from physicsos_api.db.models import AgentProject, AgentRun, AgentSession
from physicsos_api.db.repository import RunRepository
from physicsos_api.identity.mail import ApprovedNotice, send_approval_email
from physicsos_api.identity.models import (
    AuthAccountDeletion,
    AuthAdminAudit,
    AuthApiToken,
    AuthDevice,
    AuthDeviceRevocation,
    AuthLearningCount,
    AuthLoginChallenge,
    AuthPasswordResetToken,
    AuthPendingRegistration,
    AuthResetRequest,
    AuthSchool,
    AuthSchoolRequest,
    AuthSession,
    AuthTotpRecoveryCode,
    AuthUser,
    ModerationCase,
    ModerationSettings,
)
from physicsos_api.identity.moderation import (
    MODERATION_CAPABILITIES,
    ModerationCaseResponse,
    ModerationDecisionInput,
    ModerationEmptyInput,
    ModerationPageResponse,
    ModerationRetryInput,
    ModerationScanResponse,
    ModerationSettingsInput,
    ModerationSettingsResponse,
    ModerationStatus,
    case_payload,
    effective_case_status,
    load_account_statuses,
    project_case,
)
from physicsos_api.identity.moderation_service import initialize_capture_cursor, scan_recent_user_messages
from physicsos_api.identity.provider import SESSION_COOKIE_NAME, current_actor, sha256_hex
from physicsos_api.schemas import Actor, RunStatus
from physicsos_api.teaching.common import as_utc, db_from, iso_utc, shanghai_day
from physicsos_api.teaching.models import (
    CanvasHead,
    CoursewareDeck,
    LearningAttempt,
    SavedScene,
    Whiteboard,
)

auth_router = APIRouter(prefix="/physicsos/auth", tags=["auth"])
admin_router = APIRouter(prefix="/physicsos/admin", tags=["admin"])


def _is_https(request: Request) -> bool:
    return request.headers.get("x-forwarded-proto") == "https" or request.url.scheme == "https"


def _set_session_cookie(
    request: Request, response: Response, token: str | None, *, remember: bool = False
) -> None:
    if token is None:
        response.delete_cookie(
            key=SESSION_COOKIE_NAME,
            path="/",
            httponly=True,
            samesite="lax",
            secure=_is_https(request),
        )
        return
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        path="/",
        httponly=True,
        samesite="lax",
        secure=_is_https(request),
        max_age=30 * 86400 if remember else None,
    )


def _user_dto(user: AuthUser, school_name: str = "", school_short_name: str | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": user.id,
        "userKey": user.owner_key,
        "schoolId": user.school_id,
        "schoolName": school_name or user.school_id,
        "username": user.username,
        "displayName": user.display_name,
        "role": user.role,
        "status": user.status,
        "totpEnabled": bool(user.totp_secret),
        "createdAt": iso_utc(user.created_at),
    }
    if school_short_name:
        out["schoolShortName"] = school_short_name
    if user.avatar_url:
        out["avatarUrl"] = user.avatar_url
        if user.avatar_url.startswith("/physicsos/avatars/") and user.avatar_url.endswith(".png"):
            out["avatarId"] = user.avatar_url.removeprefix("/physicsos/avatars/").removesuffix(".png")
    if user.email:
        out["email"] = user.email
    if user.last_login_at is not None:
        out["lastLoginAt"] = iso_utc(user.last_login_at)
    return out


async def _write_audit(
    session: AsyncSession, actor: Actor, action: str, target: str, detail: dict[str, Any] | None = None
) -> None:
    session.add(
        AuthAdminAudit(
            id=f"aud_{secrets.token_hex(10)}",
            actor_key=actor.owner_key,
            school_id=actor.school_id,
            action=action[:80],
            target=target[:300],
            detail_json=detail,
            created_at=datetime.now(UTC),
        )
    )


def _require_admin(actor: Actor) -> None:
    if actor.role not in {"SUPER_ADMIN", "SCHOOL_ADMIN"}:
        raise ApiError("FORBIDDEN", 403, "仅管理员可访问此管理接口")


def _require_super_admin(actor: Actor) -> None:
    if actor.role != "SUPER_ADMIN":
        raise ApiError("FORBIDDEN", 403, "仅平台超级管理员可执行此操作")


async def _mint_session(
    session: AsyncSession,
    user: AuthUser,
    school: AuthSchool,
    request: Request,
    *,
    remember: bool,
) -> str:
    raw_token = secrets.token_urlsafe(32)
    now = datetime.now(UTC)
    ttl = timedelta(days=30 if remember else 7)
    session.add(
        AuthSession(
            token_hash=sha256_hex(raw_token),
            id=f"sess_{secrets.token_hex(10)}",
            user_id=user.id,
            owner_key=user.owner_key,
            school_id=user.school_id,
            username=user.username,
            remember=remember,
            credential_version=user.credential_version,
            school_credential_version=school.credential_version,
            ip=request.client.host if request.client else None,
            user_agent=(request.headers.get("user-agent") or "")[:512] or None,
            created_at=now,
            expires_at=now + ttl,
        )
    )
    user.last_login_at = now
    return raw_token


# ---------------------------------------------------------------------------
# 1. Public & Authenticated /physicsos/auth/* Endpoints
# ---------------------------------------------------------------------------


@auth_router.get("/schools")
async def search_schools(request: Request, q: str = "") -> dict[str, list[dict[str, Any]]]:
    query = q.strip().lower()
    async with db_from(request).sessions() as session:
        rows = list(
            (
                await session.scalars(
                    select(AuthSchool).where(AuthSchool.status == "active").order_by(AuthSchool.name.asc())
                )
            ).all()
        )
    matched = [
        {
            "id": s.id,
            "name": s.name,
            "shortName": s.short_name,
            "city": s.city,
            "county": s.county,
        }
        for s in rows
        if not query or query in s.name.lower() or (s.short_name and query in s.short_name.lower())
    ][:50]
    return {"schools": matched}


@auth_router.post("/register")
async def register_account(request: Request, response: Response) -> dict[str, Any]:
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    username = str(body.get("username") or "").strip().lower()
    password = str(body.get("password") or "")
    display_name = str(body.get("displayName") or username).strip()[:200] or username
    email = str(body.get("email") or "").strip().lower()[:254] or None
    school_id = str(body.get("schoolId") or "").strip()
    school_name = str(body.get("schoolName") or "").strip()

    if len(username) < 2 or len(username) > 64 or len(password) < 8:
        raise ApiError("BAD_REQUEST", 400, "用户名至少 2 字符且密码至少 8 位")

    now = datetime.now(UTC)
    pw_hash = hash_password(password)

    async with db_from(request).sessions() as session:
        async with session.begin():
            school: AuthSchool | None = None
            if school_id:
                school = await session.get(AuthSchool, school_id)
            elif school_name:
                school = (
                    await session.scalars(
                        select(AuthSchool).where(
                            AuthSchool.name == school_name, AuthSchool.status == "active"
                        )
                    )
                ).first()

            if school is None or school.status != "active":
                if not school_name:
                    raise ApiError("SCHOOL_NOT_FOUND", 404, "未找到已开通的学校")
                req_id = f"sreq_{secrets.token_hex(10)}"
                new_sid = f"sch_{secrets.token_hex(8)}"
                session.add(
                    AuthSchool(
                        id=new_sid,
                        name=school_name[:200],
                        status="disabled",
                        review_state="pending",
                        created_at=now,
                        updated_at=now,
                    )
                )
                session.add(
                    AuthSchoolRequest(
                        id=req_id,
                        school_name=school_name[:200],
                        contact=email or "",
                        status="pending",
                        school_id=new_sid,
                        email=email,
                        created_at=now,
                    )
                )
                session.add(
                    AuthPendingRegistration(
                        id=f"preg_{secrets.token_hex(10)}",
                        request_id=req_id,
                        school_id=new_sid,
                        school_name=school_name[:200],
                        username=username,
                        display_name=display_name,
                        email=email or "",
                        password_hash=pw_hash,
                        status="pending",
                        created_at=now,
                    )
                )
                response.status_code = 202
                return {
                    "pending": {
                        "requestId": req_id,
                        "schoolName": school_name,
                        "username": username,
                        "email": email or "",
                    }
                }

            owner_key = f"{school.id}:{username}"
            if await session.get(AuthUser, owner_key) is not None:
                raise ApiError("USERNAME_TAKEN", 409, "该学校下此用户名已被注册")
            user = AuthUser(
                owner_key=owner_key,
                id=f"usr_{secrets.token_hex(10)}",
                school_id=school.id,
                username=username,
                password_hash=pw_hash,
                credential_version=0,
                display_name=display_name,
                role="STUDENT",
                status="active",
                email=email,
                created_at=now,
                updated_at=now,
            )
            session.add(user)
            token = await _mint_session(session, user, school, request, remember=False)
            dto = _user_dto(user, school.name)

    _set_session_cookie(request, response, token, remember=False)
    response.status_code = 201
    return {"user": dto}


@auth_router.post("/login")
async def login(request: Request, response: Response) -> dict[str, Any]:
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    username = str(body.get("username") or "").strip().lower()
    password = str(body.get("password") or "")
    school_id = str(body.get("schoolId") or "").strip()
    remember = bool(body.get("rememberDevice", body.get("remember", False)))
    if not username or not password:
        raise ApiError("INVALID_CREDENTIALS", 401, "用户名或密码错误")

    async with db_from(request).sessions() as session:
        async with session.begin():
            user: AuthUser | None = None
            if school_id:
                user = await session.get(AuthUser, f"{school_id}:{username}")
            else:
                matches = list(
                    (await session.scalars(select(AuthUser).where(AuthUser.username == username))).all()
                )
                if len(matches) == 1:
                    user = matches[0]
                elif len(matches) > 1:
                    # Prefer platform/super-admin match if unambiguous
                    sa = [u for u in matches if u.role == "SUPER_ADMIN"]
                    user = sa[0] if len(sa) == 1 else None
            if user is None or user.status != "active" or not verify_password(password, user.password_hash):
                raise ApiError("INVALID_CREDENTIALS", 401, "用户名或密码错误")
            school = await session.get(AuthSchool, user.school_id)
            if school is None or school.status != "active":
                raise ApiError("SCHOOL_DISABLED", 403, "所属学校尚未启用或已停用")

            if user.totp_secret:
                now = datetime.now(UTC)
                ch_id = f"chg_{secrets.token_hex(12)}"
                session.add(
                    AuthLoginChallenge(
                        id=ch_id,
                        user_id=user.id,
                        owner_key=user.owner_key,
                        school_id=user.school_id,
                        username=user.username,
                        remember=remember,
                        credential_version=user.credential_version,
                        school_credential_version=school.credential_version,
                        created_at=now,
                        expires_at=now + timedelta(minutes=5),
                    )
                )
                return {"totpRequired": True, "challengeId": ch_id, "challengeToken": ch_id}

            token = await _mint_session(session, user, school, request, remember=remember)
            dto = _user_dto(user, school.name, school.short_name)

    _set_session_cookie(request, response, token, remember=remember)
    return {"user": dto}


@auth_router.post("/login/2fa")
@auth_router.post("/login/totp")
async def login_totp(request: Request, response: Response) -> dict[str, Any]:
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    ch_id = str(body.get("challengeToken") or body.get("challengeId") or "")
    code = str(body.get("code") or "").strip()
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            ch = await session.get(AuthLoginChallenge, ch_id)
            if ch is None or ch.used_at is not None or as_utc(ch.expires_at) < now:
                raise ApiError("CHALLENGE_EXPIRED", 401, "两步验证会话已失效，请重新登录")
            user = await session.get(AuthUser, ch.owner_key)
            school = await session.get(AuthSchool, ch.school_id) if user else None
            if user is None or school is None or not user.totp_secret:
                raise ApiError("INVALID_CREDENTIALS", 401, "验证失败")
            ok = verify_totp_code(user.totp_secret, code)
            if not ok:
                rec = (
                    await session.scalars(
                        select(AuthTotpRecoveryCode).where(
                            AuthTotpRecoveryCode.owner_key == user.owner_key,
                            AuthTotpRecoveryCode.code_hash == sha256_hex(code),
                            AuthTotpRecoveryCode.used_at.is_(None),
                        )
                    )
                ).first()
                if rec is not None:
                    rec.used_at = now
                    ok = True
            if not ok:
                raise ApiError("INVALID_TOTP", 401, "动态验证码错误")
            ch.used_at = now
            token = await _mint_session(session, user, school, request, remember=ch.remember)
            dto = _user_dto(user, school.name)
    _set_session_cookie(request, response, token, remember=ch.remember)
    return {"user": dto}


@auth_router.post("/logout")
async def logout(request: Request, response: Response) -> dict[str, bool]:
    cookie_token = request.cookies.get(SESSION_COOKIE_NAME)
    if cookie_token:
        async with db_from(request).sessions() as session:
            async with session.begin():
                sess = await session.get(AuthSession, sha256_hex(cookie_token))
                if sess is not None:
                    sess.revoked_at = datetime.now(UTC)
    _set_session_cookie(request, response, None)
    return {"ok": True}


@auth_router.get("/me")
async def get_me(request: Request, actor: Annotated[Actor, Depends(current_actor)]) -> dict[str, Any]:
    async with db_from(request).sessions() as session:
        user = await session.get(AuthUser, actor.owner_key)
        school = await session.get(AuthSchool, actor.school_id)
    if user is None:
        return {
            "user": {
                "id": actor.account_id,
                "schoolId": actor.school_id,
                "schoolName": actor.school_id,
                "username": actor.username,
                "displayName": actor.username,
                "role": actor.role,
                "status": "active",
            }
        }
    return {
        "user": _user_dto(
            user,
            school.name if school else actor.school_id,
            school.short_name if school else None,
        )
    }


@auth_router.post("/me/avatar")
async def set_avatar(request: Request, actor: Annotated[Actor, Depends(current_actor)]) -> dict[str, Any]:
    body = await request.json()
    avatar_id = str((body or {}).get("avatarId") or "").strip()[:120] if isinstance(body, dict) else ""
    if not avatar_id:
        raise ApiError("BAD_REQUEST", 400, "缺少 avatarId")
    async with db_from(request).sessions() as session:
        async with session.begin():
            user = await session.get(AuthUser, actor.owner_key)
            if user is None:
                raise ApiError("NOT_FOUND", 404, "用户不存在")
            user.avatar_url = (
                f"/physicsos/avatars/{avatar_id}.png" if not avatar_id.startswith("/") else avatar_id
            )
            user.updated_at = datetime.now(UTC)
            school = await session.get(AuthSchool, user.school_id)
            dto = _user_dto(user, school.name if school else user.school_id)
    return {"user": dto}


@auth_router.post("/password/forgot")
async def forgot_password(request: Request) -> dict[str, bool]:
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    username = str(body.get("username") or "").strip().lower()
    school_id = str(body.get("schoolId") or "").strip()
    if username:
        async with db_from(request).sessions() as session:
            async with session.begin():
                user = (
                    await session.get(AuthUser, f"{school_id}:{username}")
                    if school_id
                    else (
                        await session.scalars(select(AuthUser).where(AuthUser.username == username).limit(1))
                    ).first()
                )
                if user is not None:
                    session.add(
                        AuthResetRequest(
                            id=f"rst_{secrets.token_hex(10)}",
                            school_id=user.school_id,
                            username=user.username,
                            status="pending",
                            delivery="queue",
                            at=datetime.now(UTC),
                        )
                    )
    return {"ok": True}


@auth_router.post("/password/reset")
async def reset_password(request: Request) -> dict[str, bool]:
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    token = str(body.get("token") or "").strip()
    new_pw = str(body.get("newPassword") or "")
    if not token or len(new_pw) < 8:
        raise ApiError("BAD_REQUEST", 400, "重置令牌或新密码无效（至少 8 位）")
    now = datetime.now(UTC)
    th = sha256_hex(token)
    async with db_from(request).sessions() as session:
        async with session.begin():
            rec = await session.get(AuthPasswordResetToken, th)
            if (
                rec is None
                or rec.used_at is not None
                or rec.revoked_at is not None
                or as_utc(rec.expires_at) < now
            ):
                raise ApiError("INVALID_TOKEN", 400, "重置链接无效或已过期")
            user = await session.get(AuthUser, rec.owner_key)
            if user is None:
                raise ApiError("NOT_FOUND", 404, "用户不存在")
            user.password_hash = hash_password(new_pw)
            user.credential_version += 1
            user.updated_at = now
            rec.used_at = now
            req_row = await session.get(AuthResetRequest, rec.request_id)
            if req_row is not None:
                req_row.status = "used"
                req_row.used_at = now
    return {"ok": True}


@auth_router.post("/totp/setup")
async def totp_setup(request: Request, actor: Annotated[Actor, Depends(current_actor)]) -> dict[str, Any]:
    secret = generate_totp_secret()
    async with db_from(request).sessions() as session:
        async with session.begin():
            user = await session.get(AuthUser, actor.owner_key)
            if user is None:
                raise ApiError("NOT_FOUND", 404, "用户不存在")
            user.totp_pending_secret = secret
    return {
        "secret": secret,
        "otpauthUrl": f"otpauth://totp/PhysicsOS:{actor.username}?secret={secret}&issuer=PhysicsOS",
    }


@auth_router.post("/totp/verify")
async def totp_verify(request: Request, actor: Annotated[Actor, Depends(current_actor)]) -> dict[str, Any]:
    body = await request.json()
    code = str((body or {}).get("code") or "").strip() if isinstance(body, dict) else ""
    now = datetime.now(UTC)
    recovery_plain: list[str] = []
    async with db_from(request).sessions() as session:
        async with session.begin():
            user = await session.get(AuthUser, actor.owner_key)
            if user is None or not user.totp_pending_secret:
                raise ApiError("BAD_REQUEST", 400, "尚未发起两步验证绑定")
            if not verify_totp_code(user.totp_pending_secret, code):
                raise ApiError("INVALID_TOTP", 400, "验证码错误")
            user.totp_secret = user.totp_pending_secret
            user.totp_pending_secret = None
            user.totp_enabled_at = now
            for _ in range(8):
                rc = f"{secrets.token_hex(3)}-{secrets.token_hex(3)}"
                recovery_plain.append(rc)
                session.add(
                    AuthTotpRecoveryCode(
                        id=f"trc_{secrets.token_hex(8)}",
                        code_hash=sha256_hex(rc),
                        owner_key=user.owner_key,
                        created_at=now,
                    )
                )
    return {"enabled": True, "recoveryCodes": recovery_plain}


@auth_router.post("/totp/disable")
async def totp_disable(request: Request, actor: Annotated[Actor, Depends(current_actor)]) -> dict[str, bool]:
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    password = str(body.get("password") or "")
    code = str(body.get("code") or "").strip()
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            user = await session.get(AuthUser, actor.owner_key)
            if user is None or not user.totp_secret:
                raise ApiError("BAD_REQUEST", 400, "未开启两步验证")
            if not verify_password(password, user.password_hash):
                raise ApiError("INVALID_CREDENTIALS", 401, "密码错误")
            ok = verify_totp_code(user.totp_secret, code)
            if not ok:
                rec = (
                    await session.scalars(
                        select(AuthTotpRecoveryCode).where(
                            AuthTotpRecoveryCode.owner_key == user.owner_key,
                            AuthTotpRecoveryCode.code_hash == sha256_hex(code),
                            AuthTotpRecoveryCode.used_at.is_(None),
                        )
                    )
                ).first()
                if rec is not None:
                    rec.used_at = now
                    ok = True
            if not ok:
                raise ApiError("INVALID_TOTP", 400, "验证码错误")
            user.totp_secret = None
            user.totp_enabled_at = None
            user.totp_pending_secret = None
            user.updated_at = now
    return {"ok": True}


@auth_router.post("/tokens", status_code=201)
async def create_api_token(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    body = await request.json()
    name = (
        str((body or {}).get("name") or "CLI Token").strip()[:64] if isinstance(body, dict) else "CLI Token"
    )
    scope = str((body or {}).get("scope") or "read") if isinstance(body, dict) else "read"
    if scope not in {"read", "write"}:
        raise ApiError("BAD_REQUEST", 400, "scope 必须为 read 或 write")
    raw_token, token_hash = new_api_token()
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            user = await session.get(AuthUser, actor.owner_key)
            school = await session.get(AuthSchool, actor.school_id)
            if user is None or school is None:
                raise ApiError("NOT_FOUND", 404, "用户不存在")
            tok = AuthApiToken(
                token_hash=token_hash,
                id=f"tok_{secrets.token_hex(8)}",
                user_id=user.id,
                owner_key=user.owner_key,
                school_id=user.school_id,
                username=user.username,
                name=name,
                scope=scope,
                credential_version=user.credential_version,
                school_credential_version=school.credential_version,
                created_at=now,
            )
            session.add(tok)
    return {"id": tok.id, "name": name, "scope": scope, "token": raw_token, "createdAt": iso_utc(now)}


@auth_router.delete("/tokens/{token_id}")
async def revoke_api_token(
    token_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, bool]:
    async with db_from(request).sessions() as session:
        async with session.begin():
            tok = (
                await session.scalars(
                    select(AuthApiToken).where(
                        AuthApiToken.id == token_id, AuthApiToken.owner_key == actor.owner_key
                    )
                )
            ).first()
            if tok is None:
                raise ApiError("NOT_FOUND", 404, "API Token 不存在")
            tok.revoked_at = datetime.now(UTC)
    return {"ok": True}


@auth_router.get("/tokens")
async def list_api_tokens(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, list[dict[str, Any]]]:
    async with db_from(request).sessions() as session:
        rows = list(
            (
                await session.scalars(
                    select(AuthApiToken).where(
                        AuthApiToken.owner_key == actor.owner_key, AuthApiToken.revoked_at.is_(None)
                    )
                )
            ).all()
        )
    return {
        "tokens": [
            {"id": r.id, "name": r.name, "scope": r.scope, "createdAt": iso_utc(r.created_at)} for r in rows
        ]
    }


@auth_router.post("/usage/learning")
async def report_learning_count(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, bool]:
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    kid = str(body.get("knowledgeId") or "").strip()[:128]
    correct = bool(body.get("correct", False))
    if not kid:
        raise ApiError("BAD_REQUEST", 400, "缺少 knowledgeId")
    day = shanghai_day()
    pk = f"{actor.school_id}|{day}|{kid}"[:260]
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(AuthLearningCount, pk)
            if row is None:
                row = AuthLearningCount(
                    id=pk,
                    school_id=actor.school_id,
                    date=day,
                    knowledge_id=kid,
                    correct=0,
                    wrong=0,
                    updated_at=now,
                )
                session.add(row)
            if correct:
                row.correct += 1
            else:
                row.wrong += 1
            row.updated_at = now
    return {"ok": True}


@auth_router.post("/account/delete")
async def delete_own_account(
    request: Request, response: Response, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    """Full cross-domain account erasure: revokes credentials & deletes owned product records."""
    now = datetime.now(UTC)
    req_id = f"del_{secrets.token_hex(10)}"
    async with db_from(request).sessions() as session:
        async with session.begin():
            await lock_automation_owner(session, actor.owner_key, actor.school_id)
            # Publication locks its conversation/run before identity. Preserve erasure of legacy
            # sessions by owner key even when their imported account IDs differ.
            await session.execute(
                delete(AgentSession).where(
                    AgentSession.owner_key == actor.owner_key, AgentSession.school_id == actor.school_id
                )
            )
            user = await session.scalar(
                select(AuthUser)
                .where(
                    AuthUser.owner_key == actor.owner_key,
                    AuthUser.id == actor.account_id,
                    AuthUser.school_id == actor.school_id,
                    AuthUser.role == actor.role,
                    AuthUser.status == "active",
                )
                .with_for_update()
            )
            if user is None:
                raise ApiError("ACCOUNT_UNAVAILABLE", 401, "account unavailable")
            await lock_memory_writes(session, actor)
            user.status = "disabled"
            user.credential_version += 1
            user.updated_at = now
            await erase_memory_data(session, actor)
            await session.execute(delete(AuthSession).where(AuthSession.owner_key == actor.owner_key))
            await session.execute(delete(AuthApiToken).where(AuthApiToken.owner_key == actor.owner_key))
            await session.execute(
                delete(AgentProject).where(
                    AgentProject.owner_key == actor.owner_key, AgentProject.school_id == actor.school_id
                )
            )
            await session.execute(delete(LearningAttempt).where(LearningAttempt.owner_key == actor.owner_key))
            await session.execute(delete(SavedScene).where(SavedScene.owner_key == actor.owner_key))
            await session.execute(delete(CanvasHead).where(CanvasHead.owner_key == actor.owner_key))
            await session.execute(delete(Whiteboard).where(Whiteboard.owner_key == actor.owner_key))
            await session.execute(delete(CoursewareDeck).where(CoursewareDeck.owner_key == actor.owner_key))
            session.add(
                AuthAccountDeletion(
                    id=req_id,
                    owner_key=actor.owner_key,
                    user_id=actor.account_id,
                    school_id=actor.school_id,
                    status="completed",
                    payload_json={"erasedBy": actor.owner_key},
                    requested_at=now,
                    completed_at=now,
                )
            )
    _set_session_cookie(request, response, None)
    return {"requestId": req_id, "status": "completed"}


# ---------------------------------------------------------------------------
# 2. /physicsos/admin/* Management & Moderation Endpoints
# ---------------------------------------------------------------------------


@admin_router.get("/schools")
async def admin_list_schools(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, list[dict[str, Any]]]:
    _require_admin(actor)
    stmt = select(AuthSchool).order_by(AuthSchool.created_at.desc())
    if actor.role != "SUPER_ADMIN":
        stmt = stmt.where(AuthSchool.id == actor.school_id)
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(stmt)).all())
    return {
        "schools": [
            {
                "id": s.id,
                "name": s.name,
                "shortName": s.short_name,
                "city": s.city,
                "county": s.county,
                "status": s.status,
                "createdAt": iso_utc(s.created_at),
            }
            for s in rows
        ]
    }


@admin_router.post("/schools", status_code=201)
async def admin_create_school(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    body = await request.json()
    if not isinstance(body, dict) or not str(body.get("name") or "").strip():
        raise ApiError("BAD_REQUEST", 400, "学校名称不能为空")
    sid = str(body.get("id") or f"sch_{secrets.token_hex(8)}")[:128]
    now = datetime.now(UTC)
    s = AuthSchool(
        id=sid,
        name=str(body["name"]).strip()[:200],
        short_name=str(body.get("shortName") or "").strip()[:120] or None,
        city=str(body.get("city") or "").strip()[:120] or None,
        county=str(body.get("county") or "").strip()[:120] or None,
        status="active",
        created_at=now,
        updated_at=now,
    )
    async with db_from(request).sessions() as session:
        async with session.begin():
            session.add(s)
            await _write_audit(session, actor, "school.create", sid, {"name": s.name})
    return {"school": {"id": s.id, "name": s.name, "status": s.status, "createdAt": iso_utc(now)}}


@admin_router.post("/schools/{school_id}/status")
async def admin_set_school_status(
    school_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    body = await request.json()
    status = str((body or {}).get("status") or "") if isinstance(body, dict) else ""
    if status not in {"active", "disabled"}:
        raise ApiError("BAD_REQUEST", 400, "status 必须为 active 或 disabled")
    async with db_from(request).sessions() as session:
        async with session.begin():
            s = await session.get(AuthSchool, school_id)
            if s is None:
                raise ApiError("NOT_FOUND", 404, "学校不存在")
            s.status = status
            if status == "disabled":
                s.credential_version += 1
            s.updated_at = datetime.now(UTC)
            await _write_audit(session, actor, "school.status", school_id, {"status": status})
    return {"school": {"id": s.id, "name": s.name, "status": s.status}}


@admin_router.get("/school-requests")
async def admin_list_school_requests(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    status: str | None = None,
) -> dict[str, list[dict[str, Any]]]:
    _require_super_admin(actor)
    stmt = select(AuthSchoolRequest).order_by(AuthSchoolRequest.created_at.desc())
    if status in {"pending", "approved", "rejected"}:
        stmt = stmt.where(AuthSchoolRequest.status == status)
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(stmt)).all())
        pregs = list(
            (
                await session.scalars(
                    select(AuthPendingRegistration).where(AuthPendingRegistration.status == "pending")
                )
            ).all()
        )
    by_req: dict[str, list[dict[str, Any]]] = {}
    for p in pregs:
        by_req.setdefault(p.request_id, []).append(
            {
                "username": p.username,
                "displayName": p.display_name,
                "email": p.email,
                "createdAt": iso_utc(p.created_at),
            }
        )
    return {
        "requests": [
            {
                "id": r.id,
                "schoolName": r.school_name,
                "contact": r.contact,
                "status": r.status,
                "requestedBy": r.requested_by,
                "schoolId": r.school_id,
                "email": r.email,
                "createdAt": iso_utc(r.created_at),
                "pendingCount": len(by_req.get(r.id, [])),
                "applicants": by_req.get(r.id, []),
            }
            for r in rows
        ]
    }


@admin_router.post("/school-requests/{req_id}/approve")
async def admin_approve_school_request(
    req_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    body: dict[str, Any] = {}
    raw_body = await request.body()
    if raw_body.strip():
        parsed = await request.json()
        if not isinstance(parsed, dict):
            raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
        body = parsed
    opt_school_id = str(body.get("schoolId") or "").strip()[:120] or None
    opt_short_name = str(body.get("shortName") or "").strip()[:120] or None
    opt_admin_user = str(body.get("adminUsername") or "").strip().lower()[:120] or None
    opt_admin_name = str(body.get("adminDisplayName") or "").strip()[:120] or None
    opt_admin_pass = str(body.get("adminPassword") or "") or None

    now = datetime.now(UTC)
    school_out: dict[str, Any] = {"id": "", "name": ""}
    school_display_name = ""
    pending_notices: list[ApprovedNotice] = []
    async with db_from(request).sessions() as session:
        async with session.begin():
            req_row = await session.get(AuthSchoolRequest, req_id)
            if req_row is None:
                raise ApiError("NOT_FOUND", 404, "学校申请不存在")
            if req_row.status != "pending":
                raise ApiError("BAD_REQUEST", 400, "该申请已处理")
            req_row.status = "approved"
            req_row.decided_at = now
            req_row.decided_by = actor.owner_key
            school_row: AuthSchool | None = None
            if req_row.school_id:
                school_row = await session.get(AuthSchool, req_row.school_id)
                if school_row is not None:
                    school_row.status = "active"
                    school_row.review_state = None
                    if opt_short_name:
                        school_row.short_name = opt_short_name
                    school_row.updated_at = now
            elif opt_school_id:
                if await session.get(AuthSchool, opt_school_id) is not None:
                    raise ApiError("SCHOOL_TAKEN", 409, "该学校标识已被使用")
                school_row = AuthSchool(
                    id=opt_school_id,
                    name=req_row.school_name,
                    short_name=opt_short_name,
                    status="active",
                    created_at=now,
                    updated_at=now,
                )
                session.add(school_row)
                req_row.school_id = opt_school_id
            if school_row is not None:
                school_display_name = school_row.name
                school_out = {
                    "id": school_row.id,
                    "name": school_row.name,
                    "shortName": school_row.short_name,
                }
                if opt_admin_user and opt_admin_name and opt_admin_pass:
                    admin_ok = f"{school_row.id}:{opt_admin_user}"
                    if await session.get(AuthUser, admin_ok) is None:
                        session.add(
                            AuthUser(
                                owner_key=admin_ok,
                                id=f"usr_{secrets.token_hex(10)}",
                                school_id=school_row.id,
                                username=opt_admin_user,
                                password_hash=hash_password(opt_admin_pass),
                                display_name=opt_admin_name,
                                role="SCHOOL_ADMIN",
                                status="active",
                                created_at=now,
                                updated_at=now,
                            )
                        )
            else:
                school_display_name = req_row.school_name
            pregs = list(
                (
                    await session.scalars(
                        select(AuthPendingRegistration)
                        .where(
                            AuthPendingRegistration.request_id == req_id,
                            AuthPendingRegistration.status == "pending",
                        )
                        .order_by(AuthPendingRegistration.created_at.asc())
                    )
                ).all()
            )
            for p in pregs:
                p.status = "approved"
                p.decided_at = now
                p.decided_by = actor.owner_key
                target_school_id = school_row.id if school_row is not None else p.school_id
                ok = f"{target_school_id}:{p.username.lower()}"
                if await session.get(AuthUser, ok) is None:
                    session.add(
                        AuthUser(
                            owner_key=ok,
                            id=f"usr_{secrets.token_hex(10)}",
                            school_id=target_school_id,
                            username=p.username.lower(),
                            password_hash=p.password_hash,
                            display_name=p.display_name,
                            role="STUDENT",
                            status="active",
                            email=p.email,
                            created_at=now,
                            updated_at=now,
                        )
                    )
                    pending_notices.append(
                        ApprovedNotice(
                            to=p.email,
                            username=p.username.lower(),
                            display_name=p.display_name,
                            school_name=school_display_name or p.school_name,
                        )
                    )
            await _write_audit(session, actor, "school_request.approve", req_id)

    # Best-effort SMTP delivery after DB commit so mailbox issues never roll back activation.
    settings = request.app.state.settings
    activated: list[dict[str, Any]] = []
    for notice in pending_notices:
        sent, _err = await send_approval_email(settings, notice)
        activated.append({"username": notice.username, "email": notice.to, "emailSent": sent})
    return {"ok": True, "requestId": req_id, "school": school_out, "activated": activated}


@admin_router.post("/school-requests/{req_id}/reject")
async def admin_reject_school_request(
    req_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            req_row = await session.get(AuthSchoolRequest, req_id)
            if req_row is None:
                raise ApiError("NOT_FOUND", 404, "学校申请不存在")
            req_row.status = "rejected"
            req_row.decided_at = now
            req_row.decided_by = actor.owner_key
            await _write_audit(session, actor, "school_request.reject", req_id)
            out_req: dict[str, Any] = {
                "id": req_row.id,
                "schoolName": req_row.school_name,
                "contact": req_row.contact,
                "status": req_row.status,
                "requestedBy": req_row.requested_by,
                "schoolId": req_row.school_id,
                "email": req_row.email,
                "createdAt": iso_utc(req_row.created_at),
                "pendingCount": 0,
                "applicants": [],
            }
    return {"ok": True, "requestId": req_id, "request": out_req}


@admin_router.get("/users")
async def admin_list_users(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    schoolId: str | None = None,
    role: str | None = None,
    q: str | None = None,
) -> dict[str, list[dict[str, Any]]]:
    _require_admin(actor)
    stmt = select(AuthUser).order_by(AuthUser.created_at.desc())
    if actor.role != "SUPER_ADMIN":
        stmt = stmt.where(AuthUser.school_id == actor.school_id)
    elif schoolId:
        stmt = stmt.where(AuthUser.school_id == schoolId)
    if role:
        stmt = stmt.where(AuthUser.role == role)
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(stmt.limit(500))).all())
    ql = q.lower() if q else ""
    out = [_user_dto(u) for u in rows if not ql or ql in u.username.lower() or ql in u.display_name.lower()]
    return {"users": out}


@admin_router.post("/users", status_code=201)
async def admin_create_user(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_admin(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    school_id = (
        str(body.get("schoolId") or actor.school_id) if actor.role == "SUPER_ADMIN" else actor.school_id
    )
    username = str(body.get("username") or "").strip().lower()
    password = str(body.get("password") or "")
    role = str(body.get("role") or "STUDENT")
    if role == "SUPER_ADMIN" and actor.role != "SUPER_ADMIN":
        raise ApiError("FORBIDDEN", 403, "无权创建平台超级管理员")
    if not username or len(password) < 8:
        raise ApiError("BAD_REQUEST", 400, "用户名或密码无效")
    owner_key = f"{school_id}:{username}"
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            if await session.get(AuthUser, owner_key) is not None:
                raise ApiError("USERNAME_TAKEN", 409, "用户已存在")
            user = AuthUser(
                owner_key=owner_key,
                id=f"usr_{secrets.token_hex(10)}",
                school_id=school_id,
                username=username,
                password_hash=hash_password(password),
                display_name=str(body.get("displayName") or username)[:200],
                role=role,
                status="active",
                email=str(body.get("email") or "").strip().lower()[:254] or None,
                created_at=now,
                updated_at=now,
            )
            session.add(user)
            await _write_audit(session, actor, "user.create", owner_key, {"role": role})
    return {"user": _user_dto(user)}


@admin_router.post("/users/{user_key}/status")
async def admin_set_user_status(
    user_key: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_admin(actor)
    body = await request.json()
    status = str((body or {}).get("status") or "") if isinstance(body, dict) else ""
    if status not in {"active", "disabled"}:
        raise ApiError("BAD_REQUEST", 400, "status 无效")
    async with db_from(request).sessions() as session:
        async with session.begin():
            user = await session.get(AuthUser, user_key)
            if user is None or (actor.role != "SUPER_ADMIN" and user.school_id != actor.school_id):
                raise ApiError("NOT_FOUND", 404, "用户不存在")
            user.status = status
            if status == "disabled":
                user.credential_version += 1
            user.updated_at = datetime.now(UTC)
            await _write_audit(session, actor, "user.status", user_key, {"status": status})
    return {"user": _user_dto(user)}


@admin_router.post("/users/{user_key}/reset-password")
async def admin_reset_user_password(
    user_key: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, bool]:
    _require_admin(actor)
    body = await request.json()
    new_pw = str((body or {}).get("newPassword") or "") if isinstance(body, dict) else ""
    if len(new_pw) < 8:
        raise ApiError("BAD_REQUEST", 400, "密码至少 8 位")
    async with db_from(request).sessions() as session:
        async with session.begin():
            user = await session.get(AuthUser, user_key)
            if user is None or (actor.role != "SUPER_ADMIN" and user.school_id != actor.school_id):
                raise ApiError("NOT_FOUND", 404, "用户不存在")
            user.password_hash = hash_password(new_pw)
            user.credential_version += 1
            user.updated_at = datetime.now(UTC)
            await _write_audit(session, actor, "user.reset_password", user_key)
    return {"ok": True}


@admin_router.post("/users/{user_key}/revoke-sessions")
async def admin_revoke_user_sessions(
    user_key: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, bool]:
    _require_admin(actor)
    async with db_from(request).sessions() as session:
        async with session.begin():
            user = await session.get(AuthUser, user_key)
            if user is None or (actor.role != "SUPER_ADMIN" and user.school_id != actor.school_id):
                raise ApiError("NOT_FOUND", 404, "用户不存在")
            user.credential_version += 1
            user.updated_at = datetime.now(UTC)
            await _write_audit(session, actor, "user.revoke_sessions", user_key)
    return {"ok": True}


@admin_router.get("/audit")
async def admin_list_audit(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    schoolId: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> dict[str, list[dict[str, Any]]]:
    _require_admin(actor)
    stmt = select(AuthAdminAudit).order_by(AuthAdminAudit.created_at.desc())
    if actor.role != "SUPER_ADMIN":
        stmt = stmt.where(
            AuthAdminAudit.school_id == actor.school_id,
            AuthAdminAudit.action != "observability.read",
        )
    elif schoolId:
        stmt = stmt.where(AuthAdminAudit.school_id == schoolId)
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(stmt.limit(limit))).all())
    return {
        "events": [
            {
                "id": r.id,
                "actorKey": r.actor_key,
                "schoolId": r.school_id,
                "action": r.action,
                "target": r.target,
                "detail": r.detail_json,
                "createdAt": iso_utc(r.created_at),
            }
            for r in rows
        ]
    }


def _reset_row_dto(r: AuthResetRequest, school_name: str = "", display_name: str = "") -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": r.id,
        "schoolId": r.school_id,
        "schoolName": school_name or r.school_id,
        "username": r.username,
        "displayName": display_name or r.username,
        "status": r.status,
        "delivery": r.delivery,
        "at": iso_utc(r.at),
    }
    if r.issued_at is not None:
        out["issuedAt"] = iso_utc(r.issued_at)
    if r.expires_at is not None:
        out["expiresAt"] = iso_utc(r.expires_at)
    if r.used_at is not None:
        out["usedAt"] = iso_utc(r.used_at)
    if r.cancelled_at is not None:
        out["cancelledAt"] = iso_utc(r.cancelled_at)
    return out


@admin_router.get("/password-resets")
async def admin_list_password_resets(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    status: str | None = None,
    schoolId: str | None = None,
    q: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> dict[str, list[dict[str, Any]]]:
    _require_admin(actor)
    stmt = select(AuthResetRequest).order_by(AuthResetRequest.at.desc())
    if actor.role != "SUPER_ADMIN":
        stmt = stmt.where(AuthResetRequest.school_id == actor.school_id)
    elif schoolId:
        stmt = stmt.where(AuthResetRequest.school_id == schoolId)
    if status:
        stmt = stmt.where(AuthResetRequest.status == status)
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(stmt.limit(limit))).all())
        schools = {s.id: s.name for s in (await session.scalars(select(AuthSchool))).all()}
        users = {u.owner_key: u.display_name for u in (await session.scalars(select(AuthUser))).all()}
    ql = q.lower() if q else ""
    out = [
        _reset_row_dto(
            r,
            schools.get(r.school_id, r.school_id),
            users.get(f"{r.school_id}:{r.username.lower()}", r.username),
        )
        for r in rows
        if not ql or ql in r.username.lower() or ql in schools.get(r.school_id, "").lower()
    ]
    return {"requests": out}


@admin_router.post("/password-resets/{req_id}/issue")
async def admin_issue_password_reset(
    req_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_admin(actor)
    now = datetime.now(UTC)
    raw_token = secrets.token_urlsafe(32)
    expires = now + timedelta(hours=24)
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(AuthResetRequest, req_id)
            if row is None or (actor.role != "SUPER_ADMIN" and row.school_id != actor.school_id):
                raise ApiError("NOT_FOUND", 404, "密码重置请求不存在")
            th = sha256_hex(raw_token)
            row.status = "active"
            row.token_hash = th
            row.issued_at = now
            row.expires_at = expires
            row.decided_by = actor.owner_key
            session.add(
                AuthPasswordResetToken(
                    token_hash=th,
                    id=f"prt_{secrets.token_hex(8)}",
                    request_id=row.id,
                    owner_key=f"{row.school_id}:{row.username}",
                    school_id=row.school_id,
                    username=row.username,
                    created_at=now,
                    expires_at=expires,
                )
            )
            await _write_audit(session, actor, "password_reset.issue", req_id)
            s = await session.get(AuthSchool, row.school_id)
            u = await session.get(AuthUser, f"{row.school_id}:{row.username.lower()}")
            req_dto = _reset_row_dto(
                row, s.name if s else row.school_id, u.display_name if u else row.username
            )
    return {
        "request": req_dto,
        "token": raw_token,
        "expiresAt": iso_utc(expires),
        "resetPath": f"/?resetToken={raw_token}",
    }


@admin_router.post("/password-resets/{req_id}/cancel")
async def admin_cancel_password_reset(
    req_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_admin(actor)
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(AuthResetRequest, req_id)
            if row is None or (actor.role != "SUPER_ADMIN" and row.school_id != actor.school_id):
                raise ApiError("NOT_FOUND", 404, "密码重置请求不存在")
            row.status = "cancelled"
            row.cancelled_at = now
            row.decided_by = actor.owner_key
            await _write_audit(session, actor, "password_reset.cancel", req_id)
            s = await session.get(AuthSchool, row.school_id)
            u = await session.get(AuthUser, f"{row.school_id}:{row.username.lower()}")
            req_dto = _reset_row_dto(
                row, s.name if s else row.school_id, u.display_name if u else row.username
            )
    return {"ok": True, "request": req_dto}


@admin_router.get("/dashboard")
async def admin_dashboard(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_admin(actor)
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        s_stmt = select(AuthSchool)
        u_stmt = select(AuthUser)
        sess_stmt = select(AuthSession).where(AuthSession.revoked_at.is_(None))
        lc_stmt = select(AuthLearningCount)
        if actor.role != "SUPER_ADMIN":
            s_stmt = s_stmt.where(AuthSchool.id == actor.school_id)
            u_stmt = u_stmt.where(AuthUser.school_id == actor.school_id)
            sess_stmt = sess_stmt.where(AuthSession.school_id == actor.school_id)
            lc_stmt = lc_stmt.where(AuthLearningCount.school_id == actor.school_id)
        schools = list((await session.scalars(s_stmt)).all())
        users = list((await session.scalars(u_stmt)).all())
        sessions = list((await session.scalars(sess_stmt)).all())
        lc_rows = list((await session.scalars(lc_stmt)).all())

    by_role: dict[str, int] = {}
    active_users: set[str] = set()
    for u in users:
        by_role[u.role] = by_role.get(u.role, 0) + 1
        if u.status == "active":
            active_users.add(u.owner_key)

    live_sessions = [s for s in sessions if as_utc(s.expires_at) > now and s.owner_key in active_users]
    distinct_live = {s.owner_key for s in live_sessions}

    # 14-day activity summary (oldest first)
    days_list = [shanghai_day(now - timedelta(days=i)) for i in range(13, -1, -1)]
    created_by_day: dict[str, int] = {d: 0 for d in days_list}
    logins_by_day: dict[str, int] = {d: 0 for d in days_list}
    for u in users:
        cd = shanghai_day(as_utc(u.created_at))
        if cd in created_by_day:
            created_by_day[cd] += 1
        if u.last_login_at is not None:
            ld = shanghai_day(as_utc(u.last_login_at))
            if ld in logins_by_day:
                logins_by_day[ld] += 1

    by_k: dict[str, dict[str, int]] = {}
    total_correct = 0
    total_wrong = 0
    for r in lc_rows:
        ent = by_k.setdefault(r.knowledge_id, {"correct": 0, "wrong": 0})
        ent["correct"] += r.correct
        ent["wrong"] += r.wrong
        total_correct += r.correct
        total_wrong += r.wrong
    total_attempts = total_correct + total_wrong

    return {
        "schools": {
            "total": len(schools),
            "active": sum(1 for s in schools if s.status == "active"),
            "disabled": sum(1 for s in schools if s.status != "active"),
        },
        "users": {
            "total": len(users),
            "byRole": by_role,
            "disabled": sum(1 for u in users if u.status != "active"),
        },
        "sessions": {
            "live": len(live_sessions),
            "distinctUsers": len(distinct_live),
        },
        "activity": [
            {"date": d, "logins": logins_by_day[d], "created": created_by_day[d]} for d in days_list
        ],
        "limiters": {
            "login": {"tracked": 0, "saturated": 0, "limit": 20, "windowMs": 600_000},
            "ip": {"tracked": 0, "saturated": 0, "limit": 120, "windowMs": 600_000},
            "apply": {"tracked": 0, "saturated": 0, "limit": 10, "windowMs": 3_600_000},
            "backend": "postgresql",
            "available": True,
        },
        "learning": {
            "available": total_attempts > 0,
            "attempts": total_attempts,
            "correct": total_correct,
            "wrong": total_wrong,
            "nodes": [{"knowledgeId": k, **v} for k, v in by_k.items()],
            "days": 30,
        },
    }


@admin_router.get("/devices")
async def admin_list_devices(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    schoolId: str | None = None,
    q: str | None = None,
) -> dict[str, list[dict[str, Any]]]:
    _require_admin(actor)
    stmt = select(AuthDevice).order_by(AuthDevice.last_seen_at.desc())
    if actor.role != "SUPER_ADMIN":
        stmt = stmt.where(AuthDevice.school_id == actor.school_id)
    elif schoolId:
        stmt = stmt.where(AuthDevice.school_id == schoolId)
    async with db_from(request).sessions() as session:
        devices = list((await session.scalars(stmt.limit(200))).all())
        revs = list((await session.scalars(select(AuthDeviceRevocation))).all())
    rev_global = {r.device_id for r in revs if r.scope == "*"}
    rev_scoped = {(r.scope, r.device_id) for r in revs}
    ql = q.lower() if q else ""
    return {
        "devices": [
            {
                "id": d.id,
                "deviceId": d.device_id,
                "primaryUserKey": d.primary_user_key,
                "schoolId": d.school_id,
                "username": d.username,
                "platform": d.platform,
                "appVersion": d.app_version,
                "firstSeenAt": iso_utc(d.first_seen_at),
                "lastSeenAt": iso_utc(d.last_seen_at),
                "seenCount": d.seen_count,
                "revoked": d.device_id in rev_global or (d.school_id, d.device_id) in rev_scoped,
                "revokedGlobally": d.device_id in rev_global,
            }
            for d in devices
            if not ql or ql in d.username.lower() or ql in d.device_id.lower()
        ],
        "risk": [],
    }


@admin_router.post("/devices/{device_id}/revoked")
async def admin_set_device_revoked(
    device_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_admin(actor)
    body = await request.json()
    revoked = bool((body or {}).get("revoked", True)) if isinstance(body, dict) else True
    scope = "*" if actor.role == "SUPER_ADMIN" else actor.school_id
    pk = f"{scope}|{device_id}"[:260]
    async with db_from(request).sessions() as session:
        async with session.begin():
            existing = await session.get(AuthDeviceRevocation, pk)
            if revoked and existing is None:
                session.add(
                    AuthDeviceRevocation(
                        id=pk,
                        scope=scope,
                        device_id=device_id,
                        revoked_by=actor.owner_key,
                        created_at=datetime.now(UTC),
                    )
                )
            elif not revoked and existing is not None:
                await session.delete(existing)
            await _write_audit(
                session, actor, "device.revoked", device_id, {"revoked": revoked, "scope": scope}
            )
    return {"ok": True, "deviceId": device_id, "scope": scope}


# ---------------------------------------------------------------------------
# 3. /physicsos/admin/moderation/* Endpoints
# ---------------------------------------------------------------------------


def _require_moderation_cookie(request: Request) -> None:
    if "authorization" in request.headers or not request.cookies.get(SESSION_COOKIE_NAME):
        raise ApiError("UNAUTHENTICATED", 401, "审核接口仅接受有效的浏览器登录会话。")


async def _moderation_reader(request: Request) -> Actor:
    _require_moderation_cookie(request)
    actor = await current_actor(request)
    _require_super_admin(actor)
    return actor


async def _moderation_writer(request: Request) -> Actor:
    _require_moderation_cookie(request)
    actor = await require_cookie_writer(request)
    _require_super_admin(actor)
    return actor


async def _moderation_json(request: Request) -> dict[str, Any]:
    if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "application/json":
        raise ApiError("BAD_REQUEST", 400, "请求必须使用 application/json。")
    try:
        body = await request.json()
    except (JSONDecodeError, UnicodeDecodeError):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象。") from None
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象。")
    return body


ModerationReader = Annotated[Actor, Depends(_moderation_reader)]
ModerationWriter = Annotated[Actor, Depends(_moderation_writer)]


@admin_router.get("/moderation/settings", response_model_exclude_none=True)
async def get_moderation_settings(request: Request, actor: ModerationReader) -> ModerationSettingsResponse:
    async with db_from(request).sessions() as session:
        row = await session.get(ModerationSettings, "settings")
    try:
        return ModerationSettingsResponse.model_validate(
            {
                "version": row.version if row else 1,
                "enabled": row.enabled if row else False,
                "updatedAt": iso_utc(row.updated_at) if row else "1970-01-01T00:00:00Z",
                "captureFailures": row.capture_failures if row else 0,
                "lastCaptureFailure": row.last_capture_failure if row else None,
                "capabilities": MODERATION_CAPABILITIES,
            },
            strict=True,
        )
    except ValidationError:
        raise ApiError("MODERATION_SETTINGS_INVALID", 500, "历史审核设置格式无效。") from None


@admin_router.post(
    "/moderation/settings",
    response_model_exclude_none=True,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": ModerationSettingsInput.model_json_schema()}},
        },
    },
)
async def update_moderation_settings(request: Request, actor: ModerationWriter) -> ModerationSettingsResponse:
    body = await _moderation_json(request)
    try:
        patch = ModerationSettingsInput.model_validate(body, strict=True)
    except ValidationError:
        raise ApiError("BAD_REQUEST", 400, "自动审查设置或版本无效。") from None
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(ModerationSettings, "settings", with_for_update=True)
            current_version = row.version if row is not None else 1
            if patch.version != current_version:
                raise ApiError("VERSION_CONFLICT", 409, "自动审查设置已更新，请刷新后重试。")
            if row is None:
                row = ModerationSettings(
                    id="settings", version=current_version, enabled=False,
                    capture_failures=0, updated_at=now,
                )
                session.add(row)
                await session.flush()
            row.enabled = patch.enabled
            row.version += 1
            row.updated_at = now
            if patch.enabled:
                # Enabling starts at the current end of the ledger. Explicit backfill is separate.
                await initialize_capture_cursor(session)
            await _write_audit(
                session, actor, "moderation.settings", "settings", {"enabled": patch.enabled}
            )
            result = ModerationSettingsResponse.model_validate(
                {
                    "version": row.version,
                    "enabled": row.enabled,
                    "updatedAt": iso_utc(row.updated_at),
                    "captureFailures": row.capture_failures,
                    "lastCaptureFailure": row.last_capture_failure,
                    "capabilities": MODERATION_CAPABILITIES,
                },
                strict=True,
            )
    return result


@admin_router.get("/moderation/cases", response_model_exclude_none=True)
async def list_moderation_cases(
    request: Request,
    actor: ModerationReader,
    status: ModerationStatus | None = None,
    page: Annotated[int, Query(ge=1, le=1_000_000)] = 1,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> ModerationPageResponse:
    effective_status = effective_case_status()
    stmt = select(ModerationCase, effective_status).order_by(
        ModerationCase.created_at.desc(), ModerationCase.id.asc()
    )
    cnt_stmt = select(func.count()).select_from(ModerationCase)
    if status is not None:
        stmt = stmt.where(effective_status == status)
        cnt_stmt = cnt_stmt.where(effective_status == status)
    async with db_from(request).sessions() as session:
        total = int((await session.scalar(cnt_stmt)) or 0)
        rows = (await session.execute(stmt.offset((page - 1) * limit).limit(limit))).all()
        accounts = await load_account_statuses(session, [row for row, _status in rows])
    return ModerationPageResponse(
        total=total, page=page, limit=limit,
        cases=[project_case(row, row_status, accounts) for row, row_status in rows],
    )


@admin_router.get("/moderation/cases/{case_id}", response_model_exclude_none=True)
async def get_moderation_case(
    case_id: str, request: Request, actor: ModerationReader
) -> ModerationCaseResponse:
    async with db_from(request).sessions() as session:
        result = await session.execute(
            select(ModerationCase, effective_case_status()).where(ModerationCase.id == case_id)
        )
        found = result.one_or_none()
        if found is None:
            raise ApiError("NOT_FOUND", 404, "审核工单不存在")
        row, status = found
        accounts = await load_account_statuses(session, [row])
    return project_case(row, status, accounts)


@admin_router.post(
    "/moderation/cases/{case_id}/decision",
    response_model_exclude_none=True,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": ModerationDecisionInput.model_json_schema()}},
        },
    },
)
async def decide_moderation_case(
    case_id: str, request: Request, actor: ModerationWriter
) -> ModerationCaseResponse:
    body = await _moderation_json(request)
    try:
        decision = ModerationDecisionInput.model_validate(body, strict=True)
    except ValidationError:
        raise ApiError("BAD_REQUEST", 400, "审核结论、版本或理由无效。") from None
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(ModerationCase, case_id, with_for_update=True)
            if row is None:
                raise ApiError("NOT_FOUND", 404, "审核工单不存在")
            if row.version != decision.version:
                raise ApiError("VERSION_CONFLICT", 409, "审核记录已更新，请刷新后重试。")
            saved = case_payload(row)
            if saved.get("decision") is not None or row.status in {"resolved", "dismissed", "banned"}:
                raise ApiError("DECISION_FINAL", 409, "该记录已有人工决定。")

            now = datetime.now(UTC)
            final_status = "dismissed" if decision.decision == "dismiss" else "banned"
            target_user: AuthUser | None = None
            if decision.decision == "ban":
                target_user = await session.scalar(
                    select(AuthUser)
                    .where(AuthUser.owner_key == row.owner_key, AuthUser.id == row.user_id)
                    .with_for_update()
                )
                if target_user is None:
                    raise ApiError("ACCOUNT_NOT_FOUND", 409, "该审核记录对应的账号不存在。")
                if target_user.owner_key == actor.owner_key or target_user.role == "SUPER_ADMIN":
                    raise ApiError("FORBIDDEN", 403, "不能通过审核队列封禁当前账号或超级管理员。")

            payload = {
                **saved,
                "status": final_status,
                "version": row.version + 1,
                "updatedAt": iso_utc(now),
                "decision": {
                    "decision": decision.decision,
                    "reason": decision.reason,
                    "actorKey": actor.owner_key,
                    "decidedAt": iso_utc(now),
                },
            }
            updated = await session.scalar(
                update(ModerationCase)
                .where(ModerationCase.id == case_id, ModerationCase.version == decision.version)
                .values(status=final_status, version=row.version + 1, updated_at=now, payload_json=payload)
                .returning(ModerationCase)
                .execution_options(populate_existing=True)
            )
            if updated is None:
                raise ApiError("VERSION_CONFLICT", 409, "审核记录已更新，请刷新后重试。")

            if target_user is not None:
                target_user.status = "disabled"
                target_user.credential_version += 1
                target_user.updated_at = now
                active_runs = list(
                    (
                        await session.scalars(
                            select(AgentRun)
                            .where(
                                AgentRun.account_id == target_user.id,
                                AgentRun.owner_key == target_user.owner_key,
                                AgentRun.school_id == target_user.school_id,
                                AgentRun.status.in_(
                                    [RunStatus.QUEUED.value, RunStatus.RUNNING.value, RunStatus.WAITING.value]
                                ),
                            )
                            .with_for_update()
                        )
                    ).all()
                )
                run_repository = RunRepository(session)
                for run in active_runs:
                    run_session = await session.get(AgentSession, run.session_id, with_for_update=True)
                    if run_session is not None:
                        await run_repository._cancel_locked(run_session, run)

            projected = project_case(updated, final_status, await load_account_statuses(session, [updated]))
            await _write_audit(
                session,
                actor,
                "moderation.dismiss" if decision.decision == "dismiss" else "moderation.ban",
                case_id,
                {
                    "caseId": case_id,
                    "action": decision.decision,
                    "category": projected.review.category if projected.review else "none",
                    **({"targetUser": updated.user_id} if decision.decision == "ban" else {}),
                },
            )
    return projected


@admin_router.post(
    "/moderation/cases/{case_id}/retry",
    response_model_exclude_none=True,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": ModerationRetryInput.model_json_schema()}},
        },
    },
)
async def retry_moderation_case(
    case_id: str, request: Request, actor: ModerationWriter
) -> ModerationCaseResponse:
    body = await _moderation_json(request)
    try:
        retry = ModerationRetryInput.model_validate(body, strict=True)
    except ValidationError:
        raise ApiError("BAD_REQUEST", 400, "重试版本无效。") from None
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(ModerationCase, case_id, with_for_update=True)
            if row is None:
                raise ApiError("NOT_FOUND", 404, "审核工单不存在")
            if row.version != retry.version:
                raise ApiError("VERSION_CONFLICT", 409, "审核记录已更新，请刷新后重试。")
            payload = dict(case_payload(row))
            if payload.get("decision") is not None or row.status in {"resolved", "dismissed", "banned"}:
                raise ApiError("DECISION_FINAL", 409, "该记录已有人工决定。")
            if row.status in {"pending", "reviewing"}:
                raise ApiError("REVIEW_IN_PROGRESS", 409, "AI 审查已在进行或等待执行。")
            now = datetime.now(UTC)
            raw_attempt = payload.get("reviewAttempt")
            attempt = raw_attempt if type(raw_attempt) is int else 1
            payload["reviewAttempt"] = min(attempt + 1, 1_000_000)
            if payload.get("review") is not None:
                payload["previousReview"] = payload["review"]
            payload.pop("review", None)
            payload.pop("error", None)
            row.payload_json = payload
            row.status = "pending"
            row.version += 1
            row.updated_at = now
            projected = project_case(row, row.status, await load_account_statuses(session, [row]))
            await _write_audit(
                session, actor, "moderation.retry", case_id,
                {"caseId": case_id, "attempt": payload["reviewAttempt"]},
            )
    return projected


@admin_router.post(
    "/moderation/scan",
    response_model_exclude_none=True,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": ModerationEmptyInput.model_json_schema()}},
        },
    },
)
async def scan_moderation(request: Request, actor: ModerationWriter) -> ModerationScanResponse:
    body = await _moderation_json(request)
    if body:
        raise ApiError("BAD_REQUEST", 400, "历史补扫不接受额外参数。")
    async with db_from(request).sessions() as session:
        async with session.begin():
            scanned, captured = await scan_recent_user_messages(session)
            await _write_audit(
                session, actor, "moderation.scan", "recent-user-messages",
                {"scanned": scanned, "captured": captured},
            )
    return ModerationScanResponse(scanned=scanned, captured=captured)
