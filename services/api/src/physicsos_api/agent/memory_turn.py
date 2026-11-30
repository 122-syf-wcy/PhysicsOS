from __future__ import annotations

import re
from typing import TYPE_CHECKING

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent.problem_context import RunInputError, TutorInput
from physicsos_api.conversations.problems import ProblemAccessDenied, _active_owner
from physicsos_api.db.models import AgentSession
from physicsos_api.db.repository import RunRepository, canonical_digest
from physicsos_api.schemas import RunStatus

if TYPE_CHECKING:
    from physicsos_api.agent.pi_contract import TeachingPolicy

_EXPLICIT_SAVE = re.compile(
    r"^(?:/remember(?:\s+|$)|(?:(?:请你?|帮我)\s*)?(?:记下来|记下|记住)\s*[：:，,]\s*"
    r"|(?:please\s+)?remember(?:\s*[:,]\s*|\s+|$))",
    re.I,
)


def memory_command(text: str, slash: str | None) -> str | None:
    """Only accept deliberate, current-turn requests; never infer a profile from a transcript."""
    text = text.strip()
    if not text.startswith("/remember") and (slash or "").lower().lstrip("/") != "remember":
        if text.endswith(("?", "？")) or re.match(r"^remember\s+(?:when|what|how|whether)\b", text, re.I):
            return None
    match = _EXPLICIT_SAVE.match(text)
    if match:
        return text[match.end() :].strip()
    if (slash or "").lower().lstrip("/") == "remember":
        return text
    return None


def valid_memory_text(text: str) -> bool:
    return bool(text and len(text) <= 1_500 and "\n" not in text and not any(ord(ch) < 32 for ch in text))


async def commit_memory_command(tutor: TutorInput, policy: TeachingPolicy, text: str) -> None:
    from physicsos_api.agent_os.service import AgentOsService, MemoryResolutionError

    claim, actor = tutor.claim, tutor.actor
    step = "pi.memory"
    operation_id = "op-" + canonical_digest([claim.run_id, step])
    event = {
        "runId": claim.run_id,
        "stage": "done",
        "memoryAction": "not_saved",
        "content": "请用一句话说明要保存的学习偏好。",
    }

    async def apply(db: AsyncSession) -> None:
        try:
            await _active_owner(db, actor, lock=True)
        except ProblemAccessDenied:
            raise RunInputError("OWNER_AUTHORIZATION_UNAVAILABLE") from None
        workspace = (
            await db.execute(select(AgentSession.workspace_id).where(AgentSession.id == claim.session_id))
        ).one()
        if workspace[0] != policy.project_id:
            raise RunInputError("CONTEXT_PROJECT_CHANGED")
        if not policy.memory:
            event["content"] = "本轮未启用长期记忆，没有保存。"
        elif tutor.protected:
            event["content"] = "不会把题面或附件写入长期记忆。请单独说明要保存的偏好。"
        elif valid_memory_text(text):
            try:
                await AgentOsService(db).create_memory(
                    actor,
                    title="讲题偏好",
                    content=text,
                    category="preference",
                    pinned=True,
                    project_id=policy.project_id,
                    source="agent",
                    origin_run_id=claim.run_id,
                    operation_id=operation_id,
                    commit=False,
                )
            except MemoryResolutionError:
                event["content"] = "长期记忆已关闭或不可用，没有保存。"
            else:
                event.update(content="已记住。可以在「自定义 → 记忆」中编辑或遗忘。", memoryAction="saved")

    async with tutor.database.sessions() as db:
        await RunRepository(db).commit_step(
            run_id=claim.run_id,
            worker_id=claim.lease_owner,
            lease_epoch=claim.lease_epoch,
            expected_cursor=claim.cursor,
            expected_step=claim.step_index,
            step_key=step,
            operation_id=operation_id,
            input_sha256=claim.input_sha256,
            output={"stage": "done"},
            next_cursor="done",
            event_type="assistant.message",
            event_payload=event,
            workflow_state={},
            terminal_status=RunStatus.COMPLETED,
            validate_publication=apply,
        )
