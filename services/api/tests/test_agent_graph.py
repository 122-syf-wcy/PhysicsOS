from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any, cast

import pytest
from langchain_core.messages import AIMessage, HumanMessage

from physicsos_api.agent.models import ModelGateway
from physicsos_api.agent.workflows import AgentContext, build_tutor_graph
from physicsos_api.config import Settings
from physicsos_api.knowledge.retrieval import RetrievedEvidence
from physicsos_api.schemas import Actor, Citation


class FakeDatabase:
    @asynccontextmanager
    async def sessions(self) -> AsyncIterator[object]:
        yield object()


class FakeOwnerGuard:
    def __init__(self, active: bool = True) -> None:
        self.active = active
        self.checked = 0

    async def is_owner_active(self, _actor: Actor) -> bool:
        self.checked += 1
        return self.active


class FakeRetriever:
    def __init__(self, hits: tuple[RetrievedEvidence, ...]) -> None:
        self.hits = hits
        self.queries: list[tuple[Actor, str]] = []

    async def search(
        self, _session: object, actor: Actor, query: str, *, limit: int, observation_sink: Any = None
    ) -> tuple[RetrievedEvidence, ...]:
        self.queries.append((actor, query))
        assert limit <= 8
        return self.hits

    async def resolve_citations(
        self, _session: object, _actor: Actor, citations: list[Citation]
    ) -> tuple[Citation, ...]:
        return tuple(citations)


class FakeBoundModel:
    def __init__(self) -> None:
        self.turn = 0

    async def ainvoke(self, _messages: list[Any]) -> AIMessage:
        self.turn += 1
        if self.turn == 1:
            return AIMessage(
                content="",
                tool_calls=[
                    {
                        "name": "knowledge_retrieve",
                        "args": {"query": "声音传播需要介质"},
                        "id": "call-1",
                        "type": "tool_call",
                    }
                ],
            )
        return AIMessage(content="声音传播需要介质。[cite:chunk-1]")


class FakeStructuredModel:
    def __init__(self) -> None:
        self.calls = 0

    async def ainvoke(self, _messages: list[Any]) -> dict[str, Any]:
        self.calls += 1
        return {
            "answer": "声音传播需要介质。",
            "citation_chunk_ids": ["chunk-1"],
            "evidence_status": "supported",
        }


class FakeModelGateway:
    def __init__(self) -> None:
        self.bound = FakeBoundModel()
        self.structured = FakeStructuredModel()
        self.tool_names: list[str] = []
        self.tool_fields: dict[str, set[str]] = {}

    def get_chat_model(self) -> Any:
        return self

    def bind_tools(self, tools: list[Any], **_kwargs: Any) -> FakeBoundModel:
        self.tool_names = [item.name for item in tools]
        self.tool_fields = {item.name: set(item.tool_call_schema.model_fields) for item in tools}
        return self.bound

    def with_structured_output(self, _schema: type[Any]) -> FakeStructuredModel:
        return self.structured


async def finish_tutor(graph: Any, context: AgentContext, question: str) -> dict[str, Any]:
    state: dict[str, Any] = {"messages": [HumanMessage(content=question)], "cursor": "model"}
    cursors = []
    for _ in range(4):
        state = await graph.ainvoke(state, context=context)
        cursors.append(state["cursor"])
    assert cursors == ["tools", "model", "answer", "done"]
    return state


@pytest.mark.asyncio
async def test_langgraph_injects_trusted_owner_context_and_returns_only_real_citations() -> None:
    actor = Actor(
        account_id="acct-1",
        owner_key="school-a:student",
        school_id="school-a",
        username="student",
        role="STUDENT",
    )
    citation = Citation(
        document_id="doc-1",
        document_revision=2,
        chunk_id="chunk-1",
        content_sha256="a" * 64,
        anchor="page:3:char:20-60",
        quote="声音传播需要介质。",
    )
    retriever = FakeRetriever(
        (
            RetrievedEvidence(
                citation=citation,
                title="声学基础",
                source_kind="courseware",
                excerpt="声音传播需要介质。",
                score=0.02,
                lexical_rank=1,
                vector_rank=1,
            ),
        )
    )
    gateway = FakeModelGateway()
    owner_guard = FakeOwnerGuard()
    context: AgentContext = {
        "actor": actor,
        "session_id": "session-1",
        "run_id": "run-1",
        "request_id": "request-1",
        "settings": Settings(agent_max_steps=4),
        "retriever": cast(Any, retriever),
        "physics": cast(Any, object()),
        "database": cast(Any, FakeDatabase()),
        "owner_guard": cast(Any, owner_guard),
    }

    graph = build_tutor_graph(context["settings"], cast(ModelGateway, gateway))
    result = await finish_tutor(graph, context, "声音是否能在真空中传播？")

    assert result["final"] == "声音传播需要介质。"
    assert result["final_kind"] == "supported"
    assert result["citation_evidence"]["claimedChunkIds"] == ["chunk-1"]
    assert [item["chunkId"] for item in result["citations"]] == ["chunk-1"]
    assert gateway.structured.calls == 0  # No redundant second LLM call for citation wrapping.
    assert retriever.queries == [(actor, "声音传播需要介质")]
    assert owner_guard.checked == 2
    assert "runtime" not in gateway.tool_fields["knowledge_retrieve"]
    assert "actor_id" not in gateway.tool_fields["knowledge_retrieve"]
    assert "owner_key" not in gateway.tool_fields["knowledge_retrieve"]
    assert "operation_id" not in gateway.tool_fields["physics_solve_question"]


@pytest.mark.asyncio
async def test_expired_owner_cannot_use_knowledge_tools() -> None:
    actor = Actor(
        account_id="acct-1",
        owner_key="school-a:student",
        school_id="school-a",
        username="student",
        role="STUDENT",
    )
    retriever = FakeRetriever(())
    gateway = FakeModelGateway()
    owner_guard = FakeOwnerGuard(active=False)
    settings = Settings(agent_max_steps=4)
    graph = build_tutor_graph(settings, cast(ModelGateway, gateway))
    context: AgentContext = {
        "actor": actor,
        "session_id": "session-1",
        "run_id": "run-2",
        "request_id": "request-2",
        "settings": settings,
        "retriever": cast(Any, retriever),
        "physics": cast(Any, object()),
        "database": cast(Any, FakeDatabase()),
        "owner_guard": cast(Any, owner_guard),
    }

    result = await finish_tutor(graph, context, "越权测试")
    assert retriever.queries == []
    assert owner_guard.checked == 1
    assert result["final_kind"] == "insufficient"


@pytest.mark.asyncio
async def test_parallel_tool_calls_and_physics_calculator_succeed() -> None:
    class ParallelBoundModel:
        def __init__(self) -> None:
            self.turn = 0

        async def ainvoke(self, _messages: list[Any]) -> AIMessage:
            self.turn += 1
            if self.turn == 1:
                return AIMessage(
                    content="",
                    tool_calls=[
                        {"name": "physics_calculate", "args": {"expression": "2*pi*sqrt(1.0/g)"}, "id": "c1", "type": "tool_call"},
                        {"name": "physics_list_experiments", "args": {"keyword": "单摆"}, "id": "c2", "type": "tool_call"},
                    ],
                )
            return AIMessage(content="摆长 1.0 m 的单摆周期约为 2.01 s。")

    class ParallelGateway(FakeModelGateway):
        def __init__(self) -> None:
            super().__init__()
            self.bound = cast(Any, ParallelBoundModel())

    actor = Actor(
        account_id="acct-1",
        owner_key="school-a:student",
        school_id="school-a",
        username="student",
        role="STUDENT",
    )
    gateway = ParallelGateway()
    owner_guard = FakeOwnerGuard()
    settings = Settings(agent_max_steps=6)
    graph = build_tutor_graph(settings, cast(ModelGateway, gateway))
    context: AgentContext = {
        "actor": actor,
        "session_id": "session-p",
        "run_id": "run-p",
        "request_id": "req-p",
        "settings": settings,
        "retriever": cast(Any, FakeRetriever(())),
        "physics": cast(Any, object()),
        "database": cast(Any, FakeDatabase()),
        "owner_guard": cast(Any, owner_guard),
        "selected_context": "- [选定交互实验]《单摆》",
    }
    result = await finish_tutor(graph, context, "摆长1米单摆周期多少")
    assert "2.01" in result["final"]
    assert [item["name"] for item in result["tool_trace"]] == ["physics_calculate", "physics_list_experiments"]
    assert "detail" in result["tool_trace"][0]


@pytest.mark.asyncio
async def test_budget_exhaustion_synthesizes_answer_without_aborting() -> None:
    class ChattyToolModel:
        def __init__(self) -> None:
            self.bound_tool_sets: list[list[str]] = []
            self.unbound_calls = 0

        def bind_tools(self, tools: list[Any], **_kwargs: Any) -> Any:
            self.bound_tool_sets.append([t.name for t in tools])
            parent = self

            class _Bound:
                async def ainvoke(self, _msgs: list[Any]) -> AIMessage:
                    return AIMessage(
                        content="",
                        tool_calls=[
                            {"name": "physics_calculate", "args": {"expression": "1+1"}, "id": f"c-{len(parent.bound_tool_sets)}", "type": "tool_call"}
                        ],
                    )

            return _Bound()

        async def ainvoke(self, _msgs: list[Any]) -> AIMessage:
            self.unbound_calls += 1
            return AIMessage(content="基于已完成的计算结果，最终答案为 2。")

    class ChattyGateway(FakeModelGateway):
        def __init__(self) -> None:
            super().__init__()
            self.model = ChattyToolModel()

        def get_chat_model(self) -> Any:
            return self.model

    actor = Actor(
        account_id="acct-1",
        owner_key="school-a:student",
        school_id="school-a",
        username="student",
        role="STUDENT",
    )
    gateway = ChattyGateway()
    settings = Settings(agent_max_steps=3)  # max_tool_rounds = 2
    graph = build_tutor_graph(settings, cast(ModelGateway, gateway))
    context: AgentContext = {
        "actor": actor,
        "session_id": "session-s",
        "run_id": "run-s",
        "request_id": "req-s",
        "settings": settings,
        "retriever": cast(Any, FakeRetriever(())),
        "physics": cast(Any, object()),
        "database": cast(Any, FakeDatabase()),
        "owner_guard": cast(Any, FakeOwnerGuard()),
        "has_knowledge_docs": False,
        "has_scene": False,
        "search_enabled": False,
    }
    state: dict[str, Any] = {"messages": [HumanMessage(content="测试工具预算收尾")], "cursor": "model"}
    for _ in range(10):
        state = await graph.ainvoke(state, context=context)
        if state["cursor"] == "done":
            break
    assert state["cursor"] == "done"
    assert state["final"] == "基于已完成的计算结果，最终答案为 2。"
    assert gateway.model.unbound_calls == 1
    assert len(state["tool_trace"]) == 2
    # Dynamic tool pruning: neither knowledge_retrieve nor scene tools were bound.
    assert "knowledge_retrieve" not in gateway.model.bound_tool_sets[-1]
    assert "physics_describe_scene" not in gateway.model.bound_tool_sets[-1]
