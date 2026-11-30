"""The Pi author turn proposes an action; only the Python finalizer writes the job."""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable
from typing import Any, ClassVar
from uuid import uuid4

import httpx
from langchain_core.messages import HumanMessage, SystemMessage
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent.context_budget import count_context_tokens
from physicsos_api.agent.model_metering import (
    MeteringReplay,
    ModelCallError,
    ModelMeter,
    invoke_candidates,
    select_candidates,
)
from physicsos_api.agent.pi_contract import PI_GRAPH_AUTHOR, PiFault, sign_ticket, ticket_key
from physicsos_api.agent.pi_state import PiAction, PiState, model_step_key
from physicsos_api.agent.pi_turn import _load_tutor, _save_trace, pi_ticket, pin_run_model, sidecar_draft
from physicsos_api.agent.problem_context import RunInputError, TutorInput
from physicsos_api.agent.visual_dispatch import (
    ACCEPTED_TEXT,
    AUTHOR_ROLES,
    author_requested,
    infer_mode,
    refers_to_problem,
    revising,
)
from physicsos_api.agent.workflows import _invoke_or_stream_model
from physicsos_api.conversations.problems import ProblemAccessDenied, _active_owner
from physicsos_api.core.config import Settings
from physicsos_api.core.errors import ApiError
from physicsos_api.db.models import AgentStepReceipt
from physicsos_api.db.repository import RunRepository, canonical_digest
from physicsos_api.generation.visual_jobs import submit_visual_job
from physicsos_api.schemas import AgentRequest, OpaqueId, RunStatus

_ID = TypeAdapter(OpaqueId)
_MODEL_STEP = model_step_key(1)
_TOOL = "viz_submit"
_DECLINED = "declined"
_JOB_MESSAGES = {
    "cancelled": "这项演示任务已取消。",
    "failed": "这项演示任务未完成，请查看任务状态。",
    "needs_input": "演示任务需要补充材料，请查看任务卡。",
}
_CATALOGUE = [
    {
        "type": "function",
        "function": {
            "name": _TOOL,
            "description": "Propose to enqueue the standalone demonstration requested by this teacher.",
            "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
        },
    }
]
_SYSTEM = (
    "你是 PhysicsOS 助教。教师明确要求新建一份课堂演示时，可调用 viz_submit（无参数）提出派单。"
    "只有服务端授权并落库后才算接单；不要声称已经生成。若要求不明确，请结束回合。"
)


def _eligible_text(text: str, slash: str | None) -> bool:
    return (
        0 < len(text.strip()) <= 8_000
        and slash in (None, "", "/visualize", "visualize")
        and author_requested(text, slash)
        and not revising(text)
        and not refers_to_problem(text)
    )


def eligible_author(request: AgentRequest, role: str) -> bool:
    return role in AUTHOR_ROLES and _eligible_text(request.content, request.slash_command)


def _assert_author_input(tutor: TutorInput) -> None:
    if (
        tutor.protected
        or tutor.actor.role not in AUTHOR_ROLES
        or not _eligible_text(
            tutor.question,
            tutor.claim.state.get("slash_command"),
        )
    ):
        raise PiFault("PI_RUN_NOT_ELIGIBLE", 403)


class PiAuthorState(PiState):
    default_graph: ClassVar[str] = PI_GRAPH_AUTHOR

    async def reserve_proposal(self) -> PiAction:
        async with self._locked() as (db, run, _):
            action = self._action(
                run,
                _MODEL_STEP,
                [run.state_json.get("pi_model"), _TOOL],
                await self._receipt(db, run, _MODEL_STEP),
            )
            if action.cached is None:
                if run.state_json.get("pending_model_step"):
                    raise PiFault("PI_ROUND_IN_PROGRESS")
                run.state_json = {**run.state_json, "pending_model_step": action.operation_id}
            return action

    async def finish_proposal(self, action: PiAction, result: dict[str, Any]) -> None:
        async with self._locked() as (db, run, _):
            if (
                action.step_key != _MODEL_STEP
                or run.state_json.get("pending_model_step") != action.operation_id
            ):
                raise PiFault("PI_ACTION_CONFLICT")
            db.add(
                AgentStepReceipt(
                    id=str(uuid4()),
                    run_id=run.id,
                    step_key=action.step_key,
                    operation_id=action.operation_id,
                    input_sha256=action.input_sha256,
                    result=result,
                )
            )
            run.state_json = {
                key: value for key, value in run.state_json.items() if key != "pending_model_step"
            }

    async def decision(self) -> str:
        async with self._locked() as (db, run, _):
            if run.state_json.get("pending_model_step"):
                raise PiFault("MODEL_OUTCOME_UNKNOWN")
            receipt = await self._receipt(db, run, _MODEL_STEP)
            result = receipt.result if receipt else {}
            if result.get("stopReason") == "tool_use" and len(result.get("toolCalls", [])) == 1:
                call = result["toolCalls"][0]
                if call.get("name") == _TOOL and call.get("arguments") == {}:
                    return _TOOL
            elif result.get("stopReason") == "stop" and result.get("toolCalls") == []:
                return _DECLINED
            raise PiFault("PI_DRAFT_NOT_READY", 502)


async def author_model(
    state: PiAuthorState, settings: Settings, models: Any, number: int, after_tool_call_id: str | None
) -> dict[str, Any]:
    if number != 1 or after_tool_call_id is not None:
        raise PiFault("PI_ROUND_INVALID", 422)
    run = await state.read()
    tutor = await _load_tutor(state.database, settings, run)
    _assert_author_input(tutor)
    messages = [SystemMessage(content=_SYSTEM), HumanMessage(content=tutor.question)]
    reserve = (
        sum(count_context_tokens(m.model_dump_json()) for m in messages) + run.model.max_output_tokens + 512
    )
    if reserve > run.model.context_window:
        raise RunInputError("CONTEXT_WINDOW_EXCEEDED")
    action = await state.reserve_proposal()
    if action.cached is not None:
        return action.cached
    effort = run.claim.state.get("reasoning_effort")
    candidates = select_candidates(
        models,
        run.model.id,
        context_window_tokens=run.model.context_window,
        requires_tools=True,
        reasoning_effort=effort,
        task_class="action",
        role="main",
    )
    meter = ModelMeter(
        state.database,
        run_id=run.claim.run_id,
        session_id=run.claim.session_id,
        owner_key=run.actor.owner_key,
        school_id=run.actor.school_id,
    )

    async def prepare(model: Any) -> Callable[..., Any]:
        bound = model.bind_tools(_CATALOGUE)
        return lambda: _invoke_or_stream_model(bound, messages, None)

    async def recheck() -> None:
        await state.read()

    try:
        async with asyncio.timeout(max(0, state.ticket.expires_at - time.time())):
            reply, _ = await invoke_candidates(
                models,
                candidates,
                meter=meter,
                step_key=_MODEL_STEP,
                role="main",
                requested_model=run.model.id,
                requested_effort=effort,
                prepare=prepare,
                recheck=recheck,
            )
    except TimeoutError:
        raise PiFault("RUN_DEADLINE_EXCEEDED", 504) from None
    except MeteringReplay:
        raise PiFault("MODEL_OUTCOME_UNKNOWN") from None
    except ModelCallError as exc:
        raise PiFault(str(exc), 502) from None

    reason = reply.response_metadata.get("finish_reason")
    calls = []
    if reason == "length":
        stop, text = "length", ""
    elif reply.invalid_tool_calls:
        raise PiFault("PI_TOOL_INVALID", 502)
    elif reply.tool_calls or reason == "tool_calls":
        if reason != "tool_calls":
            raise PiFault("PI_MODEL_TERMINAL_INVALID", 502)
        if len(reply.tool_calls) != 1:
            raise PiFault("PI_TOOL_BUDGET_EXCEEDED", 422)
        call = reply.tool_calls[0]
        if call.get("name") != _TOOL or call.get("args") != {}:
            raise PiFault("PI_TOOL_INVALID", 502)
        calls.append({"id": _ID.validate_python(call.get("id"), strict=True), "name": _TOOL, "arguments": {}})
        stop, text = "tool_use", ""
    elif reason in (None, "stop"):
        stop, text = "stop", _DECLINED
    else:
        raise PiFault("PI_MODEL_TERMINAL_INVALID", 502)
    result = {"text": text, "toolCalls": calls, "stopReason": stop}
    await state.finish_proposal(action, result)
    return result


async def run_author_and_commit(
    tutor: TutorInput, models: Any, emit_status: Callable[[str, str], None] | None = None
) -> None:
    ticket, deadline = pi_ticket(tutor)
    claim = tutor.claim
    state = PiAuthorState(tutor.database, ticket)
    try:
        _assert_author_input(tutor)
        model = await pin_run_model(tutor, models, state)
        if emit_status is not None:
            emit_status("thinking", "正在确认演示要求…")
        draft = await sidecar_draft(
            tutor,
            3,
            {
                "runTicket": sign_ticket(ticket_key(tutor.settings), ticket),
                "deadlineAt": deadline.isoformat().replace("+00:00", "Z"),
                "prompt": tutor.question,
                "problemRef": None,
                "model": model.model_dump(by_alias=True),
                "limits": {"maxModelRounds": 1, "maxToolCalls": 1},
            },
        )
        decision = await state.decision()
        if draft.claims or draft.text != decision:
            raise PiFault("PI_DRAFT_NOT_READY", 502)

        event: dict[str, Any] = {
            "content": "本轮没有提交演示任务，请明确要演示的物理过程。",
            "evidenceStatus": "not_submitted",
            "runId": claim.run_id,
            "stage": "done",
        }
        if decision == _TOOL:
            try:
                job = await submit_visual_job(
                    tutor.database,
                    tutor.actor,
                    session_id=claim.session_id,
                    parent_run_id=claim.run_id,
                    call_key="visual-author",
                    brief=tutor.question,
                    mode=infer_mode(tutor.question),
                    attachment_ids=[],
                    parent_lease=(claim.lease_owner, claim.lease_epoch),
                )
            except ApiError as exc:
                if exc.code == "VISUAL_PARENT_LEASE_LOST":
                    raise RunInputError(exc.code) from None
                event.update(content="演示任务未接单，请核对生成要求或任务配额。", code=exc.code)
            else:
                status = job["status"]
                event.update(
                    content=_JOB_MESSAGES.get(status, ACCEPTED_TEXT),
                    evidenceStatus=(
                        "needs_input"
                        if status == "needs_input"
                        else "not_submitted"
                        if status in {"cancelled", "failed"}
                        else "delegated"
                    ),
                    jobId=job["id"],
                    toolTrace=[{"name": _TOOL, "label": "委派可视化作者", "status": "done"}],
                )

        await state.read()  # Job admission is already committed; still fence this independent chat write.

        async def verify_owner(db: AsyncSession) -> None:
            try:
                await _active_owner(db, tutor.actor, lock=True)
            except ProblemAccessDenied:
                raise RunInputError("OWNER_AUTHORIZATION_UNAVAILABLE") from None

        async with tutor.database.sessions() as db:
            await RunRepository(db).commit_step(
                run_id=claim.run_id,
                worker_id=claim.lease_owner,
                lease_epoch=claim.lease_epoch,
                expected_cursor=claim.cursor,
                expected_step=claim.step_index,
                step_key="pi.final",
                operation_id="op-" + canonical_digest([claim.run_id, "pi.final"]),
                input_sha256=claim.input_sha256,
                output={"stage": "done", "backend": PI_GRAPH_AUTHOR, "jobId": event.get("jobId")},
                next_cursor="done",
                event_type="assistant.message",
                event_payload=event,
                workflow_state={},
                terminal_status=RunStatus.COMPLETED,
                validate_publication=verify_owner,
            )
        await _save_trace(tutor, None, tool_calls=int("jobId" in event))
    except PiFault as exc:
        raise RunInputError(exc.code) from None
    except (ValidationError, httpx.HTTPError, ValueError):
        raise RunInputError("PI_TURN_UNAVAILABLE") from None
