from __future__ import annotations

from datetime import datetime
from typing import Any

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from physicsos_api.db.base import Base

JsonValue = JSON().with_variant(JSONB(), "postgresql")
EMBEDDING_DIMENSIONS = 1024


class AgentSession(Base):
    __tablename__ = "agent_sessions"
    __table_args__ = (
        Index("ix_agent_sessions_owner_updated", "account_id", "updated_at"),
        CheckConstraint("next_seq >= 0", name="next_seq_nonnegative"),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(200), nullable=False)
    title: Mapped[str] = mapped_column(String(512), nullable=False, default="新对话")
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="active")
    archived: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    workspace_id: Mapped[str | None] = mapped_column(String(200))
    mode: Mapped[str] = mapped_column(String(32), nullable=False, default="tutor")
    model_id: Mapped[str | None] = mapped_column(String(200))
    parent_session_id: Mapped[str | None] = mapped_column(String(200))
    is_legacy_archive: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    legacy_source_path: Mapped[str | None] = mapped_column(String(1024))
    legacy_summary: Mapped[str | None] = mapped_column(Text)
    compaction_summary: Mapped[str | None] = mapped_column(Text)
    compacted_up_to_seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    next_seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    timeline_revision: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    active_run_id: Mapped[str | None] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AgentProject(Base):
    __tablename__ = "agent_projects"
    __table_args__ = (Index("ix_agent_projects_owner_updated", "account_id", "updated_at"),)

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(200), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AgentAttachment(Base):
    __tablename__ = "agent_attachments"
    __table_args__ = (Index("ix_agent_attachments_owner_created", "account_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(200), nullable=False)
    session_id: Mapped[str | None] = mapped_column(
        ForeignKey("physicsos_product.agent_sessions.id", ondelete="SET NULL")
    )
    filename: Mapped[str] = mapped_column(String(512), nullable=False)
    media_type: Mapped[str] = mapped_column(String(120), nullable=False)
    byte_size: Mapped[int] = mapped_column(BigInteger, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    storage_path: Mapped[str] = mapped_column(String(1024), nullable=False)
    extracted_text: Mapped[str | None] = mapped_column(Text)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class AgentMessageFeedback(Base):
    __tablename__ = "agent_message_feedback"
    __table_args__ = (
        UniqueConstraint(
            "account_id", "session_id", "message_id", name="uq_agent_message_feedback_owner_msg"
        ),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    session_id: Mapped[str] = mapped_column(
        ForeignKey("physicsos_product.agent_sessions.id", ondelete="CASCADE"), nullable=False
    )
    message_id: Mapped[str] = mapped_column(String(200), nullable=False)
    rating: Mapped[str] = mapped_column(String(24), nullable=False)
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AgentRun(Base):
    __tablename__ = "agent_runs"
    __table_args__ = (
        UniqueConstraint("account_id", "session_id", "request_id", name="uq_agent_runs_request"),
        CheckConstraint("lease_epoch >= 0", name="lease_epoch_nonnegative"),
        Index("ix_agent_runs_status_lease", "status", "lease_until"),
        Index("ix_agent_runs_owner_created", "account_id", "created_at"),
        Index("ix_agent_runs_created_at", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(200), nullable=False)
    role: Mapped[str] = mapped_column(String(24), nullable=False)
    session_id: Mapped[str] = mapped_column(
        ForeignKey("physicsos_product.agent_sessions.id", ondelete="CASCADE"), nullable=False
    )
    request_id: Mapped[str] = mapped_column(String(200), nullable=False)
    graph_name: Mapped[str] = mapped_column(String(100), nullable=False)
    input_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    cursor: Mapped[str] = mapped_column(String(100), nullable=False, default="accepted")
    step_index: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    state_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    workflow_state_json: Mapped[dict[str, Any] | None] = mapped_column(JsonValue)
    lease_owner: Mapped[str | None] = mapped_column(String(200))
    lease_epoch: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    error_code: Mapped[str | None] = mapped_column(String(100))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AgentEvent(Base):
    __tablename__ = "agent_events"
    __table_args__ = (
        UniqueConstraint("account_id", "session_id", "seq", name="uq_agent_events_session_seq"),
        Index("ix_agent_events_session_seq", "account_id", "session_id", "seq"),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    run_id: Mapped[str | None] = mapped_column(
        ForeignKey("physicsos_product.agent_runs.id", ondelete="SET NULL")
    )
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    session_id: Mapped[str] = mapped_column(
        ForeignKey("physicsos_product.agent_sessions.id", ondelete="CASCADE"), nullable=False
    )
    seq: Mapped[int] = mapped_column(BigInteger, nullable=False)
    event_type: Mapped[str] = mapped_column(String(100), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class AgentSessionRewind(Base):
    """An immutable interval removed from the current conversation, not from its ledger."""

    __tablename__ = "agent_session_rewinds"
    __table_args__ = (
        UniqueConstraint("session_id", "request_id", name="uq_agent_session_rewind_request"),
        CheckConstraint("revision > 0 AND retained_seq > 0 AND through_seq > retained_seq", name="valid_interval"),
    )

    session_id: Mapped[str] = mapped_column(
        ForeignKey("physicsos_product.agent_sessions.id", ondelete="CASCADE"), primary_key=True
    )
    revision: Mapped[int] = mapped_column(Integer, primary_key=True)
    request_id: Mapped[str] = mapped_column(String(200), nullable=False)
    event_id: Mapped[str] = mapped_column(String(200), nullable=False)
    retained_seq: Mapped[int] = mapped_column(BigInteger, nullable=False)
    through_seq: Mapped[int] = mapped_column(BigInteger, nullable=False)


class AgentScene(Base):
    __tablename__ = "agent_scenes"

    session_id: Mapped[str] = mapped_column(
        ForeignKey("physicsos_product.agent_sessions.id", ondelete="CASCADE"), primary_key=True
    )
    scene_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, primary_key=True)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    snapshot: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False)


class AgentStepReceipt(Base):
    __tablename__ = "agent_step_receipts"
    __table_args__ = (UniqueConstraint("run_id", "step_key", name="uq_agent_step_receipts_step"),)

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    run_id: Mapped[str] = mapped_column(
        ForeignKey("physicsos_product.agent_runs.id", ondelete="CASCADE"), nullable=False
    )
    step_key: Mapped[str] = mapped_column(String(300), nullable=False)
    operation_id: Mapped[str] = mapped_column(String(300), nullable=False)
    input_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    result: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class AgentOutbox(Base):
    __tablename__ = "agent_outbox"
    __table_args__ = (
        UniqueConstraint("event_id", name="uq_agent_outbox_event"),
        Index("ix_agent_outbox_ready", "published_at", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    event_id: Mapped[str] = mapped_column(String(200), nullable=False)
    run_id: Mapped[str] = mapped_column(
        ForeignKey("physicsos_product.agent_runs.id", ondelete="CASCADE"), nullable=False
    )
    message_type: Mapped[str] = mapped_column(String(100), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class KnowledgeDocument(Base):
    __tablename__ = "knowledge_documents"
    __table_args__ = (
        CheckConstraint("source_revision >= 1", name="source_revision_positive"),
        CheckConstraint("active_index_generation >= 0", name="index_generation_nonnegative"),
        Index("ix_knowledge_documents_scope", "school_id", "visibility", "status"),
        Index("ix_knowledge_documents_owner", "account_id", "status"),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(200), nullable=False)
    title: Mapped[str] = mapped_column(String(512), nullable=False)
    source_kind: Mapped[str] = mapped_column(String(80), nullable=False)
    source_ref: Mapped[str] = mapped_column(String(512), nullable=False)
    source_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    source_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    visibility: Mapped[str] = mapped_column(String(24), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    rights_basis: Mapped[str] = mapped_column(String(80), nullable=False)
    source_metadata: Mapped[dict[str, Any] | None] = mapped_column(JsonValue)
    active_index_generation: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_by: Mapped[str] = mapped_column(String(200), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class KnowledgeChunk(Base):
    __tablename__ = "knowledge_chunks"
    __table_args__ = (
        UniqueConstraint(
            "document_id", "document_revision", "anchor", name="uq_knowledge_chunks_revision_anchor"
        ),
        CheckConstraint("document_revision >= 1", name="document_revision_positive"),
        CheckConstraint("index_generation >= 1", name="index_generation_positive"),
        Index("ix_knowledge_chunks_doc_generation", "document_id", "index_generation"),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    document_id: Mapped[str] = mapped_column(
        ForeignKey("physicsos_product.knowledge_documents.id", ondelete="CASCADE"), nullable=False
    )
    document_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    index_generation: Mapped[int] = mapped_column(Integer, nullable=False)
    anchor: Mapped[str] = mapped_column(String(512), nullable=False)
    heading_path: Mapped[str | None] = mapped_column(String(512))
    text: Mapped[str] = mapped_column(Text, nullable=False)
    lexical_text: Mapped[str] = mapped_column(Text, nullable=False)
    content_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    character_count: Mapped[int] = mapped_column(Integer, nullable=False)
    page_number: Mapped[int | None] = mapped_column(Integer)
    embedding_model: Mapped[str | None] = mapped_column(String(200))
    embedding: Mapped[list[float] | None] = mapped_column(
        Vector(EMBEDDING_DIMENSIONS).with_variant(JSON(), "sqlite")
    )
    is_current: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
