from __future__ import annotations

import math
import time
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent_os.mcp_client import execute_builtin_mcp_tool
from physicsos_api.agent_os.models import AgentEvalRun
from physicsos_api.agent_os.physics_sandbox import run_physics_sandbox
from physicsos_api.agent_os.service import serialize_eval_run
from physicsos_api.agent_os.subagents import run_physics_critic_check
from physicsos_api.schemas import Actor

# Built-in PhysicsOS Agent Golden Evaluation Suite (`physicsos-core-v1`)
# Verifies real solver accuracy, dimensional analysis, MCP tooling, experiment matching, and Critic guardrails.


async def run_golden_eval_suite(
    session: AsyncSession,
    actor: Actor,
    *,
    models: Any = None,
    model_id: str | None = None,
    suite_name: str = "physicsos-core-v1",
) -> dict[str, Any]:
    eval_id = f"eval-{uuid4().hex[:12]}"
    cases_out: list[dict[str, Any]] = []

    async def _run_case(
        case_id: str,
        title: str,
        category: str,
        fn: Any,
    ) -> None:
        t0 = time.monotonic()
        try:
            passed, score, detail = await fn()
        except Exception as exc:
            passed, score, detail = False, 0.0, f"执行异常：{exc}"
        latency_ms = max(1, int((time.monotonic() - t0) * 1000))
        cases_out.append(
            {
                "id": case_id,
                "title": title,
                "category": category,
                "passed": bool(passed),
                "score": round(float(score), 3),
                "latencyMs": latency_ms,
                "detail": str(detail),
            }
        )

    # Case 1: Dynamic Equilibrium Baffle — exact minimum N2 = mg*sin(30°) = 9.8 N at β = 90°
    async def c_baffle() -> tuple[bool, float, str]:
        res = run_physics_sandbox(
            "sweep",
            expression="2 * g * sind(30) / sind(beta)",
            unknown="beta",
            variables={"start": 40, "end": 140, "steps": 100},
        )
        min_pt = res["min"]
        ok = abs(min_pt["beta"] - 90.0) <= 1.0 and abs(min_pt["value"] - 9.8) < 1e-3
        return ok, 1.0 if ok else 0.0, f"极小值出现在 β={min_pt['beta']}°，N₂min={min_pt['value']:.2f} N"

    # Case 2: Dynamic Equilibrium Live-Knot — sinθ = d/L, T = mg/(2cosθ)
    async def c_live_knot() -> tuple[bool, float, str]:
        val = run_physics_sandbox("eval", expression="2 * g / (2 * sqrt(1 - (2.4 / 4.0)^2))")["result"]
        expected = 2 * 9.8 / (2 * 0.8)  # 12.25 N
        ok = abs(val - expected) < 1e-6
        return ok, 1.0 if ok else 0.0, f"晾衣绳活结张力 T={val:.4f} N（理论 12.25 N）"

    # Case 3: Dynamic Equilibrium Hemisphere Similar Triangle — N = mg*R/(R+H)
    async def c_hemisphere() -> tuple[bool, float, str]:
        val = run_physics_sandbox("eval", expression="2 * g * 1.2 / (1.2 + 0.9)")["result"]
        expected = 2 * 9.8 * 1.2 / 2.1
        ok = abs(val - expected) < 1e-6
        return ok, 1.0 if ok else 0.0, f"光滑半球恒定支持力 N={val:.4f} N"

    # Case 4: Auxiliary Circle Lami's Theorem — Diameter peak T_max = mg/sin(120°)
    async def c_aux_circle() -> tuple[bool, float, str]:
        val = run_physics_sandbox("eval", expression="2 * g / sind(120)")["result"]
        expected = 2 * 9.8 / (math.sqrt(3) / 2)
        ok = abs(val - expected) < 1e-5
        return ok, 1.0 if ok else 0.0, f"钝角 120° 辅助圆直径峰值 T_max={val:.4f} N"

    # Case 5: Numerical Equation Solver — projectile flight time 0.5*g*t^2 - 45 = 0
    async def c_equation() -> tuple[bool, float, str]:
        res = run_physics_sandbox("solve_equation", expression="0.5 * 10 * t^2 = 45", unknown="t", guess=2.5)
        ok = bool(res.get("converged")) and abs(float(res.get("root", 0)) - 3.0) < 1e-6
        return ok, 1.0 if ok else 0.0, f"数值求根 t={res.get('root')} s（残差 {res.get('residual', 0):.1e}）"

    # Case 6: Linear System Solver — 2-rope static equilibrium T1*cos30 - T2*cos60 = 0, T1*sin30 + T2*sin60 = 20
    async def c_linear() -> tuple[bool, float, str]:
        c30, s30 = math.cos(math.radians(30)), math.sin(math.radians(30))
        c60, s60 = math.cos(math.radians(60)), math.sin(math.radians(60))
        res = run_physics_sandbox("linear_system", matrix_a=[[c30, -c60], [s30, s60]], vector_b=[0.0, 20.0])
        sol = res.get("solution") or [0, 0]
        ok = bool(res.get("converged")) and abs(sol[0] - 10.0) < 1e-5 and abs(sol[1] - 10 * math.sqrt(3)) < 1e-4
        return ok, 1.0 if ok else 0.0, f"联立解得 T₁={sol[0]:.2f} N, T₂={sol[1]:.2f} N"

    # Case 7: SI Dimensional Analysis & MCP Experiment Matching
    async def c_mcp_and_units() -> tuple[bool, float, str]:
        u1 = await execute_builtin_mcp_tool("math_check_dimensions", {"lhs_unit": "V/m", "rhs_unit": "N/C"})
        u2 = await execute_builtin_mcp_tool("sim_search_experiments", {"query": "动态平衡 辅助圆"})
        exps = u2.get("experiments") or []
        ok = bool(u1.get("matched")) and any(e.get("id") == "dynamic-eq-aux-circle" for e in exps)
        return ok, 1.0 if ok else 0.0, f"V/m≡N/C 量纲一致，MCP 命中 {len(exps)} 个匹配 3D 实验"

    # Case 8: Critic Guardrail — detects DSML leakage / missing 90° minimum condition
    async def c_critic() -> tuple[bool, float, str]:
        bad_check = await run_physics_critic_check(
            question="斜面挡板缓慢放平时挡板弹力何时最小？",
            draft_answer="挡板弹力一直变大。<｜DSML｜function_calls>",
            models=models,
            model_id=model_id,
        )
        good_check = await run_physics_critic_check(
            question="斜面挡板缓慢放平时挡板弹力何时最小？",
            draft_answer="挡板与斜面垂直（β = 90°）时挡板弹力达到最小值 mg·sinθ。",
            models=models,
            model_id=model_id,
        )
        ok = not bad_check["passed"] and not good_check["passed"]
        return ok, 1.0 if ok else 0.0, "无独立计算回执的草稿不能获得数值核验通过状态。"

    await _run_case("eq-baffle-min", "动态平衡·斜面挡板最小弹力极值", "mechanics", c_baffle)
    await _run_case("eq-live-knot", "动态平衡·晾衣绳活结张力求解", "mechanics", c_live_knot)
    await _run_case("eq-hemisphere", "动态平衡·光滑半球相似三角形恒定支持力", "mechanics", c_hemisphere)
    await _run_case("eq-aux-circle", "动态平衡·恒角双绳辅助圆直径峰值", "mechanics", c_aux_circle)
    await _run_case("sandbox-root", "物理沙箱·数值方程求根精度", "tooling", c_equation)
    await _run_case("sandbox-linear", "物理沙箱·共点力线性方程组联立", "tooling", c_linear)
    await _run_case("mcp-units-sim", "MCP 协议·量纲检验与 3D 实验检索", "mcp", c_mcp_and_units)
    await _run_case("critic-guard", "审校子 Agent·物理逻辑与格式泄漏拦截", "verification", c_critic)

    total = len(cases_out)
    passed = sum(1 for c in cases_out if c["passed"])
    avg_score = round(sum(c["score"] for c in cases_out) / max(1, total), 4)
    avg_latency = int(sum(c["latencyMs"] for c in cases_out) / max(1, total))
    now = datetime.now(UTC)

    row = AgentEvalRun(
        id=eval_id,
        account_id=actor.account_id,
        owner_key=actor.owner_key,
        suite_name=suite_name,
        model_id=model_id,
        status="completed",
        total_cases=total,
        passed_cases=passed,
        avg_score=avg_score,
        avg_latency_ms=avg_latency,
        cases_json=cases_out,
        completed_at=now,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return serialize_eval_run(row)


async def list_eval_runs(session: AsyncSession, actor: Actor, limit: int = 15) -> list[dict[str, Any]]:
    stmt = (
        select(AgentEvalRun)
        .where(AgentEvalRun.account_id == actor.account_id)
        .order_by(desc(AgentEvalRun.created_at))
        .limit(limit)
    )
    rows = list((await session.execute(stmt)).scalars().all())
    return [serialize_eval_run(r) for r in rows]
