"""Cheap turn selection and exact replay suppression. Neither is an authorization or evidence gate."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolCall, ToolMessage

TaskClass = Literal["concept", "quantitative", "complex", "retrieval", "action", "general"]
Preference = Literal["fast", "balanced", "quality"]

_EXPLANATION = re.compile(
    r"什么是|是什么|为什么|为何|解释|如何理解|怎么理解|概念|定义|有什么区别|有何区别|"
    r"\b(?:what (?:is|are)|why|explain|define|definition of)\b",
    re.I,
)
_RETRIEVAL = re.compile(
    r"检索|搜索|查找|查询|查一?下|查阅|联网|上网|资料|引用|出处|来源|文献|教材|课本|课件|讲义|"
    r"网页|链接|最新|真题|参考|原文|论文|https?://|"
    r"\b(?:search|look up|browse|sources?|cite|citation|references?|latest|textbook|article|paper)\b",
    re.I,
)
_ACTION = re.compile(
    r"取消|停止|派单|派发|委派|生成|制作|创建|更新|打开|启动|保存|记住|记下|补充|任务|作品|"
    r"实验|动画|演示|可视化|交给|助手|调用|"
    r"\b(?:cancel|stop|delegate|submit|save|remember|launch|create|experiment|mcp)\b",
    re.I,
)
_PHYSICS = re.compile(
    r"[\d=＝×÷√²³]|求解|求出|(?:^|[，。；\s])(?:请)?求|计算|数值|多少|多[大长远重快高]|"
    r"[零一二两三四五六七八九十百千半]+(?:米|秒|牛顿|千克|伏特|安培|焦耳)|"
    r"\b(?:calculate|compute|solve|magnitude|how (?:much|many|far|long|fast))\b",
    re.I,
)
_VERIFY = re.compile(r"复核|核验|验算|校验|验证|\b(?:verify|verification|double.check)\b", re.I)
_RICH = re.compile(
    r"图|附件|原题|本题|题干|题面|这道题|上[述文题]|"
    r"根据|结合|分别|推导|证明|量纲|临界|边界条件|多步|分情况|综合题|"
    r"\b(?:diagram|figure|graph|pictured|attachment|derive|prove|derivation|multi.step|according to)\b",
    re.I,
)


@dataclass(frozen=True, slots=True)
class TurnPolicy:
    task_class: TaskClass
    requires: frozenset[str]  # Semantic needs; never a source of model or tool permissions.
    latency_preference: Preference
    tool_rounds: int
    tool_calls: int
    model_steps: int


def classify_turn(text: str, context: Mapping[str, Any], max_steps: int) -> TurnPolicy:
    # Only the server's current human turn and explicit controls. Never classify model/tool output,
    # hydrated attachments, system rules, memory or previous questions as user intent.
    text = text.strip()
    mode = context.get("autonomy_mode") or "auto"
    deep = context.get("reasoning_effort") in {"high", "extra_high"}
    slash = (context.get("slash_command") or "").strip().lower()
    needs = set()
    if _RETRIEVAL.search(text) or context.get("search_enabled"):
        needs.add("retrieval")
    if _ACTION.search(text) or slash in {"/lab", "/visualize"}:
        needs.add("action")
    if _PHYSICS.search(text):
        needs.add("physics")
    if slash == "/verify" or _VERIFY.search(text):
        needs.update(("physics", "verify"))
    if (
        _RICH.search(text)
        or len(text) > 240
        or context.get("prepare_model_messages")
        or context.get("attachment_ids")
        or context.get("requires_vision")
        or context.get("scene_snapshot")
        or context.get("has_scene")
        or context.get("selected_context")
    ):
        needs.add("context")

    task: TaskClass
    if needs & {"verify", "context"} or deep or mode in {"plan", "turbo"}:
        task = "complex"
    elif "action" in needs:
        task = "action"
    elif "retrieval" in needs:
        task = "retrieval"
    elif "physics" in needs:
        task = "quantitative"
    elif (
        text
        and len(text) <= 100
        and not slash
        and not text.startswith("/")
        and not re.search(r"[\n；;，,：:。！？!?].*\S", text)
        and _EXPLANATION.search(text)
    ):
        task = "concept"
    else:
        task = "general"  # Ambiguity costs tool schemas, not a missed source/solver/action.

    bonus = 2 if (mode == "turbo" or deep) else 0
    rounds = 1 if mode == "fast" else min(max(max_steps - 1, 2) + bonus, 5)
    calls = 3 if mode == "fast" else max(max_steps + bonus * 2, 6)
    preference: Preference = (
        "fast"
        if mode == "fast" or task == "concept"
        else ("quality" if deep or mode in {"turbo", "plan"} else "balanced")
    )
    # Zero tool rounds means one normal answer. Keep the original hard ceiling for already-started
    # checkpoints: a new cheap classification must not truncate synthesis of evidence already obtained.
    return TurnPolicy(
        task,
        frozenset(needs),
        preference,
        0 if task == "concept" else rounds,
        0 if task == "concept" else calls,
        max_steps + 2 + bonus,
    )


def is_plain_text_turn(text: str) -> bool:
    """Whether the current text itself asks for no retrieval, action, or protected input."""
    text = text.strip()
    policy = classify_turn(text, {}, 4)
    return bool(text) and not text.startswith("/") and policy.task_class in {"concept", "general"} and not policy.requires


_READ_TOOLS = frozenset(
    {
        "knowledge_retrieve",
        "research_search_public",
        "research_read_public_page",
        "physics_list_experiments",
        "physics_calculate",
        "physics_python_solve",
        "physics_solve_question",
        "physics_describe_scene",
        "physics_simulate_scene",
    }
)
_SCOPE = "physicsos_tool_scope_v1"
_CLARIFICATION = re.compile(
    r"请(?:问|您?(?:确认|核对|说明|提供|补充|指定|选择))|能否(?:确认|说明|提供|补充)|"
    r"\b(?:please (?:confirm|clarify|specify|provide)|could you|which (?:one|value))\b",
    re.I,
)


def asks_for_input(text: str) -> bool:
    """A dropped tool request can contain a real question instead of a progress preamble."""
    return text.endswith(("?", "？")) or bool(_CLARIFICATION.search(text))


def _read(call: ToolCall) -> bool:
    if call["name"] in _READ_TOOLS:
        return True
    args = call["args"]
    return (
        call["name"] == "mcp_call_tool"
        and args.get("tool_name") == "viz_get"
        and args.get("server_name") in ("physicsos.visualization", "builtin-mcp-visualization")
    )


def _signature(call: ToolCall) -> str:
    args = dict(call["args"])
    # MCP arguments and command arrays travel inside JSON strings. Object ordering is immaterial;
    # list order, expression text, revisions, new parameters and clarification text are not.
    for key, value in args.items():
        if key.endswith("_json") and isinstance(value, str):
            try:
                args[key] = json.dumps(
                    json.loads(value), ensure_ascii=False, sort_keys=True, separators=(",", ":")
                )
            except (ValueError, RecursionError):
                pass
    raw = json.dumps((call["name"], args), ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()


def scene_scope(context: Mapping[str, Any], state: Mapping[str, Any]) -> str:
    def version(scene: Any) -> tuple[Any, ...] | None:
        if isinstance(scene, dict) and (sid := scene.get("id") or scene.get("sceneId")):
            return sid, scene.get("revision"), scene.get("sceneSha256")
        return None

    # The worker can pop scene_snapshot after persisting it; the solve/command receipt survives.
    receipt = state.get("solve_result") or {}
    graph = version(state.get("scene_snapshot")) or version(receipt.get("scene")) or version(receipt)
    return json.dumps((context.get("run_id"), version(context.get("scene_snapshot")), graph))


def stamp_results(batch: Sequence[ToolMessage], before: str, after: str) -> list[ToolMessage]:
    # This stamp is attached to actual ToolNode results, not model arguments. No tool content is cached.
    scene_solves = [
        m
        for m in batch
        if m.name == "physics_solve_question" and isinstance(m.artifact, dict) and m.artifact.get("scene")
    ]
    return [
        msg.model_copy(
            update={
                "response_metadata": {
                    **msg.response_metadata,
                    _SCOPE: after if scene_solves and msg is scene_solves[-1] else before,
                },
                **({"artifact": None} if isinstance(msg.artifact, dict) else {}),
            }
        )
        for msg in batch
    ]


def select_tool_batch(
    calls: Sequence[ToolCall],
    messages: Sequence[BaseMessage],
    allowed: Collection[str],
    limit: int,
    scope: str,
) -> tuple[list[ToolCall], list[str]]:
    """Suppress exact dispatches, not model replies. Previous results stay in the authorized transcript."""
    reads: set[str] = set()
    writes: set[str] = set()
    start = next((i + 1 for i in reversed(range(len(messages))) if isinstance(messages[i], HumanMessage)), 0)
    pending: dict[str, ToolCall] = {}
    mutating = False
    for msg in messages[start:]:
        if isinstance(msg, AIMessage):
            pending = {}
            for call in msg.tool_calls:
                call_id = call.get("id")
                if isinstance(call_id, str) and call_id:
                    pending[call_id] = call
            mutating = any(not _read(call) for call in pending.values())
            if mutating:
                reads.clear()  # Parallel reads and writes have no guaranteed observation order.
        elif (
            isinstance(msg, ToolMessage)
            and (pending_call := pending.get(msg.tool_call_id))
            and msg.name == pending_call["name"]
        ):
            if not _read(pending_call):
                writes.add(
                    _signature(pending_call)
                )  # An ambiguous write failure is not permission to retry it.
            elif not mutating and msg.response_metadata.get(_SCOPE) == scope:
                reads.add(_signature(pending_call))

    unique: list[ToolCall] = []
    skipped: list[str] = []
    seen = reads | writes
    for call in calls:
        if len(unique) == limit:
            break
        if call["name"] not in allowed or not call.get("id"):
            continue
        key = _signature(call)
        if key in seen:
            skipped.append(call["name"])
        else:
            unique.append(call)
            seen.add(key)
    return unique, skipped
