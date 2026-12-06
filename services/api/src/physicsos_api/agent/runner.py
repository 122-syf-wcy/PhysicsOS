from __future__ import annotations

import asyncio
import logging
import time
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from physicsos_api.agent.compaction import build_compaction_summary
from physicsos_api.agent.execute_turn import execute_pi, prepare_turn
from physicsos_api.agent.model_metering import ModelCallError, ModelMeter
from physicsos_api.agent.models import ChatModels
from physicsos_api.agent.pi_contract import PI_GRAPH_V5, is_public_search_run
from physicsos_api.agent.problem_context import (
    RunInputError,
    require_material,
)
from physicsos_api.agent.search import SearxngSearchClient
from physicsos_api.agent.visual_dispatch import explicit_handoff
from physicsos_api.agent.workflows import (
    AgentContext,
    build_tutor_graph,
    configure_tutor_context,
    take_verified_scene,
    tool_citations,
)
from physicsos_api.agent_os.observability import observed_stage
from physicsos_api.agent_os.service import AgentOsService
from physicsos_api.conversations.pubsub import SessionEventHub
from physicsos_api.conversations.timeline import visible_event
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentEvent, AgentSession, KnowledgeDocument
from physicsos_api.db.repository import ClaimedRun, LeaseLost, RunRepository, canonical_digest
from physicsos_api.knowledge.access import published_for
from physicsos_api.knowledge.retrieval import KnowledgeRetriever
from physicsos_api.schemas import Actor, RunStatus

logger = logging.getLogger("physicsos.agent.runner")
LEASE_SECONDS = 45


class _AlwaysActiveGuard:
    async def is_owner_active(self, _actor: Actor) -> bool:
        return True


class InProcessRunCoordinator:
    """Executes chat hot-path runs in-process with transient SSE deltas and node-boundary commits."""

    def __init__(
        self,
        *,
        settings: Settings,
        database: Database,
        auth_provider: Any,
        retriever: KnowledgeRetriever,
        physics: Any,
        models: ChatModels,
        hub: SessionEventHub,
        search_client: SearxngSearchClient | None = None,
    ) -> None:
        self._settings = settings
        self._database = database
        self._auth = auth_provider
        self._retriever = retriever
        self._physics = physics
        self._models = models
        self._hub = hub
        self._search_client = search_client
        self._instance_id = f"api-{uuid4().hex[:12]}"
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._tutor_graph: Any | None = None

    def can_handle(self, mode: str) -> bool:
        return self._can_run_in_process(mode)

    def _can_run_in_process(self, mode: str) -> bool:
        if not self._settings.in_process_chat_streaming:
            return False
        if mode == "question":
            return (
                hasattr(self._physics, "solve_question") and bool(getattr(self._physics, "enabled", False))
            ) or bool(getattr(self._models, "configured", True))
        if mode == "tutor":
            configured = getattr(self._models, "configured", True)
            return bool(configured)
        return False

    def _graph(self) -> Any:
        if self._tutor_graph is None:
            self._tutor_graph = build_tutor_graph(self._settings, self._models)
        return self._tutor_graph

    def _owner_guard(self) -> Any:
        if hasattr(self._auth, "is_owner_active"):
            return self._auth
        return _AlwaysActiveGuard()

    def launch(self, run_id: str, session_id: str, mode: str) -> bool:
        """Start an in-process streaming task for eligible chat hot-path runs."""
        if not self._can_run_in_process(mode) or run_id in self._tasks:
            return False
        task = asyncio.create_task(self._run_loop(run_id, session_id), name=f"chat-run-{run_id[:8]}")
        self._tasks[run_id] = task

        def _cleanup(_done: asyncio.Task[None]) -> None:
            self._tasks.pop(run_id, None)

        task.add_done_callback(_cleanup)
        return True

    def cancel_local(self, run_id: str) -> None:
        task = self._tasks.get(run_id)
        # A second cancel can interrupt async cleanup of the first (e.g. closing a DB connection).
        if task is not None and not task.done() and not task.cancelling():
            task.cancel()

    async def close(self) -> None:
        tasks = self._tasks.copy()
        for run_id in tasks:
            self.cancel_local(run_id)
        for task in tasks.values():
            with suppress(asyncio.CancelledError):
                await task
        self._tasks.clear()

    async def _run_loop(self, run_id: str, session_id: str) -> None:
        delta_revision = 0
        started_at = time.monotonic()

        def emit_delta(content: str, _reasoning: str) -> None:
            nonlocal delta_revision
            if not content:
                return
            delta_revision += 1
            self._hub.publish_delta(
                session_id,
                run_id,
                delta_revision,
                content=content,
            )

        def emit_status(stage: str, status_text: str) -> None:
            nonlocal delta_revision
            delta_revision += 1
            self._hub.publish_delta(
                session_id,
                run_id,
                delta_revision,
                stage=stage,
                status_text=status_text,
            )

        def emit_tool(tool_event: dict[str, Any]) -> None:
            nonlocal delta_revision
            delta_revision += 1
            self._hub.publish_delta(
                session_id,
                run_id,
                delta_revision,
                tool=tool_event,
            )

        def emit_reset_content() -> None:
            nonlocal delta_revision
            delta_revision += 1
            self._hub.publish_delta(
                session_id,
                run_id,
                delta_revision,
                reset_content=True,
            )

        def emit_plan(plan_steps: list[dict[str, Any]]) -> None:
            nonlocal delta_revision
            delta_revision += 1
            self._hub.publish_delta(
                session_id,
                run_id,
                delta_revision,
                plan=plan_steps,
            )

        def emit_subagent(sub_payload: dict[str, Any]) -> None:
            nonlocal delta_revision
            delta_revision += 1
            self._hub.publish_delta(
                session_id,
                run_id,
                delta_revision,
                subagent=sub_payload,
            )

        def emit_artifact(art_payload: dict[str, Any]) -> None:
            nonlocal delta_revision
            delta_revision += 1
            self._hub.publish_delta(
                session_id,
                run_id,
                delta_revision,
                artifact=art_payload,
            )

        def emit_trace_span(span_payload: dict[str, Any]) -> None:
            nonlocal delta_revision
            delta_revision += 1
            self._hub.publish_delta(
                session_id,
                run_id,
                delta_revision,
                trace_span=span_payload,
            )

        emit_status("connecting", "正在连接物理助教…")

        while True:
            try:
                async with self._database.sessions() as db_session:
                    claim = await RunRepository(db_session).claim_specific_run(
                        run_id, self._instance_id, lease_seconds=LEASE_SECONDS
                    )
            except asyncio.CancelledError:
                raise
            except Exception as error:
                logger.warning("In-process run %s claim failed (%s: %s)", run_id, type(error).__name__, error)
                return
            if claim is None:
                return
            try:
                finished = await self._execute_step_with_lease(
                    claim,
                    emit_delta,
                    emit_status,
                    emit_tool,
                    emit_reset_content,
                    started_at,
                    emit_plan=emit_plan,
                    emit_subagent=emit_subagent,
                    emit_artifact=emit_artifact,
                    emit_trace_span=emit_trace_span,
                )
                self._hub.publish_committed(session_id)
                if finished:
                    if claim.state.get("context_policy") != "snapshot-v1":
                        await self._maybe_compact(claim)
                    return
            except asyncio.CancelledError:
                raise
            except LeaseLost:
                return
            except Exception as error:
                code = (
                    str(error)
                    if isinstance(error, (_StepFailure, RunInputError, ModelCallError))
                    else "AGENT_STEP_FAILED"
                )
                logger.warning(
                    "In-process run %s failed with %s (%s)",
                    run_id,
                    code,
                    type(error).__name__,
                )
                try:
                    async with self._database.sessions() as db_session:
                        await RunRepository(db_session).fail_run(
                            claim.run_id, self._instance_id, claim.lease_epoch, code
                        )
                    self._hub.publish_committed(session_id)
                except SQLAlchemyError:
                    pass
                return

    async def _execute_step_with_lease(
        self,
        claim: ClaimedRun,
        emit_delta: Any,
        emit_status: Any = None,
        emit_tool: Any = None,
        emit_reset_content: Any = None,
        started_at: float | None = None,
        *,
        emit_plan: Any = None,
        emit_subagent: Any = None,
        emit_artifact: Any = None,
        emit_trace_span: Any = None,
    ) -> bool:
        deadline = claim.created_at.replace(tzinfo=claim.created_at.tzinfo or UTC) + timedelta(
            seconds=self._settings.agent_max_run_seconds
        )
        remaining = (deadline - datetime.now(UTC)).total_seconds()
        if remaining <= 0:
            raise _StepFailure("RUN_DEADLINE_EXCEEDED")

        heartbeat = asyncio.create_task(self._maintain_lease(claim))
        try:
            runtime = "pi_v5" if claim.graph_name == PI_GRAPH_V5 else "langgraph"
            queue_wait_ms = max(
                0,
                int(
                    (datetime.now(UTC) - claim.created_at.replace(
                        tzinfo=claim.created_at.tzinfo or UTC
                    )).total_seconds() * 1_000
                ),
            )
            execution_attributes: dict[str, str | int] = {"executor": "in_process", "runtime": runtime}
            if claim.step_index == 0:
                execution_attributes["queueWaitMs"] = queue_wait_ms
            async with observed_stage(
                self._database,
                claim.run_id,
                claim.lease_epoch,
                "agent_execution",
                attempt=claim.lease_epoch,
                attributes=execution_attributes,
            ):
                try:
                    async with asyncio.timeout(remaining):
                        return await self._execute_step(
                            claim,
                            emit_delta,
                            emit_status,
                            emit_tool,
                            emit_reset_content,
                            started_at,
                            emit_plan=emit_plan,
                            emit_subagent=emit_subagent,
                            emit_artifact=emit_artifact,
                            emit_trace_span=emit_trace_span,
                        )
                except TimeoutError as error:
                    raise _StepFailure("RUN_DEADLINE_EXCEEDED") from error
        finally:
            heartbeat.cancel()
            with suppress(asyncio.CancelledError):
                await heartbeat

    async def _maintain_lease(self, claim: ClaimedRun) -> None:
        while True:
            await asyncio.sleep(LEASE_SECONDS / 3)
            async with self._database.sessions() as db_session:
                renewed = await RunRepository(db_session).renew_lease(
                    claim.run_id, self._instance_id, claim.lease_epoch, lease_seconds=LEASE_SECONDS
                )
            if not renewed:
                return

    async def _execute_step(
        self,
        claim: ClaimedRun,
        emit_delta: Any,
        emit_status: Any = None,
        emit_tool: Any = None,
        emit_reset_content: Any = None,
        started_at: float | None = None,
        *,
        emit_plan: Any = None,
        emit_subagent: Any = None,
        emit_artifact: Any = None,
        emit_trace_span: Any = None,
    ) -> bool:
        if "pending_model_step" in claim.state:
            raise _StepFailure("MODEL_OUTCOME_UNKNOWN")
        if claim.graph_name == PI_GRAPH_V5:
            from physicsos_api.agent.physics_goal_turn import execute_goal_turn

            await execute_goal_turn(self._database, self._settings, claim, emit_status)
            return True
        refresh_pool = getattr(self._models, "refresh_from_pool", None)
        if callable(refresh_pool):
            await refresh_pool(database=self._database)
        requested_context_window = claim.state.get("context_window_tokens")
        if requested_context_window is not None and not is_public_search_run(claim.graph_name, claim.state):
            model_id = claim.state.get("model_id")
            model_resolver = getattr(self._models, "resolve_model_id", None)
            resolver = getattr(self._models, "context_window_tokens", None)
            if callable(model_resolver) and model_id and model_resolver(model_id) != model_id:
                raise _StepFailure("MODEL_CONTEXT_UNAVAILABLE")
            capacity = resolver(model_id) if callable(resolver) else None
            if (
                not isinstance(requested_context_window, int)
                or capacity is None
                or requested_context_window > capacity
            ):
                raise _StepFailure("MODEL_CONTEXT_UNAVAILABLE")
        actor = Actor.model_validate(
            {
                "account_id": claim.account_id,
                "owner_key": claim.owner_key,
                "school_id": claim.school_id,
                "username": claim.owner_key.rsplit(":", 1)[-1],
                "role": claim.role,
            }
        )
        guard = self._owner_guard()
        if not await guard.is_owner_active(actor):
            raise _StepFailure("OWNER_AUTHORIZATION_UNAVAILABLE")

        step_key = f"{claim.step_index}:{claim.cursor}"
        operation_id = f"op-{canonical_digest([claim.run_id, step_key])}"

        raw_context_items = claim.state.get("context_items")
        context_items = raw_context_items if isinstance(raw_context_items, list) else []
        context_scope = str(claim.state.get("context_scope") or "auto")
        if context_scope not in {"auto", "full", "single"}:
            context_scope = "auto"
        uses_snapshot = claim.state.get("context_policy") == "snapshot-v1"

        selected_context_lines: list[str] = []
        has_knowledge_docs = False
        async with self._database.sessions() as db_session:
            repo = RunRepository(db_session)
            row = await repo.load_user_input(claim.run_id, claim.account_id)
            sess_record = await repo.get_session_record(actor, claim.session_id)
            if hasattr(db_session, "scalar"):
                with suppress(Exception):
                    has_knowledge_docs = (
                        await db_session.scalar(
                            select(KnowledgeDocument.id).where(published_for(actor)).limit(1)
                        )
                    ) is not None
            for item in context_items[:8]:
                if not isinstance(item, dict):
                    continue
                kind = str(item.get("kind") or "")
                title = str(item.get("title") or "").strip()[:200]
                item_id = str(item.get("id") or "").strip()[:200]
                summary = str(item.get("summary") or "").strip()[:600]
                if not title:
                    continue
                if kind == "session" and item_id:
                    excerpt = None if uses_snapshot else await repo.load_session_context_excerpt(actor, item_id)
                    if excerpt:
                        selected_context_lines.append(f"- [引用历史对话]《{title}》：\n{excerpt}")
                    else:
                        selected_context_lines.append(f"- [引用历史对话]《{title}》")
                elif kind == "experiment":
                    selected_context_lines.append(
                        f"- [选定交互实验]《{title}》（ID: {item_id}，路径 #/experiments/{item_id}）"
                        + (f"：{summary}" if summary else "")
                    )
                elif kind == "project":
                    selected_context_lines.append(
                        f"- [选定学习工作区]《{title}》" + (f"：{summary}" if summary else "")
                    )
                elif kind == "topic":
                    selected_context_lines.append(
                        f"- [选定专题上下文]《{title}》" + (f"：{summary}" if summary else "")
                    )
                elif kind == "scene":
                    selected_context_lines.append(
                        f"- [选定实验场景]《{title}》（sceneId: {item_id}）"
                        + (f"：{summary}" if summary else "")
                    )
                elif kind == "skill":
                    selected_context_lines.append(
                        f"- [用户显式调用技能]《{title}》" + (f"：{summary}" if summary else "")
                    )

        tutor_input = await prepare_turn(self._database, self._settings, actor, claim, row)
        if claim.graph_name.startswith("physicsos.tutor.pi."):
            async with observed_stage(
                self._database,
                claim.run_id,
                claim.lease_epoch,
                "pi_turn",
                attempt=claim.step_index,
                attributes={"runtime": "pi_legacy"},
            ):
                pi_handled = await execute_pi(
                    tutor_input, self._models, self._retriever, self._physics, emit_status
                )
        else:
            pi_handled = await execute_pi(
                tutor_input, self._models, self._retriever, self._physics, emit_status
            )
        if pi_handled:
            return True
        content, ids = tutor_input.question, tutor_input.ids

        autonomy_mode = str(claim.state.get("autonomy_mode") or "auto")
        reasoning_effort = str(claim.state.get("reasoning_effort") or "medium")
        slash_command = claim.state.get("slash_command")
        project_id = claim.state.get("project_id") or (sess_record.workspace_id if sess_record else None)
        raw_skill_ids = claim.state.get("active_skill_ids")
        active_skill_ids = tuple(str(s) for s in raw_skill_ids) if isinstance(raw_skill_ids, list) else ()
        # Also honor @skill mentions in context_items
        mentioned_skills = tuple(
            str(item.get("id"))
            for item in context_items
            if isinstance(item, dict) and item.get("kind") == "skill" and item.get("id")
        )
        all_skill_ids = tuple(dict.fromkeys((*active_skill_ids, *mentioned_skills)))

        agent_os_bundle: dict[str, Any] = {}
        if not uses_snapshot:
            try:
                async with self._database.sessions() as db_session:
                    agent_os_bundle = await AgentOsService(db_session).assemble_context_bundle(
                        actor,
                        query=content,
                        project_id=project_id,
                        active_skill_ids=all_skill_ids,
                        include_memories=not self._settings.pi_tutor_enabled and claim.state.get("memory_mode") != "off",
                        memory_project_id=sess_record.workspace_id if sess_record else None,
                    )
            except Exception as exc:
                logger.debug("assemble_context_bundle skipped: %s", exc)

        session_summary_parts = [] if uses_snapshot else [
            part
            for part in (
                sess_record.legacy_summary if sess_record and context_scope != "single" else None,
                sess_record.compaction_summary if sess_record and context_scope != "single" else None,
            )
            if part
        ]
        session_summary = "\n\n".join(session_summary_parts) or None
        selected_context = "\n".join(selected_context_lines) or None

        has_scene = bool(
            claim.state.get("scene_id")
            or any(isinstance(item, dict) and item.get("kind") == "scene" for item in context_items)
        )
        context: AgentContext = {
            "actor": actor,
            "session_id": claim.session_id,
            "run_id": claim.run_id,
            "request_id": claim.request_id,
            "lease_epoch": claim.lease_epoch,
            "step_index": claim.step_index,
            "settings": self._settings,
            "retriever": self._retriever,
            "physics": self._physics,
            "owner_guard": guard,
            "database": self._database,
            "model_meter": ModelMeter(
                self._database,
                run_id=claim.run_id,
                session_id=claim.session_id,
                owner_key=claim.owner_key,
                school_id=claim.school_id,
            ),
            "model_step_key": f"{claim.step_index}:{claim.cursor}",
            "search_client": self._search_client,
            "search_enabled": bool(claim.state.get("search_enabled", False)),
            "has_knowledge_docs": has_knowledge_docs and not uses_snapshot,
            "has_scene": has_scene,
            "teacher_text": content,
            "protected": tutor_input.protected,
            "attachment_ids": ids,
            "model_id": claim.state.get("model_id"),
            "context_window_tokens": claim.state.get("context_window_tokens"),
            "session_summary": session_summary,
            "selected_context": selected_context,
            "autonomy_mode": autonomy_mode,
            "reasoning_effort": reasoning_effort,
            "slash_command": str(slash_command) if isinstance(slash_command, str) else None,
            "project_id": str(project_id) if isinstance(project_id, str) else None,
            "agent_os_bundle": agent_os_bundle,
            "memory_mode": claim.state.get("memory_mode", "auto"),
            "memory_project_id": sess_record.workspace_id if sess_record else None,
            "delta_callback": emit_delta,
            "status_callback": emit_status,
            "tool_callback": emit_tool,
            "plan_callback": emit_plan,
            "subagent_callback": emit_subagent,
            "artifact_callback": emit_artifact,
            "trace_span_callback": emit_trace_span,
            "reset_content_callback": emit_reset_content,
        }
        configure_tutor_context(context, tutor_input, self._models)

        mode = claim.state.get("mode", "tutor")
        scene: dict[str, Any] | None = None
        event: dict[str, Any] = {"runId": claim.run_id}
        handled_question = False

        handoff = await explicit_handoff(dict(context)) if claim.cursor == "accepted" else None
        if handoff is not None:
            event.update(handoff)
            state: dict[str, Any] = {"cursor": "done"}
            event_type = "assistant.message"
            handled_question = True
        elif mode == "question":
            if claim.workflow_state is not None or tutor_input.requires_tutor:
                mode = "tutor"
            else:
                solution = await self._physics.solve_question(content, operation_id)
                if solution.get("status") == "solved" or not bool(getattr(self._models, "configured", False)):
                    scene = take_verified_scene(solution)
                    event.update(solution=solution)
                    state = {"cursor": "done", "final_kind": solution.get("status")}
                    event_type = "physics.question.result"
                    handled_question = True
                else:
                    mode = "tutor"

        if handled_question:
            pass
        elif mode == "tutor":
            previous = await tutor_input.state(
                "\n".join([*selected_context_lines, *session_summary_parts]), models=self._models
            )
            graph_cursor = previous.get("cursor")
            if graph_cursor not in ("model", "tools", "answer") or (
                claim.cursor not in ("accepted", graph_cursor)
            ):
                raise _StepFailure("INVALID_WORKFLOW_CURSOR")
            cited = await require_material(context, previous)
            if cited or tutor_input.protected:
                # Only the durable, access-checked answer may contain a protected source excerpt.
                context["delta_callback"] = None
                context["trace_span_callback"] = None
                context["subagent_callback"] = None
                context["artifact_callback"] = None
                context["tool_callback"] = None
                context["plan_callback"] = None
                context["reset_content_callback"] = None
                if not tutor_input.protected:
                    context["status_callback"] = None
            if graph_cursor == "model":
                async with self._database.sessions() as db_session:
                    await RunRepository(db_session).begin_model_step(claim, operation_id)
            state = await self._graph().ainvoke(previous, context=context)
            scene = state.pop("scene_snapshot", None)
            if state.get("cursor") == "done":
                if state.get("final_kind") == "cancelled" or not isinstance(state.get("final"), str):
                    raise _StepFailure("RESPONSE_UNAVAILABLE")
                event_type = "assistant.message"
                source_refs = tool_citations(state.get("messages", []))
                elapsed_ms = (
                    int(round((time.monotonic() - started_at) * 1000)) if started_at is not None else None
                )
                final_plan = list(state.get("plan", []))
                final_subagents = list(state.get("subagents", []))
                final_artifacts = list(state.get("artifacts", []))
                final_spans = list(state.get("trace_spans", []))
                verification = state.get("verification")
                active_skills_meta = [
                    {"id": s["id"], "name": s["name"]} for s in (agent_os_bundle.get("skills") or [])
                ]
                recalled_mems_meta = [
                    {"id": m["id"], "title": m["title"], "category": m.get("category", "note")}
                    for m in (agent_os_bundle.get("memories") or [])
                ]
                event.update(
                    content=state["final"],
                    evidenceStatus=state["final_kind"],
                    citationEvidence=state.get("citation_evidence", {}),
                    citations=state.get("citations", []),
                    webCitations=state.get("web_citations", []),
                    toolTrace=state.get("tool_trace", []),
                    plan=final_plan,
                    subagents=final_subagents,
                    artifacts=final_artifacts,
                    **({"verification": verification} if isinstance(verification, dict) else {}),
                    **({"activeSkills": active_skills_meta} if active_skills_meta else {}),
                    **({"recalledMemories": recalled_mems_meta} if recalled_mems_meta else {}),
                    autonomyMode=autonomy_mode,
                    reasoningEffort=reasoning_effort,
                    **({"elapsedMs": elapsed_ms} if elapsed_ms is not None else {}),
                    sourceRefs=[
                        value.model_dump(mode="json", by_alias=True) for value in source_refs.values()
                    ],
                )
                # Persist full Observability trace record
                try:
                    tokens_in = sum(int(s.get("tokensIn") or 0) for s in final_spans)
                    tokens_out = sum(int(s.get("tokensOut") or 0) for s in final_spans)
                    private_trace = bool(source_refs) or tutor_input.protected
                    async with self._database.sessions() as trace_db:
                        await AgentOsService(trace_db).save_run_trace(
                            run_id=claim.run_id,
                            session_id=claim.session_id,
                            actor=actor,
                            model_id=claim.state.get("model_id"),
                            autonomy_mode=autonomy_mode,
                            reasoning_effort=reasoning_effort,
                            status="completed",
                            user_query="受保护的题目问答" if tutor_input.protected else content,
                            plan=[] if private_trace else final_plan,
                            spans=[
                                {
                                    k: v
                                    for k, v in s.items()
                                    if k in {"id", "kind", "status", "durationMs", "tokensIn", "tokensOut"}
                                }
                                for s in final_spans
                            ]
                            if private_trace
                            else final_spans,
                            subagents=[] if private_trace else final_subagents,
                            artifacts=[] if private_trace else final_artifacts,
                            metrics={
                                "totalDurationMs": elapsed_ms or 0,
                                "llmCalls": sum(1 for s in final_spans if s.get("kind") == "llm"),
                                "toolCalls": len(state.get("tool_trace", [])),
                                "subagentCalls": len(final_subagents),
                                "tokensIn": tokens_in,
                                "tokensOut": tokens_out,
                                "verificationStatus": (
                                    verification.get("status", "unverified")
                                    if isinstance(verification, dict)
                                    else "unverified"
                                ),
                                "verifiedPassed": (
                                    isinstance(verification, dict)
                                    and verification.get("status") == "verified"
                                    and verification.get("passed") is True
                                ),
                                "skillsMatched": len(active_skills_meta),
                                "memoryHits": len(recalled_mems_meta),
                            },
                        )
                except Exception as exc:
                    logger.debug("save_run_trace skipped: %s", exc)
            else:
                event_type = "run.progress"
        else:
            raise _StepFailure("UNSUPPORTED_IN_PROCESS_MODE")

        if not await guard.is_owner_active(actor):
            raise _StepFailure("OWNER_AUTHORIZATION_UNAVAILABLE")
        next_cursor = state.get("cursor")
        if next_cursor not in ("done", "model", "tools", "answer"):
            raise _StepFailure("INVALID_WORKFLOW_CURSOR")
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

        async with self._database.sessions() as db_session:
            await RunRepository(db_session).commit_step(
                run_id=claim.run_id,
                worker_id=self._instance_id,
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
        return terminal is not None

    async def _maybe_compact(self, claim: ClaimedRun) -> None:
        trigger = self._settings.compaction_trigger_messages
        keep = self._settings.compaction_keep_recent
        actor = Actor.model_validate(
            {
                "account_id": claim.account_id,
                "owner_key": claim.owner_key,
                "school_id": claim.school_id,
                "username": claim.owner_key.rsplit(":", 1)[-1],
                "role": claim.role,
            }
        )
        async with self._database.sessions() as db_session:
            sess = await db_session.scalar(
                select(AgentSession).where(
                    AgentSession.id == claim.session_id, AgentSession.account_id == claim.account_id
                )
            )
            if sess is None:
                return
            rows = list(
                (
                    await db_session.scalars(
                        select(AgentEvent)
                        .where(
                            AgentEvent.session_id == claim.session_id,
                            AgentEvent.account_id == claim.account_id,
                            AgentEvent.seq > sess.compacted_up_to_seq,
                            AgentEvent.event_type.in_(("user.message", "assistant.message")),
                            visible_event(),
                        )
                        .order_by(AgentEvent.seq)
                    )
                ).all()
            )
            if len(rows) < trigger:
                return
            older = rows[: max(0, len(rows) - keep)]
            turns: list[tuple[str, str]] = []
            pending_q: str | None = None
            last_seq = sess.compacted_up_to_seq
            for ev in older:
                text = ev.payload.get("content")
                if not isinstance(text, str):
                    continue
                last_seq = ev.seq
                if (
                    ev.payload.get("sourceRefs")
                    or ev.payload.get("attachments")
                    or ev.payload.get("problemRef")
                ):
                    pending_q = None
                    continue
                if ev.event_type == "user.message":
                    pending_q = text
                elif ev.event_type == "assistant.message" and pending_q is not None:
                    turns.append((pending_q, text))
                    pending_q = None
            if not turns:
                return
            summary = build_compaction_summary(turns, prior_summary=sess.compaction_summary)
            timeline_revision = sess.timeline_revision
        async with self._database.sessions() as db_session:
            await RunRepository(db_session).save_compaction(
                actor, claim.session_id, summary, last_seq, timeline_revision=timeline_revision,
            )


class _StepFailure(Exception):
    pass
