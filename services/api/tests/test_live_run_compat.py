from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.api.routes import router
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Base, Database
from physicsos_api.core.errors import register_error_handlers
from physicsos_api.db.models import AgentAttachment, AgentEvent, AgentOutbox, AgentRun, AgentSession
from physicsos_api.identity.models import AuthSchool, AuthSession, AuthUser
from physicsos_api.identity.provider import SESSION_COOKIE_NAME, NativeIdentityProvider, sha256_hex
from physicsos_api.schemas import Actor, ModelCatalogResponse, ModelDescriptor

OWNER = Actor(
    account_id="acct-old",
    owner_key="school-old:student",
    school_id="school-old",
    username="student",
    role="STUDENT",
)
OTHER = Actor(
    account_id="acct-other",
    owner_key="school-old:other",
    school_id="school-old",
    username="other",
    role="STUDENT",
)
LIVE_BODY = {
    "requestId": "live-0008-req",
    "sessionId": "live-0008-session",
    "content": "  求小球动能。  ",
    "modelId": "retired-live-model",
    "interrupt": True,
    "contextScope": "full",
    "contextItems": [{"kind": "topic", "id": "mechanics", "title": "力学"}],
    "activeSkillIds": ["skill-material", "skill-energy"],
}
# Generated independently with the actual live AgentRequest + canonical_digest (Pydantic 2.14.4).
# The old JSON includes defaults, nested summary=null and trimmed Unicode, but no new fields.
LIVE_DIGEST = "a6c501dddb082279061cc402573f402b4c2c8c33c6f2f8fa546220627e67c1cd"
LIVE_ATTACHMENT = "live-0008-attachment"
LIVE_ATTACHMENT_DIGEST = "c6f4b70c7841e9c7385ed8115b119f3880809241b571eff231a7c47c235bd435"
# Same shape plus contextWindowTokens=null, as in the candidate before reconciliation.
CANDIDATE_DIGEST = "8083d9554573c20d8a71f1e41b1ada0c8363c4ba40f77ebb60b783665715baff"
SESSION_ID = "live-0008-session"
SESSION_PATH = f"/physicsos/v1/sessions/{SESSION_ID}"
RUNS_PATH = f"{SESSION_PATH}/runs"


def _headers(actor: Actor) -> dict[str, str]:
    return {"cookie": f"{SESSION_COOKIE_NAME}=test-cookie-{actor.account_id}", "origin": "http://testserver"}


@pytest.fixture
async def database() -> AsyncIterator[Database]:
    settings = Settings(environment="test")
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        execution_options={"schema_translate_map": {"physicsos_product": None}},
    )
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        yield Database(settings, engine=engine)
    finally:
        await engine.dispose()


def _app(
    database: Database,
    *,
    current_model_window: int | None = 8_192,
    default_model: str = "current-model",
    rewind_enabled: bool = False,
) -> FastAPI:
    app = FastAPI()
    register_error_handlers(app)
    app.include_router(router)
    app.state.database = database
    app.state.settings = Settings(environment="test", session_rewind_enabled=rewind_enabled)
    app.state.auth_provider = NativeIdentityProvider(database)
    app.state.knowledge_retriever = Mock()
    app.state.event_hub = Mock()
    app.state.run_coordinator = Mock()
    app.state.run_coordinator.can_handle.return_value = True
    app.state.model_gateway = Mock(spec=["list_models"])
    app.state.model_gateway.list_models.return_value = ModelCatalogResponse(
        models=[
            ModelDescriptor(
                id="current-model", name="Current Model", context_window_tokens=current_model_window
            ),
            ModelDescriptor(id="sibling-model", name="Sibling Model", context_window_tokens=32_768),
        ],
        default_model=default_model,
    )
    return app


async def _seed(
    database: Database,
    digest: str,
    attachments: tuple[str, ...] = (),
    *,
    session_model: str | None = None,
) -> None:
    now = datetime.now(UTC)
    async with database.sessions.begin() as db:
        db.add(AuthSchool(id=OWNER.school_id, name="Synthetic School"))
        for actor in (OWNER, OTHER):
            db.add(
                AuthUser(
                    id=actor.account_id,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    username=actor.username,
                    display_name=actor.username,
                    role=actor.role,
                    password_hash="unused-by-cookie-resolution",
                )
            )
            db.add(
                AuthSession(
                    id=f"cookie-{actor.account_id}",
                    token_hash=sha256_hex(f"test-cookie-{actor.account_id}"),
                    user_id=actor.account_id,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    username=actor.username,
                    expires_at=now + timedelta(hours=1),
                )
            )
        db.add(
            AgentSession(
                id=SESSION_ID,
                account_id=OWNER.account_id,
                owner_key=OWNER.owner_key,
                school_id=OWNER.school_id,
                model_id=session_model,
                next_seq=2,
                active_run_id="running",
            )
        )
        for attachment_id in attachments:
            db.add(
                AgentAttachment(
                    id=attachment_id,
                    session_id=SESSION_ID,
                    account_id=OWNER.account_id,
                    owner_key=OWNER.owner_key,
                    school_id=OWNER.school_id,
                    filename="legacy.png",
                    media_type="image/png",
                    byte_size=1,
                    sha256="a" * 64,
                    storage_path="/unused-synthetic-attachment",
                )
            )
        for seq, run_id, request_id, input_sha256, attachment_ids in (
            (1, "legacy-run", "live-0008-req", digest, list(attachments)),
            (2, "running", "another-request", "a" * 64, []),
        ):
            db.add(
                AgentRun(
                    id=run_id,
                    account_id=OWNER.account_id,
                    owner_key=OWNER.owner_key,
                    school_id=OWNER.school_id,
                    role=OWNER.role,
                    session_id=SESSION_ID,
                    request_id=request_id,
                    graph_name="physicsos.tutor.v1",
                    input_sha256=input_sha256,
                    status="queued" if seq == 1 else "running",
                    state_json={"mode": "tutor", "attachment_ids": attachment_ids},
                    lease_epoch=0 if seq == 1 else 3,
                    lease_owner=None if seq == 1 else "original-worker",
                    lease_until=None if seq == 1 else now + timedelta(minutes=1),
                )
            )
            event_id = f"event-{seq}"
            db.add(
                AgentEvent(
                    id=event_id,
                    run_id=run_id,
                    account_id=OWNER.account_id,
                    session_id=SESSION_ID,
                    seq=seq,
                    event_type="user.message",
                    payload={"request_id": request_id, "attachments": attachment_ids},
                )
            )
            db.add(
                AgentOutbox(
                    id=f"outbox-{seq}",
                    event_id=event_id,
                    run_id=run_id,
                    message_type="agent.run.accepted",
                    payload={"run_id": run_id, "session_id": SESSION_ID, "seq": seq},
                )
            )


@pytest.mark.parametrize("digest", [LIVE_DIGEST, CANDIDATE_DIGEST], ids=["live-0008", "candidate"])
async def test_exact_replay_for_retired_model_is_receipt_only(database: Database, digest: str) -> None:
    await _seed(database, digest)
    app = _app(database)
    provider = app.state.auth_provider
    assert await provider.is_owner_active(OWNER)
    assert not await provider.is_owner_active(OWNER.model_copy(update={"role": "TEACHER"}))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver", headers=_headers(OWNER)
    ) as client:
        receipt_path = f"/physicsos/v1/sessions/{SESSION_ID}/receipts/live-0008-req"
        original = await client.get(receipt_path)
        assert original.status_code == 200
        assert original.json()["queued"] is True
        assert original.json()["runId"] == "legacy-run"
        for body in (LIVE_BODY, {**LIVE_BODY, "contextWindowTokens": None, "problemRef": None}):
            retry = await client.post(RUNS_PATH, json=body)
            assert retry.status_code == 202, retry.text
            assert retry.json() == original.json()

        for change in (
            {"content": "A different question"},
            {"interrupt": False},
            {"modelId": "current-model"},
            {"contextItems": []},
            {"activeSkillIds": ["skill-energy", "skill-material"]},
            {"contextWindowTokens": 8_192},
            {"problemRef": {"new": True}},
        ):
            conflict = await client.post(RUNS_PATH, json={**LIVE_BODY, **change})
            assert conflict.status_code == 409, conflict.text
        assert (await client.post(RUNS_PATH, headers=_headers(OTHER), json=LIVE_BODY)).status_code == 404
        app.state.model_gateway.list_models.assert_not_called()

        invalid = await client.post(RUNS_PATH, json={**LIVE_BODY, "requestId": "new-request"})
        assert invalid.status_code == 422
        assert invalid.json()["detail"] == "requested model is not in the allowed catalog"
        unavailable = await client.post(
            RUNS_PATH, json={**LIVE_BODY, "requestId": "new-request", "contextWindowTokens": 8_192}
        )
        assert unavailable.status_code == 422, unavailable.text
        assert unavailable.json()["error"]["code"] == "MODEL_CONTEXT_UNAVAILABLE"
        history = await client.get(f"/physicsos/v1/sessions/{SESSION_ID}/history", params={"after": 1})
        assert history.status_code == 200
        assert [event["seq"] for event in history.json()] == [2]

    app.state.run_coordinator.can_handle.assert_not_called()
    app.state.run_coordinator.launch.assert_not_called()
    app.state.run_coordinator.cancel_local.assert_not_called()
    app.state.event_hub.publish_committed.assert_not_called()
    async with database.sessions() as db:
        session = await db.get(AgentSession, SESSION_ID)
        assert session is not None and (session.next_seq, session.active_run_id) == (2, "running")
        run = await db.get(AgentRun, "legacy-run")
        assert run is not None and (run.input_sha256, run.status, run.lease_epoch) == (digest, "queued", 0)
        active = await db.get(AgentRun, "running")
        assert active is not None
        assert (active.status, active.lease_owner, active.lease_epoch) == ("running", "original-worker", 3)
        assert (await db.scalars(select(AgentEvent.seq).order_by(AgentEvent.seq))).all() == [1, 2]
        outbox_ids = await db.scalars(select(AgentOutbox.id).order_by(AgentOutbox.id))
        assert outbox_ids.all() == ["outbox-1", "outbox-2"]


async def test_live_digest_does_not_authorize_unbound_legacy_sources(database: Database) -> None:
    await _seed(database, LIVE_ATTACHMENT_DIGEST, (LIVE_ATTACHMENT,))
    app = _app(database)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver", headers=_headers(OWNER)
    ) as client:
        denied = await client.post(RUNS_PATH, json={**LIVE_BODY, "attachments": [LIVE_ATTACHMENT]})
    assert denied.status_code == 404, denied.text
    assert denied.json()["detail"]["code"] == "PROBLEM_SOURCE_CHANGED"
    app.state.run_coordinator.can_handle.assert_not_called()
    app.state.run_coordinator.launch.assert_not_called()
    app.state.event_hub.publish_committed.assert_not_called()


@pytest.mark.parametrize(
    ("request_model", "session_model", "expected_model"),
    [
        ("current-model", "sibling-model", "current-model"),
        (None, "sibling-model", "sibling-model"),
        (None, None, "current-model"),
    ],
    ids=["requested", "session", "default"],
)
async def test_new_run_checks_admission_and_dispatches_once(
    database: Database, request_model: str | None, session_model: str | None, expected_model: str
) -> None:
    await _seed(database, LIVE_DIGEST, session_model=session_model)
    app = _app(database)
    body = {
        "requestId": "new-valid-request",
        "sessionId": SESSION_ID,
        "content": "Explain inertia.",
        "contextWindowTokens": 8_192,
        **({"modelId": request_model} if request_model is not None else {}),
    }
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver", headers=_headers(OWNER)
    ) as client:
        first = await client.post(RUNS_PATH, json=body)
        assert first.status_code == 202, first.text
        app.state.model_gateway.list_models.return_value = ModelCatalogResponse(models=[])
        retry = await client.post(RUNS_PATH, json=body)
        assert retry.status_code == 202, retry.text
        assert retry.json() == first.json()
        if request_model is None:
            conflict = await client.post(RUNS_PATH, json={**body, "modelId": expected_model})
            assert conflict.status_code == 409, conflict.text

    run_id = first.json()["runId"]
    app.state.model_gateway.list_models.assert_called_once_with()
    app.state.run_coordinator.can_handle.assert_called_once_with("tutor")
    app.state.run_coordinator.launch.assert_called_once_with(run_id, SESSION_ID, "tutor")
    app.state.event_hub.publish_committed.assert_called_once_with(SESSION_ID)
    async with database.sessions() as db:
        run = await db.get(AgentRun, run_id)
        assert run is not None
        assert run.state_json["model_id"] == expected_model
        assert run.state_json["context_window_tokens"] == 8_192
        assert run.state_json["in_process"] is True
        session = await db.get(AgentSession, SESSION_ID)
        assert session is not None and session.model_id == session_model


@pytest.mark.parametrize(
    ("request_model", "session_model", "default_model"),
    [
        ("current-model", "sibling-model", "sibling-model"),
        (None, "current-model", "sibling-model"),
        (None, None, "current-model"),
    ],
    ids=["requested", "session", "default"],
)
@pytest.mark.parametrize(
    ("capacity", "code"),
    [
        (None, "MODEL_CONTEXT_UNAVAILABLE"),
        (8_192, "CONTEXT_WINDOW_EXCEEDED"),
    ],
    ids=["unconfigured", "too-small"],
)
async def test_explicit_window_cannot_borrow_capacity_from_another_alias(
    database: Database,
    request_model: str | None,
    session_model: str | None,
    default_model: str,
    capacity: int | None,
    code: str,
) -> None:
    await _seed(database, LIVE_DIGEST, session_model=session_model)
    app = _app(database, current_model_window=capacity, default_model=default_model)
    body = {
        "requestId": "oversized-window",
        "sessionId": SESSION_ID,
        "content": "Explain inertia.",
        "contextWindowTokens": 16_384,
        **({"modelId": request_model} if request_model is not None else {}),
    }
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver", headers=_headers(OWNER)
    ) as client:
        rejected = await client.post(RUNS_PATH, json=body)
        assert rejected.status_code == 422, rejected.text
        assert rejected.json()["error"]["code"] == code
        assert (await client.get(f"{SESSION_PATH}/receipts/oversized-window")).status_code == 404
    app.state.run_coordinator.can_handle.assert_not_called()


@pytest.mark.parametrize(
    ("request_model", "session_model"),
    [(None, None), (None, "current-model"), ("current-model", "sibling-model")],
    ids=["default", "session", "requested"],
)
async def test_no_window_override_preserves_model_selection(
    database: Database, request_model: str | None, session_model: str | None
) -> None:
    await _seed(database, LIVE_DIGEST, session_model=session_model)
    app = _app(database, current_model_window=None)
    body = {
        "requestId": "automatic-window",
        "sessionId": SESSION_ID,
        "content": "Explain inertia.",
        **({"modelId": request_model} if request_model is not None else {}),
    }
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver", headers=_headers(OWNER)
    ) as client:
        receipt = await client.post(RUNS_PATH, json=body)
        assert receipt.status_code == 202, receipt.text
    if request_model is None:
        app.state.model_gateway.list_models.assert_not_called()
    async with database.sessions() as db:
        run = await db.get(AgentRun, receipt.json()["runId"])
        assert run is not None
        assert run.state_json["model_id"] == (request_model or session_model)
        assert "context_window_tokens" not in run.state_json


@pytest.mark.parametrize("rewind_enabled", [False, True])
async def test_native_session_rename_preserves_fields_and_requires_restore(
    database: Database, rewind_enabled: bool
) -> None:
    await _seed(database, LIVE_DIGEST, session_model="current-model")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=_app(database, rewind_enabled=rewind_enabled)),
        base_url="http://testserver", headers=_headers(OWNER),
    ) as client:
        before = await client.patch(SESSION_PATH, json={"workspaceId": "workspace-1", "mode": "question"})
        assert before.status_code == 200, before.text
        assert before.json()["rewindEnabled"] is rewind_enabled
        renamed = await client.patch(SESSION_PATH, json={"title": "  Motion notes  "})
        assert renamed.status_code == 200, renamed.text
        assert renamed.json() == {
            **before.json(), "title": "Motion notes", "updatedAt": renamed.json()["updatedAt"]
        }

        archived = await client.patch(SESSION_PATH, json={"title": "Final motion notes", "archived": True})
        assert archived.status_code == 200, archived.text
        assert archived.json()["title"] == "Final motion notes"
        assert archived.json()["archived"] is True
        assert archived.json()["rewindEnabled"] is False
        for edit in ({"title": "Blocked"}, {"title": "Blocked", "archived": False}):
            rejected = await client.patch(SESSION_PATH, json=edit)
            assert rejected.status_code == 409, rejected.text
        foreign = await client.patch(SESSION_PATH, headers=_headers(OTHER), json={"title": "Foreign"})
        assert foreign.status_code == 404, foreign.text
        assert (await client.get(SESSION_PATH)).json() == archived.json()

        restored = await client.patch(SESSION_PATH, json={"archived": False})
        assert restored.status_code == 200, restored.text
        assert restored.json()["archived"] is False
        assert restored.json()["status"] == "active"
        assert restored.json()["title"] == "Final motion notes"
        assert restored.json()["workspaceId"] == "workspace-1"
        assert restored.json()["rewindEnabled"] is rewind_enabled
        assert (await client.get(SESSION_PATH)).json() == restored.json()
        assert (await client.patch(SESSION_PATH, json={"title": "Restored notes"})).status_code == 200


async def test_legacy_session_rename_is_read_only_but_fork_works(database: Database) -> None:
    await _seed(database, LIVE_DIGEST)
    async with database.sessions.begin() as db:
        session = await db.get(AgentSession, SESSION_ID)
        assert session is not None
        session.is_legacy_archive = True

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=_app(database)), base_url="http://testserver", headers=_headers(OWNER)
    ) as client:
        before = await client.get(SESSION_PATH)
        assert before.status_code == 200 and before.json()["isLegacyArchive"] is True
        for edit in ({"title": "Blocked"}, {"title": "Blocked", "archived": False}, {"archived": False}):
            rejected = await client.patch(SESSION_PATH, json=edit)
            assert rejected.status_code == 409, rejected.text
        fork = await client.post(f"{SESSION_PATH}/fork", json={"title": "Writable copy"})
        assert fork.status_code == 201, fork.text
        assert fork.json()["title"] == "Writable copy"
        assert fork.json()["parentSessionId"] == SESSION_ID
        assert fork.json()["isLegacyArchive"] is False
        assert (await client.get(SESSION_PATH)).json() == before.json()
