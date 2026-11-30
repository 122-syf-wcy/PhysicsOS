from __future__ import annotations

import re
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import Field
from sqlalchemy import and_, case, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent.model_metering import read_run_metering
from physicsos_api.agent_os.models import AgentObservationDaily, AgentObservationSpan
from physicsos_api.agent_os.observability import observation_day_expression, safe_attributes
from physicsos_api.core.errors import ApiError
from physicsos_api.db.models import EMBEDDING_DIMENSIONS, AgentRun, KnowledgeChunk, KnowledgeDocument
from physicsos_api.identity.models import AuthAdminAudit
from physicsos_api.identity.provider import SESSION_COOKIE_NAME, current_actor
from physicsos_api.knowledge.access import PUBLISHED, current_chunk
from physicsos_api.schemas import Actor, StrictModel
from physicsos_api.teaching.common import as_utc, db_from, iso_utc

router = APIRouter(prefix="/physicsos/admin/observability", tags=["admin-observability"])

TelemetryState = Literal["available", "partial", "none"]


class RunSummary(StrictModel):
    run_id: str
    graph_name: str
    status: str
    error_code: str | None = None
    model_id: str | None = None
    created_at: str
    completed_at: str | None = None
    total_duration_ms: int
    queue_wait_ms: int | None = None
    telemetry_status: TelemetryState
    detail_retention_days: int


class RunPage(StrictModel):
    items: list[RunSummary]
    total: int
    page: int
    limit: int
    detail_retention_days: int


class ObservationSpanView(StrictModel):
    stage: str
    status: str
    attempt: int
    started_at: str
    duration_ms: int | None = None
    error_code: str | None = None
    attributes: dict[str, Any] = Field(default_factory=dict)


class ModelAttemptView(StrictModel):
    attempt_id: str
    role: str | None = None
    status: str
    error_code: str | None = None
    started_at: str | None = None
    elapsed_ms: int | None = None
    model_id: str | None = None
    provider: str | None = None
    route_id: str | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None
    cache_read_tokens: int | None = None
    cache_write_tokens: int | None = None
    cost_amount: str | None = None
    cost_currency: str | None = None


class RunDetail(StrictModel):
    run_id: str
    graph_name: str
    status: str
    error_code: str | None = None
    created_at: str
    completed_at: str | None = None
    total_duration_ms: int
    telemetry_status: TelemetryState
    detail_retention_days: int
    spans: list[ObservationSpanView]
    model_attempts: list[ModelAttemptView]


class DailyMetric(StrictModel):
    day: str
    stage: str
    status: str
    error_code: str | None = None
    count: int
    duration_total_ms: int
    latency_buckets: dict[str, int] = Field(default_factory=dict)


class MetricsResponse(StrictModel):
    days: int
    items: list[DailyMetric]


class IndexHealth(StrictModel):
    documents_total: int
    documents_published: int
    active_chunks: int
    embedded_chunks: int
    embedding_coverage_percent: float
    embedding_model_count: int
    vector_dimensions: int
    embedding_configured: bool
    vector_index_enabled: bool
    vector_hnsw_index_present: bool | None = None
    rerank_enabled: bool


async def _observability_reader(request: Request) -> Actor:
    if "authorization" in request.headers or not request.cookies.get(SESSION_COOKIE_NAME):
        raise ApiError("UNAUTHENTICATED", 401, "运行观测仅接受有效的平台管理员浏览器会话。")
    actor = await current_actor(request)
    if actor.role != "SUPER_ADMIN":
        raise ApiError("FORBIDDEN", 403, "仅平台超级管理员可查看运行观测。")
    return actor


ObservabilityReader = Annotated[Actor, Depends(_observability_reader)]
_SAFE_CODE = re.compile(r"[A-Z][A-Z0-9_]{0,79}\Z")
_SAFE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/@+\-]{0,199}\Z")
_SECRET_ID = re.compile(r"://|(?:^|[:/])(?:sk-|sk_|sess-|ghp_|github_pat_|eyJ[A-Za-z0-9_-]*\.)", re.I)
_SAFE_COST = re.compile(r"(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,18})?\Z")
_SAFE_ROLES = frozenset({
    "main", "visualization_present", "STUDENT", "TEACHER", "SCHOOL_ADMIN", "SUPER_ADMIN"
})


def _detail_days(request: Request) -> int:
    settings = request.app.state.settings
    return int(settings.observation_detail_retention_days)


def _audit(session: AsyncSession, actor: Actor, target: str) -> None:
    session.add(AuthAdminAudit(
        id=f"aud_obs_{secrets.token_hex(12)}",
        actor_key=actor.owner_key,
        school_id=actor.school_id,
        action="observability.read",
        target=target[:300],
        detail_json=None,
        created_at=datetime.now(UTC),
    ))


def _duration(created_at: datetime, completed_at: datetime | None) -> int:
    ended = as_utc(completed_at) if completed_at else datetime.now(UTC)
    elapsed_ms = (ended - as_utc(created_at)).total_seconds() * 1_000
    return max(0, int(elapsed_ms))


def _safe_identifier(value: Any) -> str | None:
    if isinstance(value, str) and _SAFE_ID.fullmatch(value) and not _SECRET_ID.search(value):
        return value
    return None


def _model_id(state: Any) -> str | None:
    value = state.get("model_id") if isinstance(state, dict) else None
    return _safe_identifier(value)


def _error_code(value: Any) -> str | None:
    if isinstance(value, str) and _SAFE_CODE.fullmatch(value) and not _SECRET_ID.search(value):
        return value
    return None


def _telemetry_state(stages: set[str]) -> TelemetryState:
    if not stages:
        return "none"
    if "agent_execution" not in stages or len(stages) == 1:
        return "partial"
    return "available"


def _bucket_expressions(column: Any) -> dict[str, Any]:
    return {
        "unknown": func.sum(case((column.is_(None), 1), else_=0)),
        "le_100": func.sum(case((column <= 100, 1), else_=0)),
        "le_500": func.sum(case((and_(column > 100, column <= 500), 1), else_=0)),
        "le_2000": func.sum(case((and_(column > 500, column <= 2000), 1), else_=0)),
        "gt_2000": func.sum(case((column > 2000, 1), else_=0)),
    }


@router.get("/runs", response_model=RunPage)
async def list_observed_runs(
    request: Request,
    actor: ObservabilityReader,
    run_id: Annotated[str | None, Query(alias="runId", max_length=200)] = None,
    status: Annotated[str | None, Query(max_length=24)] = None,
    model_id: Annotated[str | None, Query(alias="modelId", max_length=200)] = None,
    from_at: Annotated[datetime | None, Query(alias="fromAt")] = None,
    to_at: Annotated[datetime | None, Query(alias="toAt")] = None,
    page: Annotated[int, Query(ge=1, le=1_000)] = 1,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
) -> RunPage:
    now = datetime.now(UTC)
    retention_days = _detail_days(request)
    cutoff = now - timedelta(days=retention_days)
    lower = max(as_utc(from_at), cutoff) if from_at is not None else cutoff
    upper = as_utc(to_at) if to_at is not None else now
    if lower > upper:
        raise ApiError("BAD_REQUEST", 400, "运行时间范围无效。")
    allowed_statuses = {"queued", "running", "waiting", "completed", "failed", "cancelled", "interrupted"}
    if status is not None and status not in allowed_statuses:
        raise ApiError("BAD_REQUEST", 400, "运行状态无效。")

    async with db_from(request).sessions() as session:
        stmt = select(AgentRun).where(AgentRun.created_at >= lower, AgentRun.created_at <= upper)
        if run_id:
            if _safe_identifier(run_id) is None:
                raise ApiError("BAD_REQUEST", 400, "运行标识无效。")
            stmt = stmt.where(AgentRun.id == run_id)
        if status:
            stmt = stmt.where(AgentRun.status == status)
        if model_id:
            if not _SAFE_ID.fullmatch(model_id) or _SECRET_ID.search(model_id):
                raise ApiError("BAD_REQUEST", 400, "模型标识无效。")
            stmt = stmt.where(AgentRun.state_json["model_id"].as_string() == model_id)
        total = int(await session.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
        rows = list((await session.scalars(
            stmt.order_by(AgentRun.created_at.desc(), AgentRun.id).offset((page - 1) * limit).limit(limit)
        )).all())
        ids = [row.id for row in rows]
        span_groups: dict[str, list[AgentObservationSpan]] = {run_key: [] for run_key in ids}
        if ids:
            spans = (await session.scalars(
                select(AgentObservationSpan).where(AgentObservationSpan.run_id.in_(ids))
                .order_by(AgentObservationSpan.created_at, AgentObservationSpan.id)
            )).all()
            for span in spans:
                span_groups.setdefault(span.run_id, []).append(span)
        items: list[RunSummary] = []
        for row in rows:
            spans = span_groups.get(row.id, [])
            stage_set = {item.stage for item in spans}
            queue_wait = next((
                item.attributes_json.get("queueWaitMs") for item in spans
                if type(item.attributes_json.get("queueWaitMs")) is int
            ), None)
            items.append(RunSummary(
                run_id=row.id,
                graph_name=_safe_identifier(row.graph_name) or "unknown",
                status=str(row.status),
                error_code=_error_code(row.error_code),
                model_id=_model_id(row.state_json),
                created_at=iso_utc(row.created_at),
                completed_at=iso_utc(row.completed_at) if row.completed_at else None,
                total_duration_ms=_duration(row.created_at, row.completed_at),
                queue_wait_ms=queue_wait,
                telemetry_status=_telemetry_state(stage_set),
                detail_retention_days=retention_days,
            ))
        _audit(session, actor, "run-list")
        await session.commit()
    return RunPage(items=items, total=total, page=page, limit=limit, detail_retention_days=retention_days)


@router.get("/runs/{run_id}", response_model=RunDetail)
async def get_observed_run(run_id: str, request: Request, actor: ObservabilityReader) -> RunDetail:
    if _safe_identifier(run_id) is None:
        raise ApiError("NOT_FOUND", 404, "运行记录不存在或详细遥测已过期。")
    now = datetime.now(UTC)
    retention_days = _detail_days(request)
    cutoff = now - timedelta(days=retention_days)
    async with db_from(request).sessions() as session:
        run = await session.get(AgentRun, run_id)
        if run is None or as_utc(run.created_at) < cutoff:
            raise ApiError("NOT_FOUND", 404, "运行记录不存在或详细遥测已过期。")
        raw_spans = list((await session.scalars(
            select(AgentObservationSpan).where(
                AgentObservationSpan.run_id == run_id,
                AgentObservationSpan.created_at >= cutoff,
            ).order_by(AgentObservationSpan.started_at, AgentObservationSpan.id)
        )).all())
        spans = [ObservationSpanView(
            stage=span.stage,
            status=span.status,
            attempt=span.attempt,
            started_at=iso_utc(span.started_at),
            duration_ms=span.duration_ms,
            error_code=_error_code(span.error_code),
            attributes=safe_attributes(span.attributes_json),
        ) for span in raw_spans]
        metering = await read_run_metering(
            session,
            run_id=run.id,
            session_id=run.session_id,
            owner_key=run.owner_key,
            school_id=run.school_id,
            task_wall_ms=_duration(run.created_at, run.completed_at),
        )
        attempts: list[ModelAttemptView] = []
        for item in metering.get("attempts", []):
            if not isinstance(item, dict):
                continue
            usage_value = item.get("usage")
            usage: dict[str, Any] = usage_value if isinstance(usage_value, dict) else {}
            cost_value = item.get("cost")
            cost: dict[str, Any] = cost_value if isinstance(cost_value, dict) else {}
            model = item.get("sentModel") or item.get("responseModel") or item.get("requestedModel")
            attempt_status = item.get("status")
            attempt_id = item.get("attemptId")
            attempt_role = item.get("role")
            raw_provider = item.get("provider")
            raw_route = item.get("routeId")
            raw_cost = cost.get("amount")
            raw_currency = cost.get("currency")
            safe_attempt_id = (
                attempt_id if isinstance(attempt_id, str) and _SAFE_ID.fullmatch(attempt_id)
                and not _SECRET_ID.search(attempt_id) else "unknown"
            )
            safe_role = (
                attempt_role if isinstance(attempt_role, str) and attempt_role in _SAFE_ROLES else None
            )
            safe_provider = _safe_identifier(raw_provider)
            safe_route = _safe_identifier(raw_route)
            safe_cost = (
                raw_cost if isinstance(raw_cost, str) and _SAFE_COST.fullmatch(raw_cost) else None
            )
            safe_currency = (
                raw_currency
                if isinstance(raw_currency, str) and re.fullmatch(r"[A-Z]{3}", raw_currency)
                else None
            )
            attempts.append(ModelAttemptView(
                attempt_id=safe_attempt_id,
                role=safe_role,
                status=attempt_status if isinstance(attempt_status, str) else "unknown",
                error_code=_error_code(item.get("errorCode")),
                started_at=item.get("startedAt") if isinstance(item.get("startedAt"), str) else None,
                elapsed_ms=item.get("elapsedMs") if type(item.get("elapsedMs")) is int else None,
                model_id=(
                    model if isinstance(model, str) and _SAFE_ID.fullmatch(model)
                    and not _SECRET_ID.search(model) else None
                ),
                input_tokens=usage.get("inputTokens") if type(usage.get("inputTokens")) is int else None,
                output_tokens=usage.get("outputTokens") if type(usage.get("outputTokens")) is int else None,
                cache_read_tokens=(
                    usage.get("cacheReadTokens")
                    if type(usage.get("cacheReadTokens")) is int else None
                ),
                cache_write_tokens=(
                    usage.get("cacheWriteTokens")
                    if type(usage.get("cacheWriteTokens")) is int else None
                ),
                provider=safe_provider,
                route_id=safe_route,
                cost_amount=safe_cost,
                cost_currency=safe_currency,
            ))
        _audit(session, actor, run_id)
        await session.commit()
    return RunDetail(
        run_id=run.id,
        graph_name=_safe_identifier(run.graph_name) or "unknown",
        status=str(run.status),
        error_code=_error_code(run.error_code),
        created_at=iso_utc(run.created_at),
        completed_at=iso_utc(run.completed_at) if run.completed_at else None,
        total_duration_ms=_duration(run.created_at, run.completed_at),
        telemetry_status=_telemetry_state({item.stage for item in raw_spans}),
        detail_retention_days=retention_days,
        spans=spans,
        model_attempts=attempts,
    )


@router.get("/metrics", response_model=MetricsResponse)
async def get_observability_metrics(
    request: Request,
    actor: ObservabilityReader,
    days: Annotated[int, Query(ge=1, le=90)] = 30,
) -> MetricsResponse:
    now = datetime.now(UTC)
    first_day = (now - timedelta(days=days - 1)).date().isoformat()
    live_cutoff = now - timedelta(days=_detail_days(request))
    async with db_from(request).sessions() as session:
        daily_rows = list((await session.scalars(
            select(AgentObservationDaily).where(AgentObservationDaily.day >= first_day)
            .order_by(AgentObservationDaily.day, AgentObservationDaily.stage, AgentObservationDaily.status)
        )).all())
        live_day = observation_day_expression(session.get_bind().dialect.name)
        duration = AgentObservationSpan.duration_ms
        bucket_exprs = _bucket_expressions(duration)
        live_rows = (await session.execute(
            select(
                live_day.label("day"), AgentObservationSpan.stage, AgentObservationSpan.status,
                func.coalesce(AgentObservationSpan.error_code, "").label("error_code"),
                func.count().label("observation_count"),
                func.coalesce(func.sum(duration), 0).label("duration_total_ms"),
                *(expr.label(name) for name, expr in bucket_exprs.items()),
            ).where(
                AgentObservationSpan.created_at >= live_cutoff,
                live_day >= first_day,
            ).group_by(
                live_day,
                AgentObservationSpan.stage,
                AgentObservationSpan.status,
                AgentObservationSpan.error_code,
            )
        )).all()
        _audit(session, actor, "metrics")
        await session.commit()
    grouped: dict[tuple[str, str, str, str], dict[str, Any]] = {}

    def add_metric(
        day: str,
        stage: str,
        status: str,
        code: str,
        count: int,
        duration_ms: int,
        buckets: dict[str, int],
    ) -> None:
        key = (day, stage, status, code)
        value = grouped.setdefault(key, {"count": 0, "duration": 0, "buckets": {}})
        value["count"] += count
        value["duration"] += duration_ms
        for bucket, amount in buckets.items():
            value["buckets"][bucket] = value["buckets"].get(bucket, 0) + amount

    for row in daily_rows:
        add_metric(
            row.day, row.stage, row.status, row.error_code or "", int(row.count), int(row.duration_total_ms),
            {
                key: int(value)
                for key, value in (row.latency_buckets_json or {}).items()
            },
        )
    for live_row in live_rows:
        day = live_row.day.isoformat() if hasattr(live_row.day, "isoformat") else str(live_row.day)
        add_metric(
            day,
            live_row.stage,
            live_row.status,
            live_row.error_code or "",
            int(live_row.observation_count or 0),
            int(live_row.duration_total_ms or 0),
            {key: int(getattr(live_row, key) or 0) for key in bucket_exprs},
        )
    metrics = [
        DailyMetric(
            day=day,
            stage=stage,
            status=status,
            error_code=error_code or None,
            count=value["count"],
            duration_total_ms=value["duration"],
            latency_buckets=value["buckets"],
        )
        for (day, stage, status, error_code), value in sorted(grouped.items())
    ]
    return MetricsResponse(days=days, items=metrics)


@router.get("/index", response_model=IndexHealth)
async def get_index_health(request: Request, actor: ObservabilityReader) -> IndexHealth:
    settings = request.app.state.settings
    async with db_from(request).sessions() as session:
        total_docs = int(await session.scalar(select(func.count()).select_from(KnowledgeDocument)) or 0)
        published_docs = int(await session.scalar(
            select(func.count()).select_from(KnowledgeDocument).where(KnowledgeDocument.status == PUBLISHED)
        ) or 0)
        active_query = select(
            func.count(KnowledgeChunk.id),
            func.count(KnowledgeChunk.id).filter(KnowledgeChunk.embedding.is_not(None)),
            func.count(func.distinct(KnowledgeChunk.embedding_model)),
        ).join(KnowledgeDocument, KnowledgeDocument.id == KnowledgeChunk.document_id).where(
            KnowledgeDocument.status == PUBLISHED,
            KnowledgeDocument.active_index_generation > 0,
            current_chunk(),
        )
        active_chunks, embedded_chunks, model_count = (await session.execute(active_query)).one()
        hnsw_present: bool | None = None
        if session.get_bind().dialect.name == "postgresql":
            hnsw_present = bool(await session.scalar(text(
                "SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'physicsos_product' "
                "AND tablename = 'knowledge_chunks' AND indexdef ILIKE '%USING hnsw%')"
            )))
        _audit(session, actor, "index-health")
        await session.commit()
    active_chunks = int(active_chunks or 0)
    embedded_chunks = int(embedded_chunks or 0)
    embedding_configured = bool(
        settings.embedding_base_url
        and settings.embedding_model
        and settings.embedding_dimensions == EMBEDDING_DIMENSIONS
    )
    return IndexHealth(
        documents_total=total_docs,
        documents_published=published_docs,
        active_chunks=active_chunks,
        embedded_chunks=embedded_chunks,
        embedding_coverage_percent=round(100 * embedded_chunks / active_chunks, 2) if active_chunks else 0.0,
        embedding_model_count=int(model_count or 0),
        vector_dimensions=EMBEDDING_DIMENSIONS,
        embedding_configured=embedding_configured,
        vector_index_enabled=bool(settings.vector_index_enabled),
        vector_hnsw_index_present=hnsw_present,
        rerank_enabled=bool(settings.rerank_enabled),
    )
