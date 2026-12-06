from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import uuid4

from langchain_core.messages import HumanMessage, SystemMessage

from physicsos_api.agent.answer_verification import assess_answer, question_text
from physicsos_api.agent.model_metering import (
    MeteringReplay,
    ModelCallError,
    ModelMeter,
    invoke_candidates,
    select_candidates,
)
from physicsos_api.agent_os.builtins import BUILTIN_CUSTOMIZATIONS, match_curated_experiments

logger = logging.getLogger("physicsos.agent_os.subagents")

SUBAGENT_LABELS: dict[str, str] = {
    "physics_solver": "物理推导与数值验算子 Agent",
    "lab_architect": "3D 实验架构师子 Agent",
    "research_analyst": "考情真题检索子 Agent",
    "physics_critic": "物理守恒与逻辑审校 Critic",
}


def _default_system_prompt(role: str) -> str:
    for item in BUILTIN_CUSTOMIZATIONS:
        if item["kind"] == "subagent" and item["slug"] == role:
            return str(item["content"])
    return "你是 PhysicsOS 专业物理子智能体。请聚焦分配给你的子任务，输出结构化、严谨、可核验的结论。"


async def run_specialist_subagent(
    *,
    role: str,
    task: str,
    models: Any,
    model_id: str | None = None,
    custom_system_prompt: str | None = None,
    search_client: Any | None = None,
    search_query: str | None = None,
    context_excerpt: str = "",
    meter: ModelMeter | None = None,
    step_key: str | None = None,
    reasoning_effort: str | None = None,
    recheck: Callable[[], Awaitable[None]] | None = None,
) -> dict[str, Any]:
    """Execute a focused specialist subagent with isolated context and return structured telemetry."""
    sub_id = f"sub-{uuid4().hex[:8]}"
    started = time.monotonic()
    label = SUBAGENT_LABELS.get(role, f"自定义子 Agent · {role}")

    # Deterministic fast-path augmentation for lab_architect & physics_solver so subagents always deliver
    # concrete structured physics artifacts even before/alongside LLM synthesis.
    matched_labs = match_curated_experiments(task, limit=3) if role == "lab_architect" else []
    search_hits: list[dict[str, Any]] = []
    if role == "research_analyst" and search_client is not None and search_client.enabled:
        try:
            raw_hits = await search_client.search(task if search_query is None else search_query, limit=5)
            search_hits = [
                {
                    "title": getattr(h, "title", ""),
                    "url": getattr(h, "url", ""),
                    "snippet": getattr(h, "snippet", "")[:260],
                }
                for h in raw_hits
            ]
        except Exception as exc:
            logger.debug("research_analyst subagent search skipped (%s)", type(exc).__name__)

    # Invoke chat model when available for rich reasoning; degrade gracefully for offline/unit-test fakes.
    summary_text = ""
    status = "unavailable"
    tokens_in: int | None = None
    tokens_out: int | None = None
    usage: dict[str, Any] | None = None
    route_info: dict[str, Any] | None = None
    try:
        sys_prompt = custom_system_prompt or _default_system_prompt(role)
        user_parts = [f"【子任务】\n{task}"]
        if context_excerpt:
            user_parts.append(f"【上下文参考】\n{context_excerpt[:1800]}")
        if matched_labs:
            labs_str = "\n".join(
                f"- {lab['id']} | {lab['title']} | {lab['formula']} | {lab['summary']}"
                for lab in matched_labs
            )
            user_parts.append(f"【可用 PhysicsOS 3D 实验】\n{labs_str}")
        if search_hits:
            hits_str = "\n".join(f"- {h['title']} ({h['url']}): {h['snippet']}" for h in search_hits)
            user_parts.append(f"【实时检索结果】\n{hits_str}")

        if hasattr(models, "get_chat_model"):
            msgs = [SystemMessage(content=sys_prompt), HumanMessage(content="\n\n".join(user_parts))]
            preference = "quality" if role in {"physics_solver", "physics_critic"} else "balanced"
            candidates = select_candidates(
                models,
                model_id,
                role="main",
                reasoning_effort=reasoning_effort,
                task_class="complex" if role in {"physics_solver", "physics_critic"} else "general",
                latency_preference=preference,
                requires_tools=False,
                requires_vision=False,
            )

            async def prepare(base: Any) -> Callable[[], Awaitable[Any]]:
                async def dispatch() -> Any:
                    async with asyncio.timeout(35.0):
                        return await base.ainvoke(msgs)

                return dispatch

            reply, usage = await invoke_candidates(
                models,
                candidates,
                meter=meter,
                step_key=step_key or f"subagent:{role}:{sub_id}",
                role=role,
                requested_model=model_id,
                requested_effort=reasoning_effort,
                prepare=prepare,
                recheck=recheck,
            )
            route_info = usage.get("route")
            raw_content = getattr(reply, "content", "")
            if isinstance(raw_content, str):
                summary_text = raw_content.strip()
            elif isinstance(raw_content, list):
                summary_text = "".join(
                    str(b.get("text") or "") for b in raw_content if isinstance(b, dict)
                ).strip()
            if summary_text:
                status = "done"
                tokens_in = usage["usage"].get("inputTokens")
                tokens_out = usage["usage"].get("outputTokens")
            else:
                status = "failed"
    except MeteringReplay:
        # A reclaimed/hot retry must not dispatch the same expensive turn twice.
        status = "unknown"
    except ModelCallError as exc:
        status = "timeout" if str(exc) == "MODEL_OUTCOME_UNKNOWN" else "failed"
    except Exception as exc:
        status = "unavailable"
        logger.warning("Subagent %s unavailable (%s)", role, type(exc).__name__)

    if not summary_text:
        if role == "lab_architect" and matched_labs:
            top = matched_labs[0]
            summary_text = (
                f"推荐启动 3D 交互实验《{top['title']}》（ID: `{top['id']}`），"
                f"核心公式：{top['formula']}。{top['summary']}"
            )
        elif role == "research_analyst" and search_hits:
            summary_text = "检索到相关资料：" + "；".join(h["title"] for h in search_hits[:3])
        else:
            summary_text = {
                "timeout": "子任务结果未知或超时，未取得核验结论。",
                "unknown": "任务恢复时发现调用记录不完整，未重发且未取得核验结论。",
                "failed": "子任务失败，未取得结论。",
            }.get(status, "模型不可用，未执行此子任务。")

    duration_ms = int((time.monotonic() - started) * 1000)
    return {
        "id": sub_id,
        "role": role,
        "label": label,
        "task": task[:280],
        "status": status,
        "durationMs": duration_ms,
        **({"tokensIn": tokens_in} if tokens_in is not None else {}),
        **({"tokensOut": tokens_out} if tokens_out is not None else {}),
        "summary": summary_text[:2400],
        **({"usage": usage["usage"]} if usage is not None else {}),
        **({"route": route_info} if route_info else {}),
        "recommendedExperiments": matched_labs,
        "searchHits": search_hits,
    }


async def run_physics_critic_check(
    *,
    question: str,
    draft_answer: str,
    models: Any,
    model_id: str | None = None,
    solve_result: dict[str, Any] | None = None,
    current_scene: dict[str, Any] | None = None,
    request_solve: Callable[[str], Awaitable[dict[str, Any]]] | None = None,
    explicit: bool = False,
) -> dict[str, Any]:
    """Check numerical claims without calling an LLM or interpreting its verdict as evidence."""
    started = time.monotonic()
    verification, has_receipt = assess_answer(draft_answer, solve_result, current_scene, question=question)
    engine_call = "not_requested"
    if not has_receipt and (explicit or verification["claims"]):
        original = question_text(question)
        if request_solve is None or not original:
            engine_call = "unavailable"
        else:
            try:
                fresh = await request_solve(original)
            except PermissionError:
                raise  # never downgrade revoked access into an ordinary tutor answer
            except TimeoutError:
                engine_call = "timeout"
            except Exception as exc:
                logger.info("Answer verification compute unavailable: %s", type(exc).__name__)
                engine_call = "failed"
            else:
                candidate, usable = assess_answer(draft_answer, fresh, current_scene, question=question)
                if usable or not solve_result:
                    verification = candidate
                engine_call = "solved" if usable else "no_verified_receipt"
        if engine_call not in ("solved", "not_requested"):
            verification["warnings"].append("本次物理服务未返回可用于本题的已验证回执。")
    if not draft_answer.strip() or "<｜DSML" in draft_answer or "<|DSML" in draft_answer:
        verification["warnings"].append("回答正文为空或包含内部工具标记。")
        if verification["status"] != "conflict":
            verification.update(status="unverified", passed=False, note="回答格式异常，未核验。")
    return {
        **verification,
        "id": f"verify-{uuid4().hex[:8]}",
        "role": "physics_critic",
        "label": "物理引擎数值核验",
        "engineCallStatus": engine_call,
        "durationMs": int((time.monotonic() - started) * 1000),
    }
