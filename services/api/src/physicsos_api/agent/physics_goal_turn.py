"""Authorized v5 tool execution and publication; the teaching decision stays in Pi."""

from __future__ import annotations

import asyncio
import logging
import os
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Annotated, Any, Literal
from uuid import uuid4
from zlib import crc32

import httpx
from pydantic import Field, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent.physics_claim_gate import PUBLICATION_SCHEMA, make_event
from physicsos_api.agent.physics_goal_contract import assess, recognizes, verify_targets
from physicsos_api.agent.pi_contract import (
    CHECKING_STAGE,
    CHECKING_TEXT,
    PI_GRAPH_V5,
    PiFault,
    sign_ticket,
    ticket_key,
)
from physicsos_api.agent.pi_state import LockedPiRun, PiAction, PiState
from physicsos_api.agent.pi_turn import pi_ticket, sidecar_draft
from physicsos_api.agent.problem_context import RunInputError, TutorInput, attachment_ids
from physicsos_api.agent.visual_dispatch import author_requested
from physicsos_api.agent_os.observability import observed_stage
from physicsos_api.conversations.problems import ProblemError, bound_problem_context
from physicsos_api.conversations.pubsub import SESSION_EVENTS_CHANNEL, emit_pg_notify
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentEvent, AgentOutbox, AgentRun, AgentStepReceipt
from physicsos_api.db.repository import ClaimedRun, RunRepository, canonical_digest
from physicsos_api.physics.client import PhysicsRuntimeClient
from physicsos_api.schemas import AgentRequest, OpaqueId, RunStatus, StrictModel

_ASSESS = "pi.v5.assess"
_VERIFY = "pi.v5.verify"
_PENDING = "pi_v5_verify_pending"
_TIMING_LOG = logging.getLogger("physicsos.agent.physics_goals.timing")
_TIMING_SAMPLE_ENV = "PHYSICSOS_PI_V5_TIMING_SAMPLE_PERCENT"
Json = dict[str, Any]
_Stage = Literal[
    "user_input",
    "tutor_input",
    "sidecar",
    "publication",
    "start_lock",
    "receipt_lookup",
    "inputs",
    "assess",
    "notify",
    "start_commit",
    "verify",
    "finish_lock",
    "finish_commit",
]


class _Timings:
    def __init__(self, enabled: bool) -> None:
        self.started = self._last = time.perf_counter() if enabled else None
        self.stages: dict[_Stage, int] = {}

    def mark(self, stage: _Stage) -> None:
        if self._last is not None:
            now = time.perf_counter()
            self.stages[stage] = round((now - self._last) * 1_000)
            self._last = now


@contextmanager
def _timed(run_id: str, phase: Literal["turn", "assess", "verify"]) -> Iterator[_Timings]:
    try:
        percent = int(os.getenv(_TIMING_SAMPLE_ENV, "0"))
    except ValueError:
        percent = 0
    # Sample the turn and both private callbacks consistently; never log the sampling key.
    timing = _Timings(0 < percent <= 100 and crc32(run_id.encode()) % 100 < percent)
    completed = False
    try:
        yield timing
        completed = True
    finally:
        if timing.started is not None:
            _TIMING_LOG.warning(
                "pi_v5_timing phase=%s completed=%s total_ms=%d stages_ms=%s",
                phase,
                completed,
                round((time.perf_counter() - timing.started) * 1_000),
                timing.stages,
            )


class GoalToolRequest(StrictModel):
    name: Literal["physics_assess_conditions", "physics_verify_claims"]
    arguments: Json


class VerifyArgs(StrictModel):
    assessment_id: OpaqueId
    target_ids: Annotated[
        list[Literal["a_parallel", "normal_force", "common_vx"]], Field(min_length=1, max_length=3)
    ]


def goal_candidate(request: AgentRequest, stem: str) -> bool:
    return (
        request.mode in {"tutor", "question"}
        and request.scene_id is None
        and not request.active_skill_ids
        and not request.context_items
        and (request.slash_command or "").strip().lower().lstrip("/") in {"", "verify"}
        and len(request.content.encode()) <= 8192
        and not author_requested(request.content, request.slash_command)
        and recognizes(stem, request.content)
    )


def _store(db: AsyncSession, run: AgentRun, action: PiAction, value: Json) -> None:
    db.add(
        AgentStepReceipt(
            id=str(uuid4()),
            run_id=run.id,
            step_key=action.step_key,
            operation_id=action.operation_id,
            input_sha256=action.input_sha256,
            result=value,
        )
    )


def _intent(action: PiAction, epoch: int) -> Json:
    return {"operationId": action.operation_id, "inputSha256": action.input_sha256, "leaseEpoch": epoch}


async def _record_checking(locked: LockedPiRun) -> None:
    """Commit fixed progress with the first assessment, including in a standalone worker run."""
    db, session, run = locked.db, locked.session, locked.run
    session.next_seq += 1
    event_id = str(uuid4())
    notice = {"session_id": session.id, "seq": session.next_seq}
    db.add_all(
        [
            AgentEvent(
                id=event_id,
                run_id=run.id,
                account_id=run.account_id,
                session_id=session.id,
                seq=session.next_seq,
                event_type="run.progress",
                payload={"stage": CHECKING_STAGE, "statusText": CHECKING_TEXT},
            ),
            AgentOutbox(
                id=str(uuid4()),
                event_id=event_id,
                run_id=run.id,
                message_type="agent.event.committed",
                payload={**notice, "run_id": run.id, "event_id": event_id},
            ),
        ]
    )
    await emit_pg_notify(db, SESSION_EVENTS_CHANNEL, notice)


class GoalState(PiState):
    default_graph = PI_GRAPH_V5

    @staticmethod
    async def _inputs(locked: LockedPiRun) -> tuple[Json, str]:
        bound = locked.bound
        if bound is None or bound.stale:
            raise PiFault("PROBLEM_SOURCE_CHANGED")
        row = await RunRepository(locked.db).load_user_input(locked.run.id, locked.actor.account_id)
        question = row.get("content")
        if not isinstance(question, str):
            raise PiFault("PI_INPUT_UNAVAILABLE")
        return await bound_problem_context(locked.db, bound), question

    async def conditions(self) -> Json:
        async with observed_stage(
            self.database, self.ticket.run_id, self.ticket.lease_epoch,
            "condition_assessment", attributes={"runtime": "pi_v5"},
        ):
            return await self._conditions()

    async def _conditions(self) -> Json:
        with _timed(self.ticket.run_id, "assess") as timing:
            async with self._locked_run() as locked:
                timing.mark("start_lock")
                db, run = locked.db, locked.run
                action = self._action(run, _ASSESS, [], await self._receipt(db, run, _ASSESS))
                timing.mark("receipt_lookup")
                if action.cached is not None:
                    return action.cached
                problem, question = await self._inputs(locked)
                timing.mark("inputs")
                result = {"assessment": assess(problem, question, run_id=run.id)}
                timing.mark("assess")
                _store(db, run, action, result)
                await _record_checking(locked)
                timing.mark("notify")
            timing.mark("start_commit")
        return result

    async def verify(self, args: VerifyArgs, physics: PhysicsRuntimeClient) -> Json:
        async with observed_stage(
            self.database, self.ticket.run_id, self.ticket.lease_epoch,
            "verification", attributes={"runtime": "pi_v5"},
        ):
            return await self._verify(args, physics)

    async def _verify(self, args: VerifyArgs, physics: PhysicsRuntimeClient) -> Json:
        if len(set(args.target_ids)) != len(args.target_ids):
            raise PiFault("PI_TOOL_INVALID", 422)
        with _timed(self.ticket.run_id, "verify") as timing:
            async with self._locked_run() as locked:
                timing.mark("start_lock")
                db, run = locked.db, locked.run
                row = await self._receipt(db, run, _ASSESS)
                if row is None or args.assessment_id != row.result["assessment"]["assessmentId"]:
                    raise PiFault("PI_TOOL_NOT_OFFERED", 403)
                assessment = row.result["assessment"]
                eligible = {
                    t["targetId"]
                    for t in assessment["targets"]
                    if t["form"] == "numeric" and t["status"] == "sufficient"
                }
                if not set(args.target_ids) <= eligible:
                    raise PiFault("PI_TOOL_INVALID", 422)
                action = self._action(run, _VERIFY, args.model_dump(), await self._receipt(db, run, _VERIFY))
                timing.mark("receipt_lookup")
                if action.cached is not None:
                    return action.cached
                if previous := run.state_json.get(_PENDING):
                    epoch = previous.get("leaseEpoch")
                    if (
                        type(epoch) is not int
                        or not 0 < epoch <= run.lease_epoch
                        or previous != _intent(action, epoch)
                    ):
                        raise PiFault("PI_ACTION_CONFLICT")
                    if epoch == run.lease_epoch:
                        raise PiFault("PI_TOOL_IN_PROGRESS")
                problem, question = await self._inputs(locked)
                timing.mark("inputs")
                intent = _intent(action, run.lease_epoch)
                run.state_json = {**run.state_json, _PENDING: intent}
            timing.mark("start_commit")

            async with observed_stage(
                self.database, self.ticket.run_id, self.ticket.lease_epoch,
                "compute_verification", attributes={"runtime": "pi_v5"},
            ):
                async with asyncio.timeout(max(0, self.ticket.expires_at - time.time())):
                    receipts = await verify_targets(
                        problem,
                        question,
                        assessment,
                        list(args.target_ids),
                        physics,
                        run_id=self.ticket.run_id,
                        operation_id=action.operation_id,
                    )
            timing.mark("verify")
            result = {"receipts": receipts}
            async with self._locked() as (db, run, _):
                timing.mark("finish_lock")
                if run.state_json.get(_PENDING) != intent or await self._receipt(db, run, _VERIFY):
                    raise PiFault("PI_ACTION_CONFLICT")
                _store(db, run, action, result)
                run.state_json = {k: v for k, v in run.state_json.items() if k != _PENDING}
            timing.mark("finish_commit")
        return result

    async def tool(self, call_id: str, body: GoalToolRequest, physics: PhysicsRuntimeClient) -> Json:
        async with observed_stage(
            self.database,
            self.ticket.run_id,
            self.ticket.lease_epoch,
            "tool_call",
            attributes={"toolCategory": "physics", "toolName": body.name},
        ):
            if call_id == "assess" and body.name == "physics_assess_conditions" and not body.arguments:
                return await self.conditions()
            if call_id == "verify" and body.name == "physics_verify_claims":
                try:
                    args = VerifyArgs.model_validate(body.arguments, strict=True, by_alias=True, by_name=False)
                except ValidationError:
                    raise PiFault("PI_TOOL_INVALID", 422) from None
                return await self.verify(args, physics)
            raise PiFault("PI_TOOL_INVALID", 422)


async def execute_goal_turn(
    database: Database,
    settings: Settings,
    claim: ClaimedRun,
    emit_status: Callable[[str, str], None] | None = None,
) -> None:
    with _timed(claim.run_id, "turn") as timing:
        actor = RunRepository._claim_actor(claim)
        async with database.sessions() as db:
            row = await RunRepository(db).load_user_input(claim.run_id, claim.account_id)
        timing.mark("user_input")
        content = row.get("content")
        if not isinstance(content, str):
            raise RunInputError("PI_INPUT_UNAVAILABLE")
        tutor = await TutorInput.load(database, settings, actor, claim, content, attachment_ids(row, claim))
        timing.mark("tutor_input")
        await run_goal_turn(tutor, emit_status, timing=timing)


async def run_goal_turn(
    tutor: TutorInput,
    emit_status: Callable[[str, str], None] | None = None,
    *,
    timing: _Timings | None = None,
) -> None:
    claim = tutor.claim
    ref = claim.state.get("problem_ref")
    if tutor.problem is None or not isinstance(ref, dict):
        raise RunInputError("PROBLEM_SOURCE_CHANGED")
    ticket, deadline = pi_ticket(tutor)
    try:
        if emit_status is not None:
            emit_status(CHECKING_STAGE, CHECKING_TEXT)
        async with observed_stage(
            tutor.database, claim.run_id, claim.lease_epoch, "pi_turn",
            attempt=claim.step_index, attributes={"runtime": "pi_v5"},
        ):
            draft = await sidecar_draft(
                tutor,
                5,
                {
                    "runTicket": sign_ticket(ticket_key(tutor.settings), ticket),
                    "deadlineAt": deadline.isoformat().replace("+00:00", "Z"),
                    "prompt": tutor.question,
                    "problemRef": ref,
                    "limits": {"maxToolCalls": 2},
                },
            )
        if timing is not None:
            timing.mark("sidecar")
        step = "pi.v5.final"
        event: Json = {"runId": claim.run_id, "stage": "done"}
        output: Json = {"backend": PI_GRAPH_V5}

        async def publish(db: AsyncSession) -> None:
            if time.time() >= ticket.expires_at:
                raise RunInputError("RUN_DEADLINE_EXCEEDED")
            entries = (
                await db.scalars(
                    select(AgentStepReceipt).where(
                        AgentStepReceipt.run_id == claim.run_id,
                        AgentStepReceipt.step_key.in_((_ASSESS, _VERIFY)),
                    )
                )
            ).all()
            stored = {row.step_key: row for row in entries}
            a, v = stored.get(_ASSESS), stored.get(_VERIFY)
            if a is None:
                event.update(
                    content="本轮尚未检查题目条件，未发布数值结论。",
                    evidenceStatus="unverified",
                    code="VERIFICATION_REQUIRED",
                    physicsContract={
                        "schema": PUBLICATION_SCHEMA,
                        "status": "withheld",
                        "assessmentId": None,
                        "problemRef": ref,
                        "claims": [],
                    },
                )
            else:
                receipts = (
                    [r for r in v.result["receipts"] if r.get("operationId") == v.operation_id] if v else []
                )
                event.update(
                    make_event(
                        a.result["assessment"],
                        receipts,
                        draft.text if not draft.claims else "",
                        run_id=claim.run_id,
                        problem_ref=ref,
                    )
                )
            output["publishedDigest"] = canonical_digest(event)

        async with observed_stage(
            tutor.database, claim.run_id, claim.lease_epoch, "publication",
            attempt=claim.step_index, attributes={"runtime": "pi_v5"},
        ):
            async with tutor.database.sessions() as db:
                await RunRepository(db).commit_step(
                    run_id=claim.run_id,
                    worker_id=claim.lease_owner,
                    lease_epoch=claim.lease_epoch,
                    expected_cursor=claim.cursor,
                    expected_step=claim.step_index,
                    step_key=step,
                    operation_id="op-" + canonical_digest([claim.run_id, step]),
                    input_sha256=claim.input_sha256,
                    output=output,
                    next_cursor="done",
                    event_type="assistant.message",
                    event_payload=event,
                    workflow_state={},
                    terminal_status=RunStatus.COMPLETED,
                    validate_publication=publish,
                )
        if timing is not None:
            timing.mark("publication")
    except (PiFault, ProblemError) as exc:
        raise RunInputError(exc.code) from None
    except (ValidationError, httpx.HTTPError, ValueError):
        raise RunInputError("PI_TURN_UNAVAILABLE") from None
