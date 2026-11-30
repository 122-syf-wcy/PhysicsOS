from __future__ import annotations

import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.crypto import hash_password, totp_code
from physicsos_api.db.base import Base
from physicsos_api.db.models import AgentSession
from physicsos_api.identity.models import (
    AuthAccountDeletion,
    AuthSchool,
    AuthSession,
    AuthUser,
    ModerationCase,
)
from physicsos_api.identity.provider import SESSION_COOKIE_NAME, NativeIdentityProvider, sha256_hex
from physicsos_api.teaching.models import CanvasHead, CoursewareDeck, LearningAttempt, Whiteboard


class _TestDb:
    def __init__(self, url: str) -> None:
        self._is_sqlite = url.startswith("sqlite")
        self.engine = create_async_engine(
            url,
            execution_options={"schema_translate_map": {"physicsos_product": None}}
            if self._is_sqlite
            else {},
        )
        self._factory = async_sessionmaker(self.engine, expire_on_commit=False)

    async def init(self) -> None:
        if self._is_sqlite:
            async with self.engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)

    @asynccontextmanager
    async def sessions(self) -> AsyncIterator[AsyncSession]:
        async with self._factory() as session:
            yield session

    async def ping(self) -> bool:
        return True

    async def close(self) -> None:
        await self.engine.dispose()


class _DummyPhysics:
    enabled = True

    async def capabilities(self) -> dict[str, object]:
        return {"ok": True}

    async def close(self) -> None:
        return None


def _make_settings(tmp_path: Path) -> Settings:
    return Settings(
        environment="test",
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'p7.db'}",
        blob_storage_dir=tmp_path / "blobs",
        physics_runtime_url=None,
        physics_runtime_token=None,
        physics_runtime_token_file=None,
        require_physics_runtime=False,
        model_pool_secret="test-pool-secret-at-least-32-characters-long",
        trusted_hosts=("testserver", "localhost", "127.0.0.1"),
    )


async def _seed_school_and_admin(db: _TestDb) -> tuple[str, str]:
    now = datetime.now(UTC)
    school_id = "sch_p7_gzu"
    admin_ok = f"{school_id}:superadmin"
    async with db.sessions() as session:
        async with session.begin():
            if not db._is_sqlite:
                await session.execute(delete(AuthSession))
                await session.execute(delete(AuthAccountDeletion))
                await session.execute(delete(ModerationCase))
                await session.execute(delete(AuthUser).where(AuthUser.school_id.like("sch_p7_%")))
                await session.execute(delete(AuthSchool).where(AuthSchool.id.like("sch_p7_%")))
            await session.merge(
                AuthSchool(
                    id=school_id,
                    name="贵州大学物理学院",
                    short_name="贵大物理",
                    city="贵阳市",
                    status="active",
                    credential_version=0,
                    created_at=now,
                    updated_at=now,
                )
            )
            await session.merge(
                AuthUser(
                    owner_key=admin_ok,
                    id="usr_p7_super",
                    school_id=school_id,
                    username="superadmin",
                    password_hash=hash_password("SuperPass123!"),
                    credential_version=0,
                    display_name="平台超管",
                    role="SUPER_ADMIN",
                    status="active",
                    email="admin@example.edu.cn",
                    created_at=now,
                    updated_at=now,
                )
            )
    return school_id, admin_ok


@pytest.mark.asyncio
async def test_p7_zero_logout_cookie_login_totp_tokens_reset_admin_moderation_and_erasure(
    tmp_path: Path,
) -> None:
    pg_url = os.environ.get("PHYSICSOS_TEST_POSTGRES_URL")
    db = _TestDb(pg_url or f"sqlite+aiosqlite:///{tmp_path / 'p7.db'}")
    await db.init()
    school_id, admin_ok = await _seed_school_and_admin(db)

    provider = NativeIdentityProvider(db)  # type: ignore[arg-type]
    app = create_app(
        _make_settings(tmp_path),
        database=db,  # type: ignore[arg-type]
        auth_provider=provider,
        physics_runtime=_DummyPhysics(),
    )
    transport = httpx.ASGITransport(app=app)

    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            # 1. Zero-logout cookie migration check: insert legacy-compatible session keyed by sha256(raw)
            migrated_raw_cookie = "legacy-cookie-token-zero-logout-0123456789abcdef"
            now = datetime.now(UTC)
            async with db.sessions() as session:
                async with session.begin():
                    session.add(
                        AuthSession(
                            token_hash=sha256_hex(migrated_raw_cookie),
                            id="sess_migrated_legacy",
                            user_id="usr_p7_super",
                            owner_key=admin_ok,
                            school_id=school_id,
                            username="superadmin",
                            remember=True,
                            credential_version=0,
                            school_credential_version=0,
                            created_at=now,
                            expires_at=now + timedelta(days=7),
                        )
                    )
            r = await client.get(
                "/physicsos/auth/me",
                headers={"Cookie": f"{SESSION_COOKIE_NAME}={migrated_raw_cookie}"},
            )
            assert r.status_code == 200
            me_user: dict[str, Any] = r.json()["user"]
            assert me_user["username"] == "superadmin"
            assert me_user["role"] == "SUPER_ADMIN"
            assert me_user["schoolShortName"] == "贵大物理"

            # Unauthenticated /me returns 401
            r = await client.get("/physicsos/auth/me")
            assert r.status_code == 401

            # Public school search
            r = await client.get("/physicsos/auth/schools", params={"q": "贵州"})
            assert r.status_code == 200
            assert any(s["id"] == school_id for s in r.json()["schools"])

            # 2. Student registration against active school -> 201 + HttpOnly cookie
            r = await client.post(
                "/physicsos/auth/register",
                json={
                    "schoolId": school_id,
                    "username": "stu_alice",
                    "displayName": "张爱丽",
                    "password": "StudentPass123!",
                    "email": "alice@example.edu.cn",
                },
            )
            assert r.status_code == 201
            assert r.json()["user"]["role"] == "STUDENT"
            stu_cookie = r.cookies.get(SESSION_COOKIE_NAME)
            assert stu_cookie

            # Student blocked from admin endpoints (403)
            r = await client.get(
                "/physicsos/admin/dashboard",
                headers={"Cookie": f"{SESSION_COOKIE_NAME}={stu_cookie}"},
            )
            assert r.status_code == 403

            # 3. TOTP setup -> verify -> 2FA login -> disable
            r = await client.post(
                "/physicsos/auth/totp/setup",
                headers={"Cookie": f"{SESSION_COOKIE_NAME}={stu_cookie}"},
            )
            assert r.status_code == 200
            totp_secret = r.json()["secret"]
            r = await client.post(
                "/physicsos/auth/totp/verify",
                headers={"Cookie": f"{SESSION_COOKIE_NAME}={stu_cookie}"},
                json={"code": totp_code(totp_secret)},
            )
            assert r.status_code == 200
            recovery_codes = r.json()["recoveryCodes"]
            assert len(recovery_codes) == 8

            # Login now requires 2FA
            r = await client.post(
                "/physicsos/auth/login",
                json={
                    "schoolId": school_id,
                    "username": "stu_alice",
                    "password": "StudentPass123!",
                    "rememberDevice": True,
                },
            )
            assert r.status_code == 200
            assert r.json()["totpRequired"] is True
            ch_tok = r.json()["challengeToken"]

            # Complete 2FA using recovery code
            r = await client.post(
                "/physicsos/auth/login/2fa",
                json={"challengeToken": ch_tok, "code": recovery_codes[0]},
            )
            assert r.status_code == 200
            assert r.json()["user"]["username"] == "stu_alice"
            stu_cookie2 = r.cookies.get(SESSION_COOKIE_NAME)
            assert stu_cookie2

            # Disable TOTP
            r = await client.post(
                "/physicsos/auth/totp/disable",
                headers={"Cookie": f"{SESSION_COOKIE_NAME}={stu_cookie2}"},
                json={"password": "StudentPass123!", "code": totp_code(totp_secret)},
            )
            assert r.status_code == 200

            # 4. Personal API token (pso_*) create -> bearer auth -> revoke -> 401
            r = await client.post(
                "/physicsos/auth/tokens",
                headers={"Cookie": f"{SESSION_COOKIE_NAME}={stu_cookie2}"},
                json={"name": "Lab Script", "scope": "write"},
            )
            assert r.status_code == 201
            api_tok = r.json()["token"]
            tok_id = r.json()["id"]
            assert api_tok.startswith("pso_")

            r = await client.get(
                "/physicsos/auth/me",
                headers={"Authorization": f"Bearer {api_tok}"},
            )
            assert r.status_code == 200
            assert r.json()["user"]["username"] == "stu_alice"

            r = await client.delete(
                f"/physicsos/auth/tokens/{tok_id}",
                headers={"Cookie": f"{SESSION_COOKIE_NAME}={stu_cookie2}"},
            )
            assert r.status_code == 200
            r = await client.get(
                "/physicsos/auth/me",
                headers={"Authorization": f"Bearer {api_tok}"},
            )
            assert r.status_code == 401

            # 5. Password forgot -> admin issue -> reset -> old cookie invalidated
            r = await client.post(
                "/physicsos/auth/password/forgot",
                json={"schoolId": school_id, "username": "stu_alice"},
            )
            assert r.status_code == 200

            admin_hdr = {"Cookie": f"{SESSION_COOKIE_NAME}={migrated_raw_cookie}"}
            r = await client.get("/physicsos/admin/password-resets", headers=admin_hdr)
            assert r.status_code == 200
            req_id = r.json()["requests"][0]["id"]

            r = await client.post(f"/physicsos/admin/password-resets/{req_id}/issue", headers=admin_hdr)
            assert r.status_code == 200
            reset_tok = r.json()["token"]

            r = await client.post(
                "/physicsos/auth/password/reset",
                json={"token": reset_tok, "newPassword": "NewStudentPass456!"},
            )
            assert r.status_code == 200

            # Old cookie must be immediately rejected (credential_version bumped)
            r = await client.get(
                "/physicsos/auth/me",
                headers={"Cookie": f"{SESSION_COOKIE_NAME}={stu_cookie2}"},
            )
            assert r.status_code == 401

            # Login with new password succeeds
            r = await client.post(
                "/physicsos/auth/login",
                json={
                    "schoolId": school_id,
                    "username": "stu_alice",
                    "password": "NewStudentPass456!",
                    "rememberDevice": False,
                },
            )
            assert r.status_code == 200
            stu_cookie3 = r.cookies.get(SESSION_COOKIE_NAME)
            assert stu_cookie3

            # 6. Pending school registration -> SUPER_ADMIN approve materializes account
            r = await client.post(
                "/physicsos/auth/register",
                json={
                    "schoolName": "贵阳新实验中学",
                    "username": "bob_new",
                    "displayName": "李博",
                    "password": "BobPassword123!",
                    "email": "bob@example.edu.cn",
                },
            )
            assert r.status_code == 202
            sreq_id = r.json()["pending"]["requestId"]

            r = await client.post(
                f"/physicsos/admin/school-requests/{sreq_id}/approve",
                headers=admin_hdr,
                json={},
            )
            assert r.status_code == 200
            assert len(r.json()["activated"]) == 1

            r = await client.post(
                "/physicsos/auth/login",
                json={"username": "bob_new", "password": "BobPassword123!", "rememberDevice": False},
            )
            assert r.status_code == 200

            # 7. Admin dashboard, audit, devices, moderation
            r = await client.get("/physicsos/admin/dashboard", headers=admin_hdr)
            assert r.status_code == 200
            dash = r.json()
            assert dash["schools"]["active"] >= 2
            assert dash["users"]["total"] >= 3
            assert dash["sessions"]["live"] >= 2
            assert len(dash["activity"]) == 14

            historical_settings = await client.get("/physicsos/admin/moderation/settings", headers=admin_hdr)
            assert historical_settings.status_code == 200
            assert historical_settings.json()["capabilities"]["automaticReview"] is False
            r = await client.post(
                "/physicsos/admin/moderation/settings",
                headers={**admin_hdr, "origin": "http://testserver", "sec-fetch-site": "same-origin"},
                json={"version": historical_settings.json()["version"], "enabled": True},
            )
            assert r.status_code == 503
            assert r.json()["error"]["code"] == "AUTOMATIC_REVIEW_UNAVAILABLE"
            r = await client.get("/physicsos/admin/moderation/settings", headers=admin_hdr)
            assert r.json() == historical_settings.json()

            # 8. Cross-domain account deletion erases user data & revokes session
            stu_owner = f"{school_id}:stu_alice"
            async with db.sessions() as session:
                async with session.begin():
                    session.add(
                        AgentSession(
                            id="sess_erase_1",
                            account_id="usr_alice",
                            owner_key=stu_owner,
                            school_id=school_id,
                            title="To erase",
                        )
                    )
                    session.add(
                        LearningAttempt(
                            id="att_erase_1",
                            owner_key=stu_owner,
                            school_id=school_id,
                            attempt_id="a1",
                            question_id="q1",
                            self_check_id="sc1",
                            answer_id="ans1",
                            correct=True,
                            at=now,
                            updated_at=now,
                        )
                    )
                    session.add(
                        CanvasHead(
                            id="cv_erase_1",
                            owner_key=stu_owner,
                            school_id=school_id,
                            canvas_id="c1",
                            title="Canvas",
                            manifest_digest="0" * 64,
                            created_at=now,
                            updated_at=now,
                        )
                    )
                    session.add(
                        Whiteboard(
                            id="wb_erase_1",
                            owner_key=stu_owner,
                            school_id=school_id,
                            board_id="b1",
                            title="WB",
                            document_digest="0" * 64,
                            updated_at=now,
                        )
                    )
                    session.add(
                        CoursewareDeck(
                            id="cw_erase_1",
                            owner_key=stu_owner,
                            school_id=school_id,
                            title="CW",
                            active_version_id="v1",
                            created_at=now,
                            updated_at=now,
                        )
                    )

            r = await client.post(
                "/physicsos/auth/account/delete",
                headers={"Cookie": f"{SESSION_COOKIE_NAME}={stu_cookie3}"},
            )
            assert r.status_code == 200
            assert r.json()["status"] == "completed"

            # Deleted session rejected immediately
            r = await client.get(
                "/physicsos/auth/me",
                headers={"Cookie": f"{SESSION_COOKIE_NAME}={stu_cookie3}"},
            )
            assert r.status_code == 401

            # Verify cross-domain rows are gone
            async with db.sessions() as session:
                assert await session.get(AgentSession, "sess_erase_1") is None
                assert await session.get(LearningAttempt, "att_erase_1") is None
                assert await session.get(CanvasHead, "cv_erase_1") is None
                assert await session.get(Whiteboard, "wb_erase_1") is None
                assert await session.get(CoursewareDeck, "cw_erase_1") is None
                del_rows = list(
                    (
                        await session.scalars(
                            select(AuthAccountDeletion).where(AuthAccountDeletion.owner_key == stu_owner)
                        )
                    ).all()
                )
                assert len(del_rows) == 1
    finally:
        await db.close()
