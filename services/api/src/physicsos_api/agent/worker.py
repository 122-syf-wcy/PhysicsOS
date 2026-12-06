from __future__ import annotations

import asyncio
import logging
import signal
from contextlib import AsyncExitStack
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

from sqlalchemy.exc import SQLAlchemyError

from physicsos_api.agent.execute_turn import execute_pi, prepare_turn
from physicsos_api.agent.model_metering import ModelCallError, ModelMeter
from physicsos_api.agent.models import ModelGateway
from physicsos_api.agent.pi_contract import PI_GRAPH_V5, is_public_search_run
from physicsos_api.agent.problem_context import RunInputError, require_material
from physicsos_api.agent.search import SearxngSearchClient
from physicsos_api.agent.visual_dispatch import explicit_handoff
from physicsos_api.agent.visual_present import present_visualization
from physicsos_api.agent.workflows import (
    AgentContext,
    OwnerGuard,
    WorkflowBundle,
    build_workflows,
    configure_tutor_context,
    take_verified_scene,
    tool_citations,
)
from physicsos_api.agent_os.observability import ObservationWriter, observed_stage
from physicsos_api.config import Settings, get_settings
from physicsos_api.conversations.pubsub import AGENT_RUNS_CHANNEL
from physicsos_api.core.notify import listen
from physicsos_api.db.repository import ClaimedRun, LeaseLost, RunConflict, RunRepository, canonical_digest
from physicsos_api.db.session import Database
from physicsos_api.identity.moderation_service import ModerationRunner
from physicsos_api.identity.provider import NativeIdentityProvider
from physicsos_api.knowledge.retrieval import KnowledgeRetriever
from physicsos_api.physics.client import PhysicsRuntimeClient
from physicsos_api.schemas import Actor, RunStatus
from physicsos_api.workers.outbox_relay import OutboxRelay

logger = logging.getLogger(__name__)
LEASE_SECONDS = 45


class RunFailure(Exception):
    """A bounded failure code safe for a public run event."""


class AgentWorker:
    def __init__(
        self,
        settings: Settings,
        database: Database,
        auth: OwnerGuard,
        retriever: KnowledgeRetriever,
        physics: PhysicsRuntimeClient,
        graphs: WorkflowBundle,
        *,
        search_client: SearxngSearchClient | None = None,
    ) -> None:
        self.settings = settings
        self.database = database
        self.auth = auth
        self.retriever = retriever
        self.physics = physics
        self.graphs = graphs
        self.search_client = search_client
        self.worker_id = f"worker-{uuid4()}"

    async def run_once(self) -> bool:
        async with self.database.sessions() as session:
            claim = await RunRepository(session).claim_next(self.worker_id, lease_seconds=LEASE_SECONDS)
        if claim is None:
            return False
        try:
            await self._execute_with_lease(claim)
        except LeaseLost:
            logger.info("Agent run lease lost")
        except SQLAlchemyError:
            # The outcome of an interrupted transaction may be ambiguous until the connection is restored.
            logger.warning("Agent database transaction unavailable")
        except Exception as error:
            code = (
                str(error)
                if isinstance(error, (RunFailure, RunInputError, ModelCallError))
                else "AGENT_STEP_FAILED"
            )
            logger.warning("Agent step ended with %s (%s)", code, type(error).__name__)
            async with self.database.sessions() as session:
                await RunRepository(session).fail_run(claim.run_id, self.worker_id, claim.lease_epoch, code)
        return True

    async def _execute_with_lease(self, claim: ClaimedRun) -> None:
        runtime = "pi_v5" if claim.graph_name == PI_GRAPH_V5 else "langgraph"
        queue_wait = max(
            0,
            int(
                (datetime.now(UTC) - claim.created_at.replace(
                    tzinfo=claim.created_at.tzinfo or UTC
                )).total_seconds() * 1_000
            ),
        )
        execution_attributes: dict[str, str | int] = {"executor": "worker", "runtime": runtime}
        if claim.step_index == 0:
            execution_attributes["queueWaitMs"] = queue_wait
        async with observed_stage(
            self.database,
            claim.run_id,
            claim.lease_epoch,
            "agent_execution",
            attempt=claim.lease_epoch,
            attributes=execution_attributes,
        ):
            await self._execute_claimed(claim)

    async def _execute_claimed(self, claim: ClaimedRun) -> None:
        deadline = claim.created_at.replace(tzinfo=claim.created_at.tzinfo or UTC) + timedelta(
            seconds=self.settings.agent_max_run_seconds
        )
        remaining = (deadline - datetime.now(UTC)).total_seconds()
        if remaining <= 0:
            raise RunFailure("RUN_DEADLINE_EXCEEDED")
        async with asyncio.TaskGroup() as group:
            task = group.create_task(self._bounded_step(claim, remaining))
            heartbeat = group.create_task(self._maintain_lease(claim))
            completed, _pending = await asyncio.wait((task, heartbeat), return_when=asyncio.FIRST_COMPLETED)
            if task not in completed:
                task.cancel()
                outcome: Exception | None = LeaseLost("could not renew the run lease")
            else:
                outcome = task.result()
            heartbeat.cancel()
        if outcome is not None:
            raise outcome

    async def _bounded_step(self, claim: ClaimedRun, remaining: float) -> Exception | None:
        try:
            async with asyncio.timeout(remaining):
                await self._execute(claim)
        except TimeoutError:
            return RunFailure("RUN_DEADLINE_EXCEEDED")
        except Exception as error:
            return error
        return None

    async def _maintain_lease(self, claim: ClaimedRun) -> None:
        while True:
            await asyncio.sleep(LEASE_SECONDS / 3)
            try:
                async with self.database.sessions() as session:
                    renewed = await RunRepository(session).renew_lease(
                        claim.run_id, self.worker_id, claim.lease_epoch, lease_seconds=LEASE_SECONDS
                    )
            except SQLAlchemyError:
                renewed = False
            if not renewed:
                return

    async def _require_owner(self, actor: Actor) -> None:
        if not await self.auth.is_owner_active(actor):
            raise RunFailure("OWNER_AUTHORIZATION_UNAVAILABLE")

    async def _execute(self, claim: ClaimedRun) -> None:
        if "pending_model_step" in claim.state and claim.graph_name != "visualization.present":
            raise RunFailure("MODEL_OUTCOME_UNKNOWN")
        if claim.graph_name == PI_GRAPH_V5:
            from physicsos_api.agent.physics_goal_turn import execute_goal_turn

            await execute_goal_turn(self.database, self.settings, claim)
            return
        models = self.graphs.models
        refresh_pool = getattr(models, "refresh_from_pool", None)
        if callable(refresh_pool):
            await refresh_pool(database=self.database)
        requested_context_window = claim.state.get("context_window_tokens")
        if requested_context_window is not None and not is_public_search_run(claim.graph_name, claim.state):
            model_id = claim.state.get("model_id")
            model_resolver = getattr(models, "resolve_model_id", None)
            resolver = getattr(models, "context_window_tokens", None)
            if callable(model_resolver) and model_id and model_resolver(model_id) != model_id:
                raise RunFailure("MODEL_CONTEXT_UNAVAILABLE")
            capacity = resolver(model_id) if callable(resolver) else None
            if (
                not isinstance(requested_context_window, int)
                or capacity is None
                or requested_context_window > capacity
            ):
                raise RunFailure("MODEL_CONTEXT_UNAVAILABLE")
        actor = Actor.model_validate(
            {
                "account_id": claim.account_id,
                "owner_key": claim.owner_key,
                "school_id": claim.school_id,
                "username": claim.owner_key.rsplit(":", 1)[-1],
                "role": claim.role,
            }
        )
        await self._require_owner(actor)
        if claim.graph_name == "visualization.present":
            await present_visualization(self, claim, actor)
            return
        step_key = f"{claim.step_index}:{claim.cursor}"
        operation_id = f"op-{canonical_digest([claim.run_id, step_key])}"
        context: AgentContext = {
            "actor": actor,
            "session_id": claim.session_id,
            "run_id": claim.run_id,
            "request_id": claim.request_id,
            "lease_epoch": claim.lease_epoch,
            "step_index": claim.step_index,
            "settings": self.settings,
            "retriever": self.retriever,
            "physics": self.physics,
            "owner_guard": self.auth,
            "database": self.database,
            "model_meter": ModelMeter(
                self.database,
                run_id=claim.run_id,
                session_id=claim.session_id,
                owner_key=claim.owner_key,
                school_id=claim.school_id,
            ),
            "model_step_key": f"{claim.step_index}:{claim.cursor}",
            "model_id": claim.state.get("model_id"),
            "context_window_tokens": requested_context_window,
            "search_client": self.search_client,
            "search_enabled": bool(claim.state.get("search_enabled")),
            "autonomy_mode": claim.state.get("autonomy_mode") or "auto",
            "reasoning_effort": claim.state.get("reasoning_effort") or "medium",
            "memory_mode": claim.state.get("memory_mode", "auto"),
        }
        mode = claim.state.get("mode")
        async with self.database.sessions() as session:
            row = await RunRepository(session).load_user_input(claim.run_id, claim.account_id)
        tutor_input = await prepare_turn(self.database, self.settings, actor, claim, row)
        if claim.graph_name.startswith("physicsos.tutor.pi."):
            async with observed_stage(
                self.database,
                claim.run_id,
                claim.lease_epoch,
                "pi_turn",
                attempt=claim.lease_epoch,
                attributes={"runtime": "pi_legacy"},
            ):
                pi_handled = await execute_pi(tutor_input, models, self.retriever, self.physics)
        else:
            pi_handled = await execute_pi(tutor_input, models, self.retriever, self.physics)
        if pi_handled:
            return
        content, ids = tutor_input.question, tutor_input.ids
        context["teacher_text"] = content
        context["protected"] = tutor_input.protected
        context["attachment_ids"] = ids
        context["slash_command"] = claim.state.get("slash_command")
        if tutor_input.snapshot_history:
            context["has_knowledge_docs"] = False
        configure_tutor_context(context, tutor_input, models)
        handoff = await explicit_handoff(dict(context)) if claim.cursor == "accepted" else None
        if mode == "question" and (claim.workflow_state is not None or tutor_input.requires_tutor):
            mode = "tutor"

        scene: dict[str, Any] | None = None
        event: dict[str, Any] = {"runId": claim.run_id}
        if handoff is not None:
            state: dict[str, Any] = {"cursor": "done"}
            event.update(handoff)
            event_type = "assistant.message"
        elif mode == "question":
            solution = await self.physics.solve_question(content, operation_id)
            scene = take_verified_scene(solution)
            event.update(solution=solution)
            state = {"cursor": "done", "final_kind": solution.get("status")}
            event_type = "physics.question.result"
        elif mode == "tutor":
            previous = await tutor_input.state(models=models)
            graph_cursor = previous.get("cursor")
            if graph_cursor not in ("model", "tools", "answer") or (
                claim.cursor not in ("accepted", graph_cursor)
            ):
                raise RunFailure("INVALID_WORKFLOW_CURSOR")
            await require_material(context, previous)
            if graph_cursor == "model":
                async with self.database.sessions() as session:
                    await RunRepository(session).begin_model_step(claim, operation_id)
            state = await self.graphs.tutor.ainvoke(previous, context=context)
            scene = state.pop("scene_snapshot", None)
            if state.get("cursor") == "done":
                if state.get("final_kind") == "cancelled" or not isinstance(state.get("final"), str):
                    raise RunFailure("RESPONSE_UNAVAILABLE")
                event_type = "assistant.message"
                source_refs = tool_citations(state.get("messages", []))
                event.update(
                    content=state["final"],
                    evidenceStatus=state["final_kind"],
                    citationEvidence=state.get("citation_evidence", {}),
                    verification=state.get("verification", {}),
                    plan=state.get("plan", []),
                    subagents=state.get("subagents", []),
                    toolTrace=state.get("tool_trace", []),
                    citations=state.get("citations", []),
                    webCitations=state.get("web_citations", []),
                    sourceRefs=[
                        value.model_dump(mode="json", by_alias=True) for value in source_refs.values()
                    ],
                )
            else:
                event_type = "run.progress"
        else:
            # Publication requires a separate validator receipt and a current-scene check.
            raise RunFailure("GENERATION_VALIDATOR_NOT_CONFIGURED")

        await self._require_owner(actor)
        next_cursor = state.get("cursor")
        if next_cursor not in ("done", "model", "tools", "answer"):
            raise RunFailure("INVALID_WORKFLOW_CURSOR")
        if scene is not None:
            event["scene"] = {
                "id": scene["id"],
                "revision": scene["revision"],
                "sha256": canonical_digest(scene),
            }
        event["stage"] = next_cursor
        terminal = RunStatus.COMPLETED if next_cursor == "done" else None
        await tutor_input.recheck(check_blobs=handoff is None)
        material = await require_material(context, state)
        if event_type == "run.progress" and state.get("plan") and not (material or tutor_input.protected):
            event["plan"] = state["plan"]
        if event_type == "assistant.message" and handoff is None:
            tutor_input.annotate(event)
        async with self.database.sessions() as session:
            await RunRepository(session).commit_step(
                run_id=claim.run_id,
                worker_id=self.worker_id,
                lease_epoch=claim.lease_epoch,
                expected_cursor=claim.cursor,
                expected_step=claim.step_index,
                step_key=step_key,
                operation_id=operation_id,
                input_sha256=claim.input_sha256,
                output={"stage": next_cursor},
                next_cursor=next_cursor,
                event_type=event_type,
                event_payload=event,
                workflow_state=tutor_input.checkpoint(state) if terminal is None else {},
                scene_snapshot=scene,
                terminal_status=terminal,
            )


async def _listen_for_runs(dsn: str, wakeup: asyncio.Event, stop: asyncio.Event) -> None:
    backoff = 0.5
    while not stop.is_set():
        try:
            async for _payload in listen(dsn, AGENT_RUNS_CHANNEL):
                backoff = 0.5
                wakeup.set()
                if stop.is_set():
                    return
        except asyncio.CancelledError:
            raise
        except Exception as error:
            logger.warning("Worker LISTEN %s interrupted (%s)", AGENT_RUNS_CHANNEL, type(error).__name__)
            try:
                await asyncio.wait_for(stop.wait(), timeout=backoff)
            except TimeoutError:
                backoff = min(backoff * 2, 10.0)


async def serve(settings: Settings) -> None:
    stop = asyncio.Event()
    wakeup = asyncio.Event()
    loop = asyncio.get_running_loop()
    for name in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(name, stop.set)
    async with AsyncExitStack() as stack:
        database = Database(settings)
        stack.push_async_callback(database.close)
        observation_writer = ObservationWriter(database)
        observation_writer.start()
        stack.push_async_callback(observation_writer.close)
        auth = NativeIdentityProvider(database)
        stack.push_async_callback(auth.close)
        physics = PhysicsRuntimeClient(settings)
        stack.push_async_callback(physics.close)
        search = SearxngSearchClient(settings)
        stack.push_async_callback(search.close)
        await physics.capabilities()
        gateway = ModelGateway(settings)
        stack.push_async_callback(gateway.aclose)
        await gateway.refresh_from_pool(database=database)
        graphs = build_workflows(settings, gateway)
        worker = AgentWorker(
            settings, database, auth, KnowledgeRetriever(settings), physics, graphs, search_client=search
        )
        outbox = OutboxRelay(database)
        moderation = ModerationRunner(database, gateway)
        bg_tasks: list[asyncio.Task[None]] = [
            asyncio.create_task(outbox.run_forever(stop, idle_seconds=5.0), name="outbox-relay"),
            asyncio.create_task(moderation.run_forever(stop, idle_seconds=5.0), name="moderation-runner"),
        ]
        dsn = settings.resolved_database_url()
        if dsn.startswith("postgresql"):
            bg_tasks.append(asyncio.create_task(_listen_for_runs(dsn, wakeup, stop), name="worker-pg-listen"))
        try:
            while not stop.is_set():
                wakeup.clear()
                try:
                    if await worker.run_once():
                        continue
                except (SQLAlchemyError, RunConflict):
                    logger.warning("Agent queue is temporarily unavailable")
                # Event-driven wakeup via PG LISTEN/NOTIFY with 30s safety fallback for lease expiry.
                wait_wakeup = asyncio.create_task(wakeup.wait())
                wait_stop = asyncio.create_task(stop.wait())
                try:
                    await asyncio.wait(
                        (wait_wakeup, wait_stop),
                        timeout=30.0,
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                finally:
                    wait_wakeup.cancel()
                    wait_stop.cancel()
        finally:
            for task in bg_tasks:
                task.cancel()
            await asyncio.gather(*bg_tasks, return_exceptions=True)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    asyncio.run(serve(get_settings()))
