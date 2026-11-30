"""Private checkpoints for a single Pi run, separate from public conversation events."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, ClassVar
from uuid import uuid4

from pydantic import ValidationError
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent.pi_contract import (
    PI_DIALOGUE_TEXT_ONLY,
    PI_GRAPH,
    PI_GRAPH_AUTHOR,
    PI_GRAPH_V2,
    PI_GRAPH_V4,
    PI_GRAPH_V5,
    PI_GRAPHS,
    PI_TEACHING_POLICY,
    TOOL_NAME,
    PiFault,
    PiModel,
    RunTicket,
    TeachingPolicy,
    utc_date,
)
from physicsos_api.agent.visual_dispatch import AUTHOR_ROLES
from physicsos_api.conversations.problems import (
    Bound,
    ProblemAccessDenied,
    _active_owner,
    authorized_run_problem,
)
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentRun, AgentSession, AgentStepReceipt
from physicsos_api.db.repository import ClaimedRun, RunRepository, canonical_digest
from physicsos_api.schemas import Actor, RunStatus

COLLISION_STEP = "pi.tool:collision"
_PENDING_TOOL = "pi_pending_collision"


@dataclass(frozen=True)
class PiRun:
    claim: ClaimedRun
    actor: Actor
    model: PiModel


@dataclass(frozen=True)
class PiAction:
    step_key: str
    operation_id: str
    input_sha256: str
    cached: dict[str, Any] | None
    lease_epoch: int | None = None


@dataclass(frozen=True)
class LockedPiRun:
    """The rows and authorization owned by the active lock transaction."""

    db: AsyncSession
    session: AgentSession
    run: AgentRun
    actor: Actor
    bound: Bound | None


def model_step_key(round_number: int) -> str:
    return f"pi.model:{round_number}"


class PiState:
    default_graph: ClassVar[str] = PI_GRAPH

    def __init__(self, database: Database, ticket: RunTicket, graph_name: str | None = None) -> None:
        self.database = database
        self.ticket = ticket
        self.graph_name = self.default_graph if graph_name is None else graph_name

    @asynccontextmanager
    async def _locked(
        self, *, graph_name: str | None = None
    ) -> AsyncIterator[tuple[AsyncSession, AgentRun, Actor]]:
        async with self._locked_run(graph_name=graph_name) as locked:
            yield locked.db, locked.run, locked.actor

    @asynccontextmanager
    async def _locked_run(self, *, graph_name: str | None = None) -> AsyncIterator[LockedPiRun]:
        if self.graph_name not in PI_GRAPHS or (graph_name is not None and graph_name != self.graph_name):
            raise PiFault("PI_LEASE_LOST")
        async with self.database.sessions.begin() as db:
            session_id = (
                select(AgentRun.session_id).where(AgentRun.id == self.ticket.run_id).scalar_subquery()
            )
            clock: Any
            if db.get_bind().dialect.name == "sqlite":
                # SQLite does not execute FOR UPDATE. Mirror the run repository's write fence.
                await db.execute(
                    update(AgentSession)
                    .where(AgentSession.id == session_id)
                    .values(next_seq=AgentSession.next_seq, updated_at=AgentSession.updated_at)
                )
                clock = func.current_timestamp()
            else:
                clock = func.clock_timestamp()
            session = await db.scalar(
                select(AgentSession)
                .where(
                    AgentSession.id == session_id,
                    AgentSession.active_run_id == self.ticket.run_id,
                    AgentSession.status == "active",
                    AgentSession.archived.is_(False),
                )
                .with_for_update()
            )
            run = await db.scalar(
                select(AgentRun)
                .where(
                    AgentRun.id == self.ticket.run_id,
                    AgentRun.graph_name == self.graph_name,
                    AgentRun.status == RunStatus.RUNNING.value,
                    AgentRun.lease_epoch == self.ticket.lease_epoch,
                    AgentRun.lease_until > clock,
                    AgentRun.lease_owner.is_not(None),
                    AgentRun.cursor == "accepted",
                    AgentRun.step_index == 0,
                )
                .with_for_update()
            )
            if session is None or run is None or self.ticket.expires_at <= datetime.now(UTC).timestamp():
                raise PiFault("PI_LEASE_LOST")
            actor = RunRepository._claim_actor(run)
            try:
                bound = await authorized_run_problem(db, actor, run.session_id, run.id, lock=True)
            except ProblemAccessDenied:
                raise PiFault("PROBLEM_SOURCE_CHANGED") from None
            if self.graph_name == PI_GRAPH:
                if bound is None or bound.stale:
                    raise PiFault("PROBLEM_SOURCE_CHANGED")
            elif self.graph_name == PI_GRAPH_V5:
                if bound is None or bound.stale:
                    raise PiFault("PROBLEM_SOURCE_CHANGED")
                if run.state_json.get("mode") not in {"tutor", "question"} or session.is_legacy_archive:
                    raise PiFault("PI_RUN_NOT_ELIGIBLE", 403)
            elif self.graph_name == PI_GRAPH_V4:
                state = run.state_json
                try:
                    policy = TeachingPolicy.model_validate(state.get(PI_TEACHING_POLICY), strict=True)
                except ValidationError:
                    raise PiFault("PI_RUN_NOT_ELIGIBLE", 403) from None
                if (
                    state.get("mode") != "tutor" or session.is_legacy_archive
                    or policy.project_id != session.workspace_id
                    or state.get("scene_id") is not None or state.get("scene_revision") is not None
                    or state.get("active_skill_ids")
                    or (policy.work and actor.role not in AUTHOR_ROLES)
                    or (policy.public_search and (bound or not state.get("search_enabled")))
                ):
                    raise PiFault("PI_RUN_NOT_ELIGIBLE", 403)
                if bound is not None and bound.stale:
                    raise PiFault("PROBLEM_SOURCE_CHANGED")
                try:
                    await _active_owner(db, actor, lock=True)
                except ProblemAccessDenied:
                    raise PiFault("OWNER_AUTHORIZATION_UNAVAILABLE", 403) from None
            else:
                state = run.state_json
                slash = state.get("slash_command") or ""
                if self.graph_name == PI_GRAPH_AUTHOR:
                    if actor.role not in AUTHOR_ROLES or slash not in ("", "/visualize", "visualize"):
                        raise PiFault("PI_RUN_NOT_ELIGIBLE", 403)
                elif slash:
                    raise PiFault("PI_RUN_NOT_ELIGIBLE", 403)
                if bound is not None or state.get("problem_ref") is not None:
                    raise PiFault("PROBLEM_SOURCE_CHANGED")
                text_only = self.graph_name == PI_GRAPH_V2 and state.get(PI_DIALOGUE_TEXT_ONLY) is True
                if (
                    state.get("mode") != "tutor"
                    or (state.get("search_enabled") and not text_only)
                    or session.workspace_id is not None
                    or session.is_legacy_archive
                    or state.get("scene_id") is not None
                    or state.get("scene_revision") is not None
                    or any(
                        state.get(key)
                        for key in (
                            "attachment_ids",
                            "context_items",
                            "project_id",
                            "active_skill_ids",
                        )
                    )
                ):
                    raise PiFault("PI_RUN_NOT_ELIGIBLE", 403)
                # Unbound runs skip this check in authorized_run_problem.
                try:
                    await _active_owner(db, actor, lock=True)
                except ProblemAccessDenied:
                    raise PiFault("OWNER_AUTHORIZATION_UNAVAILABLE", 403) from None
            yield LockedPiRun(db, session, run, actor, bound)

    async def pin_model(self, model: PiModel) -> PiModel:
        async with self._locked() as (_, run, _):
            if pinned := run.state_json.get("pi_model"):
                return PiModel.model_validate(pinned, strict=True)
            run.state_json = {**run.state_json, "pi_model": model.model_dump(by_alias=True)}
            return model

    async def read(self) -> PiRun:
        async with self._locked() as (_, run, actor):
            if run.lease_owner is None or run.lease_until is None or not run.state_json.get("pi_model"):
                raise PiFault("PI_LEASE_LOST")
            claim = ClaimedRun(
                run_id=run.id,
                session_id=run.session_id,
                account_id=run.account_id,
                owner_key=run.owner_key,
                school_id=run.school_id,
                role=run.role,
                request_id=run.request_id,
                graph_name=run.graph_name,
                input_sha256=run.input_sha256,
                cursor=run.cursor,
                step_index=run.step_index,
                created_at=utc_date(run.created_at),
                lease_epoch=run.lease_epoch,
                lease_owner=run.lease_owner,
                lease_until=utc_date(run.lease_until),
                state=dict(run.state_json),
                workflow_state=run.workflow_state_json,
            )
            return PiRun(claim, actor, PiModel.model_validate(run.state_json["pi_model"], strict=True))

    @staticmethod
    async def _receipt(db: AsyncSession, run: AgentRun, step_key: str) -> AgentStepReceipt | None:
        return await db.scalar(
            select(AgentStepReceipt).where(
                AgentStepReceipt.run_id == run.id,
                AgentStepReceipt.step_key == step_key,
            )
        )

    @staticmethod
    def _action(run: AgentRun, key: str, inputs: Any, prior: AgentStepReceipt | None) -> PiAction:
        fingerprint = canonical_digest([run.input_sha256, run.state_json.get("problem_ref"), inputs])
        operation = "op-" + canonical_digest([run.id, key])
        if prior and (prior.input_sha256 != fingerprint or prior.operation_id != operation):
            raise PiFault("PI_ACTION_CONFLICT")
        return PiAction(key, operation, fingerprint, dict(prior.result) if prior else None)

    @classmethod
    async def _permitted_tool(cls, db: AsyncSession, run: AgentRun, tool_call_id: str) -> dict[str, Any]:
        first = await cls._receipt(db, run, model_step_key(1))
        result = first.result if first is not None else {}
        if result.get("stopReason") != "tool_use" or result.get("toolCalls") != [
            {"id": tool_call_id, "name": TOOL_NAME, "arguments": {}}
        ]:
            raise PiFault("PI_TOOL_NOT_OFFERED", 403)
        return result

    async def reserve_model(
        self,
        round_number: int,
        after_tool_call_id: str | None,
    ) -> tuple[PiAction, dict[str, Any] | None, dict[str, Any] | None]:
        if not (
            (round_number == 1 and after_tool_call_id is None) or (round_number == 2 and after_tool_call_id)
        ):
            raise PiFault("PI_ROUND_INVALID", 422)
        key = model_step_key(round_number)
        async with self._locked(graph_name=PI_GRAPH) as (db, run, _):
            previous = tool = None
            if after_tool_call_id is not None:
                previous = await self._permitted_tool(db, run, after_tool_call_id)
                receipt = await self._receipt(db, run, COLLISION_STEP)
                if receipt is None:
                    raise PiFault("PI_TOOL_NOT_COMPLETED")
                tool = dict(receipt.result)
            action = self._action(
                run,
                key,
                [run.state_json.get("pi_model"), after_tool_call_id],
                await self._receipt(db, run, key),
            )
            if action.cached is None:
                if run.state_json.get("pending_model_step"):
                    raise PiFault("PI_ROUND_IN_PROGRESS")
                run.state_json = {**run.state_json, "pending_model_step": action.operation_id}
            return action, previous, tool

    async def reserve_collision(self, tool_call_id: str | None) -> PiAction:
        async with self._locked(graph_name=PI_GRAPH) as (db, run, _):
            if tool_call_id is not None:
                await self._permitted_tool(db, run, tool_call_id)
            # Cache one read-only check per run, including the finalizer's mandatory check.
            action = self._action(
                run,
                COLLISION_STEP,
                TOOL_NAME,
                await self._receipt(db, run, COLLISION_STEP),
            )
            if action.cached is None:
                if run.state_json.get(_PENDING_TOOL) == run.lease_epoch:
                    raise PiFault("PI_TOOL_IN_PROGRESS")
                run.state_json = {**run.state_json, _PENDING_TOOL: run.lease_epoch}
            return action

    async def check_draft_ready(self) -> None:
        async with self._locked(graph_name=PI_GRAPH) as (db, run, _):
            if run.state_json.get("pending_model_step"):
                raise PiFault("MODEL_OUTCOME_UNKNOWN")
            first = await self._receipt(db, run, model_step_key(1))
            if first is not None and first.result.get("stopReason") == "tool_use":
                final = await self._receipt(db, run, model_step_key(2))
            else:
                final = first
            if final is None or final.result.get("stopReason") != "stop":
                raise PiFault("PI_DRAFT_NOT_READY", 502)

    async def finish(self, action: PiAction, result: dict[str, Any]) -> None:
        async with self._locked(graph_name=PI_GRAPH) as (db, run, _):
            key = _PENDING_TOOL if action.step_key == COLLISION_STEP else "pending_model_step"
            expected = run.lease_epoch if key == _PENDING_TOOL else action.operation_id
            if run.state_json.get(key) != expected:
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
            run.state_json = {k: v for k, v in run.state_json.items() if k != key}
