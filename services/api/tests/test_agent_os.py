from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, cast

import pytest
from langchain_core.messages import AIMessage
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from physicsos_api.agent.models import ModelGateway
from physicsos_api.agent.workflows import AgentContext, build_tutor_graph
from physicsos_api.agent_os.cron import describe_cron_zh, next_cron_run, validate_cron
from physicsos_api.agent_os.evals import list_eval_runs, run_golden_eval_suite
from physicsos_api.agent_os.mcp_client import execute_builtin_mcp_tool, validate_mcp_endpoint
from physicsos_api.agent_os.models import AGENT_OS_TABLES
from physicsos_api.agent_os.physics_sandbox import run_physics_sandbox
from physicsos_api.agent_os.service import AgentOsService
from physicsos_api.config import Settings
from physicsos_api.core.db import Base
from physicsos_api.db.models import AgentEvent, AgentProject, AgentRun, AgentSession, AgentSessionRewind
from physicsos_api.schemas import Actor
from test_agent_graph import FakeDatabase, FakeModelGateway, FakeOwnerGuard, FakeRetriever, finish_tutor


def _actor() -> Actor:
    return Actor(
        account_id="acct-agent-os",
        owner_key="school-1:dong",
        school_id="school-1",
        username="dong",
        role="STUDENT",
    )


async def _sqlite_session_factory() -> Any:
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        execution_options={"schema_translate_map": {"physicsos_product": None}},
    )
    async with engine.begin() as conn:
        models = (AgentProject, AgentSession, AgentRun, AgentEvent, AgentSessionRewind)
        await conn.run_sync(
            lambda sync_conn: Base.metadata.create_all(
                sync_conn, tables=[*AGENT_OS_TABLES, *(model.__table__ for model in models)], checkfirst=True
            )
        )
    return engine, async_sessionmaker(engine, expire_on_commit=False, autoflush=False)


def test_cron_parser_and_next_run() -> None:
    validate_cron("0 20 * * *")
    assert describe_cron_zh("0 20 * * *") == "每天 20:00"
    assert describe_cron_zh("*/15 * * * *") == "每 15 分钟"
    ref = datetime(2026, 11, 25, 19, 30, tzinfo=UTC)
    nxt = next_cron_run("0 20 * * *", after=ref)
    assert nxt == datetime(2026, 11, 25, 20, 0, tzinfo=UTC)
    with pytest.raises(ValueError):
        validate_cron("bad cron")


def test_physics_sandbox_solvers_and_units() -> None:
    ev = run_physics_sandbox("eval", expression="2 * g * sind(30)")
    assert abs(ev["result"] - 9.8) < 1e-6

    root = run_physics_sandbox("solve_equation", expression="0.5 * 10 * t^2 = 80", unknown="t", guess=3.0)
    assert root["converged"] is True
    assert abs(root["root"] - 4.0) < 1e-6

    lin = run_physics_sandbox("linear_system", matrix_a=[[1, 1], [1, -1]], vector_b=[10, 2])
    assert lin["converged"] is True
    assert lin["solution"] == [6.0, 4.0]

    sw = run_physics_sandbox(
        "sweep", expression="2 * g * sind(30) / sind(beta)", unknown="beta", variables={"start": 40, "end": 140, "steps": 100}
    )
    assert abs(sw["min"]["beta"] - 90.0) <= 1.0

    u_ok = run_physics_sandbox("check_units", lhs_unit="V/m", rhs_unit="N/C")
    assert u_ok["matched"] is True
    u_bad = run_physics_sandbox("check_units", lhs_unit="N", rhs_unit="J")
    assert u_bad["matched"] is False


def test_mcp_endpoint_ssrf_guard() -> None:
    assert validate_mcp_endpoint("https://example.com/mcp") == "https://example.com/mcp"
    with pytest.raises(ValueError):
        validate_mcp_endpoint("http://127.0.0.1:8000/mcp")
    with pytest.raises(ValueError):
        validate_mcp_endpoint("http://169.254.169.254/latest/meta-data")


@pytest.mark.asyncio
async def test_agent_os_persistence_context_mcp_evals() -> None:
    engine, factory = await _sqlite_session_factory()
    actor = _actor()
    try:
        async with factory() as session:
            session.info["problem_owner_guard"] = FakeOwnerGuard()
            svc = AgentOsService(session)

            # 1. Memories + automatic relevance recall
            mem = await svc.create_memory(
                actor,
                title="动态平衡薄弱点",
                content="斜面与挡板转动题容易忘记在 β=90° 时挡板弹力最小。",
                category="weak_point",
                pinned=True,
            )
            assert mem["pinned"] is True
            recalled = await svc.recall_relevant_memories(actor, "斜面挡板动态平衡最小值")
            assert len(recalled) >= 1 and recalled[0]["title"] == "动态平衡薄弱点"

            # 2. Customizations (built-in + custom override + Context Assembly)
            cust = await svc.upsert_customization(
                actor,
                kind="rule",
                slug="my-custom-rule",
                name="必须先画受力图",
                description="解答力学题前先列出每个力的施力物体与方向",
                content="先按重力、弹力、摩擦力顺序逐一分析受力。",
                enabled=True,
            )
            assert cust["slug"] == "my-custom-rule"
            bundle = await svc.assemble_context_bundle(actor, query="斜面与挡板动态平衡最小值")
            assert any(r["slug"] == "my-custom-rule" for r in bundle["rules"])
            assert any(s["slug"] == "dynamic-equilibrium-five-methods" for s in bundle["skills"])
            assert len(bundle["memories"]) >= 1
            assert len(bundle["mcpTools"]) >= 4

            # 3. Built-in MCP tool execution
            mcp_res = await execute_builtin_mcp_tool("sim_search_experiments", {"query": "晾衣绳 活结"})
            assert mcp_res["ok"] is True
            assert any(e["id"] == "dynamic-eq-live-knot" for e in mcp_res["experiments"])

            # 4. Automations CRUD
            auto = await svc.create_automation(
                actor,
                name="每晚动态平衡微练",
                prompt="给我出两道动态平衡图解法变式题",
                cron_expr="0 20 * * *",
            )
            assert auto["scheduleLabel"] == "每天 20:00 UTC"
            assert auto["nextRunAt"] is not None

            # 5. Observability Trace save & load
            trace = await svc.save_run_trace(
                run_id="run-trace-1",
                session_id="sess-1",
                actor=actor,
                model_id="deepseek-v4.1-flash",
                autonomy_mode="turbo",
                reasoning_effort="high",
                status="completed",
                user_query="斜面挡板最小弹力",
                plan=[{"id": "step-1", "title": "建立矢量三角形", "status": "done"}],
                spans=[{"id": "sp-1", "kind": "tool", "label": "物理沙箱", "durationMs": 8}],
                subagents=[],
                artifacts=[{"id": "art-1", "kind": "lab_launch", "experimentId": "dynamic-eq-baffle"}],
                metrics={"totalDurationMs": 420, "toolCalls": 1, "verifiedPassed": True},
            )
            assert trace["metrics"]["verifiedPassed"] is True
            loaded = await svc.get_trace(actor, "run-trace-1")
            assert loaded is not None and len(loaded["artifacts"]) == 1

            # 6. Golden Evaluation Suite (8/8 real physics + tooling + MCP + critic checks!)
            eval_run = await run_golden_eval_suite(session, actor)
            assert eval_run["totalCases"] == 8
            assert eval_run["passedCases"] == 8
            assert eval_run["avgScore"] == 1.0
            evals = await list_eval_runs(session, actor)
            assert len(evals) == 1

            # 7. Overview telemetry
            ov = await svc.get_overview(actor)
            assert ov["memoriesCount"] == 1
            assert ov["automationsEnabled"] == 1
            assert ov["tracesCount"] == 1
            assert ov["mcpToolsCount"] >= 4
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_tutor_graph_supports_plan_lab_launch_subagent_and_verification() -> None:
    class AgenticModel:
        def __init__(self) -> None:
            self.turn = 0

        async def ainvoke(self, _messages: list[Any]) -> AIMessage:
            self.turn += 1
            if self.turn == 1:
                return AIMessage(
                    content="",
                    tool_calls=[
                        {
                            "name": "physics_python_solve",
                            "args": {"task_kind": "eval", "expression": "2 * g * sind(30)"},
                            "id": "call-sb",
                            "type": "tool_call",
                        },
                        {
                            "name": "agent_launch_experiment",
                            "args": {"experiment_id": "dynamic-eq-baffle", "reason": "直观观察斜面挡板转动"},
                            "id": "call-lab",
                            "type": "tool_call",
                        },
                        {
                            "name": "agent_delegate_subagent",
                            "args": {"role": "lab_architect", "task": "推荐动态平衡斜面挡板实验"},
                            "id": "call-sub",
                            "type": "tool_call",
                        },
                    ],
                )
            return AIMessage(content="当挡板与斜面垂直（β = 90°）时，挡板弹力取最小值 mg·sin30° = 9.8 N。")

    class AgenticGateway(FakeModelGateway):
        def __init__(self) -> None:
            super().__init__()
            self.bound = cast(Any, AgenticModel())

    gateway = AgenticGateway()
    settings = Settings(agent_max_steps=6)
    graph = build_tutor_graph(settings, cast(ModelGateway, gateway))
    plans_seen: list[Any] = []
    artifacts_seen: list[Any] = []
    subagents_seen: list[Any] = []

    context: AgentContext = {
        "actor": _actor(),
        "session_id": "sess-agentic",
        "run_id": "run-agentic",
        "request_id": "req-agentic",
        "settings": settings,
        "retriever": cast(Any, FakeRetriever(())),
        "physics": cast(Any, object()),
        "database": cast(Any, FakeDatabase()),
        "owner_guard": cast(Any, FakeOwnerGuard()),
        "autonomy_mode": "turbo",
        "reasoning_effort": "high",
        "plan_callback": plans_seen.append,
        "artifact_callback": artifacts_seen.append,
        "subagent_callback": subagents_seen.append,
    }
    result = await finish_tutor(graph, context, "斜面挡板缓慢放平时挡板弹力何时最小？")
    assert "9.8" in result["final"]
    assert len(result["plan"]) == 3
    assert all(s["status"] == "done" for s in result["plan"])
    assert any(a["kind"] == "lab_launch" and a["experimentId"] == "dynamic-eq-baffle" for a in result["artifacts"])
    assert len(result["subagents"]) == 1
    # A calculator result and an experiment recommendation are not a verified solver receipt.
    assert result["verification"]["passed"] is False
    assert len(plans_seen) >= 2
    assert len(artifacts_seen) == 1
    assert len(subagents_seen) >= 2


@pytest.mark.asyncio
async def test_agent_os_http_endpoints_end_to_end() -> None:
    from fastapi.testclient import TestClient
    from physicsos_api.app import create_app
    from physicsos_api.core.config import Settings as CoreSettings
    from physicsos_api.core.db import Database
    from physicsos_api.db.models import AgentSession

    engine, _ = await _sqlite_session_factory()
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync_conn: Base.metadata.create_all(
                sync_conn, tables=[AgentSession.__table__, AgentProject.__table__], checkfirst=True
            )
        )

    class StubAuth:
        async def resolve(self, _request: Any) -> Actor:
            return _actor()

        async def is_owner_active(self, _actor: Actor) -> bool:
            return True

        async def close(self) -> None:
            return None

    class StubPhysics:
        enabled = False

        async def capabilities(self) -> dict[str, object]:
            return {}

        async def close(self) -> None:
            return None

    db = Database(CoreSettings(database_url="sqlite+aiosqlite:///:memory:"), engine=engine)
    app = create_app(
        CoreSettings(database_url="sqlite+aiosqlite:///:memory:", environment="test"),
        database=db,
        auth_provider=StubAuth(),
        physics_runtime=StubPhysics(),
        model_gateway=cast(Any, FakeModelGateway()),
    )
    headers = {"cookie": "physicsos_session=valid", "origin": "http://testserver", "sec-fetch-site": "same-origin"}
    try:
        with TestClient(app) as client:
            ov = client.get("/physicsos/v1/agent/overview", headers=headers)
            assert ov.status_code == 200, ov.text
            assert ov.json()["skillsEnabled"] >= 4

            m = client.post(
                "/physicsos/v1/agent/memories",
                headers=headers,
                json={"title": "教材版本", "content": "人教版 2019 高中物理必修一", "category": "profile", "pinned": True},
            )
            assert m.status_code == 201, m.text

            c = client.put(
                "/physicsos/v1/agent/customizations",
                headers=headers,
                json={
                    "kind": "skill",
                    "slug": "custom-force-check",
                    "name": "自定义受力自检",
                    "description": "逐个核查施力物体",
                    "content": "列出所有施力物体与反作用力",
                    "triggers": ["受力"],
                    "enabled": True,
                },
            )
            assert c.status_code == 200, c.text

            a = client.post(
                "/physicsos/v1/agent/automations",
                headers=headers,
                json={"name": "每日复盘", "prompt": "总结今日力学错题", "cronExpr": "0 21 * * *"},
            )
            assert a.status_code == 201, a.text

            ev = client.post("/physicsos/v1/agent/evals/run", headers=headers, json={"suiteName": "physicsos-core-v1"})
            assert ev.status_code == 201, ev.text
            assert ev.json()["item"]["passedCases"] == 8

            mcp_call = client.post(
                "/physicsos/v1/agent/mcp-tools/call",
                headers=headers,
                json={"serverName": "physicsos-math-mcp", "toolName": "math_check_dimensions", "arguments": {"lhs_unit": "J", "rhs_unit": "J"}},
            )
            assert mcp_call.status_code == 200, mcp_call.text
            assert mcp_call.json()["matched"] is True
    finally:
        await engine.dispose()
