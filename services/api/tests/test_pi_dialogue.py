from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
from langchain_core.messages import AIMessage, ToolMessage
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent import pi_turn
from physicsos_api.agent.pi_contract import PI_GRAPH_V2, frame
from physicsos_api.agent.pi_dialogue import _publication
from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import build_workflows
from physicsos_api.app import create_app
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentRun, KnowledgeChunk, KnowledgeDocument
from physicsos_api.knowledge.retrieval import KnowledgeRetriever, RetrievedEvidence
from physicsos_api.schemas import Actor, Citation
from test_context_workflow import seed_dialogue
from test_p2_platform import TEACHER, TEACHER_HEADERS, FakePhysics, MultiUserFakeAuth
from test_p2_platform import db as db
from test_pi_turn import URL, ScriptedModel, _configured, _one_final

QUESTION = "请查校内教学资料，解释惯性。"
QUOTE = "惯性是物体保持原有运动状态的性质。"
CALLS = [
    {"id": "catalog-1", "name": "physics_list_experiments", "args": {"keyword": "单摆"}},
    {"id": "knowledge-1", "name": "knowledge_retrieve", "args": {"query": "惯性"}},
]


async def seed_knowledge(db: Database, *, foreign: bool = False) -> tuple[str, str]:
    doc_id, chunk_id = uuid4().hex, uuid4().hex
    digest = hashlib.sha256(QUOTE.encode()).hexdigest()
    school = "other-school" if foreign else TEACHER.school_id
    async with db.sessions.begin() as session:
        session.add(
            KnowledgeDocument(
                id=doc_id,
                account_id=TEACHER.account_id,
                owner_key=TEACHER.owner_key,
                school_id=school,
                title="校内力学课堂讲义",
                source_kind="teacher_text",
                source_ref="fixture",
                source_revision=1,
                source_sha256=digest,
                visibility="school",
                status="published",
                rights_basis="owned",
                active_index_generation=1,
                created_by=TEACHER.account_id,
            )
        )
        await session.flush()
        session.add(
            KnowledgeChunk(
                id=chunk_id,
                document_id=doc_id,
                document_revision=1,
                index_generation=1,
                anchor="section-1",
                text=QUOTE,
                lexical_text="惯性 物体 运动",
                content_sha256=digest,
                character_count=len(QUOTE),
                is_current=True,
            )
        )
    return doc_id, chunk_id


class ScriptedDialogue(ScriptedModel):
    def __init__(self, chunk_id: str, *, text: str | None = None) -> None:
        super().__init__(True)
        self.chunk_id = chunk_id
        self.text = text or f"{QUOTE[:-1]}[cite:{chunk_id}]。"

    def bind_tools(self, tools: list[dict[str, Any]]) -> ScriptedDialogue:
        assert {tool["function"]["name"] for tool in tools} == {c["name"] for c in CALLS}
        return self

    async def ainvoke(self, messages: list[Any]) -> AIMessage:
        self.requests.append(messages)
        results = [m for m in messages if isinstance(m, ToolMessage)]
        if not results:
            return AIMessage(content="", tool_calls=CALLS)
        assert [m.name for m in results] == [call["name"] for call in CALLS]
        assert "单摆" in results[0].content and self.chunk_id in results[1].content
        return AIMessage(content=self.text)


class SQLiteLookup(KnowledgeRetriever):
    """Replace the Postgres ranker only; source resolution and the publish fence are real."""

    def __init__(self, settings: Any, pairs: list[tuple[str, str]]) -> None:
        super().__init__(settings)
        self.refs = [
            Citation(
                document_id=doc,
                document_revision=1,
                chunk_id=chunk,
                anchor="section-1",
                content_sha256=hashlib.sha256(QUOTE.encode()).hexdigest(),
                quote=QUOTE,
            )
            for doc, chunk in pairs
        ]

    async def search(
        self,
        session: AsyncSession,
        actor: Actor,
        query: str,
        **options: Any,
    ) -> tuple[RetrievedEvidence, ...]:
        options.pop("observation_sink", None)
        assert query == "惯性" and options == {"limit": 3, "mode": "lexical", "rerank": False}
        refs = await self.resolve_citations(session, actor, self.refs)
        return tuple(
            RetrievedEvidence(
                citation=ref,
                title="校内力学课堂讲义",
                source_kind="teacher_text",
                excerpt=ref.quote,
                score=1,
                lexical_rank=1,
                vector_rank=None,
            )
            for ref in refs
        )


def test_source_id_with_a_number_and_unit_is_not_a_physical_claim() -> None:
    source = Citation(
        document_id="doc",
        document_revision=1,
        chunk_id="3m",
        anchor="section-1",
        content_sha256=hashlib.sha256(QUOTE.encode()).hexdigest(),
        quote=QUOTE,
    )
    result = _publication(f"{QUOTE[:-1]}[cite:3m]。", [source])
    assert result["content"] == QUOTE and result["citationEvidence"]["status"] == "supported"


@pytest.mark.parametrize(
    "hot,select_history,withdraw,numeric",
    [
        (True, False, False, False),
        (False, True, False, False),
        (True, True, True, False),
        (True, True, False, True),
    ],
)
async def test_dialogue_history_tools_and_publication(
    db: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    hot: bool,
    select_history: bool,
    withdraw: bool,
    numeric: bool,
) -> None:
    doc_id, chunk_id = await seed_knowledge(db)
    foreign_doc, foreign_chunk = await seed_knowledge(db, foreign=True)
    settings = _configured(tmp_path, hot).model_copy(update={"pi_dialogue_enabled": True})
    models = ScriptedDialogue(chunk_id, text="独立核验通过：速度为 73.19 m/s。" if numeric else None)
    auth, physics = MultiUserFakeAuth(), FakePhysics()
    app = create_app(settings, database=db, auth_provider=auth, model_gateway=models, physics_runtime=physics)
    app.state.knowledge_retriever = SQLiteLookup(settings, [(doc_id, chunk_id), (foreign_doc, foreign_chunk)])
    transport = httpx.ASGITransport(app=app)

    async def script(request: httpx.Request) -> httpx.Response:
        assert request.url.path.startswith("/internal/pi/v2/")
        body = json.loads(request.content)
        prefix = f"/internal/agent/v2/runs/{request.url.path.split('/')[-2]}"
        manifest = body["manifest"]
        assert manifest["items"] and all("contentDigest" not in item for item in manifest["items"])
        context_ids = [manifest["items"][-1]["id"]] if select_history else []
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://testserver",
            headers={"Authorization": "Bearer " + body["runTicket"]},
        ) as cb:
            first_request = {
                "afterToolCallIds": [],
                "manifestId": manifest["manifestId"],
                "contextIds": context_ids,
            }
            invalid = await cb.post(
                f"{prefix}/model-rounds/1", json={**first_request, "contextIds": ["not-offered"]}
            )
            assert invalid.json()["code"] == "PI_CONTEXT_INVALID"
            first = (await cb.post(f"{prefix}/model-rounds/1", json=first_request)).raise_for_status().json()
            assert first["stopReason"] == "tool_use", first
            for call in first["toolCalls"]:
                result = (
                    (
                        await cb.post(
                            f"{prefix}/tools/{call['id']}",
                            json={
                                "name": call["name"],
                                "arguments": call["arguments"],
                            },
                        )
                    )
                    .raise_for_status()
                    .json()
                )
                assert list(result) == ["result"] and foreign_chunk not in result["result"]
            last = (
                (
                    await cb.post(
                        f"{prefix}/model-rounds/2",
                        json={
                            **first_request,
                            "afterToolCallIds": [call["id"] for call in first["toolCalls"]],
                        },
                    )
                )
                .raise_for_status()
                .json()
            )
            assert last["stopReason"] == "stop", last
            if withdraw:
                async with db.sessions.begin() as session:
                    row = await session.get(KnowledgeDocument, doc_id)
                    assert row is not None
                    row.status = "withdrawn"
        return httpx.Response(200, content=frame(1, "draft", text=last["text"], claims=[]))

    monkeypatch.setattr(
        pi_turn, "_new_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(script))
    )
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=transport,
            base_url="http://testserver",
            headers=TEACHER_HEADERS,
        ) as client,
    ):
        sid = (await client.post(f"{URL}/sessions", json={})).raise_for_status().json()["id"]
        await seed_dialogue(db, sid)
        rid = (
            (
                await client.post(
                    f"{URL}/sessions/{sid}/runs",
                    json={
                        "sessionId": sid,
                        "requestId": "pi-dialogue",
                        "content": QUESTION,
                    },
                )
            )
            .raise_for_status()
            .json()["runId"]
        )
        if not hot:
            worker = AgentWorker(
                settings, db, auth, app.state.knowledge_retriever, physics, build_workflows(settings, models)
            )
            assert await worker.run_once()
        run, events = await _one_final(db, sid, rid)
        events = [event for event in events if event.run_id == rid]
        async with db.sessions() as session:
            stored = await session.get(AgentRun, rid)
        assert stored is not None and stored.graph_name == PI_GRAPH_V2
        assert len(models.requests) == 2
        assert any("第31轮老师提问" in m.content for m in models.requests[0]) is select_history
        assert not any("old-summary-must-not-be-sent" in m.content for m in models.requests[0])
        if withdraw:
            assert run.status == "failed" and events[-1].data["code"] == "KNOWLEDGE_SOURCE_CHANGED"
            assert all(event.event_type != "assistant.message" for event in events)
        elif numeric:
            assert run.status == "completed" and "没有可核验的量值回执" in events[-1].data["content"]
            assert "73.19" not in str(events[-1].data) and events[-1].data["citations"] == []
        else:
            assert run.status == "completed"
            answer = events[-1].data
            assert answer["content"] == QUOTE and answer["citationEvidence"]["status"] == "supported"
            assert [c["chunkId"] for c in answer["citations"]] == [chunk_id]
            assert [step["name"] for step in answer["toolTrace"]] == [call["name"] for call in CALLS]
            assert all(set(step) == {"name", "label", "status"} for step in answer["toolTrace"])
        history = (await client.get(f"{URL}/sessions/{sid}/history?after=64")).raise_for_status().text
        assert foreign_chunk not in history and (QUOTE not in history if withdraw else True)
