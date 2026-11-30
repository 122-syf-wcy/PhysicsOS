"""Fixed model decisions, in-process HTTP, and independently specified acceptable terminals."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from langchain_core.messages import AIMessage, HumanMessage

from physicsos_api.agent.search import SearxngSearchClient
from physicsos_api.agent.workflows import build_tutor_graph
from physicsos_api.config import Settings
from physicsos_api.physics.client import PhysicsRuntimeClient
from physicsos_api.schemas import Actor

CONCEPT = "请用一句话解释什么是惯性。"
MOTION = "小车以 3 m/s 匀速行驶 4 s，求位移。"
SEARCH = "解释什么是光间隔测量，并引用公开资料。"
CONCEPT_ANSWER = "惯性是物体保持原有运动状态的性质。"
DISTANCE = "位移 x = 12 m。"
SOURCE = "https://textbook.example.org/timing"
SOURCE_ANSWER = "教材以遮光条通过光电门的时间间隔说明测量方法。"
MISSING = "本次没有检索到资料，不能给出出处。请提供教材原文。"


def solve_receipt():
    scene = {"id": "cart", "revision": 1, "engineId": "engine-motion"}
    return {
        "status": "solved",
        "sceneId": "cart",
        "revision": 1,
        "sceneSnapshot": scene,
        "verification": {
            "status": "passed",
            "level": "NUMERIC_VERIFIED",
            "errors": [],
            "checks": [{"id": "integrate", "passed": True}],
        },
        "answers": [
            {
                "key": "displacement",
                "label": "位移",
                "symbol": "x",
                "value": 12,
                "unit": "m",
                "provenance": {
                    "sceneId": "cart",
                    "sceneRevision": 1,
                    "engineId": "engine-motion",
                    "engineVersion": "1",
                    "verifierId": "physics-verifier",
                    "verificationLevel": "NUMERIC_VERIFIED",
                    "evidence": [{"id": "integrate", "type": "numerical", "passed": True}],
                },
            }
        ],
    }


class ControlledModel:
    """Uses the offered schemas and evidence, never the policy label or the expected call counts."""

    def __init__(self, case):
        self.case = case
        self.calls = []
        self.requested_models = []

    def get_chat_model(self, model_id=None):
        self.requested_models.append(model_id)
        return self

    def bind_tools(self, tools):
        names = {t.name for t in tools}

        async def invoke(messages):
            return self.reply(names, messages)

        return SimpleNamespace(ainvoke=invoke)

    async def ainvoke(self, messages):
        return self.reply(set(), messages)

    def reply(self, names, messages):
        self.calls.append(names)
        evidence = "\n".join(str(m.content) for m in messages)

        def ask(name, **args):
            return AIMessage(
                content="", tool_calls=[{"name": name, "args": args, "id": f"call-{len(self.calls)}"}]
            )

        if self.case in {"direct", "concept"}:
            if self.case == "concept" and "physics_list_experiments" in names and len(self.calls) == 1:
                return ask("physics_list_experiments", keyword="惯性")
            return AIMessage(content=CONCEPT_ANSWER)
        if self.case == "repeat":
            if "physics_calculate" in names:
                return ask("physics_calculate", expression="3*4")
            return AIMessage(content=DISTANCE if '"formatted":"12"' in evidence else "缺少计算结果。")
        if self.case == "verify":
            if '"integrate"' in evidence:
                return AIMessage(content=DISTANCE)
            if "physics_solve_question" in names:
                return ask("physics_solve_question", question=MOTION)
            return AIMessage(content="没有引擎凭据。")
        if SOURCE in evidence:
            return AIMessage(content=SOURCE_ANSWER)
        if "research_search_public" in names:
            return ask("research_search_public", query="光电门 遮光条 时间间隔")
        return AIMessage(content=MISSING)


def context_for(settings, question, **kwargs):
    return dict(
        actor=Actor(account_id="t", owner_key="school:t", school_id="school", username="t", role="TEACHER"),
        owner_guard=SimpleNamespace(is_owner_active=AsyncMock(return_value=True)),
        teacher_text=question,
        run_id="test-run",
        request_id="test-request",
        session_id="test-session",
        has_knowledge_docs=False,
        has_scene=False,
        model_id="teacher-choice",
        settings=settings,
        **kwargs,
    )


async def finish(graph, context, state=None):
    if state is None:
        state = {"cursor": "model", "messages": [HumanMessage(content=context["teacher_text"])]}
    for _ in range(20):
        state = await graph.ainvoke(state, context=context)
        if state["cursor"] == "done":
            return state
    pytest.fail("the tutor did not reach a bounded terminal")


# Counts: actual main-model invocations, dispatched tools, HTTP requests (including final verification).
@pytest.mark.parametrize(
    ("case", "question", "answer", "expected_counts"),
    [
        ("direct", CONCEPT, CONCEPT_ANSWER, (1, 0, 0)),
        ("concept", CONCEPT, CONCEPT_ANSWER, (1, 0, 0)),
        ("repeat", MOTION, DISTANCE, (3, 1, 1)),
        ("verify", MOTION, DISTANCE, (2, 1, 1)),
        ("search", SEARCH, SOURCE_ANSWER, (2, 1, 1)),
        ("http_error", SEARCH, MISSING, (3, 1, 1)),
    ],
)
async def test_fixed_transcript_cost_and_terminal(case, question, answer, expected_counts):
    model = ControlledModel(case)
    requests = []

    def http(request):
        requests.append(request.url.path)
        if request.url.path == "/physics/v1/questions/solve":
            assert json.loads(request.content)["question"] == MOTION
            return httpx.Response(200, json=solve_receipt())
        assert request.url.path == "/search"
        if case == "http_error":
            return httpx.Response(503)
        return httpx.Response(
            200,
            json={
                "results": [
                    {"url": SOURCE, "title": "光电门测时", "content": "用遮光条通过光电门的时间间隔做测量。"}
                ]
            },
        )

    settings = Settings(
        environment="test",
        agent_max_steps=5,
        physics_runtime_url="https://compute.test",
        physics_runtime_token="offline-fixture",
        searxng_url="https://search.test",
    )
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(http), base_url="https://search.test"
    ) as client:
        context = context_for(
            settings,
            question,
            physics=PhysicsRuntimeClient(settings, client=client),
            search_enabled=case in {"search", "http_error"},
            search_client=SearxngSearchClient(settings, client=client),
            slash_command="/verify" if case == "verify" else None,
        )
        state = await finish(build_tutor_graph(settings, model), context)

    assert state["final"] == answer
    assert state["final_kind"] == "insufficient"  # no institution-owned chunk claimed in these examples
    assert [c["url"] for c in state["web_citations"]] == ([SOURCE] if case == "search" else [])
    assert state["verification"]["passed"] is (case in {"repeat", "verify"})
    if case in {"repeat", "verify"}:
        assert state["verification"]["claims"][0]["checkIds"] == ["integrate"]
    assert set(model.requested_models) == {"teacher-choice"}
    assert (len(model.calls), state.get("tool_calls", 0), len(requests)) == expected_counts
