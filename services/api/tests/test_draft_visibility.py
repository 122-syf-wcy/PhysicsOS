"""Public output regressions through the in-process tutor and the real ASGI routes."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from langchain_core.messages import AIMessageChunk, BaseMessage

from physicsos_api.agent.answer_verification import assess_answer
from physicsos_api.app import create_app
from physicsos_api.config import Settings
from physicsos_api.db.session import Database
from test_p2_platform import HEADERS, FakeStreamingGateway, MultiUserFakeAuth
from test_p2_platform import db as db
from test_physics_answer_verification import answer as finish_from_checkpoint

API = "/physicsos/v1"
OBSERVATION_SECONDS = 45
# The givens follow the request so this also exercises an ordinary, unbound tutor turn.
QUESTION = (
    "计算一维完全非弹性碰撞后两球的共同速度。A 球 2 kg、+6 m/s，B 球 4 kg、−3 m/s，"
    "两球在光滑水平面相向运动，碰撞后粘在一起。"
)
WRONG_PARTS = ("63847259", "41983476")
WRONG = "".join(WRONG_PARTS)
REASONING = "private-reasoning-marker"
REWRITTEN = f"草稿里先按 {WRONG} m/s 作为 B 的初速度。"
CONCEPT = "惯性是物体保持原有运动状态的性质。"


def _receipt(value: str) -> dict[str, Any]:
    return {
        "status": "solved",
        "sceneId": "collision-scene",
        "revision": 1,
        "sceneSnapshot": {"id": "collision-scene", "revision": 1, "domain": "mechanics"},
        "verification": {
            "status": "passed",
            "errors": [],
            "checks": [{"id": "momentum", "passed": True}],
        },
        "answers": [
            {
                "key": "common_velocity",
                "label": "共同速度",
                "symbol": "v",
                "value": value,
                "unit": "m/s",
                "provenance": {
                    "sceneId": "collision-scene",
                    "sceneRevision": 1,
                    "engineId": "engine-mechanics",
                    "engineVersion": "1.0.0",
                    "verifierId": "physics-verifier",
                    "verificationLevel": "CONSERVATION_VERIFIED",
                    "evidence": [{"id": "momentum", "type": "conservation", "passed": True}],
                },
            }
        ],
        "knowns": [
            {"value": 2, "unit": "kg"},
            {"value": 4, "unit": "kg"},
            {"value": 6, "unit": "m/s"},
            {"value": -3, "unit": "m/s"},
        ],
    }


class _Physics:
    enabled = True

    def __init__(self, *, supported: bool = True, question: str = QUESTION) -> None:
        self.supported = supported
        self.question = question
        self.entered = asyncio.Event()
        self.release = asyncio.Event()
        self.questions: list[str] = []

    async def solve_question(self, question: str, _operation: str) -> dict[str, Any]:
        self.questions.append(question)
        if question == REWRITTEN:
            self.entered.set()
            await self.release.wait()
            return _receipt(WRONG)
        assert question == self.question
        return _receipt("0") if self.supported else {"status": "unsupported"}


class _Model:
    def __init__(self, *, draft: str = WRONG, tools: bool = False, reply: str | None = None) -> None:
        self.reply = reply or f"碰撞后两球的共同速度为 {draft} m/s。"
        self.tools = tools
        self.calls = 0

    async def astream(self, _messages: list[BaseMessage]) -> AsyncIterator[AIMessageChunk]:
        self.calls += 1
        if self.tools and self.calls == 1:
            yield AIMessageChunk(
                content=f"草稿速度：{WRONG_PARTS[0]}", additional_kwargs={"reasoning_content": REASONING}
            )
            yield AIMessageChunk(content=f"{WRONG_PARTS[1]} m/s。")
            for index, (name, args) in enumerate(
                [
                    ("physics_calculate", {"expression": WRONG}),
                    ("physics_solve_question", {"question": REWRITTEN}),
                    ("agent_update_plan", {"steps_json": json.dumps([{"title": f"暂记 {WRONG} m/s"}])}),
                ]
            ):
                yield AIMessageChunk(
                    content="",
                    tool_call_chunks=[
                        {
                            "name": name,
                            "args": json.dumps(args),
                            "id": f"test-{index}",
                            "index": index,
                        }
                    ],
                )
        else:
            yield AIMessageChunk(
                content=self.reply,
                additional_kwargs={"reasoning_content": REASONING},
            )
        yield AIMessageChunk(
            content="", usage_metadata={"input_tokens": 19, "output_tokens": 7, "total_tokens": 26}
        )


class _Stream:
    def __init__(self) -> None:
        self.frames: list[tuple[str, dict[str, Any]]] = []
        self.ready = asyncio.Event()
        self.arrivals: asyncio.Queue[tuple[str, dict[str, Any]]] = asyncio.Queue()

    async def send(self, message: dict[str, Any]) -> None:
        if message["type"] == "http.response.start":
            assert message["status"] == 200
            assert b"text/event-stream" in dict(message["headers"])[b"content-type"]
        if body := message.get("body"):
            if body == b": connected\n\n":
                self.ready.set()
            elif not body.startswith(b":"):
                lines = body.decode().splitlines()
                kind = next(line[7:] for line in lines if line.startswith("event: "))
                data = json.loads(next(line[6:] for line in lines if line.startswith("data: ")))
                self.frames.append((kind, data))
                self.arrivals.put_nowait((kind, data))

    async def until(self, predicate: Callable[[str, dict[str, Any]], bool]) -> dict[str, Any]:
        for kind, data in self.frames:
            if predicate(kind, data):
                return data
        async with asyncio.timeout(OBSERVATION_SECONDS):
            while True:
                kind, data = await self.arrivals.get()
                if predicate(kind, data):
                    return data
                if kind in {"run.failed", "run.interrupted", "run.cancelled"}:
                    pytest.fail(f"Tutor terminated before the expected frame: {kind} ({data.get('code')})")


@asynccontextmanager
async def _sse(app: FastAPI, session: str) -> AsyncIterator[_Stream]:
    # httpx.ASGITransport buffers until a stream closes; call the actual ASGI route instead.
    stream = _Stream()
    requests: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    requests.put_nowait({"type": "http.request", "body": b"", "more_body": False})
    path = f"{API}/sessions/{session}/events"
    scope = dict(
        type="http",
        asgi={"version": "3.0", "spec_version": "2.4"},
        method="GET",
        scheme="http",
        path=path,
        raw_path=path.encode(),
        query_string=b"",
        root_path="",
        http_version="1.1",
        headers=[(b"host", b"testserver"), (b"cookie", HEADERS["cookie"].encode())],
    )
    task = asyncio.create_task(app(scope, requests.get, stream.send))
    try:
        await asyncio.wait_for(stream.ready.wait(), OBSERVATION_SECONDS)
        yield stream
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


@asynccontextmanager
async def _client(
    db: Database, tmp_path: Path, model: _Model, physics: _Physics
) -> AsyncIterator[tuple[FastAPI, httpx.AsyncClient, str]]:
    settings = Settings(
        environment="test", blob_storage_dir=tmp_path / "blobs", in_process_chat_streaming=True
    )
    gateway = FakeStreamingGateway()
    gateway.bound = model
    app = create_app(
        settings,
        database=db,
        auth_provider=MultiUserFakeAuth(),
        physics_runtime=physics,
        model_gateway=gateway,
    )
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            headers=HEADERS,
        ) as client,
    ):
        session = (await client.post(f"{API}/sessions", json={})).raise_for_status().json()["id"]
        yield app, client, session


async def _run(client: httpx.AsyncClient, session: str, **kwargs: Any) -> str:
    return (
        (
            await client.post(
                f"{API}/sessions/{session}/runs",
                json={
                    "requestId": "draft-visibility",
                    "sessionId": session,
                    "content": QUESTION,
                    "mode": "tutor",
                    **kwargs,
                },
            )
        )
        .raise_for_status()
        .json()["runId"]
    )


def _no_draft(*public: Any) -> None:
    rendered = json.dumps(public, ensure_ascii=False)
    for marker in (*WRONG_PARTS, REASONING):
        assert marker not in rendered, f"public output contains rejected draft marker {marker!r}"


async def test_hot_tutor_does_not_publish_draft_while_tool_is_blocked(db: Database, tmp_path: Path) -> None:
    model, physics = _Model(tools=True), _Physics()
    async with _client(db, tmp_path, model, physics) as (app, client, session), _sse(app, session) as stream:
        run_id = await _run(client, session)
        try:
            await asyncio.wait_for(physics.entered.wait(), OBSERVATION_SECONDS)
            # This live tool card comes after the draft chunks, before final synthesis can occur.
            await stream.until(
                lambda kind, data: (
                    kind == "delta"
                    and data.get("tool", {}).get("name") == "physics_solve_question"
                    and data["tool"]["status"] == "running"
                )
            )
            pending = (await client.get(f"{API}/sessions/{session}/history")).raise_for_status().json()
            assert not any(event["eventType"] == "assistant.message" for event in pending)
            assert not any(event["data"].get("problemRef") for event in pending), "must test the unbound path"
            assert model.calls == 1
            _no_draft(stream.frames, pending)
            deltas = [data for kind, data in stream.frames if kind == "delta"]
            assert any(frame.get("statusText") == "正在核验" for frame in deltas)
            assert all("content" not in frame and "reasoning" not in frame for frame in deltas)
        finally:
            physics.release.set()

        event = await stream.until(lambda kind, data: kind == "assistant.message")
        history = (await client.get(f"{API}/sessions/{session}/history")).raise_for_status().json()
        trace = (await client.get(f"{API}/agent/traces/{run_id}")).raise_for_status().json()["item"]
        meter = (await client.get(f"{API}/runs/{run_id}/metering")).raise_for_status().json()
        _no_draft(stream.frames, history, trace, meter)
        assert event == next(row for row in history if row["eventType"] == "assistant.message")
        answer = event["data"]
        assert "冲突" in answer["content"] and "0 m/s" in answer["content"]
        assert answer["verification"]["status"] == "conflict"
        (claim,) = answer["verification"]["claims"]
        assert claim["expectedValue"] == "0" and claim["checkIds"] == ["momentum"]
        assert "claimedValue" not in claim and "claimedUnit" not in claim
        assert [attempt["usage"]["outputTokens"] for attempt in meter["attempts"]] == [7, 7]
        assert trace["metrics"]["tokensOut"] == 14
        assert physics.questions == [REWRITTEN, QUESTION]


@pytest.mark.parametrize("protected", [False, True])
async def test_checked_turn_only_streams_status_and_publishes_safe_final(
    db: Database, tmp_path: Path, protected: bool
) -> None:
    physics, model = _Physics(), _Model(draft=WRONG if protected else "0")
    async with _client(db, tmp_path, model, physics) as (app, client, session), _sse(app, session) as stream:
        opts = {"problemRef": {"new": True}} if protected else {}
        await _run(client, session, **opts)
        await stream.until(lambda kind, data: kind == "delta" and data.get("statusText") == "正在核验")
        event = await stream.until(lambda kind, data: kind == "assistant.message")
        _no_draft(stream.frames)
        assert all(
            "content" not in data and "reasoning" not in data
            for kind, data in stream.frames
            if kind == "delta"
        )
        answer = event["data"]
        assert bool(answer.get("problemRef")) is protected
        if protected:
            for kind, data in stream.frames:
                if kind == "delta":
                    assert set(data) == {"type", "sessionId", "runId", "revision", "stage", "statusText"}
                    assert data["statusText"] == "正在核验"
            assert answer["requiresTeacherConfirmation"] is True
            assert "未核验" in answer["content"] and answer["verification"]["passed"] is False
            assert physics.questions == []
            return
        assert answer["content"] == model.reply
        assert answer["verification"]["passed"] is True
        (claim,) = answer["verification"]["claims"]
        assert claim["status"] == "verified" and claim["expectedValue"] == "0"
        assert "claimedValue" not in claim and "claimedUnit" not in claim
        assert physics.questions == [QUESTION]


@pytest.mark.parametrize("explicit", [False, True])
async def test_unverified_strict_turn_never_releases_numerical_draft(
    db: Database, tmp_path: Path, explicit: bool
) -> None:
    question = "请复核小车的加速度。" if explicit else QUESTION
    options = {"slashCommand": "/verify"} if explicit else {}
    physics = _Physics(supported=False, question=question)
    async with _client(db, tmp_path, _Model(), physics) as (app, client, session):
        async with _sse(app, session) as stream:
            await _run(client, session, content=question, **options)
            event = await stream.until(lambda kind, data: kind == "assistant.message")
            history = (await client.get(f"{API}/sessions/{session}/history")).raise_for_status().json()
            _no_draft(event, stream.frames, history)
            answer = event["data"]
            assert "未核验" in answer["content"]
            assert answer["verification"]["status"] == "unverified" and not answer["verification"]["passed"]
            assert physics.questions == [question]


async def test_concept_turn_still_streams_and_does_not_request_computation(
    db: Database, tmp_path: Path
) -> None:
    model, physics = _Model(reply=CONCEPT), _Physics()
    async with _client(db, tmp_path, model, physics) as (app, client, session), _sse(app, session) as stream:
        await _run(client, session, content="什么是惯性？")
        delta = await stream.until(lambda kind, data: kind == "delta" and data.get("content") == CONCEPT)
        assert delta["reasoning"] == REASONING
        event = await stream.until(lambda kind, data: kind == "assistant.message")
        assert event["data"]["content"] == CONCEPT
        assert physics.questions == [] and model.calls == 1


async def test_resumed_checkpoint_does_not_publish_old_draft_observability() -> None:
    extra = {
        "tool_trace": [{"name": "physics_calculate", "status": "done", "detail": WRONG}],
        "trace_spans": [
            {
                "id": "llm-1",
                "kind": "llm",
                "status": "done",
                "tokensOut": 7,
                "inputSummary": REASONING,
                "outputSummary": WRONG,
            }
        ],
        "plan": [{"id": "step-1", "title": WRONG, "status": "done"}],
        "subagents": [{"id": "sub-1", "role": "physics_critic", "status": "done", "summary": WRONG}],
        "artifacts": [{"id": "art-1", "kind": "memory_saved", "title": WRONG, "summary": REASONING}],
    }
    state = await finish_from_checkpoint(_Model().reply, question=QUESTION, saved=_receipt("0"), extra=extra)
    _no_draft({key: state[key] for key in (*extra, "final", "verification")})
    assert state["trace_spans"][0]["tokensOut"] == 7
    assert state["verification"]["status"] == "conflict"


@pytest.mark.parametrize("label", ["碰撞后两球的共同速度", "两球碰撞后的共同速度", "两球的共同速度"])
def test_natural_common_velocity_is_bound_to_the_receipt(label: str) -> None:
    verdict, _ = assess_answer(f"因此{label}为 0 m/s。", _receipt("0"), question=QUESTION)
    assert verdict["status"] == "verified"


@pytest.mark.parametrize(
    "label", ["两球碰撞前的共同速度", "两球的平均速度", "碰后 A 球的速度 v", "两球的速度差 v"]
)
def test_other_velocities_cannot_bind_to_common_velocity(label: str) -> None:
    verdict, _ = assess_answer(f"{label} = 0 m/s。", _receipt("0"), question=QUESTION)
    assert verdict["status"] == "unverified"
