from __future__ import annotations

from datetime import UTC, datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, ForeignKeyConstraint, Index, Integer, String, Text, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from physicsos_api.db.base import Base

JsonValue = JSON().with_variant(JSONB(), "postgresql")


def _utcnow() -> datetime:
    return datetime.now(UTC)


class PaperSource(Base):
    __tablename__ = "paper_sources"
    __table_args__ = (Index("ix_paper_sources_school_status", "school_id", "status"),)

    id: Mapped[str] = mapped_column(String(160), primary_key=True)
    school_id: Mapped[str | None] = mapped_column(String(128))
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    year: Mapped[int] = mapped_column(Integer, nullable=False, default=2026)
    region: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    level: Mapped[str] = mapped_column(String(32), nullable=False, default="gaokao")
    subject: Mapped[str] = mapped_column(String(32), nullable=False, default="physics")
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending")
    entered_by: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    verified_by: Mapped[str | None] = mapped_column(String(200))
    payload_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    entered_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class OriginalStatus(StrEnum):
    PENDING = "pending"
    APPROVED = "approved"
    WITHDRAWN = "withdrawn"


class PaperOriginalRevision(Base):
    __tablename__ = "paper_original_revisions"
    __table_args__ = (
        CheckConstraint("revision >= 1", name="revision_positive"),
        CheckConstraint("status IN ('pending', 'approved', 'withdrawn')", name="status_valid"),
        CheckConstraint("(approved_at IS NULL) = (approved_by IS NULL)", name="approval_record_complete"),
        CheckConstraint(
            "(status = 'withdrawn') = (withdrawn_at IS NOT NULL AND withdrawn_by IS NOT NULL) "
            "AND (withdrawn_at IS NULL) = (withdrawn_by IS NULL)",
            name="withdrawal_record_complete",
        ),
        CheckConstraint(
            "(status <> 'approved' OR approved_at IS NOT NULL) AND "
            "(status <> 'pending' OR approved_at IS NULL)",
            name="approval_status_consistent",
        ),
        Index("ix_paper_original_revisions_status_approval", "status", "approved_at"),
        Index(
            "uq_paper_original_revisions_current", "source_id", unique=True,
            sqlite_where=text("status = 'approved'"), postgresql_where=text("status = 'approved'"),
        ),
    )

    source_id: Mapped[str] = mapped_column(
        String(160), ForeignKey("physicsos_product.paper_sources.id", ondelete="RESTRICT"), primary_key=True
    )
    revision: Mapped[int] = mapped_column(Integer, primary_key=True)
    school_id: Mapped[str | None] = mapped_column(String(128))
    digest: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default=OriginalStatus.PENDING)
    edition: Mapped[str] = mapped_column(String(120), nullable=False)
    manifest_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    imported_by: Mapped[str] = mapped_column(String(200), nullable=False)
    imported_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    approved_by: Mapped[str | None] = mapped_column(String(200))
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    withdrawn_by: Mapped[str | None] = mapped_column(String(200))
    withdrawn_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PaperOriginalUrl(Base):
    __tablename__ = "paper_original_urls"
    __table_args__ = (
        ForeignKeyConstraint(
            ["source_id", "revision"],
            [f"physicsos_product.paper_original_revisions.{name}" for name in ("source_id", "revision")],
            ondelete="CASCADE",
        ),
        Index("ix_paper_original_urls_url", "url"),
    )

    source_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, primary_key=True)
    url: Mapped[str] = mapped_column(String(2048), primary_key=True)


class PaperAnnotation(Base):
    __tablename__ = "paper_annotations"
    __table_args__ = (Index("ix_paper_annotations_source", "source_paper_id", "status"),)

    id: Mapped[str] = mapped_column(String(160), primary_key=True)
    school_id: Mapped[str | None] = mapped_column(String(128))
    source_paper_id: Mapped[str] = mapped_column(String(160), nullable=False)
    question_no: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    score: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending")
    knowledge_json: Mapped[list[str]] = mapped_column(JsonValue, nullable=False, default=list)
    payload_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class PaperBlueprint(Base):
    __tablename__ = "paper_blueprints"
    __table_args__ = (Index("ix_paper_blueprints_school_status", "school_id", "status"),)

    id: Mapped[str] = mapped_column(String(160), primary_key=True)
    school_id: Mapped[str | None] = mapped_column(String(128))
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    level: Mapped[str] = mapped_column(String(32), nullable=False, default="gaokao")
    subject: Mapped[str] = mapped_column(String(32), nullable=False, default="physics")
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending")
    payload_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class PaperBankItem(Base):
    __tablename__ = "paper_bank_items"
    __table_args__ = (
        Index("ix_paper_bank_items_school_status", "school_id", "status"),
        Index("ix_paper_bank_items_stem_hash", "stem_hash"),
    )

    id: Mapped[str] = mapped_column(String(160), primary_key=True)
    school_id: Mapped[str | None] = mapped_column(String(128))
    level: Mapped[str] = mapped_column(String(32), nullable=False, default="gaokao")
    subject: Mapped[str] = mapped_column(String(32), nullable=False, default="physics")
    kind: Mapped[str] = mapped_column(String(64), nullable=False, default="single-choice")
    stem: Mapped[str] = mapped_column(Text, nullable=False, default="")
    stem_hash: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending")
    anomalies_json: Mapped[list[str]] = mapped_column(JsonValue, nullable=False, default=list)
    reuse_modes_json: Mapped[list[str]] = mapped_column(JsonValue, nullable=False, default=list)
    entered_by: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    verified_by: Mapped[str | None] = mapped_column(String(200))
    payload_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    entered_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class PaperBankUsage(Base):
    __tablename__ = "paper_bank_usage"

    id: Mapped[str] = mapped_column(String(240), primary_key=True)
    item_id: Mapped[str] = mapped_column(String(160), nullable=False)
    paper_id: Mapped[str] = mapped_column(String(160), nullable=False)
    mode: Mapped[str] = mapped_column(String(24), nullable=False, default="verbatim")
    used_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class PaperJob(Base):
    __tablename__ = "paper_jobs"
    __table_args__ = (Index("ix_paper_jobs_school_updated", "school_id", "updated_at"),)

    id: Mapped[str] = mapped_column(String(160), primary_key=True)
    school_id: Mapped[str | None] = mapped_column(String(128))
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    blueprint_id: Mapped[str] = mapped_column(String(160), nullable=False, default="")
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="spec")
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    payload_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class PaperExport(Base):
    __tablename__ = "paper_exports"
    __table_args__ = (Index("ix_paper_exports_job", "job_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(160), primary_key=True)
    job_id: Mapped[str] = mapped_column(String(160), nullable=False)
    school_id: Mapped[str | None] = mapped_column(String(128))
    files_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    payload_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class PaperPipelineStage(Base):
    __tablename__ = "paper_pipeline_stages"

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    job_id: Mapped[str] = mapped_column(String(160), nullable=False)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    payload_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PaperCheckOutcome(Base):
    __tablename__ = "paper_check_outcomes"

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    job_id: Mapped[str] = mapped_column(String(160), nullable=False)
    input_hash: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    corrected_hash: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    payload_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
