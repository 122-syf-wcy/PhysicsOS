from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.agent_os.models import AgentObservationDaily, AgentObservationSpan
from physicsos_api.agent_os.observability import (
    ObservationWriter,
    aggregate_expired_observations,
    observed_stage,
    safe_attributes,
)
from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Base, Database
from physicsos_api.db.models import AgentRun, AgentSession
from physicsos_api.identity.models import AuthAdminAudit
from physicsos_api.knowledge.retrieval import KnowledgeRetriever
from physicsos_api.schemas import Actor
from physicsos_api.teaching.models import UsageReceipt


class _SwitchAuth:
    def __init__(self, actor: Actor) -> None:
        self.actor = actor

    async def resolve(self, _request: Any) -> Actor:
        return self.actor

    async def is_owner_active(self, _actor: Actor) -> bool:
        return True

    async def close(self) -> None:
        return None


def _actor(role: str = "SUPER_ADMIN") -> Actor:
    return Actor(
        account_id="obs-account",
        owner_key="platform:operator",
        school_id="platform",
        username="operator",
        role=role,  # type: ignore[arg-type]
    )


@pytest.fixture
def observation_app(tmp_path: Path):
    dsn = f"sqlite+aiosqlite:///{tmp_path / 'observability.db'}"
    settings = Settings(
        environment="test",
        database_url=SecretStr(dsn),
        model_name="physics-model-x",
        blob_storage_dir=tmp_path / "blobs",
        trusted_hosts=("testserver", "localhost"),
    )
    engine = create_async_engine(
        dsn,
        execution_options={"schema_translate_map": {"physicsos_product": None, "physicsos_migration": None}},
    )
    database = Database(settings, engine=engine)
    auth = _SwitchAuth(_actor())
    app = create_app(settings, database=database, auth_provider=auth)

    async def initialize() -> None:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

    asyncio.run(initialize())
    with TestClient(app) as client:
        client.cookies.set("physicsos_session", "synthetic-cookie")
        yield client, database, auth
    asyncio.run(database.close())


async def _seed_run(database: Database, *, created_at: datetime | None = None) -> str:
    now = datetime.now(UTC)
    created = created_at or now - timedelta(minutes=2)
    async with database.sessions.begin() as session:
        session.add(AgentSession(
            id="obs-session",
            account_id="obs-account",
            owner_key="platform:operator",
            school_id="platform",
            title="not returned",
            status="active",
            archived=False,
            mode="tutor",
            next_seq=1,
            active_run_id=None,
            created_at=created,
            updated_at=created,
        ))
        session.add(AgentRun(
            id="obs-run-001",
            account_id="obs-account",
            owner_key="platform:operator",
            school_id="platform",
            role="SUPER_ADMIN",
            session_id="obs-session",
            request_id="obs-request",
            graph_name="physicsos.tutor.pi.v5",
            input_sha256="a" * 64,
            status="completed",
            cursor="done",
            step_index=1,
            state_json={"model_id": "physics-model-x", "user_query": "PRIVATE QUERY MUST NOT APPEAR"},
            workflow_state_json={},
            lease_owner=None,
            lease_epoch=1,
            lease_until=None,
            error_code=None,
            completed_at=created + timedelta(seconds=4),
            created_at=created,
            updated_at=created + timedelta(seconds=4),
        ))
        session.add(UsageReceipt(
            id="ma-" + "b" * 64,
            source="model_attempt_v1",
            scope="account",
            owner_key="platform:operator",
            school_id="platform",
            provider="provider-x",
            model="physics-model-x",
            date="2026-12-01",
            request_hash="c" * 64,
            revision=1,
            usage_json={
                "attemptId": "ma-" + "b" * 64,
                "runId": "obs-run-001",
                "parentRunId": None,
                "visualJobId": None,
                "role": "main",
                "attemptIndex": 0,
                "provider": "provider-x",
                "routeId": "route-x",
                "requestedModel": "physics-model-x",
                "sentModel": "physics-model-x",
                "responseModel": "physics-model-x",
                "requestedEffort": None,
                "effectiveEffort": None,
                "status": "succeeded",
                "errorCode": None,
                "tariffVersion": None,
                "effortStatus": "not_requested",
                "startedAt": created.isoformat(),
                "elapsedMs": 150,
                "usage": {
                    "inputTokens": 10,
                    "outputTokens": 20,
                    "cacheReadTokens": None,
                    "cacheWriteTokens": None,
                },
                "cost": {"amount": "0.001", "currency": "USD"},
                "prompt": "PRIVATE MODEL PROMPT MUST NOT APPEAR",
                "completion": "PRIVATE MODEL RESPONSE MUST NOT APPEAR",
            },
            session_id="obs-session",
            at=created,
        ))
        session.add(AgentObservationSpan(
            id="obs-span-001",
            dedupe_key="obs-dedupe-001",
            run_id="obs-run-001",
            lease_epoch=1,
            attempt=0,
            stage="agent_execution",
            status="completed",
            started_at=created,
            duration_ms=4000,
            error_code=None,
            attributes_json={"executor": "worker", "queueWaitMs": 120},
            created_at=created + timedelta(seconds=4),
        ))
    return "obs-run-001"


@pytest.mark.asyncio
async def test_admin_observability_is_cookie_superadmin_only_and_payload_free(observation_app: Any) -> None:
    client, database, auth = observation_app
    await _seed_run(database)

    client.cookies.clear()
    assert client.get("/physicsos/admin/observability/runs").status_code == 401
    client.cookies.set("physicsos_session", "synthetic-cookie")
    assert client.get(
        "/physicsos/admin/observability/runs", headers={"authorization": "Bearer ignored"}
    ).status_code == 401

    auth.actor = _actor("SCHOOL_ADMIN")
    assert client.get("/physicsos/admin/observability/runs").status_code == 403
    auth.actor = _actor()

    response = client.get("/physicsos/admin/observability/runs?modelId=physics-model-x")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    assert response.json()["total"] == 1
    assert response.json()["items"][0]["runId"] == "obs-run-001"
    assert response.json()["items"][0]["modelId"] == "physics-model-x"
    assert response.json()["items"][0]["queueWaitMs"] == 120
    assert "PRIVATE QUERY MUST NOT APPEAR" not in response.text
    assert "sessionId" not in response.text and "accountId" not in response.text

    detail = client.get("/physicsos/admin/observability/runs/obs-run-001")
    assert detail.status_code == 200
    assert detail.json()["telemetryStatus"] == "partial"
    assert detail.json()["spans"][0]["attributes"] == {"executor": "worker", "queueWaitMs": 120}
    assert detail.json()["modelAttempts"][0]["elapsedMs"] == 150
    assert detail.json()["modelAttempts"][0]["inputTokens"] == 10
    assert detail.json()["modelAttempts"][0]["costAmount"] == "0.001"
    assert "PRIVATE QUERY MUST NOT APPEAR" not in detail.text
    assert "PRIVATE MODEL PROMPT MUST NOT APPEAR" not in detail.text
    assert "PRIVATE MODEL RESPONSE MUST NOT APPEAR" not in detail.text
    assert "userQuery" not in detail.text and "prompt" not in detail.text

    metrics = client.get("/physicsos/admin/observability/metrics?days=30")
    assert metrics.status_code == 200
    assert any(row["stage"] == "agent_execution" for row in metrics.json()["items"])
    index = client.get("/physicsos/admin/observability/index")
    assert index.status_code == 200
    assert index.json()["vectorDimensions"] == 1024
    assert index.json()["vectorHnswIndexPresent"] is None

    async with database.sessions() as session:
        audit_count = await session.scalar(select(func.count()).select_from(AuthAdminAudit))
    assert audit_count == 4
    audits = client.get("/physicsos/admin/audit").json()["events"]
    assert any(row["action"] == "observability.read" for row in audits)
    auth.actor = _actor("SCHOOL_ADMIN")
    assert client.get("/physicsos/admin/audit").json()["events"] == []


@pytest.mark.asyncio
async def test_only_configured_model_ids_are_projected(observation_app: Any) -> None:
    client, database, _auth = observation_app
    run_id = await _seed_run(database)
    async with database.sessions.begin() as session:
        await session.execute(update(AgentRun).where(AgentRun.id == run_id).values(
            state_json={"model_id": "synthetic-unlisted-id"},
        ))
    response = client.get("/physicsos/admin/observability/runs")
    assert response.status_code == 200
    assert response.json()["items"][0]["modelId"] is None
    assert "synthetic-unlisted-id" not in response.text
    filtered = client.get("/physicsos/admin/observability/runs", params={"modelId": "synthetic-unlisted-id"})
    assert filtered.status_code == 400
    assert "synthetic-unlisted-id" not in filtered.text


@pytest.mark.asyncio
async def test_observation_retention_rolls_up_then_expires_details(observation_app: Any) -> None:
    _client, database, _auth = observation_app
    now = datetime.now(UTC)
    await _seed_run(database, created_at=now - timedelta(days=16))
    async with database.sessions.begin() as session:
        session.add(AgentObservationSpan(
            id="obs-span-expired-2",
            dedupe_key="obs-dedupe-expired-2",
            run_id="obs-run-001",
            lease_epoch=2,
            attempt=1,
            stage="agent_execution",
            status="failed",
            started_at=now - timedelta(days=15),
            duration_ms=250,
            error_code="AGENT_STEP_FAILED",
            attributes_json={"executor": "worker"},
            created_at=now - timedelta(days=15),
        ))
    await aggregate_expired_observations(database, now=now)
    async with database.sessions() as session:
        remaining = await session.scalar(select(func.count()).select_from(AgentObservationSpan))
        completed_key = (
            (now - timedelta(days=16)).date().isoformat(), "agent_execution", "completed", ""
        )
        failed_key = (
            (now - timedelta(days=15)).date().isoformat(), "agent_execution", "failed", "AGENT_STEP_FAILED"
        )
        daily = await session.get(AgentObservationDaily, completed_key)
        failure = await session.get(AgentObservationDaily, failed_key)
    assert remaining == 0
    assert daily is not None and daily.count == 1 and daily.duration_total_ms == 4000
    assert failure is not None and failure.count == 1 and failure.duration_total_ms == 250

    await aggregate_expired_observations(database, now=now)
    async with database.sessions() as session:
        completed_key = (
            (now - timedelta(days=16)).date().isoformat(), "agent_execution", "completed", ""
        )
        daily = await session.get(AgentObservationDaily, completed_key)
    assert daily is not None and daily.count == 1


async def test_retention_does_not_roll_up_already_expired_day(observation_app: Any) -> None:
    _client, database, _auth = observation_app
    now = datetime.now(UTC)
    await _seed_run(database, created_at=now - timedelta(days=91))
    await aggregate_expired_observations(database, now=now)
    async with database.sessions() as session:
        assert await session.scalar(select(func.count()).select_from(AgentObservationSpan)) == 0
        assert await session.scalar(select(func.count()).select_from(AgentObservationDaily)) == 0


@pytest.mark.parametrize("overrides", [
    {"observation_detail_retention_days": 15},
    {"observation_aggregate_retention_days": 91},
])
def test_retention_setting_cannot_exceed_privacy_limit(overrides: dict[str, int]) -> None:
    with pytest.raises(ValidationError):
        Settings(environment="test", **overrides)


async def test_observed_stage_never_waits_for_writes(
    observation_app: Any, monkeypatch: pytest.MonkeyPatch,
) -> None:
    _client, database, _auth = observation_app
    run_id = await _seed_run(database)
    queued = asyncio.Event()
    release = asyncio.Event()
    writer = ObservationWriter(database)
    captured: list[dict[str, Any]] = []

    async def slow_writer() -> None:
        captured.extend(await writer._queue.get())
        queued.set()
        try:
            await release.wait()
        finally:
            writer._queue.task_done()

    monkeypatch.setattr(writer, "_run", slow_writer)
    writer.start()
    try:
        async with observed_stage(database, run_id, 2, "compute_verification", attributes={
            "runtime": "pi_v5", "query": "private fixture",
        }):
            pass
        await asyncio.wait_for(queued.wait(), timeout=1)
        assert captured[0]["stage"] == "compute_verification"
        assert captured[0]["attributes_json"] == {"runtime": "pi_v5"}
    finally:
        release.set()
        await writer.close()


def test_observation_attribute_projection_drops_content_and_bounds_rankings() -> None:
    safe = safe_attributes({
        "retrievalMode": "hybrid",
        "scoreKind": "rrf",
        "query": "private question",
        "excerpt": "private document text",
        "embedding": [0.1, 0.2],
        "rankings": [
            {
                "finalRank": 1,
                "fusionRank": 2,
                "lexicalRank": 2,
                "vectorRank": 1,
                "fusionScore": 0.032,
                "finalScore": 0.91,
                "documentId": "private",
            },
            {"finalRank": "1 OR 1=1", "lexicalRank": 1},
        ],
    })
    assert safe == {
        "retrievalMode": "hybrid",
        "scoreKind": "rrf",
        "rankings": [{
            "finalRank": 1, "fusionRank": 2, "lexicalRank": 2, "vectorRank": 1,
            "fusionScore": 0.032, "finalScore": 0.91,
        }],
    }


@pytest.mark.asyncio
async def test_retriever_emits_content_free_invocation_diagnostics() -> None:
    class NoDocumentsSession:
        async def scalar(self, _statement: Any) -> None:
            return None

    spans: list[dict[str, Any]] = []
    retriever = KnowledgeRetriever(Settings(environment="test"))
    await retriever.search(
        NoDocumentsSession(),
        _actor("TEACHER"),
        "PRIVATE SEARCH TEXT",
        observation_sink=lambda values: spans.extend(dict(item) for item in values),
    )
    assert [item["stage"] for item in spans] == ["retrieval_fusion", "retrieval_complete"]
    assert spans[0]["attributes"]["outcomeReason"] == "no_published_documents"
    assert spans[-1]["attributes"]["resultCount"] == 0
    assert "PRIVATE SEARCH TEXT" not in str(spans)
    assert all("query" not in item["attributes"] for item in spans)
