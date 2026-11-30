from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import DateTime, Index, Integer, String, Text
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
