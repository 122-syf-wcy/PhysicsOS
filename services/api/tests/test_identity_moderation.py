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
from physicsos_api.db.models import AgentEvent, AgentRun, AgentSession
from physicsos_api.identity.models import (
    AuthAdminAudit,
    AuthApiToken,
    AuthSchool,
    AuthSession,
    AuthUser,
    ModerationCase,
    ModerationSettings,
)
from physicsos_api.identity.moderation_service import moderation_case_id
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


async def test_settings_retry_scan_and_ban_are_available_and_audited(moderation):
    client, db = moderation
    async with db.sessions() as session, session.begin():
        session.add(case_row("mc_open"))
        session.add(case_row("mc_root", owner_key=ADMIN, user_id="user-root"))
        session.add(ModerationSettings(
            id="settings", version=8, enabled=True, capture_failures=2,
            last_capture_failure="CAPTURE_CAPACITY", updated_at=NOW,
        ))
    before = (await client.get(f"{BASE}/settings", headers=cookie())).json()
    assert before == {
        "version": 8, "enabled": True, "updatedAt": "2026-11-24T00:00:00Z", "captureFailures": 2,
        "lastCaptureFailure": "CAPTURE_CAPACITY",
        "capabilities": {"automaticReview": True, "retry": True, "backfill": True, "ban": True},
    }

    stale_settings = await client.post(
        f"{BASE}/settings", headers={**cookie(), **ORIGIN}, json={"version": 7, "enabled": False},
    )
    assert stale_settings.status_code == 409 and stale_settings.json()["error"]["code"] == "VERSION_CONFLICT"
    paused = await client.post(
        f"{BASE}/settings", headers={**cookie(), **ORIGIN}, json={"version": 8, "enabled": False},
    )
    assert paused.status_code == 200
    assert (paused.json()["version"], paused.json()["enabled"]) == (9, False)
    assert paused.json()["capabilities"]["automaticReview"] is True

    retry_stale = await client.post(
        f"{BASE}/cases/mc_open/retry", headers={**cookie(), **ORIGIN}, json={"version": 8},
    )
    assert retry_stale.status_code == 409
    retry = await client.post(
        f"{BASE}/cases/mc_open/retry", headers={**cookie(), **ORIGIN}, json={"version": 7},
    )
    assert retry.status_code == 200
    retried = retry.json()
    assert (retried["status"], retried["version"]) == ("pending", 8)
    assert "review" not in retried and "error" not in retried
    in_progress = await client.post(
        f"{BASE}/cases/mc_open/retry", headers={**cookie(), **ORIGIN}, json={"version": 8},
    )
    assert in_progress.status_code == 409 and in_progress.json()["error"]["code"] == "REVIEW_IN_PROGRESS"

    async with db.sessions() as session, session.begin():
        session.add(AgentSession(
            id="session-scan", account_id="user-student", owner_key=STUDENT, school_id=SCHOOL,
            title="扫描会话", next_seq=1,
        ))
        session.add(AgentEvent(
            id="event-scan", account_id="user-student", session_id="session-scan", seq=1,
            event_type="user.message", payload={"content":"需要人工审核的扫描文本"}, created_at=NOW,
        ))
    scan = await client.post(f"{BASE}/scan", headers={**cookie(), **ORIGIN}, json={})
    assert scan.status_code == 200 and scan.json() == {"scanned": 1, "captured": 1}
    again = await client.post(f"{BASE}/scan", headers={**cookie(), **ORIGIN}, json={})
    assert again.status_code == 200 and again.json() == {"scanned": 1, "captured": 0}
    scan_detail = await client.get(f"{BASE}/cases/{moderation_case_id('event-scan')}", headers=cookie())
    assert scan_detail.status_code == 200
    assert scan_detail.json()["text"] == "需要人工审核的扫描文本"
    assert scan_detail.json()["sessionTitle"] == "扫描会话"

    async with db.sessions() as session, session.begin():
        session.add(AgentSession(
            id="session-ban", account_id="user-student", owner_key=STUDENT, school_id=SCHOOL,
            title="封禁前会话", active_run_id="run-ban", next_seq=1,
        ))
        session.add(AgentRun(
            id="run-ban", account_id="user-student", owner_key=STUDENT, school_id=SCHOOL,
            role="STUDENT", session_id="session-ban", request_id="request-ban",
            graph_name="physicsos.tutor", input_sha256="0" * 64, status="queued",
            cursor="accepted", step_index=0, state_json={}, lease_epoch=0,
        ))
    forbidden = await client.post(
        f"{BASE}/cases/mc_root/decision", headers={**cookie(), **ORIGIN},
        json={"version": 7, "decision": "ban", "reason": "不能封禁超级管理员"},
    )
    assert forbidden.status_code == 403
    ban = await client.post(
        f"{BASE}/cases/mc_open/decision", headers={**cookie(), **ORIGIN},
        json={"version": 8, "decision": "ban", "reason": "核对原文后确认封禁"},
    )
    assert ban.status_code == 200
    banned = ban.json()
    assert (banned["status"], banned["version"], banned["accountStatus"]) == ("banned", 9, "disabled")
    assert banned["decision"]["decision"] == "ban"
    assert (await client.get("/physicsos/auth/me", headers=cookie("student"))).status_code == 401

    async with db.sessions() as session:
        user = await session.get(AuthUser, STUDENT)
        assert user is not None and user.status == "disabled" and user.credential_version == 1
        row = await session.get(ModerationCase, "mc_open")
        assert (
            row is not None and row.status == "banned"
            and row.payload_json["decision"]["decision"] == "ban"
        )
        run = await session.get(AgentRun, "run-ban")
        assert run is not None and run.status == "cancelled"
        agent_session = await session.get(AgentSession, "session-ban")
        assert agent_session is not None and agent_session.active_run_id is None
        cancellation = (
            await session.scalars(
                select(AgentEvent).where(
                    AgentEvent.session_id == "session-ban", AgentEvent.event_type == "run.cancelled",
                )
            )
        ).one_or_none()
        assert cancellation is not None
        actions = [
            (row.action, row.target)
            for row in (
                await session.scalars(select(AuthAdminAudit).order_by(AuthAdminAudit.created_at))
            ).all()
        ]
        assert ("moderation.settings", "settings") in actions
        assert ("moderation.retry", "mc_open") in actions
        assert ("moderation.scan", "recent-user-messages") in actions
        assert ("moderation.ban", "mc_open") in actions
        assert all(
            not (action == "moderation.ban" and "不能封禁超级管理员" in str(target))
            for action, target in actions
        )
