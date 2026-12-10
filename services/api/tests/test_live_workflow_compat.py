"""Legacy tutor compatibility through both execution paths and a mocked provider."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from pydantic import SecretStr

from physicsos_api.agent.models import ModelGateway
from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import build_workflows
from physicsos_api.app import create_app
from physicsos_api.conversations.pubsub import DeltaFrame
from physicsos_api.core.config import Settings
from physicsos_api.core.crypto import derive_pool_cipher_key, seal_pool_secret
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentRun
from physicsos_api.ops.models import ModelPoolChannel, ModelPoolKey
from test_model_attempt_metering import chunk
from test_p2_platform import TEACHER_HEADERS, FakePhysics, MultiUserFakeAuth
from test_p2_platform import db as db
from test_pi_turn import _one_final
from test_problem_followup import pdf, picture

API = "/physicsos/v1"
MODEL = "legacy-main"
QUESTION = "你好，想和你聊聊惯性。"
REPLY = "可以，我们来聊聊惯性。"


@asynccontextmanager
async def _chat(
    db: Database,
    tmp_path: Path,
    hot: bool,
    profiles: dict[str, dict[str, Any]],
    handler: Callable[[httpx.Request], httpx.Response],
    *,
    model_by_route: dict[str, str] | None = None,
    context_windows: dict[str, int] | None = None,
    pi_public_search: bool = False,
) -> AsyncIterator[tuple[FastAPI, httpx.AsyncClient, AgentWorker | None, str]]:
    secret = "synthetic-reconciliation-fixture"
    settings = Settings(
        environment="test",
        in_process_chat_streaming=hot,
        pi_tutor_enabled=pi_public_search,
        pi_tutor_public_search_enabled=pi_public_search,
        pi_collision_enabled=False,
        pi_dialogue_enabled=False,
        pi_author_enabled=False,
        context_history_enabled=False,
        model_name=MODEL,
        model_base_url=None,
        model_api_key_file=None,
        model_pool_secret=SecretStr(secret),
        model_pool_secret_file=None,
        searxng_url=None,
        blob_storage_dir=tmp_path,
    )
    material = derive_pool_cipher_key(secret)
    async with db.sessions.begin() as session:
        for priority, (route, profile) in enumerate(profiles.items()):
            name = (model_by_route or {}).get(route, MODEL)
            session.add_all(
                [
                    ModelPoolChannel(
                        id=route,
                        name=route,
                        base_url=f"https://{route}.invalid/v1",
                        priority=priority,
                        models_json=[name],
                        context_windows_json=context_windows or {},
                        model_profiles_json={name: profile} if profile else {},
                    ),
                    ModelPoolKey(
                        id=f"{route}-key",
                        channel_id=route,
                        sealed_secret_json=seal_pool_secret(material, f"{route}-fixture-key"),
                    ),
                ]
            )
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler), trust_env=False) as provider:
        gateway = ModelGateway(settings, http_async_client=provider)
        auth, physics = MultiUserFakeAuth(), FakePhysics()
        app = create_app(
            settings, database=db, auth_provider=auth, model_gateway=gateway, physics_runtime=physics
        )
        try:
            async with (
                app.router.lifespan_context(app),
                httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=app),
                    base_url="http://testserver",
                    headers=TEACHER_HEADERS,
                ) as client,
            ):
                sid = (await client.post(f"{API}/sessions", json={})).raise_for_status().json()["id"]
                worker = None
                if not hot:
                    worker = AgentWorker(
                        settings, db, auth, app.state.knowledge_retriever, physics,
                        build_workflows(settings, gateway), search_client=app.state.search_client,
                    )
                yield app, client, worker, sid
        finally:
            await gateway.aclose()


def _reply(text: str = REPLY, *, finish_reason: str = "stop") -> httpx.Response:
    choice = {"index": 0, "delta": {"role": "assistant", "content": text}, "finish_reason": finish_reason}
    return httpx.Response(
        200,
        headers={"Content-Type": "text/event-stream"},
        content=chunk([choice]) + b"data: [DONE]\n\n",
    )


async def _turn(
    db: Database, client: httpx.AsyncClient, worker: AgentWorker | None, sid: str, key: str, **options: Any
) -> tuple[str, str, list[dict[str, Any]], list[dict[str, Any]]]:
    response = await client.post(
        f"{API}/sessions/{sid}/runs",
        json={"sessionId": sid, "requestId": key, "modelId": MODEL, "content": QUESTION, **options},
    )
    assert response.status_code == 202, response.text
    rid = response.json()["runId"]
    if worker is not None:
        for _ in range(4):
            if not await worker.run_once():
                break
        else:
            pytest.fail("Worker did not drain the legacy tutor turn")
    run, _ = await _one_final(db, sid, rid)
    async with db.sessions() as session:
        row = await session.get(AgentRun, rid)
        assert row is not None and row.graph_name == "physicsos.tutor.v1"
    history = (await client.get(f"{API}/sessions/{sid}/history")).raise_for_status().json()
    attempts = (await client.get(f"{API}/runs/{rid}/metering")).raise_for_status().json()["attempts"]
    return rid, run.status, [event for event in history if event["runId"] == rid], attempts


@pytest.mark.parametrize("hot", [True, False], ids=["in-process", "worker"])
@pytest.mark.parametrize("case", ["plain-text", "search-enabled-text", "requested-search", "verification", "unknown-send"])
async def test_pi_off_legacy_profiles_only_answer_optional_tool_text(
    db: Database, tmp_path: Path, hot: bool, case: str
) -> None:
    sent: list[tuple[str | None, dict[str, Any]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append((request.url.host, json.loads(request.content)))
        if case == "unknown-send":
            # The mock saw the POST, but no complete model response reached the client.
            raise httpx.ReadTimeout("fixture response lost", request=request)
        return _reply()

    options: dict[str, Any] = {}
    if case in {"search-enabled-text", "requested-search"}:
        options["searchEnabled"] = True
    if case == "search-enabled-text":
        options.update(content="hi", autonomyMode="turbo", reasoningEffort="extra_high")
    if case == "requested-search":
        options["content"] = "请联网搜索近期的物理教学资料。"
    if case == "verification":
        options.update(slashCommand="/verify", content="请复核小车的位移。")

    async with _chat(db, tmp_path, hot, {"primary": {}, "backup": {}}, handler) as (app, client, worker, sid):
        async with app.state.event_hub.subscribe(sid) as queue:
            rid, status, events, attempts = await _turn(db, client, worker, sid, case, **options)
            frames = [queue.get_nowait() for _ in range(queue.qsize())]
        if case == "plain-text":
            # A resume cursor returns only the durable answer, not transient deltas.
            replay = await client.get(f"{API}/sessions/{sid}/history", params={"after": events[-2]["seq"]})
            assert replay.raise_for_status().json() == [events[-1]]

    if case in {"plain-text", "search-enabled-text"}:
        assert status == "completed" and events[-1]["eventType"] == "assistant.message"
        assert events[-1]["data"]["content"] == REPLY
        assert events[-1]["data"]["verification"]["status"] == "unverified"
        deltas = [frame.content for frame in frames if isinstance(frame, DeltaFrame) and frame.run_id == rid]
        assert "".join(deltas) == (REPLY if hot and case == "plain-text" else "")
    else:
        assert status == "failed" and events[-1]["eventType"] == "run.failed"
        assert events[-1]["data"]["code"] == (
            "MODEL_OUTCOME_UNKNOWN" if case == "unknown-send" else "MODEL_ROUTE_UNAVAILABLE"
        )
        assert not any(event["eventType"] == "assistant.message" for event in events)

    if case in {"plain-text", "search-enabled-text", "unknown-send"}:
        [(host, body)] = sent  # no second provider call, including after a first-byte timeout
        assert host == "primary.invalid" and body["model"] == MODEL and not body.get("tools")
        assert body["messages"][-1]["content"] == options.get("content", QUESTION)
        [attempt] = attempts
        assert attempt["attemptIndex"] == 0 and attempt["sentModel"] == MODEL
        assert attempt["status"] == ("unknown" if case == "unknown-send" else "succeeded")
        assert all(value is None for value in attempt["usage"].values())
    else:
        assert sent == attempts == []


@pytest.mark.parametrize("hot", [True, False], ids=["in-process", "worker"])
@pytest.mark.parametrize("connects", [True, False], ids=["redial-succeeds", "still-offline"])
async def test_one_binding_redials_only_once_after_a_definite_connect_failure(
    db: Database, tmp_path: Path, hot: bool, connects: bool
) -> None:
    attempts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        attempts.append(str(request.url.host))
        assert request.extensions["timeout"]["read"] >= 45
        if len(attempts) == 1 or not connects:
            raise httpx.ConnectTimeout("offline fixture never opened a socket", request=request)
        return _reply()

    async with _chat(db, tmp_path, hot, {"primary": {}}, handler) as (_, api, worker, sid):
        _, status, events, receipts = await _turn(db, api, worker, sid, "redial")
    assert attempts == ["primary.invalid", "primary.invalid"]
    assert [item["attemptIndex"] for item in receipts] == [0, 1]
    assert [item["status"] for item in receipts] == ["not_sent", "succeeded" if connects else "not_sent"]
    assert receipts[0]["errorCode"] == "MODEL_CONNECTION_NOT_ESTABLISHED"
    if connects:
        assert status == "completed" and events[-1]["data"]["content"] == REPLY
    else:
        assert status == "failed" and events[-1]["data"]["code"] == "MODEL_CONNECTION_NOT_ESTABLISHED"


@pytest.mark.parametrize("hot", [True, False], ids=["in-process", "worker"])
async def test_truncated_legacy_reply_is_never_committed_as_an_answer(db: Database, tmp_path: Path, hot: bool) -> None:
    preview = "incomplete provider draft"
    calls = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return _reply(preview, finish_reason="length")

    async with _chat(db, tmp_path, hot, {"primary": {}, "backup": {}}, handler) as (_, api, worker, sid):
        _, status, events, receipts = await _turn(db, api, worker, sid, "truncated")
    assert status == "failed" and events[-1]["data"]["code"] == "MODEL_LENGTH"
    assert preview not in str(events)
    assert not any(item["eventType"] == "assistant.message" for item in events)
    assert calls == len(receipts) == 2
    assert all(item["status"] == "failed" and item["errorCode"] == "MODEL_LENGTH" for item in receipts)


@pytest.mark.parametrize("hot", [True, False], ids=["in-process", "worker"])
async def test_legacy_length_recovers_on_same_model(db: Database, tmp_path: Path, hot: bool) -> None:
    sent = []
    preview = "incomplete provider draft"

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append((request.url.host, json.loads(request.content)))
        return _reply(preview, finish_reason="length") if len(sent) == 1 else _reply()

    async with _chat(db, tmp_path, hot, {"primary": {}, "backup": {}}, handler) as (_, api, worker, sid):
        _, status, events, receipts = await _turn(db, api, worker, sid, "recover-length", reasoningEffort="low")
    assert status == "completed" and events[-1]["data"]["content"] == REPLY
    assert preview not in str(events) and preview not in str(sent)
    assert [host for host, _ in sent] == ["primary.invalid", "primary.invalid"]
    first, recovery = [body for _, body in sent]
    assert first["model"] == recovery["model"] == MODEL
    assert first.get("reasoning_effort") == recovery.get("reasoning_effort")
    assert 4096 == first["max_completion_tokens"] < recovery["max_completion_tokens"] <= 16384
    assert [(item["status"], item["errorCode"]) for item in receipts] == [("failed", "MODEL_LENGTH"), ("succeeded", None)]


async def test_legacy_length_recovery_clamps_to_model_context_window(db: Database, tmp_path: Path) -> None:
    sent = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return _reply("partial", finish_reason="length") if len(sent) == 1 else _reply()

    async with _chat(db, tmp_path, True, {"primary": {}}, handler, context_windows={MODEL: 12_000}) as (
        _, api, worker, sid,
    ):
        _, status, events, receipts = await _turn(db, api, worker, sid, "recover-clamped")
    assert status == "completed" and events[-1]["data"]["content"] == REPLY
    assert len(sent) == 2
    assert sent[0]["max_completion_tokens"] == 4096
    assert 4096 < sent[1]["max_completion_tokens"] <= 6000
    assert [(item["status"], item["errorCode"]) for item in receipts] == [("failed", "MODEL_LENGTH"), ("succeeded", None)]


async def test_legacy_length_recovery_skips_when_context_window_has_no_headroom(
    db: Database, tmp_path: Path,
) -> None:
    sent = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return _reply("partial", finish_reason="length")

    async with _chat(db, tmp_path, True, {"primary": {}}, handler, context_windows={MODEL: 8_192}) as (
        _, api, worker, sid,
    ):
        _, status, events, receipts = await _turn(db, api, worker, sid, "recover-no-headroom")
    assert status == "failed" and events[-1]["data"]["code"] == "MODEL_LENGTH"
    assert len(sent) == 1
    assert [(item["status"], item["errorCode"]) for item in receipts] == [("failed", "MODEL_LENGTH")]


async def test_generic_physics_discovery_in_workspace_session_falls_back_instead_of_422(
    db: Database, tmp_path: Path,
) -> None:
    from physicsos_api.db.models import AgentSession

    def handler(_request: httpx.Request) -> httpx.Response:
        return _reply()

    async with _chat(db, tmp_path, True, {"primary": {"supports_tools": True}}, handler, pi_public_search=True) as (
        _, api, worker, sid,
    ):
        async with db.sessions.begin() as session:
            row = await session.get(AgentSession, sid)
            assert row is not None
            row.workspace_id = "workspace-bound"
        _, status, events, _ = await _turn(
            db, api, worker, sid, "generic-in-workspace", content="搜索一道物理大题", searchEnabled=True,
        )
    assert status == "completed" and events[-1]["data"]["content"] == REPLY


async def test_stream_with_terminal_usage_frame_without_finish_reason_succeeds(
    db: Database, tmp_path: Path,
) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        body = (
            chunk([{"index": 0, "delta": {"role": "assistant", "content": REPLY}, "finish_reason": None}])
            + chunk([], usage={"prompt_tokens": 12, "completion_tokens": 6, "total_tokens": 18})
            + b"data: [DONE]\n\n"
        )
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, content=body)

    async with _chat(db, tmp_path, True, {"primary": {}}, handler) as (_, api, worker, sid):
        _, status, events, receipts = await _turn(db, api, worker, sid, "usage-only-finish")
    assert status == "completed" and events[-1]["data"]["content"] == REPLY
    assert [(item["status"], item["errorCode"]) for item in receipts] == [("succeeded", None)]


async def test_explicit_search_without_consent_is_not_dispatched(db: Database, tmp_path: Path) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        pytest.fail("unauthorized search reached the model")

    async with _chat(db, tmp_path, True, {"primary": {"supports_tools": True}}, handler) as (_, api, _, sid):
        response = await api.post(f"{API}/sessions/{sid}/runs", json={
            "sessionId": sid, "requestId": "search-off", "content": "请查找惯性资料",
            "slashCommand": "/search", "searchEnabled": False,
        })
        assert response.status_code == 422
        assert response.json()["error"]["code"] == "PUBLIC_SEARCH_DISABLED"
        assert (await api.get(f"{API}/sessions/{sid}/history")).raise_for_status().json() == []


@pytest.mark.parametrize("hot", [True, False], ids=["in-process-image", "worker-pdf"])
async def test_problem_sources_require_tools_and_vision_on_the_same_route(
    db: Database, tmp_path: Path, hot: bool
) -> None:
    sent: list[tuple[str | None, dict[str, Any]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append((request.url.host, json.loads(request.content)))
        return _reply("请教师核对题中的标注。")

    profiles = {
        "plain": {},
        "tools": {"supports_tools": True},
        "vision": {"supports_vision": True},
        "combined": {"supports_tools": True, "supports_vision": True},
    }
    model_by_route = dict.fromkeys(("tools", "vision", "combined"), "vision-main")
    async with _chat(db, tmp_path, hot, profiles, handler, model_by_route=model_by_route) as (
        app,
        client,
        worker,
        sid,
    ):
        name, data, media = (
            ("source.png", picture("green"), "image/png") if hot else ("source.pdf", pdf(), "application/pdf")
        )
        response = await client.post(
            f"{API}/attachments", params={"sessionId": sid}, files={"file": (name, data, media)}
        )
        source = response.raise_for_status().json()["id"]
        problem = {"new": True} if hot else {"new": True, "pages": {source: [2]}}
        async with app.state.event_hub.subscribe(sid) as queue:
            _, status, events, attempts = await _turn(
                db, client, worker, sid, "with-source",
                content="请讲解题目中的标注。", attachments=[source], problemRef=problem, modelId=None,
            )
            frames = [queue.get_nowait() for _ in range(queue.qsize())]
        assert status == "completed" and events[-1]["eventType"] == "assistant.message"
        assert not any(
            isinstance(frame, DeltaFrame) and (frame.content or frame.reasoning) for frame in frames
        )
        [attempt] = attempts
        assert attempt["status"] == "succeeded" and attempt["sentModel"] == "vision-main"
        [(host, body)] = sent
        assert host == "combined.invalid" and body["model"] == "vision-main" and body["tools"]
        system = body["messages"][0]["content"]
        assert "动态平衡" in system and "普通解题不付费派单" in system
        blocks = body["messages"][-1]["content"]
        [image] = [block for block in blocks if block["type"] == "image_url"]
        assert image["image_url"]["url"].startswith("data:image/jpeg;base64,")

        async with db.sessions.begin() as session:
            route = await session.get(ModelPoolChannel, "combined")
            assert route is not None
            route.enabled = False
        ref = events[-1]["data"]["problemRef"]
        _, status, events, attempts = await _turn(
            db, client, worker, sid, "bound-followup",
            content="这个标注的含义是什么？",
            problemRef={"problemId": ref["problemId"], "revision": ref["revision"]},
            modelId=None,
        )
        assert status == "failed" and events[-1]["data"]["code"] == "MODEL_ROUTE_UNAVAILABLE"
        # Inherited source cannot fall back to text or split capabilities.
        assert attempts == [] and len(sent) == 1
