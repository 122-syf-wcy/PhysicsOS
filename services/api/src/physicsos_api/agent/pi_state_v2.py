"""Private Pi v2 dialogue and read-only tool receipts under the run lease."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Collection
from dataclasses import dataclass, replace
from typing import Annotated, Any, ClassVar, Literal
from uuid import uuid4

from pydantic import Field, ValidationError
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent.pi_contract import (
    PI_GRAPH_V2,
    PI_GRAPH_V4,
    V2_HISTORY_ITEMS,
    V2_MODEL_ROUNDS,
    V2_TOOL_CALLS,
    V4_CONTEXT_ITEMS,
    V4_MODEL_ROUNDS,
    V4_TOOL_CALLS,
    DialogueRound,
    DialogueToolRequest,
    PiFault,
    TeachingRound,
    TeachingToolRequest,
    is_public_search_run,
)
from physicsos_api.agent.pi_state import PiAction, PiState, model_step_key
from physicsos_api.conversations.pubsub import SESSION_EVENTS_CHANNEL, emit_pg_notify
from physicsos_api.db.models import AgentEvent, AgentOutbox, AgentRun, AgentStepReceipt
from physicsos_api.db.repository import canonical_digest
from physicsos_api.schemas import Citation, Digest, OpaqueId, StrictModel

_MANIFEST = "pi_manifest"
_MODEL_PENDING = "pending_model_step"  # Shared with worker recovery and final commit.
_DIALOGUE_PENDING = "pi_pending_dialogue_v2"
_TOOLS_PENDING = "pi_pending_tools_v2"
_USED_CONTEXT = "pi_used_context_v4"
_PUBLIC_PLAN = "pi_public_plan_v4"
_PLAN_STEPS = {
    "request": ("thinking", "梳理本轮教学请求"),
    "lookup": ("searching", "检索教学资料"),
    "search": ("searching", "查找本轮问题的公开资料"),
    "read": ("searching", "读取选中的公开网页"),
    "physics": ("solving", "核对本题的物理条件与结果"),
    "submit": ("solving", "提交课堂演示任务"),
    "reply": ("writing", "整理结果并答复"),
}

type _Trace = list[tuple[dict[str, Any], list[dict[str, Any]]]]
type _SafeCount = Annotated[int, Field(ge=0, lt=2**53)]


class _ManifestItem(StrictModel):
    id: OpaqueId
    kind: Literal["summary", "turn"]
    estimated_tokens: _SafeCount
    content_digest: Digest


class _Manifest(StrictModel):
    manifest_id: OpaqueId
    as_of_seq: _SafeCount
    token_budget: _SafeCount
    items: Annotated[list[_ManifestItem], Field(max_length=V2_HISTORY_ITEMS)]


class _TeachingItem(StrictModel):
    id: OpaqueId
    kind: Literal["summary", "turn", "material", "memory"]
    estimated_tokens: _SafeCount
    content_digest: Digest
    memory_id: OpaqueId | None = None
    memory_version: Annotated[int, Field(ge=1)] | None = None


class _TeachingManifest(StrictModel):
    manifest_id: OpaqueId
    as_of_seq: _SafeCount
    token_budget: _SafeCount
    items: Annotated[list[_TeachingItem], Field(max_length=V4_CONTEXT_ITEMS)]


class _ProviderCall(DialogueToolRequest):
    id: OpaqueId


class _TeachingCall(TeachingToolRequest):
    id: OpaqueId


class _Terminal(StrictModel):
    text: str
    stop_reason: Literal["stop", "tool_use", "length", "refusal"]
    tool_calls: list[_ProviderCall]


class _TeachingTerminal(StrictModel):
    text: str
    stop_reason: Literal["stop", "tool_use", "length", "refusal"]
    tool_calls: list[_TeachingCall]


def _tool_key(call_id: str) -> str:
    return f"pi.tool:{call_id}"


def _checked_calls(
    result: dict[str, Any], number: int, previous_ids: Collection[str], *, teaching: bool = False
) -> list[_ProviderCall | _TeachingCall]:
    try:
        terminal_type = _TeachingTerminal if teaching else _Terminal
        terminal = terminal_type.model_validate(result, strict=True, by_alias=True, by_name=False)
        canonical_digest(result)  # Arguments must be JSON, including finite numeric values.
    except (ValueError, TypeError, RecursionError):
        raise PiFault("PI_MODEL_TERMINAL_INVALID", 502) from None
    calls = terminal.tool_calls
    if (terminal.stop_reason == "tool_use") != bool(calls):
        raise PiFault("PI_MODEL_TERMINAL_INVALID", 502)
    max_rounds = V4_MODEL_ROUNDS if teaching else V2_MODEL_ROUNDS
    max_tools = V4_TOOL_CALLS if teaching else V2_TOOL_CALLS
    if (calls and number == max_rounds) or len(previous_ids) + len(calls) > max_tools:
        raise PiFault("PI_TOOL_BUDGET_EXCEEDED", 422)
    ids = {call.id for call in calls}
    if len(ids) != len(calls) or ids.intersection(previous_ids):
        raise PiFault("PI_TOOL_CALL_CONFLICT")
    return list(calls)


@dataclass(frozen=True)
class _Ledger:
    receipts: dict[str, AgentStepReceipt]
    rounds: list[tuple[AgentStepReceipt, list[_ProviderCall | _TeachingCall]]]
    calls: dict[str, _ProviderCall | _TeachingCall]

    def trace(self, through: int) -> _Trace:
        history = []
        for terminal, calls in self.rounds[:through]:
            tools = []
            for call in calls:
                receipt = self.receipts.get(_tool_key(call.id))
                if receipt is None:
                    raise PiFault("PI_TOOL_NOT_COMPLETED")
                tools.append(dict(receipt.result))
            history.append((dict(terminal.result), tools))
        return history


async def _ledger(db: AsyncSession, run: AgentRun) -> _Ledger:
    rows = await db.scalars(
        select(AgentStepReceipt).where(
            AgentStepReceipt.run_id == run.id,
            or_(
                AgentStepReceipt.step_key.startswith("pi.model:"),
                AgentStepReceipt.step_key.startswith("pi.tool:"),
            ),
        )
    )
    receipts = {row.step_key: row for row in rows}
    rounds: list[tuple[AgentStepReceipt, list[_ProviderCall | _TeachingCall]]] = []
    calls: dict[str, _ProviderCall | _TeachingCall] = {}
    model_keys = set()
    max_rounds = V4_MODEL_ROUNDS if run.graph_name == PI_GRAPH_V4 else V2_MODEL_ROUNDS
    for number in range(1, max_rounds + 1):
        key = model_step_key(number)
        receipt = receipts.get(key)
        if receipt is None:
            break
        if rounds and (
            not rounds[-1][1] or any(_tool_key(call.id) not in receipts for call in rounds[-1][1])
        ):
            raise PiFault("PI_ACTION_CONFLICT")
        batch = _checked_calls(receipt.result, number, calls.keys(), teaching=run.graph_name == PI_GRAPH_V4)
        calls.update((call.id, call) for call in batch)
        rounds.append((receipt, batch))
        model_keys.add(key)
    if receipts.keys() - model_keys - {_tool_key(call_id) for call_id in calls}:
        raise PiFault("PI_ACTION_CONFLICT")
    return _Ledger(receipts, rounds, calls)


def _intent(action: PiAction, lease_epoch: int) -> dict[str, Any]:
    return {
        "stepKey": action.step_key,
        "operationId": action.operation_id,
        "inputSha256": action.input_sha256,
        "leaseEpoch": lease_epoch,
    }


def _complete(db: AsyncSession, run: AgentRun, action: PiAction, result: dict[str, Any]) -> None:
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


class PiStateV2(PiState):
    default_graph: ClassVar[str] = PI_GRAPH_V2
    manifest_type: ClassVar[type[_Manifest] | type[_TeachingManifest]] = _Manifest
    round_type: ClassVar[type[DialogueRound]] = DialogueRound

    async def pin_manifest(self, manifest: dict[str, Any]) -> None:
        try:
            parsed = self.manifest_type.model_validate(manifest, strict=True, by_alias=True, by_name=False)
        except ValidationError:
            raise PiFault("PI_MANIFEST_INVALID", 422) from None
        if len({item.id for item in parsed.items}) != len(parsed.items):
            raise PiFault("PI_MANIFEST_INVALID", 422)
        if isinstance(parsed, _TeachingManifest) and any(
            (item.memory_id is None) != (item.memory_version is None)
            or (item.kind == "memory" and item.memory_id is None)
            or (item.kind not in {"material", "memory"} and item.memory_id is not None)
            for item in parsed.items
        ):
            raise PiFault("PI_MANIFEST_INVALID", 422)
        pinned = parsed.model_dump(mode="json", by_alias=True)
        async with self._locked(graph_name=self.default_graph) as (_, run, _):
            if _MANIFEST in run.state_json:
                if run.state_json[_MANIFEST] != pinned:
                    raise PiFault("PI_MANIFEST_CHANGED")
                return
            run.state_json = {**run.state_json, _MANIFEST: pinned}

    async def read_manifest(self) -> dict[str, Any] | None:
        async with self._locked(graph_name=self.default_graph) as (_, run, _):
            manifest = run.state_json.get(_MANIFEST)
            return dict(manifest) if manifest is not None else None

    async def reserve_dialogue(
        self,
        round_number: int,
        after_tool_call_ids: list[str],
        manifest_id: str,
        context_ids: list[str],
        *,
        resolve_locally: Callable[[AsyncSession, _Trace], Awaitable[dict[str, Any] | None]] | None = None,
    ) -> tuple[PiAction, _Trace]:
        max_rounds = V4_MODEL_ROUNDS if self.default_graph == PI_GRAPH_V4 else V2_MODEL_ROUNDS
        if type(round_number) is not int or not 1 <= round_number <= max_rounds:
            raise PiFault("PI_ROUND_INVALID", 422)
        try:
            request = self.round_type.model_validate(
                {
                    "afterToolCallIds": after_tool_call_ids,
                    "manifestId": manifest_id,
                    "contextIds": context_ids,
                },
                strict=True,
            )
        except ValidationError:
            raise PiFault("PI_ROUND_INVALID", 422) from None
        async with self._locked(graph_name=self.default_graph) as (db, run, _):
            manifest = run.state_json.get(_MANIFEST)
            if manifest is None or request.manifest_id != manifest["manifestId"]:
                raise PiFault("PI_MANIFEST_CHANGED")
            chosen = set(request.context_ids)
            selected = [item for item in manifest["items"] if item["id"] in chosen]
            if [item["id"] for item in selected] != request.context_ids or sum(
                item["estimatedTokens"] for item in selected
            ) > manifest["tokenBudget"]:
                raise PiFault("PI_CONTEXT_INVALID", 422)
            if self.default_graph == PI_GRAPH_V4 and any(
                item["kind"] == "material" and item["id"] not in chosen for item in manifest["items"]
            ):
                raise PiFault("PI_CONTEXT_INVALID", 422)

            ledger = await _ledger(db, run)
            before = round_number - 1
            if before > len(ledger.rounds):
                raise PiFault("PI_ROUND_INVALID", 422)
            previous = ledger.rounds[before - 1][1] if before else []
            if (before and not previous) or request.after_tool_call_ids != [call.id for call in previous]:
                raise PiFault("PI_ROUND_INVALID", 422)
            trace = ledger.trace(before)
            key = model_step_key(round_number)
            action = self._action(
                run,
                key,
                [
                    run.state_json.get("pi_model"),
                    manifest,
                    request.context_ids,
                    request.after_tool_call_ids,
                    trace,
                ],
                ledger.receipts.get(key),
            )
            if action.cached is not None:
                return action, trace
            if _MODEL_PENDING in run.state_json or _DIALOGUE_PENDING in run.state_json:
                if run.state_json.get(_MODEL_PENDING) == action.operation_id and run.state_json.get(
                    _DIALOGUE_PENDING
                ) == _intent(action, run.lease_epoch):
                    raise PiFault("PI_ROUND_IN_PROGRESS")
                raise PiFault("MODEL_OUTCOME_UNKNOWN")
            if resolve_locally is not None and (result := await resolve_locally(db, trace)) is not None:
                # A local frame has no external outcome to reconcile. Store it under the same lease lock.
                _checked_calls(result, round_number, ledger.calls.keys(), teaching=self.default_graph == PI_GRAPH_V4)
                _complete(db, run, action, result)
                if self.default_graph == PI_GRAPH_V4:
                    run.state_json = self._remember_context(run.state_json, context_ids)
                return replace(action, cached=result), trace
            run.state_json = {
                **run.state_json,
                _MODEL_PENDING: action.operation_id,
                _DIALOGUE_PENDING: _intent(action, run.lease_epoch),
            }
            return replace(action, lease_epoch=run.lease_epoch), trace

    @staticmethod
    def _remember_context(state: dict[str, Any], ids: Collection[str]) -> dict[str, Any]:
        return {**state, _USED_CONTEXT: list(dict.fromkeys([*state.get(_USED_CONTEXT, []), *ids]))}

    async def finish_dialogue(
        self, action: PiAction, result: dict[str, Any], *, context_ids: Collection[str] = (),
        validate: Callable[[AsyncSession], Awaitable[None]] | None = None,
        reply_failed: bool = False,
    ) -> None:
        async with self._locked(graph_name=self.default_graph) as (db, run, _):
            ledger = await _ledger(db, run)
            number = len(ledger.rounds) + 1
            max_rounds = V4_MODEL_ROUNDS if self.default_graph == PI_GRAPH_V4 else V2_MODEL_ROUNDS
            if (
                action.cached is not None
                or action.lease_epoch != run.lease_epoch
                or number > max_rounds
                or action.step_key != model_step_key(number)
                or run.state_json.get(_MODEL_PENDING) != action.operation_id
                or run.state_json.get(_DIALOGUE_PENDING) != _intent(action, run.lease_epoch)
            ):
                raise PiFault("PI_ACTION_CONFLICT")
            _checked_calls(result, number, ledger.calls.keys(), teaching=self.default_graph == PI_GRAPH_V4)
            if validate is not None:
                await validate(db)
            _complete(db, run, action, result)
            cleaned = {
                k: v for k, v in run.state_json.items() if k not in (_MODEL_PENDING, _DIALOGUE_PENDING)
            }
            if self.default_graph == PI_GRAPH_V4:
                cleaned = self._remember_context(cleaned, context_ids)
                if reply_failed and (plan := cleaned.get(_PUBLIC_PLAN)):
                    cleaned[_PUBLIC_PLAN] = {**plan, "reply": "failed"}
            run.state_json = cleaned

    async def reserve_tool(self, tool_call_id: str, name: str, arguments: dict[str, Any]) -> PiAction:
        async with self._locked(graph_name=self.default_graph) as (db, run, _):
            ledger = await _ledger(db, run)
            call = ledger.calls.get(tool_call_id)
            if call is None:
                raise PiFault("PI_TOOL_NOT_OFFERED", 403)
            try:
                arguments_match = isinstance(arguments, dict) and canonical_digest(
                    arguments
                ) == canonical_digest(call.arguments)
            except (ValueError, TypeError, RecursionError):
                raise PiFault("PI_TOOL_INVALID", 422) from None
            if call.name != name or not arguments_match:
                raise PiFault("PI_ACTION_CONFLICT")
            key = _tool_key(call.id)
            action = self._action(run, key, call.model_dump(by_alias=True), ledger.receipts.get(key))
            if action.cached is not None:
                return action
            if call not in ledger.rounds[-1][1]:
                raise PiFault("PI_TOOL_NOT_OFFERED", 403)

            pending = run.state_json.get(_TOOLS_PENDING, {})
            if key in pending:
                prior = pending[key]
                epoch = prior.get("leaseEpoch")
                if (
                    type(epoch) is not int
                    or not 0 < epoch <= run.lease_epoch
                    or prior != _intent(action, epoch)
                ):
                    raise PiFault("PI_ACTION_CONFLICT")
                if epoch == run.lease_epoch:
                    raise PiFault("PI_TOOL_IN_PROGRESS")
                if call.name == "research_search_public" and is_public_search_run(run.graph_name, run.state_json):
                    # A lost search receipt is not proof that the billed request was never sent.
                    raise PiFault("PI_ACTION_CONFLICT")
                # The provider-authored, allowlisted tools are read-only; a new lease can recompute.
            run.state_json = {
                **run.state_json,
                _TOOLS_PENDING: {**pending, key: _intent(action, run.lease_epoch)},
            }
            return replace(action, lease_epoch=run.lease_epoch)

    async def finish_tool(self, action: PiAction, result: dict[str, Any]) -> None:
        async with self._locked(graph_name=self.default_graph) as (db, run, _):
            pending = run.state_json.get(_TOOLS_PENDING, {})
            if (
                action.cached is not None
                or action.lease_epoch != run.lease_epoch
                or pending.get(action.step_key) != _intent(action, run.lease_epoch)
            ):
                raise PiFault("PI_ACTION_CONFLICT")
            ledger = await _ledger(db, run)
            call = (
                next((c for c in ledger.rounds[-1][1] if _tool_key(c.id) == action.step_key), None)
                if ledger.rounds
                else None
            )
            if call is None or action.step_key in ledger.receipts:
                raise PiFault("PI_ACTION_CONFLICT")
            refs = result.get("sourceRefs")
            allowed = {"result", "sourceRefs", "name", "toolCallId", "usage"}
            if self.default_graph == PI_GRAPH_V4:
                allowed |= {
                    "proof", "webCitations", "proposal", "examOriginalRef", "examOutcome",
                    "searchOutcome", "sourcePage",
                }
            if (
                not isinstance(result.get("result"), str)
                or not isinstance(refs, list)
                or result.get("name", call.name) != call.name
                or result.get("toolCallId", call.id) != call.id
                or result.keys() - allowed
            ):
                raise PiFault("PI_TOOL_RESULT_INVALID", 502)
            try:
                for ref in refs:
                    Citation.model_validate(ref, strict=True, by_alias=True, by_name=False)
                canonical_digest(result)
            except (ValueError, TypeError, RecursionError):
                raise PiFault("PI_TOOL_RESULT_INVALID", 502) from None
            _complete(db, run, action, {**result, "name": call.name, "toolCallId": call.id})
            state = {k: v for k, v in run.state_json.items() if k != _TOOLS_PENDING}
            remaining = {k: v for k, v in pending.items() if k != action.step_key}
            if remaining:
                state[_TOOLS_PENDING] = remaining
            run.state_json = state

    async def final_dialogue(self) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        async with self._locked(graph_name=self.default_graph) as (db, run, _):
            if _MODEL_PENDING in run.state_json or _DIALOGUE_PENDING in run.state_json:
                raise PiFault("MODEL_OUTCOME_UNKNOWN")
            if run.state_json.get(_TOOLS_PENDING):
                raise PiFault("PI_TOOL_NOT_COMPLETED")
            ledger = await _ledger(db, run)
            trace = ledger.trace(len(ledger.rounds))
            if not trace or trace[-1][0]["stopReason"] != "stop":
                raise PiFault("PI_DRAFT_NOT_READY", 502)
            return trace[-1][0], [tool for _, tools in trace for tool in tools]


class PiStateV4(PiStateV2):
    default_graph = PI_GRAPH_V4
    manifest_type = _TeachingManifest
    round_type = TeachingRound

    @staticmethod
    def _plan_rows(steps: dict[str, str]) -> list[dict[str, str]]:
        return [
            {"id": f"pi-{step}", "title": title, "status": steps[step]}
            for step, (_, title) in _PLAN_STEPS.items() if step in steps
        ]

    async def plan_step(
        self, step: str, status: Literal["in_progress", "done", "failed"], *, planned: tuple[str, ...] = ()
    ) -> None:
        # Persist only server-owned labels. The run lease fences stale callbacks and replay.
        async with self._locked_run() as locked:
            db, session, run = locked.db, locked.session, locked.run
            previous = run.state_json.get(_PUBLIC_PLAN, {})
            if step == "request":
                if previous or not planned:
                    return
                steps = {key: "pending" for key in (*planned, "reply")}
            elif previous:
                steps = {**previous, "request": "done"}
                if step != "reply" and status == "in_progress":
                    steps["reply"] = "pending"
            else:
                return
            steps[step] = status
            if steps == previous:
                return
            run.state_json = {**run.state_json, _PUBLIC_PLAN: steps}
            stage, title = _PLAN_STEPS[step]
            prefix = {"in_progress": "正在", "done": "已完成：", "failed": "未完成："}[status]
            session.next_seq += 1
            event_id = str(uuid4())
            notice = {"session_id": session.id, "seq": session.next_seq}
            db.add_all([
                AgentEvent(
                    id=event_id, run_id=run.id, account_id=run.account_id, session_id=session.id,
                    seq=session.next_seq, event_type="run.progress",
                    payload={"stage": stage, "statusText": prefix + title, "plan": self._plan_rows(steps)},
                ),
                AgentOutbox(
                    id=str(uuid4()), event_id=event_id, run_id=run.id, message_type="agent.event.committed",
                    payload={**notice, "run_id": run.id, "event_id": event_id},
                ),
            ])
            await emit_pg_notify(db, SESSION_EVENTS_CHANNEL, notice)

    async def final_plan(self) -> list[dict[str, str]]:
        async with self._locked() as (_, run, _):
            steps = run.state_json.get(_PUBLIC_PLAN, {})
            if not steps:
                return []
            settled = {key: "pending" if status == "in_progress" else status for key, status in steps.items()}
            reply = "failed" if settled.get("reply") == "failed" else "done"
            return self._plan_rows({**settled, "request": "done", "reply": reply})

    async def fail_reply(self) -> None:
        """Settle the reply step as failed without emitting a second progress event."""
        async with self._locked_run() as locked:
            plan = locked.run.state_json.get(_PUBLIC_PLAN)
            if plan and plan.get("reply") != "failed":
                locked.run.state_json = {**locked.run.state_json, _PUBLIC_PLAN: {**plan, "reply": "failed"}}

    async def used_context(self) -> list[str]:
        async with self._locked() as (_, run, _):
            return list(run.state_json.get(_USED_CONTEXT, ()))

    async def completed_tool(self, name: str) -> dict[str, Any] | None:
        async with self._locked() as (db, run, _):
            ledger = await _ledger(db, run)
            for call in ledger.calls.values():
                receipt = ledger.receipts.get(_tool_key(call.id))
                if call.name == name and receipt is not None:
                    return dict(receipt.result)
            return None

    async def completed_tools(self, name: str) -> list[dict[str, Any]]:
        async with self._locked() as (db, run, _):
            ledger = await _ledger(db, run)
            results: list[dict[str, Any]] = []
            for call in ledger.calls.values():
                receipt = ledger.receipts.get(_tool_key(call.id))
                if call.name == name and receipt is not None:
                    results.append(dict(receipt.result))
            return results
