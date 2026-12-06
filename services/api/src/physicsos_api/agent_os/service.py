from __future__ import annotations

import logging
import re
from datetime import UTC, datetime
from itertools import pairwise
from typing import Any
from uuid import uuid4

from sqlalchemy import Select, and_, case, delete, desc, func, or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import ColumnElement

from physicsos_api.agent_os.builtins import BUILTIN_CUSTOMIZATIONS, BUILTIN_MCP_SERVERS
from physicsos_api.agent_os.cron import describe_cron_zh, next_cron_run, validate_cron
from physicsos_api.agent_os.mcp_client import (
    call_remote_mcp_tool,
    execute_builtin_mcp_tool,
    sync_remote_mcp_tools,
    validate_mcp_endpoint,
)
from physicsos_api.agent_os.memory import MemoryResolutionError as MemoryResolutionError
from physicsos_api.agent_os.memory import (
    enabled_for,
    lock_memory_writes,
    memory_owner_active,
    operation_fingerprint,
    owned_project,
    owner_key,
    ownership,
    require_project,
)
from physicsos_api.agent_os.models import (
    AgentAutomation,
    AgentCustomization,
    AgentEvalRun,
    AgentMcpServer,
    AgentMemory,
    AgentMemoryOperation,
    AgentMemorySettings,
    AgentMemoryUse,
    AgentRunTrace,
)
from physicsos_api.conversations.timeline import published_run, visible_event
from physicsos_api.core.errors import ApiError
from physicsos_api.db.models import AgentEvent, AgentRun
from physicsos_api.schemas import Actor, RunStatus
from physicsos_api.teaching.common import as_utc

logger = logging.getLogger("physicsos.agent_os.service")
_CJK = re.compile(r"[㐀-䶿一-鿿]+")


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt is not None else None


def serialize_memory(row: AgentMemory) -> dict[str, Any]:
    return {
        "id": row.id,
        "projectId": row.project_id,
        "category": row.category,
        "title": row.title,
        "content": row.content,
        "confidence": row.confidence,
        "source": row.source,
        "pinned": row.pinned,
        "version": row.version,
        "usageCount": row.usage_count,
        "lastUsedAt": as_utc(row.last_used_at).isoformat() if row.last_used_at else None,
        "createdAt": as_utc(row.created_at).isoformat(),
        "updatedAt": as_utc(row.updated_at).isoformat(),
    }


def _memory_order() -> tuple[Any, ...]:
    return AgentMemory.pinned.desc(), AgentMemory.updated_at.desc(), AgentMemory.id


def _memory_text_matches(text: str) -> Any:
    return or_(
        AgentMemory.title.icontains(text, autoescape=True),
        AgentMemory.content.icontains(text, autoescape=True),
        AgentMemory.category.icontains(text, autoescape=True),
    )


def _visible_memories(actor: Actor) -> tuple[Any, ...]:
    return (
        *ownership(AgentMemory, actor),
        or_(AgentMemory.project_id.is_(None), owned_project(actor, AgentMemory.project_id).exists()),
    )


def _in_project(project_id: str | None) -> Any:
    global_only = AgentMemory.project_id.is_(None)
    return global_only if project_id is None else or_(global_only, AgentMemory.project_id == project_id)


def serialize_customization(row: AgentCustomization) -> dict[str, Any]:
    return {
        "id": row.id,
        "projectId": row.project_id,
        "kind": row.kind,
        "slug": row.slug,
        "name": row.name,
        "description": row.description,
        "content": row.content,
        "triggers": list(row.triggers_json or []),
        "enabled": row.enabled,
        "builtin": False,
        "createdAt": _iso(row.created_at),
        "updatedAt": _iso(row.updated_at),
    }


def serialize_mcp_server(row: AgentMcpServer) -> dict[str, Any]:
    masked_headers = {k: "••••••" for k in (row.headers_json or {})}
    return {
        "id": row.id,
        "name": row.name,
        "description": row.description,
        "transport": row.transport,
        "endpointUrl": row.endpoint_url,
        "headerKeys": list(masked_headers.keys()),
        "enabled": row.enabled,
        "status": row.status,
        "builtin": False,
        "tools": list(row.tools_cache_json or []),
        "lastSyncedAt": _iso(row.last_synced_at),
        "lastError": row.last_error,
        "createdAt": _iso(row.created_at),
        "updatedAt": _iso(row.updated_at),
    }


_AUTOMATION_STATUS_LABELS = {
    RunStatus.QUEUED: "已排队",
    RunStatus.RUNNING: "运行中",
    RunStatus.WAITING: "等待继续处理",
    RunStatus.COMPLETED: "已完成",
    RunStatus.CANCELLED: "已取消",
    RunStatus.FAILED: "运行失败",
    RunStatus.INTERRUPTED: "已中断",
}


def _automation_with_run() -> Select[tuple[AgentAutomation, str | None, str | None, bool]]:
    # The first prompt belongs to the dispatch. Follow-ups and chat retries do not change its outcome.
    return (
        select(AgentAutomation, AgentRun.status, AgentRun.error_code, published_run())
        .outerjoin(AgentEvent, and_(
            AgentEvent.session_id == AgentAutomation.last_session_id,
            AgentEvent.account_id == AgentAutomation.account_id,
            AgentEvent.seq == 1,
            AgentEvent.event_type == "user.message",
        ))
        .outerjoin(AgentRun, and_(
            AgentRun.id == AgentEvent.run_id,
            AgentRun.session_id == AgentEvent.session_id,
            AgentRun.account_id == AgentAutomation.account_id,
            AgentRun.owner_key == AgentAutomation.owner_key,
            AgentRun.school_id == AgentAutomation.school_id,
            AgentRun.request_id.startswith("auto-"),
        ))
    )


def serialize_automation(
    row: AgentAutomation, status: str | None = None, error_code: str | None = None, has_answer: bool = False,
) -> dict[str, Any]:
    summary = _AUTOMATION_STATUS_LABELS.get(status, row.last_summary)
    session_id = row.last_session_id
    if status is None and session_id and row.last_status in {RunStatus.QUEUED, RunStatus.RUNNING}:
        status, summary, session_id = "unavailable", "结果会话已不可用", None
    elif status == RunStatus.COMPLETED and not has_answer:
        status, summary, session_id = "unavailable", "当前会话中没有可查看的结果", None
    elif status == RunStatus.FAILED:
        summary = {
            "OWNER_AUTHORIZATION_UNAVAILABLE": "运行失败：账号授权校验未通过",
            "AUTOMATION_STUDY_OUTPUT_UNAVAILABLE": "运行失败：未生成可发布的练习回复",
            "MODEL_LENGTH": "运行失败：模型达到输出上限，未生成完整回复",
            "MODEL_ROUTE_UNAVAILABLE": "运行失败：没有符合任务要求的模型线路",
            "MODEL_CONNECTION_NOT_ESTABLISHED": "运行失败：未能连到模型，当前请求未发送",
            "MODEL_OUTCOME_UNKNOWN": "结果未知：模型未返回确认结果，系统未自动重发",
        }.get(error_code, summary)
    return {
        "id": row.id,
        "projectId": row.project_id,
        "name": row.name,
        "description": row.description,
        "cronExpr": row.cron_expr,
        "scheduleLabel": f"{describe_cron_zh(row.cron_expr)} UTC",
        "prompt": row.prompt,
        "autonomyMode": row.autonomy_mode,
        "modelId": row.model_id,
        "enabled": row.enabled,
        "nextRunAt": _iso(row.next_run_at),
        "lastRunAt": _iso(row.last_run_at),
        "lastStatus": status if status is not None else row.last_status,
        "lastSessionId": session_id,
        "lastSummary": summary,
        "runCount": row.run_count,
        "createdAt": _iso(row.created_at),
        "updatedAt": _iso(row.updated_at),
    }


def serialize_trace(row: AgentRunTrace, *, include_spans: bool = True) -> dict[str, Any]:
    data: dict[str, Any] = {
        "id": row.id,
        "runId": row.id,
        "sessionId": row.session_id,
        "modelId": row.model_id,
        "autonomyMode": row.autonomy_mode,
        "reasoningEffort": row.reasoning_effort,
        "status": row.status,
        "userQuery": row.user_query,
        "plan": list(row.plan_json or []),
        "subagents": list(row.subagents_json or []),
        "artifacts": list(row.artifacts_json or []),
        "metrics": dict(row.metrics_json or {}),
        "createdAt": _iso(row.created_at),
        "updatedAt": _iso(row.updated_at),
    }
    if include_spans:
        data["spans"] = list(row.spans_json or [])
    return data


def _visible_trace() -> ColumnElement[bool]:
    # A trace can contain computation from the suffix even when its original prompt survives.
    # Visual job events also reference the run, but their later progress is not part of its trace.
    return ~(
        select(1)
        .where(
            AgentEvent.session_id == AgentRunTrace.session_id,
            AgentEvent.account_id == AgentRunTrace.account_id,
            AgentEvent.run_id == AgentRunTrace.id,
            AgentEvent.event_type != "visualization.job",
            ~visible_event(),
        )
        .correlate_except(AgentEvent)
        .exists()
    )


def serialize_eval_run(row: AgentEvalRun) -> dict[str, Any]:
    return {
        "id": row.id,
        "suiteName": row.suite_name,
        "modelId": row.model_id,
        "status": row.status,
        "totalCases": row.total_cases,
        "passedCases": row.passed_cases,
        "avgScore": row.avg_score,
        "avgLatencyMs": row.avg_latency_ms,
        "cases": list(row.cases_json or []),
        "createdAt": _iso(row.created_at),
        "completedAt": _iso(row.completed_at),
    }


class AgentOsService:
    """Cohesive persistence + runtime orchestration layer for PhysicsOS Agent OS."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    # ---------------- Memory ----------------
    async def _lock_memory_owner(self, actor: Actor) -> None:
        sqlite = self._session.get_bind().dialect.name == "sqlite"
        if sqlite:
            await lock_memory_writes(self._session, actor)
        if not await memory_owner_active(self._session, actor, lock=True):
            raise MemoryResolutionError(status=403)
        if not sqlite:
            await lock_memory_writes(self._session, actor)

    async def memory_enabled(self, actor: Actor) -> bool:
        return await memory_owner_active(self._session, actor) and bool(
            await self._session.scalar(select(enabled_for(actor)))
        )

    async def set_memory_enabled(self, actor: Actor, enabled: bool) -> bool:
        await self._lock_memory_owner(actor)
        settings = await self._session.get(AgentMemorySettings, owner_key(actor), populate_existing=True)
        if settings is None:
            self._session.add(
                AgentMemorySettings(
                    account_id=actor.account_id,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    enabled=enabled,
                )
            )
        else:
            settings.enabled = enabled
        await self._session.commit()
        return enabled

    async def _require_memory_enabled(self, actor: Actor) -> None:
        if not await self._session.scalar(select(enabled_for(actor))):
            raise MemoryResolutionError("MEMORY_DISABLED", message="agent memory is disabled")

    async def _agent_memory_scope(
        self, actor: Actor, project_id: str | None, *, lock: bool = False
    ) -> tuple[Any, ...]:
        if lock:
            await self._lock_memory_owner(actor)
        elif not await memory_owner_active(self._session, actor):
            raise MemoryResolutionError()
        await self._require_memory_enabled(actor)
        await require_project(self._session, actor, project_id, lock=lock)
        # Recheck settings/project existence in the same snapshot as the memories on unlocked reads.
        scope = (*ownership(AgentMemory, actor), _in_project(project_id), enabled_for(actor))
        from physicsos_api.conversations.timeline import published_run
        from physicsos_api.db.models import AgentRun

        origin = select(1).where(
            AgentRun.id == AgentMemory.origin_run_id, *ownership(AgentRun, actor),
            AgentRun.status == "completed", published_run(AgentRun),
        ).correlate(AgentMemory).exists()
        scope += (or_(AgentMemory.origin_run_id.is_(None), origin),)
        if project_id is not None:
            scope += (owned_project(actor, project_id).exists(),)
        return scope

    async def list_memories(
        self, actor: Actor, *, project_id: str | None = None, query: str = "", limit: int = 80
    ) -> list[dict[str, Any]]:
        if not await memory_owner_active(self._session, actor):
            return []
        stmt = select(AgentMemory).where(*_visible_memories(actor)).execution_options(populate_existing=True)
        # The unfiltered management list includes all owned projects. Agent recall does not.
        if project_id is not None:
            await require_project(self._session, actor, project_id)
            stmt = stmt.where(_in_project(project_id), owned_project(actor, project_id).exists())
        if q := query.strip():
            stmt = stmt.where(_memory_text_matches(q))
        rows = await self._session.scalars(stmt.order_by(*_memory_order()).limit(max(0, limit)))
        return [serialize_memory(row) for row in rows]

    async def _memory_by_id(self, actor: Actor, memory_id: str) -> AgentMemory | None:
        row = await self._session.scalar(
            select(AgentMemory)
            .where(AgentMemory.id == memory_id, *_visible_memories(actor))
            .execution_options(populate_existing=True)
        )
        if row is not None:
            await require_project(self._session, actor, row.project_id, lock=True)
        return row

    async def _operation_replay(
        self, actor: Actor, fingerprint: tuple[str, str] | None
    ) -> AgentMemoryOperation | None:
        if fingerprint is None:
            return None
        receipt = await self._session.get(AgentMemoryOperation, (*owner_key(actor), fingerprint[0]))
        if receipt is not None and receipt.input_sha256 != fingerprint[1]:
            raise MemoryResolutionError("MEMORY_OPERATION_CONFLICT", message="operationId already used")
        return receipt

    def _save_operation(self, actor: Actor, fingerprint: tuple[str, str] | None, memory_id: str) -> None:
        if fingerprint is not None:
            self._session.add(
                AgentMemoryOperation(
                    account_id=actor.account_id,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    operation_key=fingerprint[0],
                    input_sha256=fingerprint[1],
                    memory_id=memory_id,
                )
            )

    async def _finish_memory_write(self, commit: bool) -> None:
        if commit:
            await self._session.commit()
        else:
            await self._session.flush()

    @staticmethod
    def _check_memory_version(row: AgentMemory, expected_version: int | None) -> None:
        if expected_version is not None and row.version != expected_version:
            raise ApiError("MEMORY_VERSION_CONFLICT", 409, "memory version changed")

    async def create_memory(
        self,
        actor: Actor,
        *,
        title: str,
        content: str,
        category: str = "note",
        project_id: str | None = None,
        pinned: bool = False,
        source: str = "user",
        confidence: float = 0.95,
        origin_run_id: str | None = None,
        operation_id: str | None = None,
        commit: bool = True,
    ) -> dict[str, Any]:
        await self._lock_memory_owner(actor)
        if source != "user":
            await self._require_memory_enabled(actor)
        fingerprint = operation_fingerprint(
            actor,
            operation_id,
            "create",
            {
                "title": title,
                "content": content,
                "category": category,
                "project_id": project_id,
                "pinned": pinned,
                "source": source,
                "confidence": confidence,
                **({"origin_run_id": origin_run_id} if origin_run_id is not None else {}),
            },
        )
        replay = await self._operation_replay(actor, fingerprint)
        await require_project(self._session, actor, project_id, lock=True)
        if replay is not None:
            prior = await self._memory_by_id(actor, replay.memory_id)
            if prior is None:
                raise MemoryResolutionError(status=404, message="memory not found")
            result = serialize_memory(prior)
            await self._finish_memory_write(commit)
            return result
        row = AgentMemory(
            id=f"mem-{uuid4().hex}",
            account_id=actor.account_id,
            owner_key=actor.owner_key,
            school_id=actor.school_id,
            project_id=project_id,
            category=category[:40] or "note",
            title=title.strip()[:200],
            content=content.strip()[:4000],
            confidence=max(0.0, min(1.0, float(confidence))),
            source=source[:32],
            origin_run_id=origin_run_id,
            pinned=bool(pinned),
        )
        self._session.add(row)
        self._save_operation(actor, fingerprint, row.id)
        await self._session.flush()
        result = serialize_memory(row)
        if commit:
            await self._session.commit()
        return result

    async def update_memory(
        self,
        actor: Actor,
        memory_id: str,
        fields: dict[str, Any],
        *,
        operation_id: str | None = None,
        expected_version: int | None = None,
        commit: bool = True,
    ) -> dict[str, Any] | None:
        await self._lock_memory_owner(actor)
        changes = {
            key: fields[key]
            for key in ("title", "content", "category", "pinned", "project_id", "confidence")
            if key in fields
        }
        fingerprint = operation_fingerprint(
            actor,
            operation_id,
            "update",
            {
                "id": memory_id,
                "fields": changes,
                "expected_version": expected_version,
            },
        )
        replay = await self._operation_replay(actor, fingerprint)
        row = await self._memory_by_id(actor, memory_id)
        if row is None:
            return None
        if replay is None:
            self._check_memory_version(row, expected_version)
            await require_project(self._session, actor, changes.get("project_id"), lock=True)
            for key, value in changes.items():
                if value is not None or key == "project_id":
                    setattr(row, key, value)
            row.version += 1
            row.updated_at = datetime.now(UTC)
            self._save_operation(actor, fingerprint, row.id)
        result = serialize_memory(row)
        await self._finish_memory_write(commit)
        return result

    async def delete_memory(
        self,
        actor: Actor,
        memory_id: str,
        *,
        operation_id: str | None = None,
        expected_version: int | None = None,
        commit: bool = True,
    ) -> bool:
        await self._lock_memory_owner(actor)
        fingerprint = operation_fingerprint(
            actor,
            operation_id,
            "delete",
            {
                "id": memory_id,
                "expected_version": expected_version,
            },
        )
        if await self._operation_replay(actor, fingerprint) is None:
            row = await self._memory_by_id(actor, memory_id)
            if row is None:
                return False
            self._check_memory_version(row, expected_version)
            await self._session.execute(
                delete(AgentMemoryUse).where(
                    *ownership(AgentMemoryUse, actor), AgentMemoryUse.memory_id == memory_id
                )
            )
            await self._session.delete(row)
            self._save_operation(actor, fingerprint, memory_id)
        await self._finish_memory_write(commit)
        return True

    async def recall_relevant_memories(
        self, actor: Actor, query: str, *, project_id: str | None = None, limit: int = 5,
        include_weak_points: bool = False,
    ) -> list[dict[str, Any]]:
        try:
            criteria = await self._agent_memory_scope(actor, project_id)
        except MemoryResolutionError:
            return []
        query = query[:2048].lower()
        tokens = list(dict.fromkeys(re.findall(r"[^\W_]{2,}", _CJK.sub(" ", query))))[:16]
        bigrams = list(dict.fromkeys(a + b for group in _CJK.findall(query) for a, b in pairwise(group)))[:24]
        matches = [(_memory_text_matches(text), 3) for text in tokens]
        matches.extend((_memory_text_matches(text), 2) for text in bigrams)
        if include_weak_points:
            matches.append((AgentMemory.category == "weak_point", 2))
        pinned = AgentMemory.pinned.is_(True)
        score: ColumnElement[int] = case((pinned, 4), else_=0)
        if project_id is not None:
            score += case((AgentMemory.project_id == project_id, 2), else_=0)
        for match, weight in matches:
            score += case((match, weight), else_=0)
        rows = await self._session.scalars(
            select(AgentMemory)
            .where(*criteria, or_(pinned, *(match for match, _ in matches)))
            .order_by(score.desc(), *_memory_order())
            .limit(max(0, limit))
            .execution_options(populate_existing=True)
        )
        return [serialize_memory(row) for row in rows]

    async def resolve_current_memory(
        self, actor: Actor, memory_id: str, *, project_id: str | None = None
    ) -> dict[str, Any]:
        criteria = await self._agent_memory_scope(actor, project_id)
        row = await self._session.scalar(
            select(AgentMemory)
            .where(*criteria, AgentMemory.id == memory_id)
            .execution_options(populate_existing=True)
        )
        if row is None:
            raise MemoryResolutionError()
        return serialize_memory(row)

    async def _resolve_memory_rows(
        self, actor: Actor, refs: list[tuple[str, int]], *, project_id: str | None, lock: bool
    ) -> list[AgentMemory]:
        criteria = await self._agent_memory_scope(actor, project_id, lock=lock)
        if not refs:
            return []
        if any(
            not isinstance(ref, tuple)
            or len(ref) != 2
            or not isinstance(ref[0], str)
            or type(ref[1]) is not int
            or ref[1] < 1
            for ref in refs
        ):
            raise MemoryResolutionError()
        stmt = (
            select(AgentMemory)
            .where(*criteria, AgentMemory.id.in_({memory_id for memory_id, _ in refs}))
            .order_by(AgentMemory.id)
            .execution_options(populate_existing=True)
        )
        if lock:
            stmt = stmt.with_for_update(of=AgentMemory)
        rows = {row.id: row for row in await self._session.scalars(stmt)}
        if any(memory_id not in rows or rows[memory_id].version != version for memory_id, version in refs):
            raise MemoryResolutionError()
        return [rows[memory_id] for memory_id, _ in refs]

    async def resolve_memories(
        self, actor: Actor, refs: list[tuple[str, int]], *, project_id: str | None = None, lock: bool = False
    ) -> list[dict[str, Any]]:
        rows = await self._resolve_memory_rows(actor, refs, project_id=project_id, lock=lock)
        return [serialize_memory(row) for row in rows]

    async def record_memory_use(
        self, actor: Actor, run_id: str, refs: list[tuple[str, int]], *, project_id: str | None = None
    ) -> None:
        """Count consumed revisions in the caller-owned publication transaction."""
        if not refs:
            return
        resolved = await self._resolve_memory_rows(actor, refs, project_id=project_id, lock=True)
        rows = {row.id: row for row in resolved}.values()
        versions = tuple_(AgentMemoryUse.memory_id, AgentMemoryUse.version)
        receipt_query = select(AgentMemoryUse.memory_id, AgentMemoryUse.version).where(
            *ownership(AgentMemoryUse, actor),
            AgentMemoryUse.run_id == run_id,
            versions.in_([(row.id, row.version) for row in rows]),
        )
        used = {(memory_id, version) for memory_id, version in await self._session.execute(receipt_query)}
        now = datetime.now(UTC)
        for row in rows:
            if (row.id, row.version) in used:
                continue
            self._session.add(
                AgentMemoryUse(
                    account_id=actor.account_id,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    run_id=run_id,
                    memory_id=row.id,
                    version=row.version,
                )
            )
            row.usage_count += 1
            row.last_used_at = now
        await self._session.flush()

    # ---------------- Customizations (Skills / Rules / Prompts / Subagents) ----------------
    async def list_customizations(
        self, actor: Actor, *, kind: str | None = None
    ) -> list[dict[str, Any]]:
        stmt = (
            select(AgentCustomization)
            .where(AgentCustomization.account_id == actor.account_id)
            .order_by(desc(AgentCustomization.updated_at))
        )
        if kind:
            stmt = stmt.where(AgentCustomization.kind == kind)
        custom_rows = list((await self._session.execute(stmt)).scalars().all())
        by_key: dict[tuple[str, str], dict[str, Any]] = {}
        # Start with built-ins so every user has full Skills / Rules / Subagents out of the box
        for b in BUILTIN_CUSTOMIZATIONS:
            if kind and b["kind"] != kind:
                continue
            by_key[(b["kind"], b["slug"])] = dict(b)
        # Overlay user-created or user-overridden customizations
        for row in custom_rows:
            item = serialize_customization(row)
            key = (row.kind, row.slug)
            if key in by_key:
                item["overridesBuiltin"] = True
            by_key[key] = item
        return list(by_key.values())

    async def upsert_customization(
        self,
        actor: Actor,
        *,
        kind: str,
        slug: str,
        name: str,
        description: str,
        content: str,
        triggers: list[str] | None = None,
        enabled: bool = True,
        project_id: str | None = None,
    ) -> dict[str, Any]:
        stmt = select(AgentCustomization).where(
            AgentCustomization.account_id == actor.account_id,
            AgentCustomization.kind == kind,
            AgentCustomization.slug == slug,
        )
        existing = (await self._session.execute(stmt)).scalar_one_or_none()
        if existing is not None:
            existing.name = name.strip()[:200]
            existing.description = description.strip()[:600]
            existing.content = content.strip()[:12000]
            existing.triggers_json = [str(t).strip()[:40] for t in (triggers or []) if str(t).strip()][:16]
            existing.enabled = bool(enabled)
            existing.project_id = project_id
            existing.updated_at = datetime.now(UTC)
            await self._session.commit()
            await self._session.refresh(existing)
            return serialize_customization(existing)

        row = AgentCustomization(
            id=f"cust-{uuid4().hex[:12]}",
            account_id=actor.account_id,
            owner_key=actor.owner_key,
            school_id=actor.school_id,
            project_id=project_id,
            kind=kind,
            slug=slug.strip()[:120],
            name=name.strip()[:200],
            description=description.strip()[:600],
            content=content.strip()[:12000],
            triggers_json=[str(t).strip()[:40] for t in (triggers or []) if str(t).strip()][:16],
            enabled=bool(enabled),
        )
        self._session.add(row)
        await self._session.commit()
        await self._session.refresh(row)
        return serialize_customization(row)

    async def delete_customization(self, actor: Actor, cust_id: str) -> bool:
        row = await self._session.get(AgentCustomization, cust_id)
        if row is None or row.account_id != actor.account_id:
            return False
        await self._session.delete(row)
        await self._session.commit()
        return True

    # ---------------- MCP Servers ----------------
    async def list_mcp_servers(self, actor: Actor) -> list[dict[str, Any]]:
        stmt = (
            select(AgentMcpServer)
            .where(AgentMcpServer.account_id == actor.account_id)
            .order_by(desc(AgentMcpServer.updated_at))
        )
        rows = list((await self._session.execute(stmt)).scalars().all())
        out: list[dict[str, Any]] = [dict(b) for b in BUILTIN_MCP_SERVERS]
        for row in rows:
            out.append(serialize_mcp_server(row))
        return out

    async def create_mcp_server(
        self,
        actor: Actor,
        *,
        name: str,
        endpoint_url: str,
        description: str = "",
        headers: dict[str, str] | None = None,
        enabled: bool = True,
    ) -> dict[str, Any]:
        validated_url = validate_mcp_endpoint(endpoint_url)
        row = AgentMcpServer(
            id=f"mcp-{uuid4().hex[:12]}",
            account_id=actor.account_id,
            owner_key=actor.owner_key,
            school_id=actor.school_id,
            name=name.strip()[:120],
            description=description.strip()[:600],
            transport="http_jsonrpc",
            endpoint_url=validated_url,
            headers_json={str(k): str(v) for k, v in (headers or {}).items() if str(k).strip()},
            enabled=bool(enabled),
            status="disconnected",
            tools_cache_json=[],
        )
        self._session.add(row)
        await self._session.commit()
        await self._session.refresh(row)
        return serialize_mcp_server(row)

    async def update_mcp_server(
        self, actor: Actor, server_id: str, fields: dict[str, Any]
    ) -> dict[str, Any] | None:
        row = await self._session.get(AgentMcpServer, server_id)
        if row is None or row.account_id != actor.account_id:
            return None
        if "endpoint_url" in fields and fields["endpoint_url"] is not None:
            row.endpoint_url = validate_mcp_endpoint(str(fields["endpoint_url"]))
        for key in ("name", "description", "enabled"):
            if key in fields and fields[key] is not None:
                setattr(row, key, fields[key])
        if "headers" in fields and isinstance(fields["headers"], dict):
            row.headers_json = {str(k): str(v) for k, v in fields["headers"].items() if str(k).strip()}
        row.updated_at = datetime.now(UTC)
        await self._session.commit()
        await self._session.refresh(row)
        return serialize_mcp_server(row)

    async def delete_mcp_server(self, actor: Actor, server_id: str) -> bool:
        row = await self._session.get(AgentMcpServer, server_id)
        if row is None or row.account_id != actor.account_id:
            return False
        await self._session.delete(row)
        await self._session.commit()
        return True

    async def sync_mcp_server(self, actor: Actor, server_id: str) -> dict[str, Any] | None:
        # Handle built-in virtual MCP servers directly
        for b in BUILTIN_MCP_SERVERS:
            if b["id"] == server_id:
                return {**b, "lastSyncedAt": datetime.now(UTC).isoformat(), "status": "connected"}
        row = await self._session.get(AgentMcpServer, server_id)
        if row is None or row.account_id != actor.account_id:
            return None
        try:
            tools = await sync_remote_mcp_tools(row.endpoint_url, row.headers_json)
            row.tools_cache_json = tools
            row.status = "connected"
            row.last_error = None
            row.last_synced_at = datetime.now(UTC)
        except Exception as exc:
            row.status = "error"
            row.last_error = str(exc)[:600]
            row.last_synced_at = datetime.now(UTC)
        await self._session.commit()
        await self._session.refresh(row)
        return serialize_mcp_server(row)

    async def invoke_mcp_tool(
        self, actor: Actor, server_name: str, tool_name: str, arguments: dict[str, Any]
    ) -> dict[str, Any]:
        for b in BUILTIN_MCP_SERVERS:
            if b["name"] == server_name or b["id"] == server_name:
                if b["name"] == "physicsos.visualization":
                    return {"ok": False, "error": "此工具只接受已鉴权的对话回合；请从主对话派工。"}
                if not any(t["name"] == tool_name for t in b["tools"]):
                    return {"ok": False, "error": "该服务未声明此工具。"}
                return await execute_builtin_mcp_tool(tool_name, arguments)
        stmt = select(AgentMcpServer).where(
            AgentMcpServer.account_id == actor.account_id,
            AgentMcpServer.name == server_name,
            AgentMcpServer.enabled.is_(True),
        )
        row = (await self._session.execute(stmt)).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": f"未找到已启用的 MCP 服务：{server_name}"}
        return await call_remote_mcp_tool(row.endpoint_url, tool_name, arguments, row.headers_json)

    # ---------------- Automations ----------------
    async def list_automations(self, actor: Actor) -> list[dict[str, Any]]:
        stmt = (
            _automation_with_run()
            .where(*ownership(AgentAutomation, actor))
            .order_by(desc(AgentAutomation.updated_at))
        )
        return [serialize_automation(*result) for result in await self._session.execute(stmt)]

    async def create_automation(
        self,
        actor: Actor,
        *,
        name: str,
        prompt: str,
        cron_expr: str = "0 20 * * *",
        description: str = "",
        project_id: str | None = None,
        autonomy_mode: str = "auto",
        model_id: str | None = None,
        enabled: bool = True,
    ) -> dict[str, Any]:
        validate_cron(cron_expr)
        nxt = next_cron_run(cron_expr) if enabled else None
        row = AgentAutomation(
            id=f"auto-{uuid4().hex[:12]}",
            account_id=actor.account_id,
            owner_key=actor.owner_key,
            school_id=actor.school_id,
            project_id=project_id,
            name=name.strip()[:200],
            description=description.strip()[:600],
            cron_expr=cron_expr.strip(),
            prompt=prompt.strip()[:8000],
            autonomy_mode=autonomy_mode if autonomy_mode in {"auto", "plan", "turbo", "fast"} else "auto",
            model_id=model_id,
            enabled=bool(enabled),
            next_run_at=nxt,
        )
        self._session.add(row)
        await self._session.commit()
        await self._session.refresh(row)
        return serialize_automation(row)

    async def update_automation(
        self, actor: Actor, automation_id: str, fields: dict[str, Any]
    ) -> dict[str, Any] | None:
        row = await self._session.scalar(select(AgentAutomation).where(
            AgentAutomation.id == automation_id, *ownership(AgentAutomation, actor),
        ).with_for_update())
        if row is None:
            return None
        previous_schedule = row.enabled, row.cron_expr
        if "cron_expr" in fields and fields["cron_expr"] is not None:
            validate_cron(str(fields["cron_expr"]))
            row.cron_expr = str(fields["cron_expr"]).strip()
        for key in ("name", "description", "prompt", "autonomy_mode", "enabled"):
            if key in fields and fields[key] is not None:
                setattr(row, key, fields[key])
        for key in ("project_id", "model_id"):
            if key in fields:
                setattr(row, key, fields[key])
        if (row.enabled, row.cron_expr) != previous_schedule:
            row.next_run_at = next_cron_run(row.cron_expr) if row.enabled else None
        row.updated_at = datetime.now(UTC)
        await self._session.commit()
        result = (await self._session.execute(
            _automation_with_run().where(AgentAutomation.id == automation_id, *ownership(AgentAutomation, actor))
            .execution_options(populate_existing=True)
        )).one_or_none()
        return serialize_automation(*result) if result is not None else None

    async def delete_automation(self, actor: Actor, automation_id: str) -> bool:
        row = await self._session.scalar(select(AgentAutomation).where(
            AgentAutomation.id == automation_id, *ownership(AgentAutomation, actor),
        ).with_for_update())
        if row is None:
            return False
        await self._session.delete(row)
        await self._session.commit()
        return True

    # ---------------- Traces (Observability) ----------------
    async def save_run_trace(
        self,
        *,
        run_id: str,
        session_id: str,
        actor: Actor,
        model_id: str | None,
        autonomy_mode: str,
        reasoning_effort: str,
        status: str,
        user_query: str,
        plan: list[dict[str, Any]],
        spans: list[dict[str, Any]],
        subagents: list[dict[str, Any]],
        artifacts: list[dict[str, Any]],
        metrics: dict[str, Any],
    ) -> dict[str, Any]:
        existing = await self._session.get(AgentRunTrace, run_id)
        if existing is None:
            row = AgentRunTrace(
                id=run_id,
                session_id=session_id,
                account_id=actor.account_id,
                owner_key=actor.owner_key,
                model_id=model_id,
                autonomy_mode=autonomy_mode,
                reasoning_effort=reasoning_effort,
                status=status,
                user_query=user_query[:2000],
                plan_json=plan,
                spans_json=spans,
                subagents_json=subagents,
                artifacts_json=artifacts,
                metrics_json=metrics,
            )
            self._session.add(row)
            await self._session.commit()
            await self._session.refresh(row)
            return serialize_trace(row)
        existing.status = status
        existing.plan_json = plan
        existing.spans_json = spans
        existing.subagents_json = subagents
        existing.artifacts_json = artifacts
        existing.metrics_json = metrics
        existing.updated_at = datetime.now(UTC)
        await self._session.commit()
        await self._session.refresh(existing)
        return serialize_trace(existing)

    async def list_traces(
        self, actor: Actor, *, session_id: str | None = None, limit: int = 30
    ) -> list[dict[str, Any]]:
        stmt = (
            select(AgentRunTrace)
            .where(AgentRunTrace.account_id == actor.account_id, _visible_trace())
            .order_by(desc(AgentRunTrace.created_at))
            .limit(limit)
        )
        if session_id:
            stmt = stmt.where(AgentRunTrace.session_id == session_id)
        rows = list((await self._session.execute(stmt)).scalars().all())
        return [serialize_trace(r, include_spans=True) for r in rows]

    async def get_trace(self, actor: Actor, run_id: str) -> dict[str, Any] | None:
        row = await self._session.scalar(
            select(AgentRunTrace).where(
                AgentRunTrace.id == run_id,
                AgentRunTrace.account_id == actor.account_id,
                _visible_trace(),
            )
        )
        if row is None:
            return None
        return serialize_trace(row, include_spans=True)

    # ---------------- Context Engineering Bundle ----------------
    async def assemble_context_bundle(
        self,
        actor: Actor,
        *,
        query: str,
        project_id: str | None = None,
        active_skill_ids: tuple[str, ...] = (),
        include_memories: bool = True,
        memory_project_id: str | None = None,
    ) -> dict[str, Any]:
        """Dynamically assemble Rules, matched Skills, recalled Memories, and enabled MCP tools."""
        all_customs = await self.list_customizations(actor)
        active_rules: list[dict[str, Any]] = []
        matched_skills: list[dict[str, Any]] = []
        subagent_prompts: dict[str, str] = {}
        q_lower = query.lower()

        for item in all_customs:
            if not item.get("enabled", True):
                continue
            item_proj = item.get("projectId")
            if item_proj and project_id and item_proj != project_id:
                continue
            kind = item["kind"]
            if kind == "rule":
                active_rules.append(item)
            elif kind == "subagent":
                subagent_prompts[item["slug"]] = str(item["content"])
            elif kind == "skill":
                explicit = item["id"] in active_skill_ids or item["slug"] in active_skill_ids
                triggers = [str(t).lower() for t in item.get("triggers") or []]
                triggered = any(t and t in q_lower for t in triggers)
                if explicit or triggered:
                    matched_skills.append(item)

        recalled_memories = (
            await self.recall_relevant_memories(actor, query, project_id=memory_project_id, limit=5)
            if include_memories else []
        )
        mcp_servers = [s for s in await self.list_mcp_servers(actor) if s.get("enabled", True)]
        mcp_tools_summary: list[dict[str, Any]] = []
        for srv in mcp_servers:
            for t in srv.get("tools") or []:
                mcp_tools_summary.append(
                    {
                        "server": srv["name"],
                        "name": t["name"],
                        "description": t.get("description", ""),
                    }
                )

        return {
            "rules": active_rules,
            "skills": matched_skills,
            "memories": recalled_memories,
            "subagentPrompts": subagent_prompts,
            "mcpTools": mcp_tools_summary,
        }

    # ---------------- Overview Telemetry ----------------
    async def get_overview(self, actor: Actor) -> dict[str, Any]:
        customs = await self.list_customizations(actor)
        mcp_servers = await self.list_mcp_servers(actor)
        mem_count = int(
            (
                await self._session.execute(
                    select(func.count(AgentMemory.id)).where(*_visible_memories(actor))
                )
            ).scalar()
            or 0
        )
        auto_count = int(
            (
                await self._session.execute(
                    select(func.count(AgentAutomation.id)).where(
                        AgentAutomation.account_id == actor.account_id,
                        AgentAutomation.enabled.is_(True),
                    )
                )
            ).scalar()
            or 0
        )
        trace_count = int(
            (
                await self._session.execute(
                    select(func.count(AgentRunTrace.id)).where(
                        AgentRunTrace.account_id == actor.account_id, _visible_trace()
                    )
                )
            ).scalar()
            or 0
        )
        last_eval = (
            await self._session.execute(
                select(AgentEvalRun)
                .where(AgentEvalRun.account_id == actor.account_id)
                .order_by(desc(AgentEvalRun.created_at))
                .limit(1)
            )
        ).scalar_one_or_none()
        return {
            "skillsEnabled": sum(1 for c in customs if c["kind"] == "skill" and c.get("enabled")),
            "rulesEnabled": sum(1 for c in customs if c["kind"] == "rule" and c.get("enabled")),
            "subagentsEnabled": sum(1 for c in customs if c["kind"] == "subagent" and c.get("enabled")),
            "memoriesCount": mem_count,
            "mcpServersEnabled": sum(1 for s in mcp_servers if s.get("enabled")),
            "mcpToolsCount": sum(len(s.get("tools") or []) for s in mcp_servers if s.get("enabled")),
            "automationsEnabled": auto_count,
            "tracesCount": trace_count,
            "lastEval": serialize_eval_run(last_eval) if last_eval is not None else None,
        }
