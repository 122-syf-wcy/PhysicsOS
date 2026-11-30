from __future__ import annotations

import hashlib
from datetime import UTC, datetime

from fastapi import HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.core.db import Database
from physicsos_api.identity.models import (
    AuthAccountDeletion,
    AuthApiToken,
    AuthSchool,
    AuthSession,
    AuthUser,
)
from physicsos_api.schemas import Actor
from physicsos_api.teaching.common import as_utc

SESSION_COOKIE_NAME = "physicsos_session"


def sha256_hex(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class NativeIdentityProvider:
    """Zero-Harness PostgreSQL identity provider compatible with existing cookies & pso_* tokens."""

    def __init__(self, database: Database) -> None:
        self._db = database

    async def resolve(self, request: Request) -> Actor:
        auth_header = request.headers.get("authorization")
        cookie_token = request.cookies.get(SESSION_COOKIE_NAME)
        now = datetime.now(UTC)

        async with self._db.sessions() as session:
            # 1. Explicit Bearer API token fails closed (never falls back to cookie)
            if auth_header is not None:
                if auth_header.lower().startswith("bearer "):
                    raw_tok = auth_header[7:].strip()
                    if raw_tok:
                        th = sha256_hex(raw_tok)
                        tok = await session.get(AuthApiToken, th)
                        if (
                            tok is not None
                            and tok.revoked_at is None
                            and (tok.expires_at is None or as_utc(tok.expires_at) > now)
                        ):
                            return await self._load_active_actor(
                                session,
                                owner_key=tok.owner_key,
                                cred_ver=tok.credential_version,
                                school_cred_ver=tok.school_credential_version,
                            )
                raise HTTPException(status_code=401, detail="invalid bearer credential")

            # 2. Cookie session resolution (primary browser credential)
            if cookie_token:
                th = sha256_hex(cookie_token)
                sess = await session.get(AuthSession, th)
                if sess is not None and sess.revoked_at is None and as_utc(sess.expires_at) > now:
                    return await self._load_active_actor(
                        session,
                        owner_key=sess.owner_key,
                        cred_ver=sess.credential_version,
                        school_cred_ver=sess.school_credential_version,
                    )

        raise HTTPException(status_code=401, detail="authentication required")

    async def _load_active_actor(
        self,
        session: AsyncSession,
        *,
        owner_key: str,
        cred_ver: int,
        school_cred_ver: int,
    ) -> Actor:
        user = await session.get(AuthUser, owner_key)
        if user is None or user.status != "active" or user.credential_version != cred_ver:
            raise HTTPException(status_code=401, detail="session invalidated")
        school = await session.get(AuthSchool, user.school_id)
        if school is None or school.status != "active" or school.credential_version != school_cred_ver:
            raise HTTPException(status_code=401, detail="school inactive")
        deletion = (
            await session.scalars(
                select(AuthAccountDeletion).where(AuthAccountDeletion.owner_key == owner_key).limit(1)
            )
        ).first()
        if deletion is not None:
            raise HTTPException(status_code=401, detail="account erased")
        return Actor(
            account_id=user.id,
            owner_key=user.owner_key,
            school_id=user.school_id,
            username=user.username,
            role=user.role,
        )

    async def is_owner_active(self, actor: Actor) -> bool:
        try:
            async with self._db.sessions() as session:
                user = await session.get(AuthUser, actor.owner_key)
                if (user is None or user.status != "active" or user.id != actor.account_id
                        or user.school_id != actor.school_id or user.role != actor.role):
                    return False
                school = await session.get(AuthSchool, user.school_id)
                if school is None or school.status != "active":
                    return False
                deletion = (
                    await session.scalars(
                        select(AuthAccountDeletion)
                        .where(AuthAccountDeletion.owner_key == actor.owner_key)
                        .limit(1)
                    )
                ).first()
                return deletion is None
        except Exception:
            return False

    async def close(self) -> None:
        return None


async def current_actor(request: Request) -> Actor:
    provider: NativeIdentityProvider | None = getattr(request.app.state, "auth_provider", None)
    if provider is None:
        raise HTTPException(status_code=503, detail="identity service unavailable")
    return await provider.resolve(request)
