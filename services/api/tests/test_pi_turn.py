from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from langchain_core.messages import AIMessage, ToolMessage
from sqlalchemy import select, update

from physicsos_api.agent import pi_turn
from physicsos_api.agent.model_metering import ModelMeter
from physicsos_api.agent.pi_contract import (
    PI_GRAPH,
    TOOL_NAME,
    Draft,
    PiFault,
    PiModel,
    RunTicket,
    authorize_ticket,
    frame,
    sign_ticket,
    turn_events,
)
from physicsos_api.agent.pi_state import PiState
from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import build_workflows
from physicsos_api.app import create_app
from physicsos_api.conversations.problem_models import ConversationProblemVersion
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentRun, AgentStepReceipt
from physicsos_api.db.repository import RunRepository
from physicsos_api.schemas import AgentRequest, ModelCatalogResponse, ModelDescriptor
from test_p2_platform import TEACHER, TEACHER_HEADERS, MultiUserFakeAuth
from test_p2_platform import db as db

STEM = (
    "在光滑水平面上，A 在 B 左侧，取向右为正，A 的质量为 2 kg，B 的质量为 4 kg，"
    "A 的初速度为 +6 m/s，B 的初速度为 -3 m/s，碰后两球粘在一起，求碰后两球的共同速度。"
)
BAD_DRAFT = "两球粘住后仍向右走，碰后速度 73.19 m/s。"
MODEL = "pi-fixture"
CALL_ID = "collision-call"
URL = "/physicsos/v1"


class ScriptedModel:
    configured = True

    def __init__(self, uses_tool: bool) -> None:
        self.requests: list[list[Any]] = []
        self.uses_tool = uses_tool

    def resolve_model_id(self, requested: str | None) -> str:
        return requested or MODEL

    def context_window_tokens(self, _: str | None) -> int:
        return 65_536

    def list_models(self) -> ModelCatalogResponse:
        return ModelCatalogResponse(
            models=[ModelDescriptor(id=MODEL, name=MODEL, context_window_tokens=65_536, supports_tools=True)],
            default_model=MODEL,
        )

    def get_chat_model(self, _: str | None) -> ScriptedModel:
        return self

    def bind_tools(self, tools: list[dict[str, Any]]) -> ScriptedModel:
        assert [tool["function"]["name"] for tool in tools] == [TOOL_NAME]
        return self

    async def ainvoke(self, messages: list[Any]) -> AIMessage:
        self.requests.append(messages)
        if self.uses_tool and not any(isinstance(m, ToolMessage) for m in messages):
            return AIMessage(content="", tool_calls=[{"id": CALL_ID, "name": TOOL_NAME, "args": {}}])
        return AIMessage(content=BAD_DRAFT)


class CollisionCompute:
    enabled = True

    def __init__(self, mismatch: bool) -> None:
        self.requests: list[tuple[dict[str, Any], str]] = []
        self.mismatch = mismatch

    async def collision_evidence(
        self, scene: dict[str, Any], revision: int, operation: str
    ) -> dict[str, Any]:
        self.requests.append((scene, operation))
        return {
            "operationId": operation,
            "sceneId": scene["id"],
            "revision": revision,
            "engineId": "engine-collision",
            "engineVersion": "1.0.0-fixture",
            "verificationStatus": "passed",
            "impact": {"bodyA": "body_a", "bodyB": "body_b", "timeSeconds": 0.1},
            "bodies": [
                {"id": "body_a", "massKg": 2, "initialVxMps": 6, "finalVxMps": 6 if self.mismatch else 0},
                {"id": "body_b", "massKg": 4, "initialVxMps": -3, "finalVxMps": 6 if self.mismatch else 0},
            ],
        }


def _configured(tmp_path: Path, hot: bool) -> Settings:
    service = tmp_path / "service-token"
    signing = tmp_path / "ticket-key"
    for path, value in ((service, "s" * 40), (signing, "t" * 40)):
        path.write_text(value, encoding="ascii")
        path.chmod(0o400)
    return Settings(
        environment="test",
        trusted_hosts=("testserver",),
        blob_storage_dir=tmp_path,
        in_process_chat_streaming=hot,
        pi_collision_enabled=True,
        pi_agent_url="http://pi.test",
        pi_agent_token_file=service,
        pi_ticket_key_file=signing,
        agent_max_run_seconds=90,
    )


async def _one_final(db: Database, sid: str, rid: str) -> tuple[Any, list[Any]]:
    async with db.sessions() as db_session:
        repo = RunRepository(db_session)
        async with asyncio.timeout(45):
            while True:
                run = await repo.get_run(TEACHER, rid)
                if run and run.status not in {"queued", "running"}:
                    break
                await db_session.rollback()
                await asyncio.sleep(0.1)
        events = await repo.events_after(TEACHER, sid, 0)
        return run, events or []


@pytest.mark.parametrize(
    "hot,uses_tool,mismatch", [(True, True, False), (False, False, False), (True, False, True)]
)
async def test_pi_advances_only_committed_rounds_and_never_publishes_the_draft(
    db: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    hot: bool,
    uses_tool: bool,
    mismatch: bool,
) -> None:
    settings = _configured(tmp_path, hot)
    models, physics, auth = ScriptedModel(uses_tool), CollisionCompute(mismatch), MultiUserFakeAuth()
    app = create_app(settings, database=db, auth_provider=auth, model_gateway=models, physics_runtime=physics)
    transport = httpx.ASGITransport(app=app)
    private: list[str] = []

    async def script_pi(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer " + "s" * 40
        rid = request.url.path.split("/")[-2]
        body = json.loads(request.content)
        ticket = body["runTicket"]
        assert body["limits"] == {"maxModelRounds": 2, "maxToolCalls": 1}
        assert body["problemRef"]["revision"] == 1
        callback = f"/internal/agent/v1/runs/{rid}"
        async with httpx.AsyncClient(
            transport=transport, base_url="http://testserver", headers={"Authorization": f"Bearer {ticket}"}
        ) as pi:
            # A valid ticket is still not permission to invent a tool call.
            assert (
                await pi.post(f"{callback}/tools/{CALL_ID}", json={"name": TOOL_NAME, "arguments": {}})
            ).status_code == 403
            first = await pi.post(f"{callback}/model-rounds/1", json={"afterToolCallId": None})
            previous = await pi.post(f"{callback}/model-rounds/1", json={"afterToolCallId": None})
            assert first.content == previous.content
            private.append(first.text)
            assert len(models.requests) == 1
            if uses_tool:
                assert first.json()["stopReason"] == "tool_use", first.text
                tool_url = f"{callback}/tools/{CALL_ID}"
                denied = await pi.post(tool_url, json={"name": TOOL_NAME, "arguments": {"massA": 12}})
                assert denied.status_code == 422 and not physics.requests
                tool_body: dict[str, Any] = {"name": TOOL_NAME, "arguments": {}}
                a, b = await asyncio.gather(
                    pi.post(tool_url, json=tool_body), pi.post(tool_url, json=tool_body)
                )
                assert sorted([a.status_code, b.status_code]) in ([200, 200], [200, 409])
                good = a if a.status_code == 200 else b
                assert set(good.json()) == {"status", "code", "receiptId", "quantities"}
                assert good.json()["status"] == "verified", good.text
                second = await pi.post(f"{callback}/model-rounds/2", json={"afterToolCallId": CALL_ID})
                assert second.json()["text"] == BAD_DRAFT, second.text
            else:
                assert first.json()["text"] == BAD_DRAFT, first.text
        return httpx.Response(
            200,
            content=frame(1, "progress", status="model") + frame(2, "draft", text=BAD_DRAFT, claims=[]),
        )

    monkeypatch.setattr(
        pi_turn, "_new_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(script_pi))
    )
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=transport,
            base_url="http://testserver",
            headers=TEACHER_HEADERS,
        ) as api,
    ):
        sid = (await api.post(f"{URL}/sessions", json={"title": "Pi collision fixture"})).json()["id"]
        response = await api.post(
            f"{URL}/sessions/{sid}/runs",
            json={
                "sessionId": sid,
                "requestId": "fixture-turn",
                "content": STEM,
            },
        )
        assert response.status_code == 202, response.text
        rid = response.json()["runId"]
        if not hot:
            worker = AgentWorker(
                settings, db, auth, app.state.knowledge_retriever, physics, build_workflows(settings, models)
            )
            assert await worker.run_once()
        run, events = await _one_final(db, sid, rid)
        assert run and run.status == "completed", [event.data for event in events]
        (answer,) = [event.data for event in events if event.event_type == "assistant.message"]
        assert answer["verification"]["status"] == ("conflict" if mismatch else "verified")
        assert ("0 m/s" in answer["content"]) is not mismatch
        assert "73.19" not in json.dumps([event.model_dump() for event in events], default=str)
        assert len(physics.requests) == 1 and len(models.requests) == (2 if uses_tool else 1)
        meter = await api.get(f"{URL}/runs/{rid}/metering")
        assert meter.status_code == 200 and len(meter.json()["attempts"]) == len(models.requests)
        assert {row["status"] for row in meter.json()["attempts"]} == {"succeeded"}
        async with db.sessions() as db_session:
            accepted = await db_session.get(AgentRun, rid)
            steps = list(
                await db_session.scalars(select(AgentStepReceipt).where(AgentStepReceipt.run_id == rid))
            )
        assert accepted and accepted.graph_name == PI_GRAPH
        assert {s.step_key for s in steps} == {"pi.model:1", "pi.tool:collision", "pi.final"} | (
            {"pi.model:2"} if uses_tool else set()
        )


def test_collision_with_explicit_search_stays_on_the_existing_route() -> None:
    request = AgentRequest(request_id="collision", session_id="session", content=STEM)
    version = ConversationProblemVersion(stem=STEM, source_refs=[])
    assert pi_turn.eligible_collision(request, version)
    assert not pi_turn.eligible_collision(request.model_copy(update={"search_enabled": True}), version)


def test_run_ticket_scope_and_expiry() -> None:
    key = b"fixture-signing-key-only"
    now = int(datetime.now(UTC).timestamp())
    issued = RunTicket(run_id="run-1", lease_epoch=2, expires_at=now + 60)
    signed = sign_ticket(key, issued)
    assert authorize_ticket(key, signed, "run-1") == issued
    for secret, token, rid in (
        (key, signed, "run-2"),
        (b"wrong-key", signed, "run-1"),
        (key, sign_ticket(key, issued.model_copy(update={"expires_at": now - 1})), "run-1"),
    ):
        with pytest.raises(PiFault, match="PI_TICKET_INVALID"):
            authorize_ticket(secret, token, rid)


@pytest.mark.parametrize("bad", [b"", b'{"seq":1,"type":"draft"}', frame(2, "progress", status="model")])
async def test_incomplete_or_out_of_order_pi_stream_never_yields_a_draft(bad: bytes) -> None:
    async def chunks():
        yield bad

    with pytest.raises(PiFault, match="PI_TURN_(INCOMPLETE|PROTOCOL_ERROR)"):
        assert [event async for event in turn_events(chunks())] == []


@pytest.mark.parametrize("state_at_loss", ["unsent", "committed", "unknown", "api-restart"])
async def test_pi_worker_reclaim_replays_results_not_dispatches(
    db: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    state_at_loss: str,
) -> None:
    settings = _configured(tmp_path, False)
    models, physics, auth = ScriptedModel(False), CollisionCompute(False), MultiUserFakeAuth()
    app = create_app(settings, database=db, auth_provider=auth, model_gateway=models, physics_runtime=physics)
    transport = httpx.ASGITransport(app=app)
    turns = 0

    async def script(request: httpx.Request) -> httpx.Response:
        nonlocal turns
        turns += 1
        payload = json.loads(request.content)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as callback:
            response = await callback.post(
                f"/internal/agent/v1/runs/{rid}/model-rounds/1",
                json={"afterToolCallId": None},
                headers={"authorization": "Bearer " + payload["runTicket"]},
            )
            assert response.json()["stopReason"] == "stop", response.text
        return httpx.Response(200, content=frame(1, "draft", text=BAD_DRAFT, claims=[]))

    monkeypatch.setattr(
        pi_turn, "_new_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(script))
    )
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=transport,
            base_url="http://testserver",
            headers=TEACHER_HEADERS,
        ) as api,
    ):
        sid = (await api.post(f"{URL}/sessions", json={})).raise_for_status().json()["id"]
        rid = (
            (
                await api.post(
                    f"{URL}/sessions/{sid}/runs",
                    json={
                        "sessionId": sid,
                        "requestId": "recover",
                        "content": STEM,
                    },
                )
            )
            .raise_for_status()
            .json()["runId"]
        )
        async with db.sessions() as db_session:
            owner = "api-old" if state_at_loss == "api-restart" else "worker-old"
            claim = await RunRepository(db_session).claim_specific_run(rid, owner)
        assert claim is not None
        ticket = RunTicket(
            run_id=rid, lease_epoch=claim.lease_epoch, expires_at=int(datetime.now(UTC).timestamp()) + 60
        )
        state = PiState(db, ticket)
        await state.pin_model(PiModel(id=MODEL, context_window=65_536, max_output_tokens=4096))
        if state_at_loss == "committed":
            await pi_turn.model_round(state, settings, models, 1, None)
            assert len(models.requests) == 1
        elif state_at_loss in {"unknown", "api-restart"}:
            action, _, _ = await state.reserve_model(1, None)
            await ModelMeter(
                db, run_id=rid, session_id=sid, owner_key=TEACHER.owner_key, school_id=TEACHER.school_id
            ).begin(step_key=action.step_key, role="main")
        async with db.sessions.begin() as db_session:
            await db_session.execute(
                update(AgentRun)
                .where(AgentRun.id == rid)
                .values(
                    lease_until=datetime.now(UTC) - timedelta(seconds=2),
                )
            )
        with pytest.raises(PiFault, match="PI_LEASE_LOST"):
            await state.read()
        worker = AgentWorker(
            settings, db, auth, app.state.knowledge_retriever, physics, build_workflows(settings, models)
        )
        if state_at_loss == "api-restart":
            async with db.sessions() as db_session:
                assert await RunRepository(db_session).recover_interrupted_in_process_runs() == 1
            assert not await worker.run_once()
        else:
            assert await worker.run_once()
        run, events = await _one_final(db, sid, rid)
        assert run is not None
        attempts = (await api.get(f"{URL}/runs/{rid}/metering")).raise_for_status().json()["attempts"]
        (attempt,) = attempts
        if state_at_loss in {"unknown", "api-restart"}:
            expected = "interrupted" if state_at_loss == "api-restart" else "failed"
            assert run.status == expected and turns == len(models.requests) == len(physics.requests) == 0
            assert attempt["status"] == "unknown" and attempt["errorCode"] == "MODEL_OUTCOME_UNKNOWN"
            assert all(event.event_type != "assistant.message" for event in events)
            assert events[-1].data["code"] == "MODEL_OUTCOME_UNKNOWN"
        else:
            assert run.status == "completed" and turns == len(models.requests) == len(physics.requests) == 1
            assert attempt["status"] == "succeeded"
            assert [event.event_type for event in events].count("assistant.message") == 1


def test_negative_verified_velocity_names_its_reference_axis() -> None:
    event, _ = pi_turn._publication(
        {
            "status": "verified",
            "code": "OK",
            "receiptId": "verify-1",
            "evidence": {
                "expected": "-2",
                "sceneId": "scene-1",
                "sceneRevision": 0,
                "engineId": "engine-collision",
                "engineVersion": "1.0.0",
            },
        },
        Draft(seq=1, type="draft", text=BAD_DRAFT, claims=[]),
    )
    assert "以向右为正" in event["content"]
    assert "-2 m/s" in event["content"] and "两球向左共同运动" in event["content"]
    assert BAD_DRAFT not in str(event)
