from __future__ import annotations

import asyncio
import hashlib
import logging
import math
import re
import time
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

from sqlalchemy import and_, case, delete, func, insert, select, text

from physicsos_api.agent_os.models import AgentObservationDaily, AgentObservationSpan
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database

logger = logging.getLogger("physicsos.agent_os.observability")

DEFAULT_DETAIL_RETENTION_DAYS = 14
DEFAULT_AGGREGATE_RETENTION_DAYS = 90
OBSERVATION_WRITE_TIMEOUT_SECONDS = 0.5
_QUEUE_CAPACITY = 128
_MAX_BATCH_SPANS = 24

STAGES = frozenset({
    "agent_execution",
    "tool_call",
    "pi_turn",
    "condition_assessment",
    "verification",
    "compute_verification",
    "publication",
    "retrieval_embedding",
    "retrieval_lexical",
    "retrieval_vector",
    "retrieval_fusion",
    "retrieval_rerank",
    "retrieval_complete",
})
STATUSES = frozenset({"completed", "failed", "cancelled", "retrying", "skipped", "degraded"})
_ERROR_CODE = re.compile(r"[A-Z][A-Z0-9_]{0,79}\Z")
_IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/@+\-]{0,199}\Z")

_ATTRIBUTE_ENUMS: dict[str, frozenset[str]] = {
    "executor": frozenset({"worker", "in_process"}),
    "runtime": frozenset({"pi_v5", "langgraph", "pi_legacy"}),
    "toolCategory": frozenset({"knowledge", "physics", "visualization", "memory", "other"}),
    "toolName": frozenset({
        "knowledge_retrieve", "research_search_public", "research_read_public_page",
        "physics_list_experiments", "physics_calculate", "physics_python_solve",
        "physics_solve_question", "physics_describe_scene", "physics_simulate_scene",
        "physics_apply_scene_commands", "physics_verify_problem", "physics_verify_collision",
        "physics_assess_conditions", "physics_verify_claims", "agent_update_plan", "agent_save_memory",
        "agent_launch_experiment", "agent_delegate_subagent", "viz_submit", "mcp_call_tool",
    }),
    "retrievalMode": frozenset({"hybrid", "lexical", "vector"}),
    "scoreKind": frozenset({"rrf", "reranker", "none"}),
    "rerankBackend": frozenset({"remote", "local", "fallback_local", "none"}),
    "outcomeReason": frozenset({
        "empty_query", "no_published_documents", "no_lexical_terms", "no_candidates",
        "embedding_not_configured", "embedding_unavailable", "dense_query_failed",
        "rerank_disabled", "not_enough_candidates", "embedding_index_model_mismatch",
    }),
}
_ATTRIBUTE_COUNTS = frozenset({
    "queueWaitMs", "candidateCount", "resultCount", "lexicalCandidates", "vectorCandidates",
    "fusionCandidates", "rerankCandidates",
})
_ATTRIBUTE_FLAGS = frozenset({"reranked", "cached"})
_CHANNELS = frozenset({"dense", "embedding", "lexical", "rerank"})
_RANK_KEYS = frozenset({"finalRank", "fusionRank", "lexicalRank", "vectorRank"})
_SCORE_KEYS = frozenset({"finalScore", "fusionScore"})


def safe_error_code(error: BaseException | None) -> str | None:
    if error is None:
        return None
    if type(error).__name__ == "LeaseLost":
        return "RUN_LEASE_LOST"
    if type(error).__name__ == "TimeoutError":
        return "RUN_DEADLINE_EXCEEDED"
    code = getattr(error, "code", None)
    return code if isinstance(code, str) and _ERROR_CODE.fullmatch(code) else "AGENT_STEP_FAILED"


def safe_attributes(value: Mapping[str, Any] | None) -> dict[str, Any]:
    """Project internal values to a small, content-free allowlist."""
    if not isinstance(value, Mapping):
        return {}
    result: dict[str, Any] = {}
    for key, allowed in _ATTRIBUTE_ENUMS.items():
        enum_value = value.get(key)
        if isinstance(enum_value, str) and enum_value in allowed:
            result[key] = enum_value
    for key in _ATTRIBUTE_COUNTS:
        count_value = value.get(key)
        if type(count_value) is int and 0 <= count_value <= 1_000_000:
            result[key] = count_value
    for key in _ATTRIBUTE_FLAGS:
        flag_value = value.get(key)
        if type(flag_value) is bool:
            result[key] = flag_value
    channels = value.get("degradedChannels")
    if isinstance(channels, (list, tuple)):
        result["degradedChannels"] = sorted(
            {channel for channel in channels if isinstance(channel, str) and channel in _CHANNELS}
        )
    rankings = value.get("rankings")
    if isinstance(rankings, (list, tuple)):
        clean: list[dict[str, int | float]] = []
        for row in rankings[:20]:
            if not isinstance(row, Mapping):
                continue
            rank_item: dict[str, int | float] = {
                key: rank for key, rank in row.items()
                if isinstance(key, str)
                and key in _RANK_KEYS
                and type(rank) is int
                and 1 <= rank <= 1_000_000
            }
            for key, score in row.items():
                if (
                    isinstance(key, str)
                    and key in _SCORE_KEYS
                    and type(score) in (int, float)
                    and math.isfinite(score)
                    and abs(score) <= 1_000_000
                ):
                    rank_item[key] = round(float(score), 6)
            if "finalRank" in rank_item:
                clean.append(rank_item)
        if clean:
            result["rankings"] = clean
    return result


def _span_row(
    run_id: str,
    lease_epoch: int,
    item: Mapping[str, Any],
) -> dict[str, Any] | None:
    stage, status = item.get("stage"), item.get("status")
    started_at = item.get("startedAt")
    if stage not in STAGES or status not in STATUSES or not isinstance(started_at, datetime):
        return None
    if started_at.tzinfo is None:
        started_at = started_at.replace(tzinfo=UTC)
    duration = item.get("durationMs")
    if type(duration) is not int or duration < 0:
        duration = None
    attempt = item.get("attempt", 0)
    if type(attempt) is not int or attempt < 0:
        attempt = 0
    error_code = item.get("errorCode")
    if not isinstance(error_code, str) or not _ERROR_CODE.fullmatch(error_code):
        error_code = None
    invocation_id = item.get("invocationId")
    if not isinstance(invocation_id, str) or not _IDENTIFIER.fullmatch(invocation_id):
        invocation_id = uuid4().hex
    key = f"{run_id}\0{lease_epoch}\0{stage}\0{attempt}\0{invocation_id}"
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
    return {
        "id": f"obs_{digest}",
        "dedupe_key": digest,
        "run_id": run_id,
        "lease_epoch": max(0, lease_epoch),
        "attempt": attempt,
        "stage": stage,
        "status": status,
        "started_at": started_at,
        "duration_ms": duration,
        "error_code": error_code,
        "attributes_json": safe_attributes(item.get("attributes")),
    }


class ObservationWriter:
    """One bounded, best-effort writer per API or worker process."""

    def __init__(self, database: Database) -> None:
        self._database = database
        self._queue: asyncio.Queue[list[dict[str, Any]]] = asyncio.Queue(maxsize=_QUEUE_CAPACITY)
        self._task: asyncio.Task[None] | None = None
        self._last_warning: float | None = None

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._run(), name="agent-observation-writer")
            self._database.observation_writer = self

    def submit(self, run_id: str, lease_epoch: int, items: Sequence[Mapping[str, Any]]) -> None:
        try:
            if self._queue.full():
                self._warn("queue_full")
                return
            rows = [
                row for item in items[:_MAX_BATCH_SPANS]
                if (row := _span_row(run_id, lease_epoch, item)) is not None
            ]
            if rows:
                self._queue.put_nowait(rows)
        except Exception as error:
            self._warn(type(error).__name__)

    def _warn(self, reason: str) -> None:
        now = time.monotonic()
        if self._last_warning is None or now - self._last_warning >= 60:
            logger.warning("observation_write_skipped reason=%s", reason)
            self._last_warning = now

    async def _run(self) -> None:
        while True:
            rows = await self._queue.get()
            try:
                async with asyncio.timeout(OBSERVATION_WRITE_TIMEOUT_SECONDS):
                    async with self._database.sessions() as session:
                        # Do not leave a RETURNING cursor holding the SQLite write lock.
                        await session.execute(insert(AgentObservationSpan.__table__).inline(), rows)
                        await session.commit()
            except Exception as error:
                self._warn(type(error).__name__)
            finally:
                self._queue.task_done()

    async def close(self) -> None:
        if self._task is None:
            return
        if self._database.observation_writer is self:
            self._database.observation_writer = None
        try:
            async with asyncio.timeout(1):
                await self._queue.join()
        except TimeoutError:
            self._warn("shutdown_timeout")
        finally:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
            self._task = None


def enqueue_observations(
    database: Database, run_id: str, lease_epoch: int, items: Sequence[Mapping[str, Any]]
) -> None:
    # Some test/projection contexts do not own a runtime writer.
    writer: ObservationWriter | None = getattr(database, "observation_writer", None)
    if writer is not None:
        writer.submit(run_id, lease_epoch, items)


class StageOutcome:
    def __init__(self) -> None:
        self.status = "completed"
        self.error_code: str | None = None

    def fail(self, code: str) -> None:
        self.status = "failed"
        self.error_code = code if _ERROR_CODE.fullmatch(code) else "AGENT_STEP_FAILED"

    def skip(self) -> None:
        self.status = "skipped"
        self.error_code = None


@asynccontextmanager
async def observed_stage(
    database: Database,
    run_id: str,
    lease_epoch: int,
    stage: str,
    *,
    attempt: int = 0,
    attributes: Mapping[str, Any] | None = None,
) -> AsyncIterator[StageOutcome]:
    started_at = datetime.now(UTC)
    started = time.perf_counter()
    outcome = StageOutcome()
    try:
        yield outcome
    except asyncio.CancelledError:
        outcome.status = "cancelled"
        outcome.error_code = "RUN_CANCELLED"
        raise
    except Exception as error:
        outcome.status = "retrying" if type(error).__name__ == "LeaseLost" else "failed"
        outcome.error_code = safe_error_code(error)
        raise
    finally:
        duration_ms = max(0, int((time.perf_counter() - started) * 1_000))
        enqueue_observations(database, run_id, lease_epoch, [{
            "stage": stage,
            "status": outcome.status,
            "startedAt": started_at,
            "durationMs": duration_ms,
            "attempt": attempt,
            "errorCode": outcome.error_code,
            "attributes": attributes or {},
        }])


def observation_day_expression(dialect: str) -> Any:
    timestamp = AgentObservationSpan.started_at
    if dialect == "postgresql":
        return func.date(func.timezone("UTC", timestamp))
    return func.date(timestamp)


def _latency_buckets() -> dict[str, Any]:
    duration = AgentObservationSpan.duration_ms
    return {
        "unknown": func.sum(case((duration.is_(None), 1), else_=0)),
        "le_100": func.sum(case((duration <= 100, 1), else_=0)),
        "le_500": func.sum(case((and_(duration > 100, duration <= 500), 1), else_=0)),
        "le_2000": func.sum(case((and_(duration > 500, duration <= 2000), 1), else_=0)),
        "gt_2000": func.sum(case((duration > 2000, 1), else_=0)),
    }


async def aggregate_expired_observations(
    database: Database,
    *,
    detail_retention_days: int = DEFAULT_DETAIL_RETENTION_DAYS,
    aggregate_retention_days: int = DEFAULT_AGGREGATE_RETENTION_DAYS,
    now: datetime | None = None,
) -> None:
    """Roll expired detail rows into anonymous daily buckets before deleting them."""
    current = now or datetime.now(UTC)
    detail_cutoff = current - timedelta(days=detail_retention_days)
    aggregate_cutoff = (current.date() - timedelta(days=aggregate_retention_days - 1)).isoformat()
    bucket_exprs = _latency_buckets()
    async with database.sessions.begin() as session:
        dialect = session.get_bind().dialect.name
        day_expr = observation_day_expression(dialect)
        if dialect == "postgresql":
            await session.execute(text("SELECT pg_advisory_xact_lock(182367124)"))
        grouped = await session.execute(
            select(
                day_expr.label("day"),
                AgentObservationSpan.stage,
                AgentObservationSpan.status,
                func.coalesce(AgentObservationSpan.error_code, "").label("error_code"),
                func.count().label("observation_count"),
                func.coalesce(func.sum(AgentObservationSpan.duration_ms), 0).label("duration_total_ms"),
                *(expr.label(name) for name, expr in bucket_exprs.items()),
            )
            .where(AgentObservationSpan.created_at < detail_cutoff)
            .group_by(
                day_expr,
                AgentObservationSpan.stage,
                AgentObservationSpan.status,
                AgentObservationSpan.error_code,
            )
        )
        for row in grouped:
            day = row.day.isoformat() if hasattr(row.day, "isoformat") else str(row.day)
            if day < aggregate_cutoff:
                continue
            key = (day, row.stage, row.status, row.error_code)
            daily = await session.get(AgentObservationDaily, key)
            buckets = {name: int(getattr(row, name) or 0) for name in bucket_exprs}
            if daily is None:
                session.add(AgentObservationDaily(
                    day=day,
                    stage=row.stage,
                    status=row.status,
                    error_code=row.error_code,
                    count=int(row.observation_count or 0),
                    duration_total_ms=int(row.duration_total_ms or 0),
                    latency_buckets_json=buckets,
                    updated_at=current,
                ))
            else:
                daily.count += int(row.observation_count or 0)
                daily.duration_total_ms += int(row.duration_total_ms or 0)
                daily.latency_buckets_json = {
                    name: int((daily.latency_buckets_json or {}).get(name, 0)) + value
                    for name, value in buckets.items()
                }
                daily.updated_at = current
        await session.execute(
            delete(AgentObservationSpan).where(AgentObservationSpan.created_at < detail_cutoff)
        )
        await session.execute(
            delete(AgentObservationDaily).where(AgentObservationDaily.day < aggregate_cutoff)
        )


class ObservationRetentionLoop:
    def __init__(
        self,
        database: Database,
        settings: Settings,
        interval_seconds: int = 3_600,
    ) -> None:
        self._database = database
        self._detail_retention_days = settings.observation_detail_retention_days
        self._aggregate_retention_days = settings.observation_aggregate_retention_days
        self._interval = interval_seconds
        self._task: asyncio.Task[None] | None = None

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._run(), name="agent-observability-retention")

    async def _run(self) -> None:
        while True:
            await asyncio.sleep(min(self._interval, 60))
            try:
                await aggregate_expired_observations(
                    self._database,
                    detail_retention_days=self._detail_retention_days,
                    aggregate_retention_days=self._aggregate_retention_days,
                )
            except asyncio.CancelledError:
                raise
            except Exception as error:
                logger.warning("observation_retention_skipped error=%s", type(error).__name__)
            await asyncio.sleep(max(0, self._interval - min(self._interval, 60)))

    async def close(self) -> None:
        if self._task is None:
            return
        self._task.cancel()
        try:
            await self._task
        except asyncio.CancelledError:
            pass
        self._task = None
