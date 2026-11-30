from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Iterable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from aiosqlite import Cursor
from langchain_core.messages import HumanMessage
from pydantic import SecretStr
from sqlalchemy import update
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.agent import worker as worker_module
from physicsos_api.agent.model_metering import ModelMeter, read_run_metering
from physicsos_api.agent.models import ModelGateway
from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import build_tutor_graph, build_workflows
from physicsos_api.agent_os import observability
from physicsos_api.core.config import Settings
from physicsos_api.core.crypto import derive_pool_cipher_key, seal_pool_secret
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentRun
from physicsos_api.db.repository import RunRepository
from physicsos_api.knowledge.retrieval import KnowledgeRetriever
from physicsos_api.ops.models import ModelPoolChannel, ModelPoolKey
from physicsos_api.schemas import AgentRequest, RunStatus
from physicsos_api.teaching.models import UsageReceipt
from test_p2_platform import STUDENT, FakePhysics, MultiUserFakeAuth
from test_p2_platform import db as db


@pytest.fixture
async def meter(tmp_path: Path) -> AsyncIterator[ModelMeter]:
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'attempts.db'}",
        execution_options={
            "schema_translate_map": {"physicsos_product": None, "physicsos_migration": None},
        },
    )
    async with engine.begin() as conn:
        await conn.run_sync(UsageReceipt.__table__.create)
    db = Database(Settings(environment="test"), engine=engine)
    try:
        yield ModelMeter(
            db, run_id="run-1", session_id="session-1", owner_key="school:user", school_id="school"
        )
    finally:
        await db.close()


async def exported(meter: ModelMeter, **overrides: Any) -> dict[str, Any]:
    args = dict(
        run_id=meter.run_id, session_id=meter.session_id, owner_key=meter.owner_key, school_id=meter.school_id
    )
    async with meter.database.sessions() as session:
        return await read_run_metering(session, **(args | overrides))


def settings() -> Settings:
    return Settings(
        environment="test",
        model_base_url="https://mock.invalid/v1",
        model_name="test-model",
        model_api_key=SecretStr("offline-test-credential"),
        model_api_key_file=None,
        model_catalog_json=json.dumps(
            [
                {
                    "id": "test-model",
                    "name": "test",
                    "provider": "test-sdk",
                    "supportsTools": True,
                    "supportsVision": True,
                    "streamUsage": True,
                    "reasoningEffortMap": {"extra_high": "xhigh"},
                    "tariffVersion": "test-r1",
                }
            ]
        ),
    )


def chunk(choices: list[dict[str, Any]], **data: Any) -> bytes:
    payload = {
        "object": "chat.completion.chunk",
        "id": "chatcmpl-local",
        "created": 1,
        "model": "provider-model-2026",
        "choices": choices,
        **data,
    }
    return b"data: " + json.dumps(payload).encode() + b"\n\n"


@pytest.mark.parametrize("callback", [True, False], ids=["hot-draft-gated", "cold-no-callback"])
@pytest.mark.parametrize("partial", [False, True], ids=["final-usage-chunk", "missing-is-not-zero"])
async def test_real_sdk_stream_request_and_last_chunk(
    meter: ModelMeter, callback: bool, partial: bool
) -> None:
    payloads, deltas = [], []
    config = settings()
    prompt = "private-test-question"

    async def http_handler(request: httpx.Request) -> httpx.Response:
        rows = (await exported(meter))["attempts"]
        assert len(rows) == 1 and rows[0]["status"] == "pending"
        payloads.append(json.loads(request.content))
        usage = {
            "prompt_tokens": 17,
            "completion_tokens": 9,
            "total_tokens": 26,
            "completion_tokens_details": {"reasoning_tokens": 4},
            "prompt_tokens_details": {"cached_tokens": 3, "cache_write_tokens": 0},
        }
        if partial:
            usage = {"completion_tokens": 9}
        return httpx.Response(
            200,
            headers={"Content-Type": "text/event-stream"},
            content=b"".join(
                [
                    chunk(
                        [
                            {
                                "index": 0,
                                "delta": {"role": "assistant", "content": "one"},
                                "finish_reason": None,
                            }
                        ]
                    ),
                    chunk([{"index": 0, "delta": {"content": " two"}, "finish_reason": "stop"}]),
                    chunk([], usage=usage),
                    b"data: [DONE]\n\n",
                ]
            ),
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(http_handler), trust_env=False) as http:
        gateway = ModelGateway(config, http_async_client=http)
        try:
            result = await build_tutor_graph(config, gateway).ainvoke(
                {"cursor": "model", "messages": [HumanMessage(content=prompt)]},
                context={
                    "run_id": meter.run_id,
                    "settings": config,
                    "model_id": "test-model",
                    "model_meter": meter,
                    "reasoning_effort": "extra_high",
                    "requires_vision": True,
                    "delta_callback": (lambda text, _: deltas.append(text)) if callback else None,
                },
            )
        finally:
            await gateway.aclose()
    assert len(payloads) == 1
    assert payloads[0]["stream_options"] == {"include_usage": True} and payloads[0]["stream"] is True
    assert payloads[0]["model"] == "test-model" and payloads[0]["reasoning_effort"] == "xhigh"
    assert payloads[0]["tools"] and payloads[0]["messages"][-1]["content"] == prompt
    reply = result["messages"][-1]
    assert reply.content == "one two" and reply.usage_metadata["output_tokens"] == 9
    assert not deltas  # This high-effort vision turn keeps the draft private until verification.
    [row] = (await exported(meter))["attempts"]
    assert row["usage"] == {
        "inputTokens": None if partial else 17,
        "outputTokens": 9,
        "totalTokens": None if partial else 26,
        "reasoningTokens": None if partial else 4,
        "cacheReadTokens": None if partial else 3,
        "cacheWriteTokens": None if partial else 0,
    }
    assert row["status"] == "succeeded" and row["role"] == "main" and row["attemptIndex"] == 0
    assert (
        row["requestedModel"] == row["sentModel"] == "test-model"
        and row["responseModel"] == "provider-model-2026"
    )
    assert row["provider"] == "test-sdk" and row["routeId"] and row["tariffVersion"] == "test-r1"
    assert (row["requestedEffort"], row["effectiveEffort"], row["effortStatus"]) == (
        "extra_high",
        "xhigh",
        "applied",
    )
    assert row["cost"] is None and row["elapsedMs"] >= 0
    assert prompt not in json.dumps(row) and "offline-test-credential" not in json.dumps(row)


async def _admit_worker_run(db: Database) -> ModelMeter:
    async with db.sessions() as session:
        sid = await RunRepository(session).create_session(STUDENT)
        receipt = await RunRepository(session).enqueue(
            STUDENT,
            AgentRequest(request_id="teacher-turn", session_id=sid, content="你好", model_id="test-model"),
            "physicsos.tutor.v1",
        )
    return ModelMeter(
        db, run_id=receipt.run_id, session_id=sid, owner_key=STUDENT.owner_key, school_id=STUDENT.school_id
    )


def _worker(db: Database, config: Settings, gateway: ModelGateway) -> AgentWorker:
    return AgentWorker(
        config,
        db,
        MultiUserFakeAuth(),
        KnowledgeRetriever(config),
        FakePhysics(),
        build_workflows(config, gateway),
    )


class _WorkerExited(BaseException):
    """A process exit bypasses the model client's exception/cancellation handlers."""


@pytest.mark.parametrize("recovery", ["worker", "api"])
async def test_recover_unfinished_send_without_retry_or_fabricated_usage(db: Database, recovery: str) -> None:
    meter = await _admit_worker_run(db)
    previous = await meter.begin(step_key="prior", role="main")
    settled = await previous.finish(status="succeeded", response={"usage": {"prompt_tokens": 11}})
    background = ModelMeter(
        db,
        run_id=meter.run_id,
        session_id=meter.session_id,
        owner_key=meter.owner_key,
        school_id=meter.school_id,
        visual_job_id="visual-job",
    )
    visual = await background.begin(step_key="author", role="visual_author")
    sent: list[str] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        rows = (await exported(meter))["attempts"]
        (opened,) = (row for row in rows if row["status"] == "pending" and not row["visualJobId"])
        sent.append(opened["attemptId"])
        raise _WorkerExited

    config = settings()
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler), trust_env=False) as http:
        gateway = ModelGateway(config, http_async_client=http)
        try:
            worker = _worker(db, config, gateway)
            if recovery == "api":
                worker.worker_id = "api-expired"
            with pytest.raises(BaseExceptionGroup) as exc:
                await worker.run_once()
            assert exc.value.subgroup(_WorkerExited) is not None
            assert len(sent) == 1

            async with db.sessions.begin() as session:
                await session.execute(
                    update(AgentRun)
                    .where(AgentRun.id == meter.run_id)
                    .values(lease_until=datetime.now(UTC) - timedelta(seconds=1))
                )
            if recovery == "worker":
                assert await _worker(db, config, gateway).run_once()
            else:
                async with db.sessions() as session:
                    assert await RunRepository(session).recover_interrupted_in_process_runs() == 1
            assert not await _worker(db, config, gateway).run_once()
        finally:
            await gateway.aclose()

    (attempt_id,) = sent
    rows = (await exported(meter))["attempts"]
    assert len(rows) == 3
    attempts = {row["attemptId"]: row for row in rows}
    assert attempts[settled["attemptId"]] == settled
    assert attempts[visual.data["attemptId"]]["status"] == "pending"
    interrupted = attempts[attempt_id]
    assert interrupted["status"] == "unknown" and interrupted["errorCode"] == "MODEL_OUTCOME_UNKNOWN"
    assert interrupted["cost"] is None and interrupted["elapsedMs"] is None
    assert all(value is None for value in interrupted["usage"].values())
    async with db.sessions() as session:
        repo = RunRepository(session)
        run = await repo.get_run(STUDENT, meter.run_id)
        events = await repo.events_after(STUDENT, meter.session_id, 0)
    assert run is not None
    assert run.status == (RunStatus.FAILED if recovery == "worker" else RunStatus.INTERRUPTED)
    assert events and all(event.event_type != "assistant.message" for event in events)


async def test_worker_failover_keeps_rejection_and_leaves_unreported_usage_unknown(db: Database) -> None:
    meter = await _admit_worker_run(db)
    secret = "offline-fixture-model-pool-secret-only"
    config = settings().model_copy(update={"model_pool_secret": SecretStr(secret)})
    material = derive_pool_cipher_key(secret)
    async with db.sessions.begin() as session:
        for index, provider in enumerate(("primary", "fallback")):
            session.add_all(
                [
                    ModelPoolChannel(
                        id=provider,
                        name=provider,
                        base_url=f"https://{provider}.invalid/v1",
                        priority=index,
                        models_json=["test-model"],
                        model_profiles_json={
                            "test-model": {
                                "provider": provider,
                                "supports_tools": True,
                                "stream_usage": True,
                                "reasoning_effort_map": {"medium": "medium"},
                            }
                        },
                    ),
                    ModelPoolKey(
                        id=f"{provider}-key",
                        channel_id=provider,
                        sealed_secret_json=seal_pool_secret(material, f"{provider}-fixture-only"),
                    ),
                ]
            )
    sent: list[str] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request.url.host)
        assert request.method == "POST"
        assert json.loads(request.content)["stream_options"] == {"include_usage": True}
        rows = (await exported(meter))["attempts"]
        assert len(rows) == len(sent) and rows[-1]["status"] == "pending"
        if request.url.host == "primary.invalid":
            return httpx.Response(429, json={"error": {"message": "fixture limit", "type": "rate_limit"}})
        return httpx.Response(
            200,
            headers={"Content-Type": "text/event-stream"},
            content=(
                chunk(
                    [
                        {
                            "index": 0,
                            "delta": {"role": "assistant", "content": "你好！"},
                            "finish_reason": "stop",
                        }
                    ]
                )
                + b"data: [DONE]\n\n"
            ),
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler), trust_env=False) as http:
        gateway = ModelGateway(config, http_async_client=http)
        try:
            worker = _worker(db, config, gateway)
            for _ in range(4):
                if not await worker.run_once():
                    break
            else:
                pytest.fail("worker never drained the turn")
        finally:
            await gateway.aclose()

    assert sent == ["primary.invalid", "fallback.invalid"]
    first, second = (await exported(meter))["attempts"]
    assert first["attemptId"] != second["attemptId"] and first["routeId"] != second["routeId"]
    assert [(row["attemptIndex"], row["provider"], row["status"]) for row in (first, second)] == [
        (0, "primary", "rejected"),
        (1, "fallback", "succeeded"),
    ]
    assert (
        first["errorCode"] == "MODEL_PROVIDER_REJECTED" and second["responseModel"] == "provider-model-2026"
    )
    assert all(
        row["cost"] is None and all(value is None for value in row["usage"].values())
        for row in (first, second)
    )
    async with db.sessions() as session:
        run = await RunRepository(session).get_run(STUDENT, meter.run_id)
    assert run is not None and run.status == RunStatus.COMPLETED


async def test_worker_can_claim_after_cancelled_observation_insert(
    db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    meter = await _admit_worker_run(db)
    # Keep the cursor alive so GC cannot mask an unfinished SQLite write.
    inserted: asyncio.Future[Cursor] = asyncio.get_running_loop().create_future()
    original_execute = Cursor.execute

    async def pause_after_insert(
        cursor: Cursor, sql: str, parameters: Iterable[Any] | None = None
    ) -> Cursor:
        result = await original_execute(cursor, sql, parameters)
        if sql.startswith("INSERT INTO main.agent_observation_spans "):
            inserted.set_result(cursor)
            await asyncio.Event().wait()
        return result

    monkeypatch.setattr(Cursor, "execute", pause_after_insert)
    monkeypatch.setattr(observability, "OBSERVATION_WRITE_TIMEOUT_SECONDS", None)
    async with asyncio.timeout(10), asyncio.TaskGroup() as group:
        write = group.create_task(observability.record_observation(
            db,
            meter.run_id,
            1,
            stage="agent_execution",
            status="completed",
            started_at=datetime.now(UTC),
            duration_ms=1,
        ))
        await inserted
        write.cancel()
    assert write.cancelled()

    async with db.sessions() as session:
        claim = await RunRepository(session).claim_next("worker-after-observation")
    assert claim is not None and claim.run_id == meter.run_id


async def test_worker_cancellation_keeps_observed_usage_without_retry(
    db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    meter = await _admit_worker_run(db)
    monkeypatch.setattr(worker_module, "LEASE_SECONDS", 3)
    posted = asyncio.Event()
    sent = 0

    class PartialStream(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            yield chunk(
                [{"index": 0, "delta": {"role": "assistant", "content": "partial"}, "finish_reason": None}],
                usage={"completion_tokens": 2},
            )
            posted.set()
            await asyncio.Event().wait()

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal sent
        sent += 1
        assert request.method == "POST"
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, stream=PartialStream())

    config = settings()
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler), trust_env=False) as http:
        gateway = ModelGateway(config, http_async_client=http)
        worker = _worker(db, config, gateway)
        task = asyncio.create_task(worker.run_once())
        try:
            async with asyncio.timeout(12):
                await posted.wait()
                async with db.sessions() as session:
                    assert await RunRepository(session).cancel(STUDENT, meter.run_id)
                assert await task
            assert not await worker.run_once()
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            await gateway.aclose()

    assert sent == 1
    (row,) = (await exported(meter))["attempts"]
    assert row["status"] == "cancelled" and row["errorCode"] == "MODEL_CANCELLED"
    assert row["usage"]["outputTokens"] == 2 and row["usage"]["inputTokens"] is None and row["cost"] is None
    async with db.sessions() as session:
        repo = RunRepository(session)
        run = await repo.get_run(STUDENT, meter.run_id)
        events = await repo.events_after(STUDENT, meter.session_id, 0)
    assert run is not None and run.status == RunStatus.CANCELLED
    assert events and all(event.event_type != "assistant.message" for event in events)
