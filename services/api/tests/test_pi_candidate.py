"""Opt-in socket acceptance: real Pi, migrated scratch PostgreSQL, real Physics Compute."""

from __future__ import annotations

import asyncio
import json
import os
import socket
from collections.abc import AsyncIterator
from contextlib import aclosing, asynccontextmanager
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
import uvicorn
from langchain_core.messages import AIMessage, ToolMessage
from pydantic import SecretStr
from sqlalchemy import delete, select

from physicsos_api.agent.models import ModelGateway
from physicsos_api.agent.pi_contract import (
    CHECKING_TEXT,
    PI_DIALOGUE_TEXT_ONLY,
    PI_GRAPH,
    PI_GRAPH_AUTHOR,
    PI_GRAPH_V2,
    PI_GRAPH_V4,
    PI_TEACHING_POLICY,
)
from physicsos_api.agent.search import SearxngSearchClient
from physicsos_api.agent.visual_worker import VisualWorker
from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import build_workflows
from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.crypto import derive_pool_cipher_key, seal_pool_secret
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentRun, AgentSession, AgentStepReceipt, KnowledgeDocument
from physicsos_api.experiments.models import GenerationChannel, QuestionCodeJob
from physicsos_api.generation import visual_author, visual_jobs
from physicsos_api.identity.models import AuthSchool, AuthUser
from physicsos_api.ops.models import ModelPoolChannel, ModelPoolKey
from physicsos_api.physics.client import PhysicsRuntimeClient
from physicsos_api.schemas import ReasoningEffort, WebCitation
from physicsos_api.teaching.models import UsageReceipt
from test_context_workflow import seed_dialogue
from test_model_attempt_metering import chunk
from test_p2_platform import TEACHER, TEACHER_HEADERS, MultiUserFakeAuth
from test_pi_author import CONCEPT, DURING, PRESENTATION, REQUEST, ScriptedAuthor
from test_pi_dialogue import QUESTION, QUOTE, ScriptedDialogue, seed_knowledge
from test_pi_turn import BAD_DRAFT, MODEL, STEM, URL, ScriptedModel, _one_final
from test_postgres import postgres_engine as postgres_engine
from test_visual_author import CHANNEL, _response
from test_visual_journey import (
    CONTRACT_ONLY,
    SCHOOL,
    VIZ,
    _answer,
    _completed,
    _configure_author,
    _login,
    _seed_accounts,
    _settings,
    _submit,
)
from test_visual_lesson import raw


@asynccontextmanager
async def _listen(app: Any) -> AsyncIterator[None]:
    # Bind on the disposable verification network. The real Pi sidecar calls this API.
    sock = socket.create_server(("0.0.0.0", 8000))
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning", access_log=False))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        async with asyncio.timeout(20):
            while not server.started:
                if task.done():
                    await task
                    pytest.fail("verification API did not start")
                await asyncio.sleep(0.02)
        yield
    finally:
        server.should_exit = True
        await task
        sock.close()


class PausedCompute(PhysicsRuntimeClient):
    def __init__(self, settings: Settings, corrupt: bool) -> None:
        super().__init__(settings)
        self.entered = asyncio.Event()
        self.resume = asyncio.Event()
        self.calls = 0
        self.corrupt = corrupt

    async def collision_evidence(
        self, scene: dict[str, Any], revision: int, operation_id: str
    ) -> dict[str, Any]:
        self.calls += 1
        self.entered.set()
        await self.resume.wait()
        result = await super().collision_evidence(scene, revision, operation_id)
        if self.corrupt:
            result["bodies"][0]["finalVxMps"] = 6
        return result


class TeachingPhysicsModel(ScriptedModel):
    def bind_tools(self, tools: list[dict[str, Any]]) -> TeachingPhysicsModel:
        assert [tool["function"]["name"] for tool in tools] == ["physics_verify_problem"]
        return self

    async def ainvoke(self, messages: list[Any]) -> AIMessage:
        self.requests.append(messages)
        if self.uses_tool and not any(isinstance(message, ToolMessage) for message in messages):
            return AIMessage(content="", tool_calls=[{"id": "collision-call", "name": "physics_verify_problem", "args": {}}])
        return AIMessage(content=BAD_DRAFT)


@pytest.mark.parametrize("version", [1, 4])
@pytest.mark.parametrize(
    "hot,uses_tool,corrupt", [(True, True, False), (False, False, False), (True, False, True)]
)
async def test_real_pi_compute_postgres_and_public_sse(
    postgres_engine, tmp_path: Path, hot, uses_tool, corrupt, version
):
    if os.getenv("PHYSICSOS_TEST_PI_URL") != "http://pi-agent:8100":
        pytest.skip("requires the isolated Pi verification sidecar")
    settings = Settings(
        environment="test",
        trusted_hosts=("127.0.0.1", "pi-tests"),
        blob_storage_dir=tmp_path,
        pi_collision_enabled=version == 1,
        pi_tutor_enabled=version == 4,
        pi_tutor_problem_enabled=version == 4,
        pi_agent_url="http://pi-agent:8100",
        pi_agent_token_file=Path("/run/configs/pi-service"),
        pi_ticket_key_file=Path("/run/configs/pi-ticket"),
        physics_runtime_url="http://physics-compute:8098",
        physics_runtime_token_file=Path("/run/configs/compute-token"),
        agent_max_run_seconds=120,
        in_process_chat_streaming=hot,
    )
    database = Database(settings, engine=postgres_engine)
    model_class = TeachingPhysicsModel if version == 4 else ScriptedModel
    models, physics, auth = model_class(uses_tool), PausedCompute(settings, corrupt), MultiUserFakeAuth()
    app = create_app(
        settings, database=database, auth_provider=auth, model_gateway=models, physics_runtime=physics
    )
    try:
        async with (
            _listen(app),
            httpx.AsyncClient(
                base_url="http://127.0.0.1:8000",
                headers={**TEACHER_HEADERS, "origin": "http://127.0.0.1:8000"},
                trust_env=False,
                timeout=httpx.Timeout(90),
                limits=httpx.Limits(max_keepalive_connections=0),
            ) as api,
        ):
            sid = (
                (await api.post(f"{URL}/sessions", json={"title": "Isolated Pi integration"}))
                .raise_for_status()
                .json()["id"]
            )
            async with api.stream("GET", f"{URL}/sessions/{sid}/events") as sse:
                sse.raise_for_status()
                lines = sse.aiter_lines()
                assert await anext(lines) == ": connected"
                rid = (
                    (
                        await api.post(
                            f"{URL}/sessions/{sid}/runs",
                            json={
                                "sessionId": sid,
                                "requestId": "isolated-collision",
                                "content": STEM,
                                "modelId": MODEL,
                            },
                        )
                    )
                    .raise_for_status()
                    .json()["runId"]
                )
                worker_task = None
                if not hot:
                    worker = AgentWorker(
                        settings,
                        database,
                        auth,
                        app.state.knowledge_retriever,
                        physics,
                        build_workflows(settings, models),
                    )
                    worker_task = asyncio.create_task(worker.run_once())
                try:
                    async with asyncio.timeout(90):
                        await physics.entered.wait()
                        history_url = f"{URL}/sessions/{sid}/history"
                        history = (await api.get(history_url)).raise_for_status().json()
                        assert not any(item["eventType"] == "assistant.message" for item in history)
                        frames = []
                        if hot:
                            while not any(CHECKING_TEXT in line for line in frames):
                                frames.append(await anext(lines))
                        physics.resume.set()
                        while True:
                            line = await anext(lines)
                            frames.append(line)
                            if line.startswith("data: "):
                                event = json.loads(line[6:])
                                if event.get("eventType") == "assistant.message":
                                    break
                                assert event.get("eventType") != "run.failed", event
                    assert "73.19" not in "".join(frames) and BAD_DRAFT not in "".join(frames)
                finally:
                    physics.resume.set()
                    if worker_task is not None:
                        assert await worker_task
            run, events = await _one_final(database, sid, rid)
            assert run and run.status == "completed"
            (answer,) = [event.data for event in events if event.event_type == "assistant.message"]
            assert answer["verification"]["status"] == ("conflict" if corrupt else "verified")
            assert ("0 m/s" in answer["content"]) is not corrupt
            replay = (await api.get(history_url)).raise_for_status()
            assert "73.19" not in replay.text
            for _ in range(80):
                trace = await api.get(f"/physicsos/v1/agent/traces/{rid}")
                if trace.status_code != 404:
                    break
                await asyncio.sleep(0.025)
            metrics = trace.raise_for_status().json()["item"]["metrics"]
            assert metrics["verificationStatus"] == answer["verification"]["status"]
            assert "73.19" not in trace.text
            assert physics.calls == 1 and len(models.requests) == (2 if uses_tool else 1)
            meter = (await api.get(f"{URL}/runs/{rid}/metering")).raise_for_status().json()
            assert len(meter["attempts"]) == len(models.requests)
            async with database.sessions() as db:
                row = await db.get(AgentRun, rid)
                assert row and row.graph_name == (PI_GRAPH_V4 if version == 4 else PI_GRAPH)
                receipt = await db.scalar(
                    select(AgentStepReceipt).where(
                        AgentStepReceipt.run_id == rid,
                        AgentStepReceipt.step_key == ("pi.final" if version == 4 else "pi.tool:collision"),
                    )
                )
                assert receipt and receipt.result["proofStatus" if version == 4 else "status"] == (
                    "conflict" if corrupt else "verified"
                )
    finally:
        await physics.close()
        async with database.sessions.begin() as db:
            await db.execute(delete(AgentSession).where(AgentSession.account_id == TEACHER.account_id))


@pytest.mark.parametrize("version", [2, 4])
async def test_real_pi_dialogue_selects_history_and_calls_two_authorized_tools(
    postgres_engine, tmp_path: Path, version: int
):
    if os.getenv("PHYSICSOS_TEST_PI_URL") != "http://pi-agent:8100":
        pytest.skip("requires the isolated Pi verification sidecar")
    settings = Settings(
        environment="test",
        trusted_hosts=("127.0.0.1", "pi-tests"),
        blob_storage_dir=tmp_path,
        pi_dialogue_enabled=version == 2,
        pi_tutor_enabled=version == 4,
        pi_tutor_research_enabled=version == 4,
        pi_agent_url="http://pi-agent:8100",
        pi_agent_token_file=Path("/run/configs/pi-service"),
        pi_ticket_key_file=Path("/run/configs/pi-ticket"),
        agent_max_run_seconds=120,
    )
    database = Database(settings, engine=postgres_engine)
    doc, chunk = await seed_knowledge(database)
    foreign_doc, foreign_chunk = await seed_knowledge(database, foreign=True)
    models = ScriptedDialogue(chunk)
    app = create_app(settings, database=database, auth_provider=MultiUserFakeAuth(), model_gateway=models)
    try:
        async with (
            _listen(app),
            httpx.AsyncClient(
                base_url="http://127.0.0.1:8000",
                headers={**TEACHER_HEADERS, "origin": "http://127.0.0.1:8000"},
                timeout=90,
                trust_env=False,
                limits=httpx.Limits(max_keepalive_connections=0),
            ) as api,
        ):
            sid = (await api.post(f"{URL}/sessions", json={})).raise_for_status().json()["id"]
            await seed_dialogue(database, sid)
            rid = (
                (
                    await api.post(
                        f"{URL}/sessions/{sid}/runs",
                        json={
                            "sessionId": sid,
                            "requestId": "isolated-dialogue",
                            "content": QUESTION,
                            "modelId": MODEL,
                        },
                    )
                )
                .raise_for_status()
                .json()["runId"]
            )
            # The fixture has 32 older assistant events; wait for this run, not the first historical event.
            async with asyncio.timeout(90):
                while True:
                    reply = (await api.get(f"{URL}/runs/{rid}")).raise_for_status().json()
                    if reply["status"] not in {"queued", "running"}:
                        break
                    await asyncio.sleep(0.15)
            history = (await api.get(f"{URL}/sessions/{sid}/history?after=64")).raise_for_status().json()
            events = [event for event in history if event["runId"] == rid]
            assert reply["status"] == "completed", events
            answer = next(event["data"] for event in events if event["eventType"] == "assistant.message")
            assert answer["content"] == QUOTE and answer["citationEvidence"]["status"] == "supported"
            assert [ref["chunkId"] for ref in answer["citations"]] == [chunk]
            assert len(models.requests) == 2 and any(
                "第31轮老师提问" in m.content for m in models.requests[0]
            )
            assert foreign_chunk not in str(models.requests) and foreign_chunk not in str(events)
            assert "old-summary-must-not-be-sent" not in str(models.requests)
            async with database.sessions() as db:
                run = await db.get(AgentRun, rid)
                assert run and run.graph_name == (PI_GRAPH_V2 if version == 2 else PI_GRAPH_V4)
                keys = list(
                    await db.scalars(select(AgentStepReceipt.step_key).where(AgentStepReceipt.run_id == rid))
                )
                assert len(keys) == 5 and {"pi.model:1", "pi.model:2", "pi.final"} <= set(keys)
    finally:
        async with database.sessions.begin() as db:
            await db.execute(delete(AgentSession).where(AgentSession.account_id == TEACHER.account_id))
            await db.execute(delete(KnowledgeDocument).where(KnowledgeDocument.id.in_((doc, foreign_doc))))


async def test_real_pi_v4_search_discloses_only_current_query_and_server_selected_excerpt(
    postgres_engine, tmp_path: Path
) -> None:
    if os.getenv("PHYSICSOS_TEST_PI_URL") != "http://pi-agent:8100":
        pytest.skip("requires the isolated Pi verification sidecar")
    settings = Settings(
        environment="test", trusted_hosts=("127.0.0.1", "pi-tests"), blob_storage_dir=tmp_path,
        pi_tutor_enabled=True, pi_tutor_research_enabled=True, pi_agent_url="http://pi-agent:8100",
        pi_agent_token_file=Path("/run/configs/pi-service"), pi_ticket_key_file=Path("/run/configs/pi-ticket"),
        agent_max_run_seconds=180,
    )
    query = "请联网搜索关于惯性的公开教学资料。"
    hit = WebCitation(url="https://example.org/inertia", title="Physics guide", snippet="Search summary.")
    reads: list[str] = []
    queries: list[str] = []

    class Search(SearxngSearchClient):
        enabled = True

        async def search(self, question: str, *, limit: int = 6) -> tuple[WebCitation, ...]:
            queries.append(question)
            return (hit,)

        async def fetch_public_page(self, url: str, *, max_chars: int = 4_000) -> dict[str, str]:
            assert max_chars == 800
            reads.append(url)
            return {"url": url, "title": hit.title, "content": "Verified public excerpt."}

    class Model(ScriptedModel):
        def bind_tools(self, tools: list[dict[str, Any]]) -> Model:
            return self

        async def ainvoke(self, messages: list[Any]) -> AIMessage:
            self.requests.append(messages)
            if not isinstance(messages[-1], ToolMessage):
                return AIMessage(content="", tool_calls=[{
                    "id": "research", "name": "research_search_public", "args": {},
                }])
            data = json.loads(messages[-1].content)
            assert data["status"] == "excerpt" and data["readExcerpt"]["excerpt"] == "Verified public excerpt."
            return AIMessage(content="惯性是物体保持原有运动状态的性质。")

    database = Database(settings, engine=postgres_engine)
    model = Model(uses_tool=True)
    app = create_app(settings, database=database, auth_provider=MultiUserFakeAuth(), model_gateway=model,
                     search_client=Search(settings))
    try:
        async with _listen(app), httpx.AsyncClient(
            base_url="http://127.0.0.1:8000", headers={**TEACHER_HEADERS, "origin": "http://127.0.0.1:8000"},
            trust_env=False, timeout=90,
        ) as api:
            sid = (await api.post(f"{URL}/sessions", json={})).raise_for_status().json()["id"]
            rid = await _submit(api, sid, "pi-v4-public-search", query, searchEnabled=True)
            await _completed(api, rid, observation_seconds=120)
            history = (await api.get(f"{URL}/sessions/{sid}/history")).raise_for_status().json()
            answer = _answer(history, rid)
            assert [item["url"] for item in answer["webCitations"]] == [hit.url]
            assert answer["citationEvidence"]["status"] == "unverified"
            assert queries == [query] and reads == [hit.url] and len(model.requests) == 2
    finally:
        async with database.sessions.begin() as db:
            await db.execute(delete(AgentSession).where(AgentSession.account_id == TEACHER.account_id))


@pytest.fixture
def tavily_fixture_key(tmp_path: Path) -> Path:
    path = tmp_path / "tavily-key"
    path.write_text("synthetic-pi-search-key\n", encoding="ascii")
    path.chmod(0o400)
    return path


@pytest.mark.parametrize(
    "hot,question,slash_command,effort,wire_effort,outcome",
    [
        # This public search also contains a recognizable physics goal.
        (True, "搜索一道高考物理题：一个物块从静止沿光滑斜面滑下，求加速度。", None, "medium", "medium", "stop"),
        (False, "高考物理力学练习题", "/search", "extra_high", "xhigh", "stop"),
        (True, "搜索一道贵州高考大题", None, "extra_high", "xhigh", "stop"),
        (True, "搜索一道贵州高考大题", None, "extra_high", "xhigh", "unconfirmed"),
        (True, "搜索一道贵州高考大题", None, "extra_high", "xhigh", "titles"),
        (True, "搜索一道贵州高考大题", None, "extra_high", "xhigh", "discover"),
        (True, "搜索一道贵州高考大题", None, "extra_high", "xhigh", "empty"),
        (False, "搜索一道贵州高考大题", None, "extra_high", "xhigh", "length"),
    ],
    ids=[
        "hot-medium", "cold-extra-high", "exam-turbo", "exam-unconfirmed", "exam-titles-only",
        "exam-discovery", "exam-no-results", "exam-truncated",
    ],
)
async def test_real_pi_v4_narrow_public_search_with_native_binding(
    postgres_engine,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    tavily_fixture_key: Path,
    hot: bool,
    question: str,
    slash_command: str | None,
    effort: ReasoningEffort,
    wire_effort: str,
    outcome: str,
) -> None:
    if os.getenv("PHYSICSOS_TEST_PI_URL") != "http://pi-agent:8100":
        pytest.skip("requires the isolated Pi verification sidecar")

    search_key = "synthetic-pi-search-key"
    pool_secret = "isolated-pi-search-fixture-pool-secret"
    settings = Settings(
        environment="test",
        trusted_hosts=("127.0.0.1", "pi-tests"),
        blob_storage_dir=tmp_path,
        in_process_chat_streaming=hot,
        pi_goals_enabled=True,
        pi_tutor_enabled=True,
        pi_tutor_public_search_enabled=True,
        pi_tutor_research_enabled=False,
        pi_agent_url="http://pi-agent:8100",
        pi_agent_token_file=Path("/run/configs/pi-service"),
        pi_ticket_key_file=Path("/run/configs/pi-ticket"),
        agent_max_run_seconds=120,
        model_name=MODEL,
        model_pool_secret=SecretStr(pool_secret),
        model_pool_secret_file=None,
        web_search_provider="tavily",
        tavily_api_key_file=tavily_fixture_key,
    )
    database = Database(settings, engine=postgres_engine)
    material = derive_pool_cipher_key(pool_secret)
    prefix = f"pi-search-{uuid4().hex}"
    channels = (f"{prefix}-text", f"{prefix}-tools")
    window = 8_192
    requested_window = None if hot else window
    model_url = "https://pi-search-tools.invalid/v1/chat/completions"
    search_url = "https://api.tavily.com/search"
    tool_name, call_id = "research_search_public", "call_public_search"
    is_exam = slash_command is None
    answer_text = "可以参考这道关于斜面受力分析的公开练习题。"
    stem = "第 15 题：质量为 2 kg 的物块从光滑斜面由静止下滑，斜面距地面高 2 m。求离开斜面时的速度。"
    fabricated = "贵州高考第 17 题，质量为 5 kg 的物块压缩弹簧。"
    hit = {"url": "https://example.org/physics/gaokao", "title": "贵州高考物理试题", "content": "公开试卷。"}
    title_only = {"url": "https://example.org/physics/titles", "title": "2024年贵州高考物理真题及答案汇总", "content": ""}
    composition = {
        "url": "https://example.org/chinese/composition",
        "title": "2024年贵州高考语文作文题",
        "content": "作文题：以坚持为题，写一篇不少于 800 字的文章。",
    }
    citation = WebCitation(
        url=hit["url"], title=hit["title"], snippet=stem if is_exam else hit["content"], engine="tavily"
    ).model_dump(mode="json", by_alias=True)
    oversized = [
        {"url": f"https://example.org/{i}/" + "x" * 1_000,
         "title": "高考物理" * 100, "content": "受力分析" * 250}
        for i in range(5)
    ]
    first_long = oversized[0]
    sent: list[tuple[str, dict[str, Any]]] = []
    opened: list[str] = []

    async def public_page(
        _client: SearxngSearchClient, url: str, *, max_chars: int, follow_redirects: bool,
    ) -> dict[str, str]:
        assert is_exam and outcome != "empty" and max_chars == 6_000 and not follow_redirects
        opened.append(url)
        if url == title_only["url"]:
            assert outcome in {"titles", "discover"}
            return {"url": url, "title": title_only["title"], "content": f"据考生回忆，{stem}"}
        assert url == hit["url"]
        return {"url": url, "title": hit["title"], "content": f"试题正文 {stem}"}

    monkeypatch.setattr(SearxngSearchClient, "fetch_public_page", public_page)

    def upstream(request: httpx.Request) -> httpx.Response:
        url, payload = str(request.url), json.loads(request.content)
        sent.append((url, payload))
        assert request.method == "POST"
        if url == search_url:
            assert request.headers["authorization"] == f"Bearer {search_key}"
            # Keep the first long reference, but leave enough context for the reply.
            if outcome == "discover":
                # The first page lists only a collection; the retry finds the paper page.
                searches = sum(1 for address, _ in sent if address == search_url)
                results = [title_only] if searches == 1 else [hit]
            else:
                results = {"empty": [], "titles": [title_only, *oversized]}.get(outcome, [hit, *oversized])
            if is_exam and outcome not in {"empty", "titles"}:
                # A different subject must never reach an exam lookup's citations.
                results = [composition, *results]
            return httpx.Response(200, json={"results": results})
        assert url == model_url, "The text-only sibling must not receive the model request"
        assert outcome not in {"empty", "titles"}
        assert "tools" not in payload
        if outcome == "length":
            text = "被截断的标记"
        elif is_exam:
            text = json.dumps({"source": 1, "excerpt": fabricated if outcome == "unconfirmed" else stem})
        else:
            text = answer_text
        return httpx.Response(
            200,
            headers={"Content-Type": "text/event-stream"},
            content=chunk([{"index": 0, "delta": {"role": "assistant", "content": text},
                            "finish_reason": "length" if outcome == "length" else "stop"}])
            + chunk([], usage={"prompt_tokens": 17, "completion_tokens": 9, "total_tokens": 26})
            + b"data: [DONE]\n\n",
        )

    sid = None
    try:
        async with database.sessions.begin() as db:
            for priority, (kind, channel_id) in enumerate(zip(("text", "tools"), channels, strict=True)):
                # Both bindings share the public model ID, but only one declares tools and a window.
                db.add(ModelPoolChannel(
                    id=channel_id,
                    name=channel_id,
                    base_url=f"https://pi-search-{kind}.invalid/v1",
                    priority=priority,
                    models_json=[MODEL],
                    context_windows_json={MODEL: window} if kind == "tools" else {},
                    model_profiles_json={MODEL: {
                        "provider": f"pi-search-{kind}",
                        "supports_tools": kind == "tools",
                        "reasoning_effort_map": {"medium": "medium", "extra_high": "xhigh"},
                        "stream_usage": True,
                    }},
                ))
                db.add(ModelPoolKey(
                    id=f"{channel_id}-key",
                    channel_id=channel_id,
                    sealed_secret_json=seal_pool_secret(material, f"synthetic-model-key-{kind}"),
                ))

        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream), trust_env=False) as http:
            models = ModelGateway(settings, http_async_client=http)
            auth = MultiUserFakeAuth()
            search = SearxngSearchClient(settings, client=http)
            app = create_app(
                settings, database=database, auth_provider=auth, model_gateway=models, search_client=search,
            )
            async with (
                aclosing(models),
                _listen(app),
                httpx.AsyncClient(
                    base_url="http://127.0.0.1:8000", timeout=90, trust_env=False,
                    headers={**TEACHER_HEADERS, "origin": "http://127.0.0.1:8000"},
                ) as api,
            ):
                assert models.context_window_tokens(MODEL) is None
                assert models.public_search_context_window(
                    MODEL, reasoning_effort=effort, requested_window=requested_window,
                ) == window
                sid = (await api.post(f"{URL}/sessions", json={})).raise_for_status().json()["id"]
                await seed_dialogue(database, sid, turns=1)
                rid = await _submit(
                    api, sid, "pi-v4-narrow-search", question, modelId=MODEL, searchEnabled=True,
                    slashCommand=slash_command, reasoningEffort=effort, contextWindowTokens=requested_window,
                    autonomyMode="turbo",
                )
                if not hot:
                    worker = AgentWorker(
                        settings, database, auth, app.state.knowledge_retriever, app.state.physics_runtime,
                        build_workflows(settings, models), search_client=search,
                    )
                    assert await worker.run_once()
                await _completed(api, rid, observation_seconds=120)
                history = (await api.get(f"{URL}/sessions/{sid}/history")).raise_for_status().json()
                answer = _answer(history, rid)
                if outcome == "empty":
                    assert "没有取得可用的公开来源" in answer["content"] and not answer.get("webCitations")
                elif outcome == "titles":
                    citations = answer["webCitations"]
                    assert [item["url"] for item in citations][:2] == [title_only["url"], first_long["url"]]
                    assert citations[0]["title"] == title_only["title"] and citations[0]["snippet"] == ""
                    assert "未能从公开网页正文核对题面" in answer["content"]
                    assert composition["url"] not in str(citations)
                elif outcome == "discover":
                    citations = answer["webCitations"]
                    assert [item["url"] for item in citations][:2] == [hit["url"], title_only["url"]]
                    assert citations[0]["snippet"] == stem
                    assert stem in answer["content"] and "网页的题面摘录" in answer["content"]
                    assert composition["url"] not in str(citations)
                else:
                    citations = answer["webCitations"]
                    assert [item["url"] for item in citations][:2] == [citation["url"], first_long["url"]]
                    assert citations[0] == citation
                    assert citations[1]["title"] == first_long["title"][:160]
                    snippet = citations[1]["snippet"]
                    assert len(snippet) <= 320 and first_long["content"].startswith(snippet)
                    assert composition["url"] not in str(citations)
                if outcome == "length":
                    assert "模型达到输出上限" in answer["content"]
                    assert "被截断的标记" not in str(history)
                elif outcome == "unconfirmed":
                    assert "未能从公开网页正文核对题面" in answer["content"] and fabricated not in str(history)
                elif is_exam and outcome == "stop":
                    assert stem in answer["content"] and "第 1 条网页的题面摘录" in answer["content"]
                elif outcome == "stop":
                    assert answer["content"] == answer_text
                assert not answer.get("verification") and not answer.get("subagents")
                progress = [item["data"] for item in history if item["eventType"] == "run.progress" and item["runId"] == rid]
                assert any(item["stage"] == "searching" and any(
                    step["id"] == "pi-search" and step["status"] == "in_progress" for step in item["plan"]
                ) for item in progress)
                read = is_exam and outcome != "empty"
                assert [item["id"] for item in answer["plan"]] == [
                    "pi-request", "pi-search", *(["pi-read"] if read else []), "pi-reply",
                ]
                search_status = "failed" if outcome == "empty" else "done"
                reply_status = "failed" if outcome in {"empty", "unconfirmed", "titles", "length"} else "done"
                assert [item["status"] for item in answer["plan"]] == [
                    "done", search_status, *(["failed" if outcome == "titles" else "done"] if read else []), reply_status,
                ]
                if outcome != "empty":
                    assert answer["citationEvidence"]["status"] == "unverified"
                meter = (await api.get(f"{URL}/runs/{rid}/metering")).raise_for_status().json()["attempts"]

        assert opened == ([title_only["url"] if outcome == "titles" else hit["url"]] if is_exam and outcome != "empty" else [])
        if outcome == "empty":
            expected_urls = [search_url]
        elif outcome == "titles":
            # A collection-only first result earns exactly one targeted original-paper retry.
            expected_urls = [search_url, search_url]
        elif outcome == "discover":
            expected_urls = [search_url, search_url, model_url]
        else:
            expected_urls = [search_url, model_url]
        assert [url for url, _ in sent] == expected_urls
        expected_query = "贵州高考物理计算题" if question == "搜索一道贵州高考大题" else question
        assert sent[0][1]["query"] == expected_query and "第0轮老师提问" not in str(sent[0][1])
        if outcome in {"titles", "discover"}:
            assert sent[1][1]["query"] == "贵州高考物理真题试卷"
        if outcome not in {"empty", "titles"}:
            synthesis = sent[-1][1]
            assert all("第0轮老师提问" not in (message["content"] or "") for message in synthesis["messages"])
            assert [message["role"] for message in synthesis["messages"]] == ["system", "user"]
            (payload,) = (message["content"] for message in synthesis["messages"] if message["role"] == "user")
            assert json.loads(payload) == {"question": question, "searchSummaries": citations}
            assert synthesis["model"] == MODEL and synthesis["reasoning_effort"] == wire_effort

        async with database.sessions() as db:
            run = await db.get(AgentRun, rid)
            assert run and run.graph_name == PI_GRAPH_V4
            assert bool(run.state_json.get("in_process")) is hot
            assert run.state_json["pi_model"]["contextWindow"] == (requested_window or window)
            policy = run.state_json[PI_TEACHING_POLICY]
            assert policy["publicSearch"] is True
            assert all(policy[key] is False for key in ("lookup", "physics", "work"))
            rows = list(await db.scalars(select(AgentStepReceipt).where(AgentStepReceipt.run_id == rid)))
        tool_step = f"pi.tool:{call_id}"
        steps = {row.step_key: row.result for row in rows}
        assert len(rows) == 4 and steps.keys() == {"pi.model:1", tool_step, "pi.model:2", "pi.final"}
        assert steps["pi.model:1"]["toolCalls"] == [{"id": call_id, "name": tool_name, "arguments": {}}]
        receipt = steps[tool_step]
        assert (receipt["name"], receipt["toolCallId"]) == (tool_name, call_id)
        assert json.loads(receipt["result"])["searchSummaries"] == answer.get("webCitations", [])
        assert steps["pi.model:2"]["stopReason"] == "stop" and not steps["pi.model:2"]["toolCalls"]
        assert steps["pi.final"]["backend"] == PI_GRAPH_V4
        assert len(meter) == (0 if outcome in {"empty", "titles"} else 1)
        for attempt in meter:
            assert attempt["provider"] == "pi-search-tools"
            assert attempt["status"] == ("failed" if outcome == "length" else "succeeded")
            assert attempt["errorCode"] == ("MODEL_LENGTH" if outcome == "length" else None)
            assert attempt["attemptIndex"] == 0 and attempt["requestedModel"] == attempt["sentModel"] == MODEL
            assert (attempt["requestedEffort"], attempt["effectiveEffort"], attempt["effortStatus"]) == (
                effort, wire_effort, "applied",
            )
            assert attempt["usage"]["totalTokens"] == 26
    finally:
        async with database.sessions.begin() as db:
            if sid is not None:
                await db.execute(delete(UsageReceipt).where(UsageReceipt.session_id == sid))
                await db.execute(delete(AgentSession).where(AgentSession.id == sid))
            await db.execute(delete(ModelPoolKey).where(ModelPoolKey.channel_id.in_(channels)))
            await db.execute(delete(ModelPoolChannel).where(ModelPoolChannel.id.in_(channels)))


async def test_real_pi_plain_chat_with_search_toggle_and_unknown_model_capabilities(
    postgres_engine, tmp_path: Path
) -> None:
    if os.getenv("PHYSICSOS_TEST_PI_URL") != "http://pi-agent:8100":
        pytest.skip("requires the isolated Pi verification sidecar")
    settings = Settings(
        environment="test",
        trusted_hosts=("127.0.0.1", "pi-tests"),
        blob_storage_dir=tmp_path,
        pi_dialogue_enabled=True,
        pi_agent_url="http://pi-agent:8100",
        pi_agent_token_file=Path("/run/configs/pi-service"),
        pi_ticket_key_file=Path("/run/configs/pi-ticket"),
        model_name=MODEL,
        model_base_url="https://fixture.invalid/v1",
        model_api_key=SecretStr("isolated-fixture"),
        agent_max_run_seconds=120,
    )
    database = Database(settings, engine=postgres_engine)
    requests: list[dict[str, Any]] = []

    def provider(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return httpx.Response(
            200,
            headers={"Content-Type": "text/event-stream"},
            content=chunk([{"index": 0, "delta": {"content": "Hello!"}, "finish_reason": "stop"}])
            + b"data: [DONE]\n\n",
        )

    try:
        async with httpx.AsyncClient(transport=httpx.MockTransport(provider), trust_env=False) as upstream:
            models = ModelGateway(settings, http_async_client=upstream)
            app = create_app(settings, database=database, auth_provider=MultiUserFakeAuth(), model_gateway=models)
            async with _listen(app), httpx.AsyncClient(
                base_url="http://127.0.0.1:8000", timeout=70, trust_env=False,
                headers={**TEACHER_HEADERS, "origin": "http://127.0.0.1:8000"},
            ) as api:
                sid = (await api.post(f"{URL}/sessions", json={})).raise_for_status().json()["id"]
                for question, graph in (("hi", PI_GRAPH_V2), ("请联网搜索近期教学资料", "physicsos.tutor.v1")):
                    rid = (await api.post(f"{URL}/sessions/{sid}/runs", json={
                        "sessionId": sid, "requestId": uuid4().hex, "content": question,
                        "searchEnabled": True, "autonomyMode": "turbo", "reasoningEffort": "extra_high",
                    })).raise_for_status().json()["runId"]
                    if graph == PI_GRAPH_V2:
                        await _completed(api, rid, observation_seconds=75)
                    else:
                        await _one_final(database, sid, rid)
                    async with database.sessions() as db:
                        run = await db.get(AgentRun, rid)
                        assert run and run.graph_name == graph
                        steps = list(await db.scalars(select(AgentStepReceipt).where(AgentStepReceipt.run_id == rid)))
                        if graph == PI_GRAPH_V2:
                            assert run.status == "completed" and run.state_json[PI_DIALOGUE_TEXT_ONLY] is True
                            final = next(step for step in steps if step.step_key == "pi.final")
                            assert final.result["backend"] == PI_GRAPH_V2
                            assert {step.step_key for step in steps} == {"pi.model:1", "pi.final"}
                        else:
                            assert run.error_code == "MODEL_ROUTE_UNAVAILABLE"
                assert len(requests) == 1 and "tools" not in requests[0]
                assert requests[0]["messages"][-1]["content"] == "hi"
                assert 256 <= requests[0]["max_completion_tokens"] <= 4096
            await models.aclose()
    finally:
        async with database.sessions.begin() as db:
            await db.execute(delete(AgentSession).where(AgentSession.account_id == TEACHER.account_id))


async def test_real_pi_author_releases_chat_slot_and_delivers_one_work(
    postgres_engine,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    if os.getenv("PHYSICSOS_TEST_PI_URL") != "http://pi-agent:8100":
        pytest.skip("requires the isolated Pi verification sidecar")
    database = Database(Settings(environment="test"), engine=postgres_engine)
    settings = _settings(CONTRACT_ONLY, tmp_path, database, monkeypatch).model_copy(
        update={
            "trusted_hosts": ("127.0.0.1", "pi-tests", "testserver"),
            "pi_author_enabled": True,
            "pi_agent_url": "http://pi-agent:8100",
            "pi_agent_token_file": Path("/run/configs/pi-service"),
            "pi_ticket_key_file": Path("/run/configs/pi-ticket"),
            "agent_max_run_seconds": 180,
        }
    )
    password = await _seed_accounts(database)
    paused, release = asyncio.Event(), asyncio.Event()
    sent = 0

    async def offline_author(request: httpx.Request) -> httpx.Response:
        nonlocal sent
        sent += 1
        assert str(request.url) == CHANNEL["baseURL"] + "/v1/responses"
        payload = json.loads(request.content)
        assert payload["model"] == CHANNEL["selectedModel"] and not payload["store"]
        (teacher_input,) = payload["input"][0]["content"]
        assert json.loads(teacher_input["text"]) == {"brief": REQUEST, "mode": "animation"}
        paused.set()
        await release.wait()
        return _response({**raw("incline"), "mode": "animation"})

    monkeypatch.setattr(
        visual_author, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(offline_author))
    )
    physics = PhysicsRuntimeClient(settings)
    model = ScriptedAuthor()
    app = create_app(settings, database=database, physics_runtime=physics, model_gateway=model)
    try:
        async with (
            _listen(app),
            httpx.AsyncClient(
                base_url="http://127.0.0.1:8000",
                headers={"origin": "http://127.0.0.1:8000", "sec-fetch-site": "same-origin"},
                timeout=90,
                trust_env=False,
                limits=httpx.Limits(max_keepalive_connections=0),
            ) as teacher,
        ):
            await _configure_author(app, password)
            await _login(teacher, "teacher", password, "TEACHER")
            sid = (
                (await teacher.post(f"{URL}/sessions", json={"modelId": MODEL}))
                .raise_for_status()
                .json()["id"]
            )
            parent = await _submit(teacher, sid, "author-proposal", REQUEST)
            await _completed(teacher, parent, observation_seconds=90)
            assert await _submit(teacher, sid, "author-proposal", REQUEST) == parent
            history_url = f"{URL}/sessions/{sid}/history"

            async def history():
                return (await teacher.get(history_url)).raise_for_status().json()

            ack = _answer(await history(), parent)
            assert ack["evidenceStatus"] == "delegated" and "versionId" not in ack
            job_id = ack["jobId"]
            job_url = f"{VIZ}/jobs/{job_id}"
            assert (await teacher.get(job_url)).raise_for_status().json()["job"]["status"] == "queued"
            assert len(model.requests) == 1 and sent == 0
            async with database.sessions() as db:
                parent_row = await db.get(AgentRun, parent)
                assert parent_row and parent_row.graph_name == PI_GRAPH_AUTHOR
                jobs = list(
                    await db.scalars(
                        select(QuestionCodeJob.id).where(QuestionCodeJob.parent_run_id == parent)
                    )
                )
                assert jobs == [job_id]

            author = VisualWorker(settings, database, app.state.auth_provider, physics)
            async with asyncio.TaskGroup() as group:
                pending = group.create_task(author.run_once())
                try:
                    await asyncio.wait_for(paused.wait(), 70)
                    next_run = await _submit(teacher, sid, "while-pi-author-works", DURING)
                    await _completed(teacher, next_run, observation_seconds=70)
                    assert _answer(await history(), next_run)["content"] == CONCEPT and not pending.done()
                finally:
                    release.set()
            assert pending.result() and sent == 1
            job = (await teacher.get(job_url)).raise_for_status().json()["job"]
            assert job["status"] == "ready", job
            presented = await visual_jobs.claim_visual_delivery(database, job_id=job_id)
            assert presented and await visual_jobs.claim_visual_delivery(database, job_id=job_id) is None
            worker = AgentWorker(
                settings,
                database,
                app.state.auth_provider,
                app.state.knowledge_retriever,
                physics,
                build_workflows(settings, model),
            )
            assert await worker.run_once()
            answer = _answer(await history(), presented)
            version = job["versionId"]
            assert answer["content"] == PRESENTATION and answer["parentRunId"] == parent
            assert answer["action"] == {"type": "present_visualization", "versionId": version}
            work = (await teacher.get(f"{VIZ}/works/{version}")).raise_for_status().json()["work"]
            assert work["versionId"] == version and work["jobId"] == job_id
            assert await visual_jobs.claim_visual_delivery(database, job_id=job_id) is None
            deliveries = [
                e
                for e in await history()
                if e["data"].get("action", {}).get("type") == "present_visualization"
            ]
            assert len(deliveries) == 1 and len(model.requests) == 3
    finally:
        await physics.close()
        async with database.sessions.begin() as db:
            await db.execute(delete(AgentSession).where(AgentSession.school_id == SCHOOL))
            await db.execute(delete(AuthUser).where(AuthUser.school_id == SCHOOL))
            await db.execute(delete(AuthSchool).where(AuthSchool.id == SCHOOL))
            await db.execute(
                delete(GenerationChannel).where(GenerationChannel.base_url == CHANNEL["baseURL"])
            )
