from __future__ import annotations

from asyncio import gather
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest_asyncio
from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Base, Database
from physicsos_api.identity.models import (
    AuthAdminAudit,
    AuthApiToken,
    AuthSchool,
    AuthSession,
    AuthUser,
    ModerationCase,
    ModerationSettings,
)
from physicsos_api.identity.provider import SESSION_COOKIE_NAME, NativeIdentityProvider, sha256_hex

BASE = "/physicsos/admin/moderation"
NOW = datetime(2026, 11, 24, tzinfo=UTC)
SCHOOL = "moderation-school"
ADMIN = f"{SCHOOL}:root"
STUDENT = f"{SCHOOL}:student"
DISABLED = f"{SCHOOL}:disabled"
TOKEN = "pso_fixture_read_token"
BEARER = {"authorization": f"Bearer {TOKEN}"}
ORIGIN = {"origin": "http://testserver", "sec-fetch-site": "same-origin"}
PRINCIPALS = (
    ("root", "SUPER_ADMIN"), ("local-admin", "SCHOOL_ADMIN"), ("student", "STUDENT"), ("disabled", "STUDENT"),
)
EVIDENCE = {
    "sessionId": "session-1",
    "messageId": "message-1",
    "sessionTitle": "Evidence title",
    "text": "  <img src=x>\nEvidence text  ",
    "context": "Context\n<script>literal</script>",
    "textTruncated": True,
    "contextTruncated": False,
    "review": {
        "risk": "review", "category": "other", "severity": "low", "confidence": 0.8,
        "reason": "Historical explanation", "evidence": ["Evidence text"],
    },
    "error": "REVIEW_FAILED",
}


def cookie(username: str = "root") -> dict[str, str]:
    return {"cookie": f"{SESSION_COOKIE_NAME}=fixture-{username}"}


def case_row(
    id_: str,
    *,
    owner_key: str = STUDENT,
    user_id: str = "user-student",
    status: str = "flagged",
    created_at: datetime = NOW,
    **payload: Any,
) -> ModerationCase:
    username = owner_key.split(":")[1]
    return ModerationCase(
        id=id_, owner_key=owner_key, user_id=user_id, school_id=SCHOOL, username=username,
        version=7, status=status, created_at=created_at, updated_at=created_at,
        payload_json={
            **EVIDENCE, "id": id_, "ownerKey": owner_key, "userId": user_id, "schoolId": SCHOOL,
            "username": username, "status": status, "version": 7,
            "createdAt": created_at.isoformat(), "updatedAt": created_at.isoformat(),
            **payload,
        },
    )


@pytest_asyncio.fixture
async def moderation(tmp_path: Path) -> AsyncIterator[tuple[httpx.AsyncClient, Database]]:
    url = f"sqlite+aiosqlite:///{tmp_path / 'moderation.db'}"
    engine = create_async_engine(url, execution_options={"schema_translate_map": {"physicsos_product": None}})
    settings = Settings(environment="test", database_url=url, trusted_hosts=("testserver",))
    db = Database(settings, engine=engine)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with db.sessions() as db_session, db_session.begin():
            db_session.add(AuthSchool(id=SCHOOL, name="Test school"))
            for username, role in PRINCIPALS:
                user_id, owner_key = f"user-{username}", f"{SCHOOL}:{username}"
                db_session.add(AuthUser(
                    owner_key=owner_key, id=user_id, school_id=SCHOOL, username=username,
                    password_hash="unused", display_name=username, role=role,
                    status="disabled" if username == "disabled" else "active",
                ))
                db_session.add(AuthSession(
                    token_hash=sha256_hex(f"fixture-{username}"), id=f"session-{username}",
                    user_id=user_id, owner_key=owner_key, school_id=SCHOOL, username=username,
                    expires_at=datetime.now(UTC) + timedelta(days=1),
                ))
            db_session.add(AuthApiToken(
                token_hash=sha256_hex(TOKEN), id="token-1", user_id="user-root", owner_key=ADMIN,
                school_id=SCHOOL, username="root", name="test bearer", scope="write",
            ))
        app = create_app(settings, database=db, auth_provider=NativeIdentityProvider(db))
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            yield client, db
    finally:
        await engine.dispose()


async def test_exact_account_projection_is_batched_for_each_stably_ordered_page(moderation):
    client, db = moderation
    async with db.sessions() as session, session.begin():
        session.add_all([
            case_row("mc_d_wrong_owner", owner_key=f"{SCHOOL}:gone", accountStatus="active"),
            case_row("mc_c_reused_owner", user_id="user-previous", userId="user-student"),
            case_row("mc_b_disabled", owner_key=DISABLED, user_id="user-disabled", accountStatus="active"),
            case_row(
                "mc_a_import", ownerKey=ADMIN, username="untrusted", version=99,
                createdAt="wrong", id="wrong",
            ),
            case_row("mc_last_created", created_at=NOW + timedelta(seconds=1)),
        ])

    account_queries: list[str] = []

    def capture_query(_conn, _cursor, statement, _params, _context, _many):
        if "auth_users" in statement and " IN " in statement:
            account_queries.append(statement)

    event.listen(db.engine.sync_engine, "before_cursor_execute", capture_query)
    try:
        reply = await client.get(f"{BASE}/cases?limit=4", headers=cookie())
    finally:
        event.remove(db.engine.sync_engine, "before_cursor_execute", capture_query)
    assert reply.status_code == 200
    assert reply.headers["cache-control"] == "private, no-store"
    assert len(account_queries) == 1
    data = reply.json()
    assert (data["total"], data["page"], data["limit"]) == (5, 1, 4)
    assert [(case["id"], case["accountStatus"]) for case in data["cases"]] == [
        ("mc_last_created", "active"), ("mc_a_import", "active"),
        ("mc_b_disabled", "disabled"), ("mc_c_reused_owner", "missing"),
    ]
    second = await client.get(f"{BASE}/cases?limit=4&page=2", headers=cookie())
    assert second.json()["cases"][0]["id"] == "mc_d_wrong_owner"
    assert second.json()["cases"][0]["accountStatus"] == "missing"

    detail = await client.get(f"{BASE}/cases/mc_a_import", headers=cookie())
    assert detail.status_code == 200
    assert detail.json() == data["cases"][1]
    assert detail.json()["ownerKey"] == STUDENT and detail.json()["version"] == 7
    assert detail.json()["username"] == "student" and detail.json()["createdAt"] == "2026-11-24T00:00:00Z"
    assert {key: detail.json()[key] for key in EVIDENCE} == EVIDENCE
    async with db.sessions() as session:
        stored = await session.get(ModerationCase, "mc_a_import")
        assert stored is not None and "accountStatus" not in stored.payload_json


async def test_saved_decisions_drive_filters_and_dismiss_writes_one_locked_audit(moderation):
    client, db = moderation
    async with db.sessions() as session, session.begin():
        session.add(case_row("mc_open"))
        for action in ("dismiss", "ban"):
            session.add(case_row("mc_old_" + action, status="resolved", decision={
                "decision": action, "actorKey": ADMIN, "reason": "Stored rationale",
                "decidedAt": NOW.isoformat(),
            }))

    async def filtered(status: str) -> list[str]:
        response = await client.get(f"{BASE}/cases", headers=cookie(), params={"status": status, "limit": 1})
        assert response.status_code == 200
        data = response.json()
        assert all(row["status"] == status for row in data["cases"])
        return [row["id"] for row in data["cases"]]

    assert await filtered("flagged") == ["mc_open"]
    assert await filtered("dismissed") == ["mc_old_dismiss"]
    assert await filtered("banned") == ["mc_old_ban"]
    historical_ban = await client.get(f"{BASE}/cases/mc_old_ban", headers=cookie())
    assert historical_ban.json()["decision"]["decision"] == "ban"
    assert historical_ban.json()["accountStatus"] == "active"

    async def dismiss(reason: str, case_id: str = "mc_open", version: int = 7) -> httpx.Response:
        return await client.post(
            f"{BASE}/cases/{case_id}/decision", headers={**cookie(), **ORIGIN},
            json={"version": version, "decision": "dismiss", "reason": reason},
        )

    final = await dismiss("Cannot replace an imported decision", case_id="mc_old_ban")
    assert final.status_code == 409 and final.json()["error"]["code"] == "DECISION_FINAL"
    first, second = await gather(dismiss("  First rationale  "), dismiss("  Second rationale  "))
    assert sorted([first.status_code, second.status_code]) == [200, 409]
    saved, stale = (first, second) if first.is_success else (second, first)
    assert stale.json()["error"]["code"] == "VERSION_CONFLICT"
    data = saved.json()
    assert (data["status"], data["version"], data["accountStatus"]) == ("dismissed", 8, "active")
    assert data["decision"]["reason"] in {"First rationale", "Second rationale"}
    assert data["decision"]["actorKey"] == ADMIN
    assert {key: data[key] for key in EVIDENCE} == EVIDENCE
    detail = await client.get(f"{BASE}/cases/mc_open", headers=cookie())
    assert detail.json() == data
    assert await filtered("flagged") == []
    dismissed = await client.get(f"{BASE}/cases?status=dismissed&limit=1&page=2", headers=cookie())
    assert dismissed.json()["total"] == 2 and dismissed.json()["cases"][0]["id"] == "mc_open"

    async with db.sessions() as session:
        row = await session.get(ModerationCase, "mc_open")
        assert row is not None and (row.status, row.version) == ("dismissed", 8)
        assert {key: row.payload_json[key] for key in EVIDENCE} == EVIDENCE
        log = (await session.scalars(select(AuthAdminAudit))).one()
        assert (log.actor_key, log.action, log.target) == (ADMIN, "moderation.dismiss", "mc_open")
        assert log.detail_json == {"caseId": "mc_open", "action": "dismiss", "category": "other"}


async def test_moderation_is_super_admin_cookie_only_and_checks_origin_and_json(moderation):
    client, _db = moderation
    assert (await client.get("/physicsos/auth/me", headers=BEARER)).json()["user"]["role"] == "SUPER_ADMIN"

    requests = [
        ("GET", "/cases"), ("GET", "/cases/id"), ("GET", "/settings"), ("POST", "/settings"),
        ("POST", "/cases/id/decision"), ("POST", "/cases/id/retry"), ("POST", "/scan"),
    ]
    for method, path in requests:
        for headers, status in [({}, 401), (BEARER, 401), ({**cookie(), **BEARER}, 401),
                                (cookie("local-admin"), 403), (cookie("student"), 403)]:
            denied = await client.request(method, BASE + path, headers={**headers, **ORIGIN}, json={})
            assert denied.status_code == status, (method, path)
            assert denied.headers["cache-control"] == "private, no-store"

    invalid_origins = (
        {}, {**ORIGIN, "origin": "https://foreign.example"}, {**ORIGIN, "sec-fetch-site": "cross-site"},
    )
    invalid_bodies = (("text/plain", "{}"), ("application/json", "{"), ("application/json", "[]"))
    for path in ("/settings", "/cases/id/decision", "/cases/id/retry", "/scan"):
        for origin in invalid_origins:
            denied = await client.post(BASE + path, headers={**cookie(), **origin}, json={})
            assert denied.status_code == 403
        for media_type, content in invalid_bodies:
            denied = await client.post(
                BASE + path, headers={**cookie(), **ORIGIN, "content-type": media_type}, content=content,
            )
            assert denied.status_code == 400 and denied.json()["error"]["code"] == "BAD_REQUEST"

    valid = {"version": 7, "decision": "dismiss", "reason": "Valid"}
    for invalid in (
        {"version": True}, {"version": "7"}, {"version": None}, {"reason": "  "}, {"reason": 5},
        {"reason": "x" * 2_001}, {"reason": "bad\x00reason"}, {"ownerKey": ADMIN}, {"decision": "allow"},
    ):
        denied = await client.post(
            f"{BASE}/cases/id/decision", headers={**cookie(), **ORIGIN}, json={**valid, **invalid},
        )
        assert denied.status_code == 400 and denied.json()["error"]["code"] == "BAD_REQUEST"
    absent = await client.post(f"{BASE}/cases/id/decision", headers={**cookie(), **ORIGIN}, json=valid)
    assert absent.status_code == 404


async def test_unavailable_actions_preserve_case_account_settings_and_audit(moderation):
    client, db = moderation
    async with db.sessions() as session, session.begin():
        session.add(case_row("mc_open"))
        session.add(ModerationSettings(
            id="settings", version=8, enabled=True, capture_failures=2,
            last_capture_failure="CAPTURE_CAPACITY", updated_at=NOW,
        ))
    before = (await client.get(f"{BASE}/settings", headers=cookie())).json()
    assert before == {
        "version": 8, "enabled": True, "updatedAt": "2026-11-24T00:00:00Z", "captureFailures": 2,
        "lastCaptureFailure": "CAPTURE_CAPACITY",
        "capabilities": {"automaticReview": False, "retry": False, "backfill": False, "ban": False},
    }

    ban = {"version": 7, "decision": "ban", "reason": "Private input"}
    for path, payload, code in [
        ("/settings", {"version": 8, "enabled": False}, "AUTOMATIC_REVIEW_UNAVAILABLE"),
        ("/scan", {}, "SCAN_UNAVAILABLE"),
        ("/cases/mc_open/retry", {"version": 7}, "RETRY_UNAVAILABLE"),
        ("/cases/mc_open/decision", ban, "BAN_UNAVAILABLE"),
    ]:
        denied = await client.post(BASE + path, headers={**cookie(), **ORIGIN}, json=payload)
        assert denied.status_code == 503 and denied.json()["error"]["code"] == code
        assert denied.headers["cache-control"] == "private, no-store"
        assert "mc_open" not in denied.text and "Private input" not in denied.text
    assert (await client.get(f"{BASE}/settings", headers=cookie())).json() == before
    assert (await client.get("/physicsos/auth/me", headers=cookie("student"))).status_code == 200
    async with db.sessions() as session:
        row = await session.get(ModerationCase, "mc_open")
        assert row is not None and (row.status, row.version) == ("flagged", 7)
        assert "decision" not in row.payload_json
        assert not (await session.scalars(select(AuthAdminAudit))).all()
