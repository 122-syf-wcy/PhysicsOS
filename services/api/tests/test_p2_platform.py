from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
import pytest_asyncio
from fastapi import Request
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessageChunk
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.agent.compaction import build_compaction_summary
from physicsos_api.agent.search import SearxngSearchClient, _is_safe_public_url
from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.db.base import Base
from physicsos_api.db.models import AgentOutbox, KnowledgeDocument
from physicsos_api.db.repository import RunRepository
from physicsos_api.knowledge.rerank import KnowledgeReranker, RerankCandidate
from physicsos_api.knowledge.splitting import chunk_sections, extract_sections, lexical_tokens
from physicsos_api.schemas import Actor, ModelCatalogResponse, ModelDescriptor
from physicsos_api.workers.outbox_relay import OutboxRelay

STUDENT = Actor(
    account_id="acct-student",
    owner_key="school-a:stu1",
    school_id="school-a",
    username="stu1",
    role="STUDENT",
)
OTHER_STUDENT = Actor(
    account_id="acct-other",
    owner_key="school-a:stu2",
    school_id="school-a",
    username="stu2",
    role="STUDENT",
)
TEACHER = Actor(
    account_id="acct-teacher",
    owner_key="school-a:tch1",
    school_id="school-a",
    username="tch1",
    role="TEACHER",
)

HEADERS = {
    "cookie": "physicsos_session=student",
    "origin": "http://testserver",
    "sec-fetch-site": "same-origin",
}
OTHER_HEADERS = {
    "cookie": "physicsos_session=other",
    "origin": "http://testserver",
    "sec-fetch-site": "same-origin",
}
TEACHER_HEADERS = {
    "cookie": "physicsos_session=teacher",
    "origin": "http://testserver",
    "sec-fetch-site": "same-origin",
}

PNG_1X1 = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01"
    b"\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
)


class MultiUserFakeAuth:
    async def resolve(self, request: Request) -> Actor:
        cookie = request.cookies.get("physicsos_session")
        if cookie == "student":
            return STUDENT
        if cookie == "other":
            return OTHER_STUDENT
        if cookie == "teacher":
            return TEACHER
        from fastapi import HTTPException

        raise HTTPException(status_code=401, detail="authentication required")

    async def is_owner_active(self, _actor: Actor) -> bool:
        return True

    async def close(self) -> None:
        return None


class FakeStreamingBoundModel:
    def __init__(self, chunks: list[str], *, delay: float = 0.0) -> None:
        self.chunks = chunks
        self.delay = delay
        self.calls = 0
        self.last_messages: list[Any] = []

    async def astream(self, messages: list[Any]) -> AsyncIterator[AIMessageChunk]:
        self.calls += 1
        self.last_messages = messages
        for part in self.chunks:
            if self.delay:
                await asyncio.sleep(self.delay)
            yield AIMessageChunk(content=part)


class FakeStreamingGateway:
    configured = True

    def __init__(self, chunks: list[str] | None = None, *, delay: float = 0.0) -> None:
        self.bound = FakeStreamingBoundModel(chunks or ["牛顿第二定律：", "$F = ma$。"], delay=delay)

    def list_models(self) -> ModelCatalogResponse:
        return ModelCatalogResponse(
            models=[
                ModelDescriptor(
                    id="deepseek-chat",
                    name="DeepSeek Chat",
                    supports_vision=True,
                    context_window_tokens=1_000_000,
                    stream_usage=True,
                ),
                ModelDescriptor(
                    id="deepseek-reasoner",
                    name="DeepSeek Reasoner",
                    supports_vision=False,
                    context_window_tokens=1_000_000,
                ),
            ],
            default_model="deepseek-chat",
        )

    def resolve_model_id(self, model_id: str | None = None) -> str:
        allowed = {item.id for item in self.list_models().models}
        return model_id if model_id in allowed else (self.list_models().default_model or "deepseek-chat")

    def context_window_tokens(self, model_id: str | None = None) -> int | None:
        resolved = self.resolve_model_id(model_id)
        return next(
            (item.context_window_tokens for item in self.list_models().models if item.id == resolved), None
        )

    def get_chat_model(self, _model_id: str | None = None) -> Any:
        return self

    def bind_tools(self, _tools: list[Any], **_kwargs: Any) -> FakeStreamingBoundModel:
        return self.bound


class FakePhysics:
    enabled = True

    async def capabilities(self) -> dict[str, object]:
        return {"apiVersion": "physics/v1"}

    async def solve_question(self, _question: str, _op: str) -> dict[str, Any]:
        return {
            "status": "solved",
            "sceneId": "scene-1",
            "revision": 1,
            "verification": {"status": "passed"},
            "sceneSnapshot": {"id": "scene-1", "revision": 1, "domain": "mechanics"},
        }

    async def close(self) -> None:
        return None


@pytest_asyncio.fixture
async def db(tmp_path: Path) -> AsyncIterator[Database]:
    dsn = f"sqlite+aiosqlite:///{tmp_path / 'p2-test.db'}"
    engine = create_async_engine(
        dsn,
        execution_options={"schema_translate_map": {"physicsos_product": None, "physicsos_migration": None}},
    )
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    database = Database(Settings(database_url=dsn), engine=engine)
    try:
        yield database
    finally:
        await database.close()


def _client(
    database: Database,
    tmp_path: Path,
    gateway: FakeStreamingGateway | None = None,
) -> TestClient:
    settings = Settings(
        environment="test",
        legacy_auth_url="http://legacy-app:3080",
        trusted_hosts=("testserver",),
        blob_storage_dir=tmp_path / "blobs",
        in_process_chat_streaming=True,
    )
    return TestClient(
        create_app(
            settings,
            database=database,
            auth_provider=MultiUserFakeAuth(),
            physics_runtime=FakePhysics(),
            model_gateway=gateway or FakeStreamingGateway(),
        )
    )


def test_in_process_streaming_single_llm_call_projects_attachments_and_feedback(
    db: Database, tmp_path: Path
) -> None:
    gateway = FakeStreamingGateway(["自由落体位移公式为 ", "$h = \\frac{1}{2}gt^2$", "，单位为 m。"])
    with _client(db, tmp_path, gateway) as client:
        # 1. Model catalog
        models = client.get("/physicsos/v1/models", headers=HEADERS)
        assert models.status_code == 200
        assert models.json()["defaultModel"] == "deepseek-chat"
        assert models.json()["models"][0]["contextWindowTokens"] == 1_000_000

        # 2. Projects CRUD (/physicsos/projects)
        prj = client.post("/physicsos/projects", headers=HEADERS, json={"title": "力学专题"})
        assert prj.status_code == 201
        project_id = prj.json()["project"]["id"]
        assert len(client.get("/physicsos/projects", headers=HEADERS).json()["projects"]) == 1
        assert (
            client.patch(
                f"/physicsos/projects/{project_id}", headers=HEADERS, json={"title": "高中力学专题"}
            ).json()["project"]["title"]
            == "高中力学专题"
        )

        # 3. Attachments: reject spoofed PNG, accept real PNG + markdown text, isolate across users
        bad = client.post(
            "/physicsos/v1/attachments",
            headers=HEADERS,
            files={"file": ("fake.png", b"not a real png", "image/png")},
        )
        assert bad.status_code == 422

        good_img = client.post(
            "/physicsos/v1/attachments",
            headers=HEADERS,
            files={"file": ("problem.png", PNG_1X1, "image/png")},
        )
        assert good_img.status_code == 201
        att_id = good_img.json()["id"]
        assert client.get(f"/physicsos/v1/attachments/{att_id}", headers=HEADERS).status_code == 200
        assert client.get(f"/physicsos/v1/attachments/{att_id}", headers=OTHER_HEADERS).status_code == 404

        good_md = client.post(
            "/physicsos/v1/attachments",
            headers=HEADERS,
            files={"file": ("notes.md", "# 自由落体\n初速度 v_0 = 0".encode(), "text/markdown")},
        )
        assert good_md.status_code == 201
        assert good_md.json()["hasExtractedText"] is True

        # 4. Create session linked to project, update model & title
        sess = client.post(
            "/physicsos/v1/sessions",
            headers=HEADERS,
            json={"title": "落体探讨", "workspaceId": project_id, "mode": "tutor"},
        )
        assert sess.status_code == 201
        session_id = sess.json()["id"]
        assert sess.json()["workspaceId"] == project_id

        patched = client.patch(
            f"/physicsos/v1/sessions/{session_id}/model",
            headers=HEADERS,
            json={"model": "deepseek-reasoner"},
        )
        assert patched.status_code == 200
        assert patched.json()["modelId"] == "deepseek-reasoner"
        context_too_large = client.post(
            f"/physicsos/v1/sessions/{session_id}/runs",
            headers=HEADERS,
            json={
                "requestId": "req-context-too-large",
                "sessionId": session_id,
                "content": "请讲解自由落体位移公式",
                "mode": "tutor",
                "contextWindowTokens": 1_000_001,
            },
        )
        assert context_too_large.status_code == 422
        stale_model = client.post(
            f"/physicsos/v1/sessions/{session_id}/runs",
            headers=HEADERS,
            json={"requestId": "req-stale-model", "sessionId": session_id, "content": "讲解惯性", "modelId": "not-in-catalog"},
        )
        assert stale_model.status_code == 422 and "not in the allowed catalog" in stale_model.text
        suitable_auto = client.post(
            f"/physicsos/v1/sessions/{session_id}/runs",
            headers=HEADERS,
            json={"requestId": "req-auto-window", "sessionId": session_id, "content": "讲解惯性",
                  "contextWindowTokens": 8_192},
        )
        assert suitable_auto.status_code == 202
        assert client.post(f"/physicsos/v1/sessions/{session_id}/cancel", headers=HEADERS).status_code == 202
        # The next run contains a real image. Select a route that explicitly declares vision support.
        assert client.patch(
            f"/physicsos/v1/sessions/{session_id}/model",
            headers=HEADERS,
            json={"model": "deepseek-chat"},
        ).json()["modelId"] == "deepseek-chat"

        # 5. Enqueue streaming run with multimodal attachments
        run = client.post(
            f"/physicsos/v1/sessions/{session_id}/runs",
            headers=HEADERS,
            json={
                "requestId": "req-stream-1",
                "sessionId": session_id,
                "content": "请讲解自由落体位移公式",
                "mode": "tutor",
                "contextWindowTokens": 1_000_000,
                "attachments": [att_id, good_md.json()["id"]],
            },
        )
        assert run.status_code == 202
        run_id = run.json()["runId"]

        # Wait briefly for in-process task to complete node-boundary commit
        for _ in range(100):
            status_resp = client.get(f"/physicsos/v1/runs/{run_id}", headers=HEADERS)
            if status_resp.json()["status"] == "completed":
                break
            time.sleep(0.02)
        assert status_resp.json()["status"] == "completed"
        # Single LLM call only (zero redundant structured-output second call!)
        assert gateway.bound.calls == 1

        # Verify durable events committed cleanly
        hist = client.get(f"/physicsos/v1/sessions/{session_id}/history", headers=HEADERS)
        assert hist.status_code == 200
        events = hist.json()
        event_types = [ev["eventType"] for ev in events]
        assert "user.message" in event_types
        assert "assistant.message" in event_types
        assistant_ev = next(ev for ev in events if ev["eventType"] == "assistant.message")
        assert "$h = \\frac{1}{2}gt^2$" in assistant_ev["data"]["content"]

        # Verify backward history pagination (?before=)
        paged_before = client.get(
            f"/physicsos/v1/sessions/{session_id}/history?before={assistant_ev['seq']}&limit=10",
            headers=HEADERS,
        )
        assert paged_before.status_code == 200
        assert all(ev["seq"] < assistant_ev["seq"] for ev in paged_before.json())

        # 6. Message feedback CRUD
        fb = client.put(
            f"/physicsos/v1/sessions/{session_id}/feedback",
            headers=HEADERS,
            json={"messageId": assistant_ev["eventId"], "rating": "up", "note": "推导很清楚"},
        )
        assert fb.status_code == 200
        assert len(client.get(f"/physicsos/v1/sessions/{session_id}/feedback", headers=HEADERS).json()) == 1
        assert (
            client.delete(
                f"/physicsos/v1/sessions/{session_id}/feedback/{assistant_ev['eventId']}",
                headers=HEADERS,
            ).status_code
            == 204
        )


def test_cancel_running_stream_and_outbox_relay(db: Database, tmp_path: Path) -> None:
    slow_gateway = FakeStreamingGateway(["第一段", "第二段", "第三段"], delay=0.25)
    with _client(db, tmp_path, slow_gateway) as client:
        sess = client.post("/physicsos/v1/sessions", headers=HEADERS, json={"title": "取消测试"})
        sid = sess.json()["id"]
        run = client.post(
            f"/physicsos/v1/sessions/{sid}/runs",
            headers=HEADERS,
            json={"requestId": "req-cancel-1", "sessionId": sid, "content": "慢慢讲", "mode": "tutor"},
        )
        run_id = run.json()["runId"]
        cancel = client.post(f"/physicsos/v1/sessions/{sid}/cancel", headers=HEADERS)
        assert cancel.status_code == 202
        assert run_id in cancel.json()["cancelledRunIds"] or client.get(
            f"/physicsos/v1/runs/{run_id}", headers=HEADERS
        ).json()["status"] in ("cancelled", "completed")


def test_shutdown_drains_already_cancelling_run(
    db: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise(coordinator: Any) -> None:
        started, cleaning, release = asyncio.Event(), asyncio.Event(), asyncio.Event()
        cleaned = False

        async def run_loop(_run_id: str, _session_id: str) -> None:
            nonlocal cleaned
            started.set()
            try:
                await asyncio.Future()
            finally:
                cleaning.set()
                await release.wait()
                cleaned = True

        monkeypatch.setattr(coordinator, "_run_loop", run_loop)
        try:
            async with asyncio.timeout(2):
                assert coordinator.launch("run", "session", "tutor")
                await started.wait()
                coordinator.cancel_local("run")
                await cleaning.wait()
                # Release on the next loop turn, after close() has found the unwinding run.
                asyncio.get_running_loop().call_soon(release.set)
                await coordinator.close()
                assert cleaned
        finally:
            release.set()

    with _client(db, tmp_path) as client:
        assert client.portal is not None
        client.portal.call(exercise, client.app.state.run_coordinator)


@pytest.mark.asyncio
async def test_outbox_relay_publishes_all_pending_rows(db: Database) -> None:
    async with db.sessions() as session:
        repo = RunRepository(session)
        sid = await repo.create_session(STUDENT, "Outbox 测试")
        from physicsos_api.schemas import AgentRequest

        await repo.enqueue(
            STUDENT,
            AgentRequest(request_id="req-ob-1", session_id=sid, content="测 Outbox", mode="tutor"),
            graph_name="physicsos.tutor.v1",
        )
    relay = OutboxRelay(db)
    count = await relay.relay_once()
    assert count >= 1
    assert await relay.relay_once() == 0
    async with db.sessions() as session:
        unpublished = list(
            (await session.scalars(select(AgentOutbox).where(AgentOutbox.published_at.is_(None)))).all()
        )
        assert unpublished == []


@pytest.mark.asyncio
async def test_searxng_public_search_filters_private_urls_and_never_writes_rag(db: Database) -> None:
    assert _is_safe_public_url("https://zh.wikipedia.org/wiki/牛顿运动定律")
    assert not _is_safe_public_url("http://127.0.0.1:8080/admin")
    assert not _is_safe_public_url("http://10.0.0.5/internal")
    assert not _is_safe_public_url("http://localhost:3080/physicsos")
    assert not _is_safe_public_url("http://searxng.internal/search")

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/search"
        assert "school-a" not in str(request.url)
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "url": "http://127.0.0.1:3080/secret",
                        "title": "Internal",
                        "content": "should be stripped",
                    },
                    {
                        "url": "https://physics.nist.gov/cuu/Constants/",
                        "title": "CODATA 物理常数",
                        "content": "重力加速度标准值 g = 9.80665 m/s^2",
                        "engine": "duckduckgo",
                    },
                ]
            },
        )

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(base_url="http://searxng:8080", transport=transport) as http_client:
        client = SearxngSearchClient(Settings(searxng_url="http://searxng:8080"), client=http_client)
        hits = await client.search("重力加速度标准值", limit=4)
    assert len(hits) == 1
    assert hits[0].kind == "web"
    assert hits[0].url == "https://physics.nist.gov/cuu/Constants/"
    async with db.sessions() as session:
        docs = list((await session.scalars(select(KnowledgeDocument))).all())
        assert docs == []


def test_rag_splitter_preserves_markdown_headings_latex_and_physics_units() -> None:
    md = (
        "# 力学\n\n"
        "## 匀变速直线运动\n\n"
        + ("物体的速度随时间均匀变化，初速度 $v_0 = 5\\,\\text{m/s}$，加速度 $a = 2\\,\\text{m/s^2}$。" * 8)
        + "\n\n$$x = v_0 t + \\frac{1}{2} a t^2$$\n\n"
        + ("位移与时间平方呈二次关系，注意单位换算 m/s^2 与 km/h。" * 8)
        + "\n\n## 动能定理\n\n合外力做功等于动能变化量："
        + "$W = \\Delta E_k = \\frac{1}{2}mv^2 - \\frac{1}{2}mv_0^2$。"
    )
    sections = extract_sections(md.encode("utf-8"), "text/markdown")
    assert any(sec.heading_path == "力学 > 匀变速直线运动" for sec in sections)
    assert any(sec.heading_path == "力学 > 动能定理" for sec in sections)

    chunks = chunk_sections(sections, chunk_chars=260, overlap_chars=40)
    for chunk in chunks:
        # Never cut inside display math $$...$$ or inline $...$!
        assert chunk.text.count("$$") % 2 == 0
        no_display = chunk.text.replace("$$", "")
        assert no_display.count("$") % 2 == 0
    tokens = set(lexical_tokens("初速度 v_0 加速度 9.8 m/s^2 牛顿第二定律"))
    assert "v0" in tokens
    assert "ms2" in tokens
    assert "牛顿第二定律" in tokens


@pytest.mark.asyncio
async def test_reranker_promotes_exact_physics_concept_and_formula() -> None:
    reranker = KnowledgeReranker(Settings(rerank_enabled=True))
    candidates = [
        RerankCandidate(
            id="c-generic",
            title="物理总览",
            heading_path="绪论",
            text="物理学研究物质运动规律，包括力学、电学和光学。",
            base_score=0.03,
        ),
        RerankCandidate(
            id="c-exact",
            title="电磁学讲义",
            heading_path="磁场 > 洛伦兹力",
            text="带电粒子在匀强磁场中受洛伦兹力 $F = qvB$，轨道半径 $R = mv/(qB)$。",
            base_score=0.02,
        ),
    ]
    ranked = await reranker.rerank("带电粒子在磁场中的洛伦兹力轨道半径公式", candidates, top_n=2)
    assert ranked[0][0] == "c-exact"


def test_compaction_summary_preserves_formulas() -> None:
    summary = build_compaction_summary(
        [
            ("求抛体射程", "水平射程 $R = \\frac{v_0^2 \\sin 2\\theta}{g}$，当 $\\theta = 45^\\circ$ 最大。"),
            ("那最高点速度呢", "最高点竖直分速度为 0，水平速度 $v_x = v_0 \\cos\\theta$。"),
        ]
    )
    assert "v_0^2" in summary
    assert "历史对话要点" in summary
