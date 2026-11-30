from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from physicsos_api.db.base import Base

JsonValue = JSON().with_variant(JSONB(), "postgresql")


def _utcnow() -> datetime:
    return datetime.now(UTC)


class LearningAttempt(Base):
    __tablename__ = "learning_attempts"
    __table_args__ = (
        UniqueConstraint("owner_key", "attempt_id", name="uq_learning_attempts_owner_attempt"),
        Index("ix_learning_attempts_owner_at", "owner_key", "at"),
    )

    id: Mapped[str] = mapped_column(String(240), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    attempt_id: Mapped[str] = mapped_column(String(128), nullable=False)
    question_id: Mapped[str] = mapped_column(String(200), nullable=False)
    question_title: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    self_check_id: Mapped[str] = mapped_column(String(200), nullable=False)
    prompt: Mapped[str] = mapped_column(Text, nullable=False, default="")
    answer_id: Mapped[str] = mapped_column(String(200), nullable=False)
    answer_label: Mapped[str] = mapped_column(String(1000), nullable=False, default="")
    correct: Mapped[bool] = mapped_column(Boolean, nullable=False)
    mistake_type: Mapped[str | None] = mapped_column(String(32))
    knowledge_json: Mapped[list[str]] = mapped_column(JsonValue, nullable=False, default=list)
    experiment_id: Mapped[str | None] = mapped_column(String(200))
    grading_source: Mapped[str | None] = mapped_column(String(32))
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class SavedScene(Base):
    __tablename__ = "learning_saved_scenes"
    __table_args__ = (
        UniqueConstraint("owner_key", "scene_id", name="uq_learning_saved_scenes_owner_scene"),
        Index("ix_learning_saved_scenes_owner_updated", "owner_key", "updated_at"),
    )

    id: Mapped[str] = mapped_column(String(240), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    scene_id: Mapped[str] = mapped_column(String(128), nullable=False)
    title: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    domain: Mapped[str] = mapped_column(String(64), nullable=False, default="mechanics")
    kind: Mapped[str] = mapped_column(String(32), nullable=False, default="experiment")
    scene_json: Mapped[dict[str, Any] | None] = mapped_column(JsonValue)
    origin_scene_json: Mapped[dict[str, Any] | None] = mapped_column(JsonValue)
    build_mode: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    mutations_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    checkpoint_ref_json: Mapped[dict[str, Any] | None] = mapped_column(JsonValue)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    saved_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class PersonalProductState(Base):
    __tablename__ = "personal_product_states"
    __table_args__ = (
        UniqueConstraint("owner_key", "resource_kind", "resource_id", name="uq_personal_product_state"),
        Index("ix_personal_product_state_owner_kind", "owner_key", "resource_kind", "state"),
    )

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    resource_kind: Mapped[str] = mapped_column(String(32), nullable=False)
    resource_id: Mapped[str] = mapped_column(String(128), nullable=False)
    generation: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="live")
    restore_state: Mapped[str | None] = mapped_column(String(16))
    last_operation_json: Mapped[dict[str, Any] | None] = mapped_column(JsonValue)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class SessionProjectAssignment(Base):
    __tablename__ = "session_project_assignments"
    __table_args__ = (UniqueConstraint("owner_key", "session_id", name="uq_session_project_owner_session"),)

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    session_id: Mapped[str] = mapped_column(String(128), nullable=False)
    project_id: Mapped[str | None] = mapped_column(String(128))
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_operation_json: Mapped[dict[str, Any] | None] = mapped_column(JsonValue)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class CanvasHead(Base):
    __tablename__ = "canvas_heads"
    __table_args__ = (
        UniqueConstraint("owner_key", "canvas_id", name="uq_canvas_heads_owner_canvas"),
        Index("ix_canvas_heads_owner_seq", "owner_key", "change_seq"),
    )

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    canvas_id: Mapped[str] = mapped_column(String(128), nullable=False)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    generation: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    change_seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=1)
    manifest_digest: Mapped[str] = mapped_column(String(64), nullable=False)
    last_commit_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    history_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class CanvasObject(Base):
    __tablename__ = "canvas_objects"
    __table_args__ = (
        UniqueConstraint("owner_key", "canvas_id", "digest", name="uq_canvas_objects_owner_digest"),
    )

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    canvas_id: Mapped[str] = mapped_column(String(128), nullable=False)
    digest: Mapped[str] = mapped_column(String(64), nullable=False)
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    refs_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="ready")
    blob_path: Mapped[str | None] = mapped_column(String(512))
    reserved_until: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class CanvasReceipt(Base):
    __tablename__ = "canvas_receipts"
    __table_args__ = (
        UniqueConstraint("owner_key", "canvas_id", "mutation_id", name="uq_canvas_receipts_owner_mut"),
    )

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    canvas_id: Mapped[str] = mapped_column(String(128), nullable=False)
    mutation_id: Mapped[str] = mapped_column(String(128), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    operation: Mapped[str] = mapped_column(String(24), nullable=False)
    head_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    activity_success_json: Mapped[dict[str, Any] | None] = mapped_column(JsonValue)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class CanvasVerification(Base):
    __tablename__ = "canvas_verifications"
    __table_args__ = (Index("ix_canvas_verifications_lookup", "owner_key", "canvas_id", "capture_digest"),)

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    canvas_id: Mapped[str] = mapped_column(String(128), nullable=False)
    receipt_id: Mapped[str] = mapped_column(String(128), nullable=False)
    capture_digest: Mapped[str] = mapped_column(String(64), nullable=False)
    mutation_id: Mapped[str] = mapped_column(String(128), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    receipt_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    result_digest: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class CanvasAssistantJob(Base):
    __tablename__ = "canvas_assistant_jobs"
    __table_args__ = (Index("ix_canvas_assistant_owner_canvas", "owner_key", "canvas_id"),)

    id: Mapped[str] = mapped_column(String(160), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    canvas_id: Mapped[str] = mapped_column(String(128), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="queued")
    payload_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class Whiteboard(Base):
    __tablename__ = "whiteboards"
    __table_args__ = (
        UniqueConstraint("owner_key", "board_id", name="uq_whiteboards_owner_board"),
        Index("ix_whiteboards_owner_updated", "owner_key", "updated_at"),
    )

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    board_id: Mapped[str] = mapped_column(String(160), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    generation: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    document_digest: Mapped[str] = mapped_column(String(64), nullable=False)
    document_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class WhiteboardImage(Base):
    __tablename__ = "whiteboard_images"
    __table_args__ = (
        UniqueConstraint("owner_key", "board_id", "image_id", name="uq_whiteboard_images_owner"),
    )

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    board_id: Mapped[str] = mapped_column(String(160), nullable=False)
    image_id: Mapped[str] = mapped_column(String(160), nullable=False)
    source_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    attachment_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    blob_path: Mapped[str | None] = mapped_column(String(512))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class WhiteboardJob(Base):
    __tablename__ = "whiteboard_jobs"
    __table_args__ = (Index("ix_whiteboard_jobs_owner_board", "owner_key", "board_id"),)

    id: Mapped[str] = mapped_column(String(160), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    board_id: Mapped[str] = mapped_column(String(160), nullable=False)
    image_id: Mapped[str] = mapped_column(String(160), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="queued")
    payload_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class WhiteboardReceipt(Base):
    __tablename__ = "whiteboard_receipts"
    __table_args__ = (UniqueConstraint("owner_key", "operation_id", name="uq_whiteboard_receipts_owner_op"),)

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    board_id: Mapped[str] = mapped_column(String(160), nullable=False)
    operation_id: Mapped[str] = mapped_column(String(160), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    response_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class CoursewareDeck(Base):
    __tablename__ = "courseware_decks"
    __table_args__ = (
        Index("ix_courseware_decks_school_lifecycle", "school_id", "lifecycle"),
        Index("ix_courseware_decks_owner_updated", "owner_key", "updated_at"),
    )

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    lifecycle: Mapped[str] = mapped_column(String(16), nullable=False, default="active")
    restore_lifecycle: Mapped[str] = mapped_column(String(16), nullable=False, default="active")
    sharing: Mapped[str] = mapped_column(String(16), nullable=False, default="private")
    active_version_id: Mapped[str] = mapped_column(String(128), nullable=False)
    versions_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class CoursewareLesson(Base):
    __tablename__ = "courseware_lessons"
    __table_args__ = (Index("ix_courseware_lessons_owner_deck", "owner_key", "deck_id", "version_id"),)

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    deck_id: Mapped[str] = mapped_column(String(128), nullable=False)
    version_id: Mapped[str] = mapped_column(String(128), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    blank_pages_json: Mapped[list[str]] = mapped_column(JsonValue, nullable=False, default=list)
    pages_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    activity_json: Mapped[dict[str, Any] | None] = mapped_column(JsonValue)
    activity_delivered: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class CoursewareReceipt(Base):
    __tablename__ = "courseware_receipts"
    __table_args__ = (
        UniqueConstraint("owner_key", "operation_hash", name="uq_courseware_receipts_owner_op"),
    )

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    operation_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    deck_id: Mapped[str] = mapped_column(String(128), nullable=False)
    payload_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class CoursewareTicket(Base):
    __tablename__ = "courseware_tickets"

    token: Mapped[str] = mapped_column(String(64), primary_key=True)
    nonce: Mapped[str] = mapped_column(String(64), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    deck_id: Mapped[str] = mapped_column(String(128), nullable=False)
    version_id: Mapped[str] = mapped_column(String(128), nullable=False)
    content_digest: Mapped[str] = mapped_column(String(64), nullable=False)
    csp: Mapped[str] = mapped_column(Text, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class UsageEvent(Base):
    __tablename__ = "usage_events"
    __table_args__ = (
        UniqueConstraint("owner_key", "event_id", name="uq_usage_events_owner_event"),
        Index("ix_usage_events_school_date", "school_id", "date"),
        Index("ix_usage_events_owner_date", "owner_key", "date"),
    )

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    event_id: Mapped[str] = mapped_column(String(128), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    surface: Mapped[str] = mapped_column(String(64), nullable=False)
    action: Mapped[str | None] = mapped_column(String(64))
    date: Mapped[str] = mapped_column(String(10), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class UsageReceipt(Base):
    __tablename__ = "usage_receipts"
    __table_args__ = (
        Index("ix_usage_receipts_school_date", "school_id", "date"),
        Index("ix_usage_receipts_owner_date", "owner_key", "date"),
    )

    id: Mapped[str] = mapped_column(String(240), primary_key=True)
    source: Mapped[str] = mapped_column(String(32), nullable=False)
    scope: Mapped[str] = mapped_column(String(16), nullable=False)
    owner_key: Mapped[str | None] = mapped_column(String(300))
    school_id: Mapped[str | None] = mapped_column(String(128))
    provider: Mapped[str] = mapped_column(String(200), nullable=False)
    model: Mapped[str] = mapped_column(String(200), nullable=False)
    date: Mapped[str] = mapped_column(String(10), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    usage_json: Mapped[dict[str, Any] | None] = mapped_column(JsonValue)
    session_id: Mapped[str | None] = mapped_column(String(200))
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class ActivityBucket(Base):
    __tablename__ = "activity_buckets"
    __table_args__ = (
        UniqueConstraint("owner_key", "day", "shard", name="uq_activity_buckets_owner_day_shard"),
        Index("ix_activity_buckets_school_day", "school_id", "day"),
    )

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    day: Mapped[str] = mapped_column(String(10), nullable=False)
    shard: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    visits: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    opens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    uses: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    modules_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    dedup_json: Mapped[dict[str, str]] = mapped_column(JsonValue, nullable=False, default=dict)
    sealed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ActivityReceipt(Base):
    __tablename__ = "activity_receipts"
    __table_args__ = (
        UniqueConstraint("owner_key", "source", "operation_hash", name="uq_activity_receipts_owner_op"),
    )

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    source: Mapped[str] = mapped_column(String(32), nullable=False)
    operation_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="applied")
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    expired_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ExperimentRun(Base):
    __tablename__ = "experiment_runs"
    __table_args__ = (Index("ix_experiment_runs_owner_prepared", "owner_key", "prepared_at"),)

    run_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    experiment_id: Mapped[str] = mapped_column(String(128), nullable=False)
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="prepared")
    capability_generation: Mapped[str] = mapped_column(String(64), nullable=False)
    prepare_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    permit_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    stable_hash: Mapped[str | None] = mapped_column(String(64))
    activity_json: Mapped[dict[str, Any] | None] = mapped_column(JsonValue)
    prepared_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    recorded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class TeachingAccountErasure(Base):
    __tablename__ = "teaching_account_erasures"
    __table_args__ = (UniqueConstraint("unit_name", "owner_key", name="uq_teaching_erasure_unit_owner"),)

    id: Mapped[str] = mapped_column(String(260), primary_key=True)
    unit_name: Mapped[str] = mapped_column(String(64), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    request_id: Mapped[str] = mapped_column(String(128), nullable=False)
    complete: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    payload_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
