from __future__ import annotations

import logging
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
    true,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from physicsos_api.core.db import Base, Database

logger = logging.getLogger("physicsos.agent_os.models")
JsonValue = JSON().with_variant(JSONB(), "postgresql")


class AgentMemory(Base):
    """Persistent cross-session long-term memory scoped to a user or project."""

    __tablename__ = "agent_memories"
    __table_args__ = (
        Index("ix_agent_memories_owner_updated", "account_id", "updated_at"),
        Index("ix_agent_memories_owner_project", "account_id", "project_id"),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(200), nullable=False)
    project_id: Mapped[str | None] = mapped_column(String(200))
    category: Mapped[str] = mapped_column(String(40), nullable=False, default="note")
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    confidence: Mapped[float] = mapped_column(Float, nullable=False, default=0.9)
    source: Mapped[str] = mapped_column(String(32), nullable=False, default="user")
    origin_run_id: Mapped[str | None] = mapped_column(String(200))
    pinned: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    version: Mapped[int] = mapped_column(
        Integer, CheckConstraint("version >= 1", name="version_positive"), nullable=False, server_default="1"
    )
    usage_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class AgentMemorySettings(Base):
    __tablename__ = "agent_memory_settings"

    account_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), primary_key=True)
    school_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=true())


class AgentMemoryOperation(Base):
    """Content-free retry receipts that survive ordinary memory deletion."""

    __tablename__ = "agent_memory_operations"

    account_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), primary_key=True)
    school_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    operation_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    input_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    memory_id: Mapped[str] = mapped_column(String(200), nullable=False)


class AgentMemoryUse(Base):
    """One use of a selected version per publication run."""

    __tablename__ = "agent_memory_uses"

    account_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), primary_key=True)
    school_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    memory_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    run_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    version: Mapped[int] = mapped_column(Integer, primary_key=True)


class AgentCustomization(Base):
    """User/project customizable Skills, Rules, Prompt Templates, and Subagent definitions."""

    __tablename__ = "agent_customizations"
    __table_args__ = (
        UniqueConstraint("account_id", "kind", "slug", name="uq_agent_customizations_owner_kind_slug"),
        Index("ix_agent_customizations_owner_kind", "account_id", "kind"),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(200), nullable=False)
    project_id: Mapped[str | None] = mapped_column(String(200))
    kind: Mapped[str] = mapped_column(String(32), nullable=False)  # skill | rule | prompt | subagent
    slug: Mapped[str] = mapped_column(String(120), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(String(600), nullable=False, default="")
    content: Mapped[str] = mapped_column(Text, nullable=False)
    triggers_json: Mapped[list[str]] = mapped_column(JsonValue, nullable=False, default=list)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AgentMcpServer(Base):
    """Registered MCP (Model Context Protocol) tool servers with cached discovered tools."""

    __tablename__ = "agent_mcp_servers"
    __table_args__ = (
        UniqueConstraint("account_id", "name", name="uq_agent_mcp_servers_owner_name"),
        Index("ix_agent_mcp_servers_owner", "account_id"),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(200), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str] = mapped_column(String(600), nullable=False, default="")
    transport: Mapped[str] = mapped_column(String(32), nullable=False, default="http_jsonrpc")
    endpoint_url: Mapped[str] = mapped_column(String(1024), nullable=False, default="")
    headers_json: Mapped[dict[str, str]] = mapped_column(JsonValue, nullable=False, default=dict)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="disconnected")
    tools_cache_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AgentAutomation(Base):
    """Scheduled recurring or on-demand Agent automations."""

    __tablename__ = "agent_automations"
    __table_args__ = (
        Index("ix_agent_automations_owner_updated", "account_id", "updated_at"),
        Index("ix_agent_automations_enabled_next", "enabled", "next_run_at"),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(200), nullable=False)
    project_id: Mapped[str | None] = mapped_column(String(200))
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(String(600), nullable=False, default="")
    cron_expr: Mapped[str] = mapped_column(String(120), nullable=False, default="0 20 * * *")
    prompt: Mapped[str] = mapped_column(Text, nullable=False)
    autonomy_mode: Mapped[str] = mapped_column(String(24), nullable=False, default="auto")
    model_id: Mapped[str | None] = mapped_column(String(200))
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    next_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_status: Mapped[str | None] = mapped_column(String(32))
    last_session_id: Mapped[str | None] = mapped_column(String(200))
    last_summary: Mapped[str | None] = mapped_column(Text)
    run_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AgentRunTrace(Base):
    """Structured Observability trace persisted for every Agent run."""

    __tablename__ = "agent_run_traces"
    __table_args__ = (
        Index("ix_agent_run_traces_owner_created", "account_id", "created_at"),
        Index("ix_agent_run_traces_session_created", "session_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)  # equals run_id
    session_id: Mapped[str] = mapped_column(String(200), nullable=False)
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    model_id: Mapped[str | None] = mapped_column(String(200))
    autonomy_mode: Mapped[str] = mapped_column(String(24), nullable=False, default="auto")
    reasoning_effort: Mapped[str] = mapped_column(String(24), nullable=False, default="medium")
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="running")
    user_query: Mapped[str] = mapped_column(Text, nullable=False, default="")
    plan_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    spans_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    subagents_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    artifacts_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    metrics_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AgentEvalRun(Base):
    """Persisted Evaluation runs measuring Agent physics accuracy, tooling, and latency."""

    __tablename__ = "agent_eval_runs"
    __table_args__ = (Index("ix_agent_eval_runs_owner_created", "account_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    suite_name: Mapped[str] = mapped_column(String(120), nullable=False, default="physicsos-core-v1")
    model_id: Mapped[str | None] = mapped_column(String(200))
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="completed")
    total_cases: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    passed_cases: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    avg_score: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    avg_latency_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cases_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AgentObservationSpan(Base):
    """Short-lived, payload-free runtime stages for platform troubleshooting."""

    __tablename__ = "agent_observation_spans"
    __table_args__ = (
        CheckConstraint("lease_epoch >= 0 AND attempt >= 0", name="observation_epoch_attempt_nonnegative"),
        CheckConstraint("duration_ms IS NULL OR duration_ms >= 0", name="observation_duration_nonnegative"),
        Index("ix_agent_observation_spans_run_created", "run_id", "created_at"),
        Index("ix_agent_observation_spans_created", "created_at"),
        UniqueConstraint("dedupe_key", name="uq_agent_observation_spans_dedupe"),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    dedupe_key: Mapped[str] = mapped_column(String(300), nullable=False)
    run_id: Mapped[str] = mapped_column(
        ForeignKey("physicsos_product.agent_runs.id", ondelete="CASCADE"), nullable=False
    )
    lease_epoch: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    attempt: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    stage: Mapped[str] = mapped_column(String(80), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    duration_ms: Mapped[int | None] = mapped_column(BigInteger)
    error_code: Mapped[str | None] = mapped_column(String(100))
    attributes_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class AgentObservationDaily(Base):
    """Anonymous daily aggregates retained after individual spans expire."""

    __tablename__ = "agent_observation_daily"
    __table_args__ = (
        CheckConstraint("count >= 0 AND duration_total_ms >= 0", name="observation_daily_values_nonnegative"),
        Index("ix_agent_observation_daily_day", "day"),
    )

    day: Mapped[str] = mapped_column(String(10), primary_key=True)
    stage: Mapped[str] = mapped_column(String(80), primary_key=True)
    status: Mapped[str] = mapped_column(String(24), primary_key=True)
    error_code: Mapped[str] = mapped_column(String(100), primary_key=True, default="")
    count: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    duration_total_ms: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    latency_buckets_json: Mapped[dict[str, int]] = mapped_column(JsonValue, nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


AGENT_OS_TABLES = [
    Base.metadata.tables[f"{Base.metadata.schema}.{model.__tablename__}"]
    for model in (
        AgentMemory,
        AgentMemorySettings,
        AgentMemoryOperation,
        AgentMemoryUse,
        AgentCustomization,
        AgentMcpServer,
        AgentAutomation,
        AgentRunTrace,
        AgentEvalRun,
        AgentObservationSpan,
        AgentObservationDaily,
    )
]


async def ensure_agent_os_tables(database: Database) -> None:
    """Idempotently create Agent OS tables on startup (PostgreSQL and SQLite compatible)."""
    engine = getattr(database, "engine", None)
    if engine is None:
        return
    try:
        async with engine.begin() as conn:
            if conn.dialect.name == "postgresql":
                from sqlalchemy import text

                await conn.execute(text("CREATE SCHEMA IF NOT EXISTS physicsos_product"))
                await conn.run_sync(
                    lambda sync_conn: Base.metadata.create_all(
                        sync_conn, tables=AGENT_OS_TABLES, checkfirst=True
                    )
                )
            else:
                await conn.run_sync(
                    lambda sync_conn: Base.metadata.create_all(
                        sync_conn, tables=AGENT_OS_TABLES, checkfirst=True
                    )
                )
    except Exception as exc:
        logger.warning("ensure_agent_os_tables skipped (%s): %s", type(exc).__name__, exc)
