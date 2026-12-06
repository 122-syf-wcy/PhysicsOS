from __future__ import annotations

import asyncio
import json
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from langchain_core.messages import AIMessage
from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncEngine

from physicsos_api.agent import pi_turn
from physicsos_api.agent.context_budget import AUTOMATIC_CONTEXT_STRATEGY, count_message_tokens
from physicsos_api.agent.context_history import HISTORY_SUMMARY_LABEL
from physicsos_api.agent.context_history_models import AgentContextCompaction
from physicsos_api.agent.models import ModelGateway, PoolRoute
from physicsos_api.agent.pi_contract import (
    PI_GRAPH_V2,
    PI_GRAPH_V4,
    PI_TEACHING_POLICY,
    V2_HISTORY_ITEMS,
    V4_CONTEXT_ITEMS,
    frame,
)
from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import build_workflows
from physicsos_api.agent.turn_router import TeachingFeatures
from physicsos_api.agent_os.models import AgentMemory, AgentMemoryOperation, AgentMemoryUse, AgentRunTrace
from physicsos_api.agent_os.scheduler import AutomationScheduler
from physicsos_api.agent_os.service import AgentOsService
from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentProject, AgentRun, AgentSession, AgentStepReceipt
from physicsos_api.db.repository import RunRepository
from physicsos_api.identity.models import AuthSchool, AuthUser
from test_context_workflow import seed_dialogue
from test_p2_platform import (
    OTHER_HEADERS,
    OTHER_STUDENT,
    TEACHER,
    TEACHER_HEADERS,
    FakePhysics,
    MultiUserFakeAuth,
)
from test_p2_platform import db as db
from test_pi_candidate import _listen
from test_pi_candidate import postgres_engine as postgres_engine
from test_pi_turn import MODEL, URL, ScriptedModel, _configured

Json = dict[str, Any]
MEMORIES = f"{URL}/agent/memories"
QUESTION = "Explain inertia."
ANSWER = "Inertia is resistance to a change in motion."
ORIGINAL = "Start explanations with a short outline."
PREFERENCE = "Start explanations with a blackboard sketch."
PROJECT_PREFERENCE = "Use a train carriage analogy in this course."
PI_URL = "http://pi-agent:8100"
ENABLED = {"pi_tutor_enabled": True, "pi_tutor_memory_enabled": True}
# Multi-run isolation checks are correctness tests, not latency tests.
RUN_BUDGET = 300


class TeachingModel(ScriptedModel):
    def __init__(self, *, reject: bool = False) -> None:
        super().__init__(uses_tool=False)
        self.answer = ANSWER
        self.reject = reject

    async def ainvoke(self, messages: list[Any]) -> AIMessage:
        self.requests.append(messages)
        if self.reject:
            raise httpx.ConnectError("offline fixture connection failed")
        return AIMessage(content=self.answer)

    def prompt(self, question: str) -> str:
        messages = self.requests[-1]
        assert messages[-1].content == question
        return "\n".join(message.content for message in messages[:-1])


class WindowGateway(ModelGateway):
    """Real route filtering with offline model clients and test-only channel metadata."""

    def __init__(self, settings: Settings, capacity: int | None, *, retry: bool = False) -> None:
        super().__init__(settings)
        self._native = True
        self.provider = TeachingModel()
        self.backends = {"primary": TeachingModel(reject=True), "retry": self.provider} if retry else {
            "primary": self.provider,
        }
        self._set_capacity(capacity)
        self.route_minima: list[int | None] = []
        self.downgrade_on_dispatch = False

    def _set_capacity(self, capacity: int | None) -> None:
        self._pool_routes = [
            PoolRoute(
                channel, channel, "https://offline.invalid/v1", "offline-fixture", (MODEL,),
                {MODEL: capacity} if capacity is not None else {}, priority, 1, key_id=channel,
            )
            for priority, channel in enumerate(self.backends)
        ]
        self._catalog = self._native_catalog()

    async def refresh_from_pool(self, database: Any = None) -> int:
        return len(self._pool_routes)

    def _build_client(self, route: PoolRoute, target: str, reasoning_effort: str | None) -> Any:
        return self.backends[route.channel_id]

    def get_candidate_models(
        self, model_id: str | None = None, context_window_tokens: int | None = None, **requirements: Any,
    ) -> list[tuple[str, str, Any]]:
        self.route_minima.append(context_window_tokens)
        if self.downgrade_on_dispatch:
            self._set_capacity(8_192)
        return super().get_candidate_models(model_id, context_window_tokens, **requirements)


@asynccontextmanager
async def _local_api(
    app: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
    *,
    observed: list[tuple[Json, Json]] | None = None,
    callback_error: str | None = None,
) -> AsyncIterator[tuple[httpx.AsyncClient, list[str]]]:
    transport = httpx.ASGITransport(app=app)
    dispatched: list[str] = []

    async def sidecar(request: httpx.Request) -> httpx.Response:
        _, internal, service, version, runs, rid, endpoint = request.url.path.split("/")
        assert (internal, service, runs, endpoint) == ("internal", "pi", "runs", "turn")
        assert version in {"v2", "v4"}
        dispatched.append(version)
        payload = json.loads(request.content)
        manifest = payload["manifest"]
        if observed is not None:
            observed.append((payload["model"], manifest))
        assert not payload["tools"]
        if version == "v4":
            assert payload["prompt"] == "physicsos-teaching-v4"
            assert all(set(item) == {"id", "kind", "estimatedTokens"} for item in manifest["items"])
        body = {
            "afterToolCallIds": [],
            "manifestId": manifest["manifestId"],
            "contextIds": [item["id"] for item in manifest["items"]],
        }
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://testserver",
            headers={"Authorization": "Bearer " + payload["runTicket"]},
        ) as cb:
            other_version = "v2" if version == "v4" else "v4"
            path = f"/runs/{rid}/model-rounds/1"
            wrong = await cb.post(f"/internal/agent/{other_version}{path}", json={**body, "contextIds": []})
            wrong.raise_for_status()
            assert wrong.json()["code"] == "PI_LEASE_LOST"
            url = f"/internal/agent/{version}{path}"
            first = (await cb.post(url, json=body)).raise_for_status().json()
            if callback_error is not None:
                assert (first["type"], first.get("code")) == ("error", callback_error)
                return httpx.Response(200, content=frame(1, "error", code=callback_error))
            if first["type"] == "message" and first["stopReason"] == "length":
                assert first["text"] == "" and first["toolCalls"] == []
                replay = (await cb.post(url, json=body)).raise_for_status().json()
                assert replay == first
                return httpx.Response(200, content=frame(1, "error", code="MODEL_LENGTH"))
            assert first["type"] == "message" and first["stopReason"] == "stop", first
            replay = (await cb.post(url, json=body)).raise_for_status().json()
            assert replay == first
        return httpx.Response(200, content=frame(1, "draft", text=first["text"], claims=[]))

    monkeypatch.setattr(
        pi_turn, "_new_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(sidecar))
    )
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(transport=transport, base_url="http://testserver", headers=TEACHER_HEADERS) as api,
    ):
        yield api, dispatched


async def _session(
    api: httpx.AsyncClient,
    project: str | None = None,
    *,
    headers: dict[str, str] | None = None,
) -> str:
    reply = await api.post(f"{URL}/sessions", json={"workspaceId": project}, headers=headers)
    return reply.raise_for_status().json()["id"]


def _turn(sid: str, request_id: str, content: str = QUESTION, **controls: Any) -> Json:
    return {"sessionId": sid, "requestId": request_id, "content": content, **controls}


async def _post(api: httpx.AsyncClient, turn: Json, *, headers: dict[str, str] | None = None) -> Json:
    reply = await api.post(f"{URL}/sessions/{turn['sessionId']}/runs", json=turn, headers=headers)
    assert reply.status_code == 202, reply.text
    return reply.json()


async def _history(
    api: httpx.AsyncClient, sid: str, rid: str, headers: dict[str, str] | None = None
) -> list[Json]:
    reply = await api.get(f"{URL}/sessions/{sid}/history", params={"limit": 200}, headers=headers)
    return [event for event in reply.raise_for_status().json() if event["runId"] == rid]


async def _finish(
    api: httpx.AsyncClient,
    sid: str,
    rid: str,
    *,
    error: str | None = None,
    headers: dict[str, str] | None = None,
) -> Json:
    async with asyncio.timeout(RUN_BUDGET):
        while True:
            reply = (await api.get(f"{URL}/runs/{rid}", headers=headers)).raise_for_status().json()
            if reply["status"] not in {"queued", "running", "waiting"}:
                break
            await asyncio.sleep(0.05)
    events = await _history(api, sid, rid, headers)
    assert reply["status"] == ("completed" if error is None else "failed"), events
    kinds = [event["eventType"] for event in events]
    assert kinds.count("user.message") == 1, events
    terminal = "assistant.message" if error is None else "run.failed"
    assert [kind for kind in kinds if kind in {"assistant.message", "run.failed"}] == [terminal], events
    (data,) = (event["data"] for event in events if event["eventType"] == terminal)
    if error is not None:
        assert data["code"] == error, data
    return data


async def _memories(api: httpx.AsyncClient, **query: str) -> list[Json]:
    return (await api.get(MEMORIES, params=query)).raise_for_status().json()["items"]


def _reference(memory: Json) -> Json:
    return {
        "kind": "memory", "id": memory["id"], "memoryVersion": memory["version"],
        "title": "untrusted-client-title", "summary": "untrusted-client-summary",
    }


def _recalled(memory: Json) -> Json:
    return {key: memory[key] for key in ("id", "title", "category", "version")}


async def _steps(db: Database, rid: str) -> dict[str, Json]:
    async with db.sessions() as sql:
        rows = await sql.execute(
            select(AgentStepReceipt.step_key, AgentStepReceipt.result).where(AgentStepReceipt.run_id == rid)
        )
        return dict(rows.tuples().all())


async def _uses(db: Database, rid: str) -> list[tuple[str, int]]:
    async with db.sessions() as sql:
        rows = await sql.execute(
            select(AgentMemoryUse.memory_id, AgentMemoryUse.version).where(AgentMemoryUse.run_id == rid)
        )
        return [(memory, version) for memory, version in rows.tuples()]


@pytest.mark.parametrize("case", ["recovers", "length-twice", "unknown"])
async def test_scheduled_practice_only_regenerates_a_known_truncation(
    db: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, case: str,
) -> None:
    steering = "给一道简短原创题及答案"
    config = _configured(tmp_path, True).model_copy(update={**ENABLED, "agent_max_run_seconds": RUN_BUDGET})

    class PracticeModel(TeachingModel):
        async def ainvoke(self, messages: list[Any]) -> AIMessage:
            self.requests.append(messages)
            if case == "unknown":
                raise httpx.ReadTimeout("provider response not received")
            if len(self.requests) == 1 or case == "length-twice":
                return AIMessage(content="private truncated draft", response_metadata={"finish_reason": "length"})
            assert steering in messages[0].content
            return AIMessage(content="练习：为什么小车离开斜坡后仍会向前？答案：小车具有惯性。")

    gateway = WindowGateway(config, None)
    model = PracticeModel()
    gateway.backends["primary"] = model
    async with db.sessions.begin() as session:
        session.add(AuthSchool(id=TEACHER.school_id, name="Study fixture"))
        session.add(AuthUser(
            id=TEACHER.account_id, owner_key=TEACHER.owner_key, school_id=TEACHER.school_id,
            username=TEACHER.username, display_name="Teacher", password_hash="unused", role=TEACHER.role,
        ))
    app = create_app(config, database=db, auth_provider=MultiUserFakeAuth(), model_gateway=gateway)
    async with _local_api(app, monkeypatch, callback_error="MODEL_OUTCOME_UNKNOWN" if case == "unknown" else None) as (api, turns):
        async with db.sessions() as session:
            job = await AgentOsService(session).create_automation(
                TEACHER, name="Test practice recovery", cron_expr="0 20 * * *",
                prompt="/quiz 请出惯性的练习题。", enabled=True,
            )
        scheduler = AutomationScheduler(
            database=db, coordinator=app.state.run_coordinator, hub=app.state.event_hub,
            teaching_features=TeachingFeatures(enabled=True),
        )
        admission = await scheduler.trigger_now(TEACHER, job["id"])
        assert admission is not None
        sid, rid = admission["sessionId"], admission["runId"]
        error = {"length-twice": "MODEL_LENGTH", "unknown": "MODEL_OUTCOME_UNKNOWN"}.get(case)
        data = await _finish(api, sid, rid, error=error)
        attempts = (await api.get(f"{URL}/runs/{rid}/metering")).raise_for_status().json()["attempts"]
        history = await _history(api, sid, rid)
    assert turns == ["v4"]
    assert "private truncated draft" not in str(history)
    assert all(attempt["requestedEffort"] == "low" for attempt in attempts)
    assert steering not in model.requests[0][0].content
    if case == "unknown":
        assert len(model.requests) == 1 and [row["status"] for row in attempts] == ["unknown"]
    else:
        assert len(model.requests) == 2
        assert attempts[0]["errorCode"] == "MODEL_LENGTH" and attempts[0]["status"] == "failed"
        assert attempts[0]["attemptId"] != attempts[1]["attemptId"]
        if case == "recovers":
            assert attempts[1]["status"] == "succeeded" and "答案" in data["content"]
        else:
            assert attempts[1]["errorCode"] == "MODEL_LENGTH"


@pytest.mark.parametrize("version,capacity,expected", [("v2", 128_000, 128_000), ("v4", 1_000_000, 800_000)])
async def test_automatic_window_expands_pi_history_and_compacts_count_pressure(
    db: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
    version: str, capacity: int, expected: int,
) -> None:
    v4 = version == "v4"
    settings = _configured(tmp_path, True).model_copy(update={
        "pi_tutor_enabled": v4, "pi_dialogue_enabled": not v4, "agent_max_run_seconds": RUN_BUDGET,
    })
    gateway = WindowGateway(settings, capacity, retry=v4)
    app = create_app(settings, database=db, auth_provider=MultiUserFakeAuth(), model_gateway=gateway,
                     physics_runtime=FakePhysics())
    observed: list[tuple[Json, Json]] = []
    async with _local_api(app, monkeypatch, observed=observed) as (api, dispatched):
        workspace = None
        if v4:
            project = await api.post(f"{URL}/projects", json={"title": "Ordinary text project"})
            workspace = project.raise_for_status().json()["id"]
        sid = await _session(api, workspace)
        await seed_dialogue(db, sid, turns=64)
        # The web passes a matching projectId in project sessions and may keep search enabled.
        rid = (await _post(api, _turn(sid, "automatic", projectId=workspace, searchEnabled=True)))["runId"]
        assert (await _finish(api, sid, rid))["content"] == ANSWER
        assert dispatched == [version]

    model, manifest = observed[0]
    assert model["contextWindow"] == expected and gateway.route_minima == [expected]
    assert 24_000 < manifest["tokenBudget"] < expected - model["maxOutputTokens"]
    assert len(manifest["items"]) == (V4_CONTEXT_ITEMS if v4 else V2_HISTORY_ITEMS)
    assert manifest["items"][0]["kind"] == "summary"
    (messages,) = gateway.provider.requests
    assert count_message_tokens(messages[1:-1]) > 24_000
    assert messages[1].content.startswith(HISTORY_SUMMARY_LABEL)
    assert "第0轮老师提问" in messages[1].content
    assert [m.type for m in messages[2:-1]] == ["human", "ai"] * (len(manifest["items"]) - 1)
    assert "第63轮助教回答" in messages[-2].content and messages[-1].content == QUESTION
    assert "old-summary-must-not-be-sent" not in str([m.content for m in messages])
    if v4:
        assert [[m.content for m in batch] for batch in gateway.backends["primary"].requests] == [
            [m.content for m in messages]
        ]
    async with db.sessions() as sql:
        run = await sql.get(AgentRun, rid)
        assert run is not None and run.state_json["context_budget_strategy"] == AUTOMATIC_CONTEXT_STRATEGY
        assert "context_window_tokens" not in run.state_json
        head = await sql.get(AgentContextCompaction, sid)
        assert head is not None and head.as_of_seq == 129
        assert head.policy_version == AUTOMATIC_CONTEXT_STRATEGY


@pytest.mark.parametrize("capacity,expected", [(None, 8_192), (16_384, 16_384)])
async def test_automatic_small_or_unknown_window_leaves_room_for_output(
    db: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capacity: int | None, expected: int,
) -> None:
    settings = _configured(tmp_path, True).model_copy(update={
        "pi_tutor_enabled": True, "agent_max_output_tokens": 16_384,
    })
    gateway = WindowGateway(settings, capacity)
    app = create_app(settings, database=db, auth_provider=MultiUserFakeAuth(), model_gateway=gateway,
                     physics_runtime=FakePhysics())
    observed: list[tuple[Json, Json]] = []
    async with _local_api(app, monkeypatch, observed=observed) as (api, _):
        sid = await _session(api)
        await seed_dialogue(db, sid)
        rid = (await _post(api, _turn(sid, "small-automatic")))["runId"]
        assert (await _finish(api, sid, rid))["content"] == ANSWER
    (model, manifest), = observed
    (messages,) = gateway.provider.requests
    assert model["contextWindow"] == expected and model["maxOutputTokens"] == expected // 2
    assert gateway.route_minima == [capacity]
    assert 0 < sum(item["estimatedTokens"] for item in manifest["items"]) <= manifest["tokenBudget"]
    assert count_message_tokens(messages) + model["maxOutputTokens"] + 256 < expected


async def test_a_smaller_route_cannot_receive_an_already_pinned_large_prompt(
    db: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _configured(tmp_path, True).model_copy(update={"pi_tutor_enabled": True})
    gateway = WindowGateway(settings, 1_000_000)
    gateway.downgrade_on_dispatch = True
    app = create_app(settings, database=db, auth_provider=MultiUserFakeAuth(), model_gateway=gateway,
                     physics_runtime=FakePhysics())
    async with _local_api(app, monkeypatch, callback_error="MODEL_ROUTE_UNAVAILABLE") as (api, _):
        sid = await _session(api)
        await seed_dialogue(db, sid)
        rid = (await _post(api, _turn(sid, "capacity-changed")))["runId"]
        await _finish(api, sid, rid, error="MODEL_ROUTE_UNAVAILABLE")
        meter = (await api.get(f"{URL}/runs/{rid}/metering")).raise_for_status().json()
        assert meter["attempts"] == []
    assert gateway.route_minima == [800_000] and not gateway.provider.requests


@pytest.mark.parametrize("kind", ["legacy", "explicit", "pinned"])
async def test_automatic_strategy_does_not_replace_prior_settings_or_explicit_windows(
    db: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str,
) -> None:
    settings = _configured(tmp_path, False).model_copy(update={"pi_tutor_enabled": True})
    gateway = WindowGateway(settings, 1_000_000)
    auth, physics = MultiUserFakeAuth(), FakePhysics()
    app = create_app(settings, database=db, auth_provider=auth, model_gateway=gateway, physics_runtime=physics)
    observed: list[tuple[Json, Json]] = []
    async with _local_api(app, monkeypatch, observed=observed) as (api, _):
        sid = await _session(api)
        controls = {"contextWindowTokens": 1_000_000} if kind == "explicit" else {}
        turn = _turn(sid, "old-state", contextScope="full", **controls)
        receipt = await _post(api, turn)
        rid = receipt["runId"]
        async with db.sessions.begin() as sql:
            run = await sql.get(AgentRun, rid)
            assert run is not None
            pinned = dict(run.state_json)
            if kind != "explicit":
                # Simulate a run accepted by the previous release.
                pinned.pop("context_budget_strategy")
                if kind == "pinned":
                    pinned["pi_model"] = {"id": MODEL, "contextWindow": 8_192, "maxOutputTokens": 512}
                run.state_json = pinned
            assert "context_budget_strategy" not in pinned
        assert await _post(api, turn) == receipt
        worker = AgentWorker(settings, db, auth, app.state.knowledge_retriever, physics,
                             build_workflows(settings, gateway))
        assert await worker.run_once()
        assert (await _finish(api, sid, rid))["content"] == ANSWER
    (model, manifest), = observed
    assert model["contextWindow"] == (1_000_000 if kind == "explicit" else 8_192)
    expected_output = {
        "pinned": 512, "legacy": min(4_096, settings.agent_max_output_tokens),
        "explicit": settings.agent_max_output_tokens,
    }
    assert model["maxOutputTokens"] == expected_output[kind]
    assert (manifest["tokenBudget"] == 24_000) is (kind == "explicit")
    async with db.sessions() as sql:
        run = await sql.get(AgentRun, rid)
        assert run is not None and "context_budget_strategy" not in run.state_json


async def test_pi_v4_switches_default_off_and_admission_is_pinned(
    db: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    flags = (
        *ENABLED, "pi_tutor_research_enabled", "pi_tutor_public_search_enabled",
        "pi_tutor_problem_enabled", "pi_tutor_work_enabled",
    )
    for flag in flags:
        monkeypatch.delenv(f"PHYSICSOS_BACKEND_{flag.upper()}", raising=False)
    settings = _configured(tmp_path, False).model_copy(
        update={"pi_dialogue_enabled": False, "agent_max_run_seconds": RUN_BUDGET}
    )
    assert not any(getattr(settings, flag) for flag in flags)
    auth, model, physics = MultiUserFakeAuth(), TeachingModel(), FakePhysics()
    app = create_app(settings, database=db, auth_provider=auth, model_gateway=model, physics_runtime=physics)

    async def execute(
        api: httpx.AsyncClient, sid: str, rid: str, graph: str, *, memory: bool | None = None
    ) -> Json:
        current = app.state.settings
        worker = AgentWorker(
            current, db, auth, app.state.knowledge_retriever, physics, build_workflows(current, model)
        )
        assert await worker.run_once()
        answer = await _finish(api, sid, rid)
        assert answer["content"] == ANSWER
        assert (await _steps(db, rid))["pi.final"]["backend"] == graph
        async with db.sessions() as sql:
            row = await sql.get(AgentRun, rid)
            assert row is not None and row.graph_name == graph
            if memory is None:
                assert PI_TEACHING_POLICY not in row.state_json
            else:
                assert row.state_json[PI_TEACHING_POLICY]["memory"] is memory
        return answer

    async with _local_api(app, monkeypatch) as (api, dispatched):
        sid = await _session(api)
        rid = (await _post(api, _turn(sid, "default")))["runId"]
        async with db.sessions() as sql:
            row = await sql.get(AgentRun, rid)
            assert row is not None and row.graph_name == "physicsos.tutor.v1"
            assert PI_TEACHING_POLICY not in row.state_json
        cancelled = (await api.post(f"{URL}/sessions/{sid}/cancel")).raise_for_status().json()
        assert cancelled["cancelledRunIds"] == [rid]

        stored = await api.post(MEMORIES, json={"title": "Style", "content": PREFERENCE, "pinned": True})
        memory = stored.raise_for_status().json()["item"]
        unsupported = await api.post(
            f"{URL}/sessions/{sid}/runs",
            json=_turn(sid, "unsupported-reference", contextItems=[_reference(memory)]),
        )
        assert unsupported.status_code == 422
        assert unsupported.json()["error"]["code"] == "CONTEXT_MEMORY_UNSUPPORTED"
        app.state.settings = settings.model_copy(update={"pi_dialogue_enabled": True})
        old_sid = await _session(api)
        old = _turn(old_sid, "admitted-on-v2")
        original = await _post(api, old)

        enabled = settings.model_copy(update=ENABLED)
        app.state.settings = enabled
        assert await _post(api, {**old, "memoryMode": "auto"}) == original
        conflict = await api.post(f"{URL}/sessions/{old_sid}/runs", json={**old, "memoryMode": "off"})
        assert conflict.status_code == 409
        assert "recalledMemories" not in await execute(api, old_sid, original["runId"], PI_GRAPH_V2)
        assert PREFERENCE not in model.prompt(QUESTION)

        app.state.settings = settings.model_copy(update={"pi_tutor_enabled": True})
        gated_sid = await _session(api)
        gated = (await _post(api, _turn(gated_sid, "memory-not-enabled")))["runId"]
        app.state.settings = enabled
        assert "recalledMemories" not in await execute(api, gated_sid, gated, PI_GRAPH_V4, memory=False)
        assert PREFERENCE not in model.prompt(QUESTION)

        active_sid = await _session(api)
        active = (await _post(api, _turn(active_sid, "memory-enabled")))["runId"]
        app.state.settings = settings
        answer = await execute(api, active_sid, active, PI_GRAPH_V4, memory=True)
        assert answer["recalledMemories"] == [_recalled(memory)]
        assert PREFERENCE in model.prompt(QUESTION)
        assert dispatched == ["v2", "v4", "v4"] and len(model.requests) == 3


async def _remember_and_recall(api: httpx.AsyncClient, db: Database, model: TeachingModel) -> Json:
    save_sid = await _session(api)
    save = _turn(save_sid, "explicit-save", f"/remember {ORIGINAL}")
    saved = (await _post(api, save))["runId"]
    assert (await _finish(api, save_sid, saved))["memoryAction"] == "saved"
    assert (await _post(api, save))["runId"] == saved
    assert (await _finish(api, save_sid, saved))["memoryAction"] == "saved"
    assert not model.requests
    assert set(await _steps(db, saved)) == {"pi.memory"}
    meter = (await api.get(f"{URL}/runs/{saved}/metering")).raise_for_status().json()
    assert meter["attempts"] == []
    (created,) = await _memories(api)
    assert created["content"] == ORIGINAL and created["source"] == "agent" and created["pinned"]
    update = await api.patch(f"{MEMORIES}/{created['id']}", json={
        "expectedVersion": created["version"], "title": "Blackboard preference", "content": PREFERENCE,
    })
    stored = update.raise_for_status().json()["item"]
    assert stored["version"] == created["version"] + 1

    sid = await _session(api)
    assert sid != save_sid
    auto = (await _post(api, _turn(sid, "automatic-recall")))["runId"]
    assert (await _finish(api, sid, auto))["recalledMemories"] == [_recalled(stored)]
    assert PREFERENCE in model.prompt(QUESTION) and ORIGINAL not in model.prompt(QUESTION)

    recall = _turn(sid, "explicit-recall", contextItems=[_reference(stored)])
    rid = (await _post(api, recall))["runId"]
    answer = await _finish(api, sid, rid)
    assert answer["content"] == ANSWER and answer["recalledMemories"] == [_recalled(stored)]
    prompt = model.prompt(QUESTION)
    assert PREFERENCE in prompt and stored["title"] in prompt
    assert "untrusted-client-" not in prompt and ORIGINAL not in prompt
    assert (await _post(api, recall))["runId"] == rid
    assert await _finish(api, sid, rid) == answer
    assert len(model.requests) == 2
    assert (await _steps(db, rid))["pi.final"]["backend"] == PI_GRAPH_V4
    assert await _uses(db, rid) == [(stored["id"], stored["version"])]
    (row,) = await _memories(api)
    assert row["usageCount"] == 2

    prior = "Explain friction."
    seed = (await _post(api, _turn(sid, "ordinary-history", prior, memoryMode="off")))["runId"]
    assert "recalledMemories" not in await _finish(api, sid, seed)
    history_only = _turn(sid, "history-without-memory", contextScope="full", memoryMode="off")
    off = (await _post(api, history_only))["runId"]
    assert "recalledMemories" not in await _finish(api, sid, off)
    prompt = model.prompt(QUESTION)
    assert prior in prompt and ANSWER in prompt and PREFERENCE not in prompt
    assert not await _uses(db, off)

    single = (await _post(api, _turn(sid, "memory-without-history", contextScope="single")))["runId"]
    assert (await _finish(api, sid, single))["recalledMemories"] == [_recalled(stored)]
    assert PREFERENCE in model.prompt(QUESTION) and prior not in model.prompt(QUESTION)

    off_save = _turn(save_sid, "save-with-memory-off", "/remember An unused preference.", memoryMode="off")
    off_rid = (await _post(api, off_save))["runId"]
    assert (await _finish(api, save_sid, off_rid))["memoryAction"] == "not_saved"
    assert len(model.requests) == 5
    assert [row["id"] for row in await _memories(api)] == [stored["id"]]
    return stored


async def _assert_containment(api: httpx.AsyncClient, model: TeachingModel, personal: Json) -> None:
    course, other_course = [
        (await api.post(f"{URL}/projects", json={"title": title})).raise_for_status().json()["id"]
        for title in ("Mechanics", "Optics")
    ]
    sid = await _session(api, course)
    saved = (await _post(api, _turn(sid, "remember-in-project", f"/remember {PROJECT_PREFERENCE}")))["runId"]
    assert (await _finish(api, sid, saved))["memoryAction"] == "saved"
    (scoped,) = await _memories(api, q=PROJECT_PREFERENCE)
    assert scoped["projectId"] == course

    outsider = {"cookie": OTHER_HEADERS["cookie"]}  # Keep the client's origin for either transport.
    for workspace, headers, expected, refused in (
        (course, None, [personal, scoped], None),
        (other_course, None, [personal], scoped),
        (None, None, [personal], None),
        (None, outsider, [], personal),
    ):
        sid = await _session(api, workspace, headers=headers)
        turn = _turn(sid, "recall-in-scope", contextScope="single")
        rid = (await _post(api, turn, headers=headers))["runId"]
        answer = await _finish(api, sid, rid, headers=headers)
        assert {item["id"]: item for item in answer.get("recalledMemories", [])} == {
            item["id"]: _recalled(item) for item in expected
        }
        prompt = model.prompt(QUESTION)
        for memory in (personal, scoped):
            assert (memory["content"] in prompt) is (memory in expected)

        if refused is not None:
            calls = len(model.requests)
            forged = _turn(sid, "out-of-scope-ref", contextItems=[_reference(refused)])
            blocked = (await _post(api, forged, headers=headers))["runId"]
            await _finish(api, sid, blocked, error="CONTEXT_MEMORY_CHANGED", headers=headers)
            assert len(model.requests) == calls


async def _assert_deletion_fence(
    api: httpx.AsyncClient,
    db: Database,
    model: TeachingModel,
    memory: Json,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sid = await _session(api)
    turn = _turn(sid, "forget-before-publication", contextItems=[_reference(memory)])
    ready, release = asyncio.Event(), asyncio.Event()
    commit = RunRepository.commit_step

    async def pause_before_commit(repo: RunRepository, **kwargs: Any) -> AgentStepReceipt:
        # Both Pi transports have returned the draft and Python has passed its unlocked context check.
        if kwargs["step_key"] == "pi.final":
            ready.set()
            await release.wait()
        return await commit(repo, **kwargs)

    calls = len(model.requests)
    model.answer = f"{ANSWER} {memory['content']}"
    with monkeypatch.context() as patch:
        patch.setattr(RunRepository, "commit_step", pause_before_commit)
        rid = (await _post(api, turn))["runId"]
        try:
            await asyncio.wait_for(ready.wait(), timeout=35)
            assert len(model.requests) == calls + 1 and memory["content"] in model.prompt(QUESTION)
            assert set(await _steps(db, rid)) == {"pi.model:1"}
            assert [e["eventType"] for e in await _history(api, sid, rid)] == ["user.message"]
            removed = await api.delete(
                f"{MEMORIES}/{memory['id']}", params={"expectedVersion": memory["version"]}
            )
            assert removed.status_code == 204, removed.text
            replay = await _post(api, turn)
            assert replay["runId"] == rid and replay["status"] == "running"
        finally:
            release.set()
        await _finish(api, sid, rid, error="CONTEXT_MEMORY_CHANGED")

    replay = await _post(api, turn)
    assert replay["runId"] == rid and replay["status"] == "failed"
    await _finish(api, sid, rid, error="CONTEXT_MEMORY_CHANGED")
    assert len(model.requests) == calls + 1 and not await _uses(db, rid)
    assert set(await _steps(db, rid)) == {"pi.model:1"}
    assert memory["content"] not in json.dumps(await _history(api, sid, rid))
    assert memory["id"] not in {row["id"] for row in await _memories(api)}


async def _memory_journey(
    api: httpx.AsyncClient, db: Database, model: TeachingModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    personal = await _remember_and_recall(api, db, model)
    await _assert_containment(api, model, personal)
    await _assert_deletion_fence(api, db, model, personal, monkeypatch)


async def test_pi_v4_memory_journey(db: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    settings = _configured(tmp_path, True).model_copy(update={**ENABLED, "agent_max_run_seconds": RUN_BUDGET})
    model = TeachingModel()
    app = create_app(
        settings, database=db, auth_provider=MultiUserFakeAuth(), model_gateway=model,
        physics_runtime=FakePhysics(),
    )
    async with _local_api(app, monkeypatch) as (api, dispatched):
        await _memory_journey(api, db, model, monkeypatch)
        assert dispatched == ["v4"] * len(model.requests)


async def test_failed_memory_write_rolls_back_and_never_publishes_success(
    db: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _configured(tmp_path, True).model_copy(update={**ENABLED, "agent_max_run_seconds": RUN_BUDGET})
    model = TeachingModel()
    app = create_app(
        settings, database=db, auth_provider=MultiUserFakeAuth(), model_gateway=model,
        physics_runtime=FakePhysics(),
    )
    create = AgentOsService.create_memory

    async def fail_after_flush(service: AgentOsService, *args: Any, **kwargs: Any) -> Json:
        await create(service, *args, **kwargs)
        raise SQLAlchemyError("synthetic transaction failure")

    monkeypatch.setattr(AgentOsService, "create_memory", fail_after_flush)
    async with _local_api(app, monkeypatch) as (api, dispatched):
        sid = await _session(api)
        turn = _turn(sid, "write-failure", f"/remember {ORIGINAL}")
        accepted = await _post(api, turn)
        rid = accepted["runId"]
        await _finish(api, sid, rid, error="AGENT_STEP_FAILED")
        assert (await _post(api, turn))["runId"] == rid
        assert not await _memories(api)
        assert "已记住" not in repr(await _history(api, sid, rid))
        assert not dispatched and not model.requests


@pytest.mark.skipif(
    os.getenv("PHYSICSOS_TEST_PI_URL") != PI_URL, reason="requires the isolated Pi verification sidecar"
)
async def test_real_pi_v4_memory_journey(
    postgres_engine: AsyncEngine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = Settings(
        environment="test",
        trusted_hosts=("127.0.0.1", "pi-tests"),
        blob_storage_dir=tmp_path,
        in_process_chat_streaming=True,
        pi_agent_url=PI_URL,
        pi_agent_token_file=Path("/run/configs/pi-service"),
        pi_ticket_key_file=Path("/run/configs/pi-ticket"),
        agent_max_run_seconds=RUN_BUDGET,
        **ENABLED,
    )
    db = Database(settings, engine=postgres_engine)
    model = TeachingModel()
    app = create_app(
        settings, database=db, auth_provider=MultiUserFakeAuth(), model_gateway=model,
        physics_runtime=FakePhysics(),
    )
    try:
        async with _listen(app), httpx.AsyncClient(
            base_url="http://127.0.0.1:8000", trust_env=False, timeout=45,
            headers={**TEACHER_HEADERS, "origin": "http://127.0.0.1:8000"},
        ) as api:
            await _memory_journey(api, db, model, monkeypatch)
    finally:
        accounts = (TEACHER.account_id, OTHER_STUDENT.account_id)
        async with db.sessions.begin() as sql:
            for table in (
                AgentMemoryUse, AgentMemoryOperation, AgentMemory, AgentRunTrace, AgentSession, AgentProject,
            ):
                await sql.execute(delete(table).where(table.account_id.in_(accounts)))
