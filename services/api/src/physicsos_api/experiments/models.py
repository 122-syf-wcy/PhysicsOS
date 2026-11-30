from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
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

JsonCol = JSON().with_variant(JSONB(), "postgresql")


class ExperimentPackage(Base):
    __tablename__ = "experiment_packages"
    __table_args__ = (
        Index("ix_experiment_packages_exp_status", "experiment_id", "status", "created_at"),
        Index("ix_experiment_packages_author", "author_key", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    experiment_id: Mapped[str] = mapped_column(String(100), nullable=False)
    version: Mapped[str] = mapped_column(String(64), nullable=False)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, default=3)
    protocol_version: Mapped[int] = mapped_column(Integer, nullable=False, default=3)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    author_key: Mapped[str] = mapped_column(String(300), nullable=False)
    author_json: Mapped[dict[str, Any]] = mapped_column(JsonCol, nullable=False, default=dict)
    note: Mapped[str | None] = mapped_column(String(600))
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending")
    entry: Mapped[str] = mapped_column(String(200), nullable=False, default="dist/index.html")
    avatar_path: Mapped[str | None] = mapped_column(String(240))
    assets_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonCol, nullable=False, default=list)
    rejection_reason: Mapped[str | None] = mapped_column(String(600))
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class ExperimentActiveRelease(Base):
    __tablename__ = "experiment_active_releases"

    experiment_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    active_package_id: Mapped[str | None] = mapped_column(String(64))
    sequence: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class ExperimentReleaseLog(Base):
    __tablename__ = "experiment_release_log"
    __table_args__ = (Index("ix_experiment_release_log_exp_seq", "experiment_id", "sequence"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    experiment_id: Mapped[str] = mapped_column(String(100), nullable=False)
    package_id: Mapped[str] = mapped_column(String(64), nullable=False)
    action: Mapped[str] = mapped_column(String(24), nullable=False)
    actor_key: Mapped[str] = mapped_column(String(300), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class DeveloperPromptState(Base):
    __tablename__ = "developer_prompt_state"

    prompt_key: Mapped[str] = mapped_column(String(100), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    active_id: Mapped[str | None] = mapped_column(String(64))
    draft_json: Mapped[dict[str, Any] | None] = mapped_column(JsonCol)
    releases_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonCol, nullable=False, default=list)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class DeveloperPromptVersion(Base):
    __tablename__ = "developer_prompt_versions"
    __table_args__ = (UniqueConstraint("prompt_key", "version", name="uq_developer_prompt_versions_key_ver"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    prompt_key: Mapped[str] = mapped_column(String(100), nullable=False, default="convex-lens")
    version: Mapped[str] = mapped_column(String(32), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    binding_json: Mapped[dict[str, Any]] = mapped_column(JsonCol, nullable=False)
    note: Mapped[str] = mapped_column(String(600), nullable=False, default="")
    published_by: Mapped[str] = mapped_column(String(300), nullable=False)
    published_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class QuestionCodeArtifact(Base):
    __tablename__ = "question_code_artifacts"
    __table_args__ = (
        Index("ix_question_code_artifacts_owner_scene", "owner_key", "scene_id", "scene_revision"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    owner_session_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    child_session_id: Mapped[str | None] = mapped_column(String(200))
    generation_id: Mapped[str | None] = mapped_column(String(200))
    visual_job_id: Mapped[str | None] = mapped_column(
        ForeignKey("question_code_jobs.id", ondelete="CASCADE"),
        unique=True,
    )
    attempt: Mapped[int | None] = mapped_column(Integer)
    publication_policy: Mapped[str | None] = mapped_column(String(40))
    request_sha256: Mapped[str | None] = mapped_column(String(64))
    scene_id: Mapped[str] = mapped_column(String(200), nullable=False)
    scene_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    scene_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    experiment_id: Mapped[str] = mapped_column(String(100), nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    renderer_kind: Mapped[str] = mapped_column(String(40), nullable=False, default="independent")
    summary: Mapped[str] = mapped_column(String(1200), nullable=False, default="")
    style_version: Mapped[str] = mapped_column(String(100), nullable=False, default="declarative-3d-v1")
    files_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonCol, nullable=False, default=list)
    declarative_definition_json: Mapped[dict[str, Any] | None] = mapped_column(JsonCol)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class QuestionCodeJob(Base):
    __tablename__ = "question_code_jobs"
    __table_args__ = (
        Index("ix_question_code_jobs_owner_updated", "owner_key", "updated_at"),
        UniqueConstraint("parent_run_id", "call_key", name="uq_qcode_jobs_run_call"),
        Index("ix_qcode_jobs_claim", "status", "lease_until", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    owner_session_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    # A parent run identifies a delegated job; legacy (scene-first) rows have none.
    parent_run_id: Mapped[str | None] = mapped_column(ForeignKey("agent_runs.id", ondelete="CASCADE"))
    account_id: Mapped[str | None] = mapped_column(ForeignKey("auth_users.id", ondelete="CASCADE"))
    school_id: Mapped[str | None] = mapped_column(String(200))
    call_key: Mapped[str | None] = mapped_column(String(200))
    event_seq: Mapped[int | None] = mapped_column(BigInteger)
    scene_id: Mapped[str | None] = mapped_column(String(200))
    scene_revision: Mapped[int | None] = mapped_column(Integer)
    scene_sha256: Mapped[str | None] = mapped_column(String(64))
    request_sha256: Mapped[str | None] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="queued")
    lease_epoch: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    lease_owner: Mapped[str | None] = mapped_column(String(200))
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attempts_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonCol, nullable=False, default=list)
    validation_json: Mapped[dict[str, Any] | None] = mapped_column(JsonCol)
    result_ref: Mapped[str | None] = mapped_column(String(300))
    result_sha256: Mapped[str | None] = mapped_column(String(64))
    code: Mapped[str | None] = mapped_column(String(100))
    message: Mapped[str | None] = mapped_column(String(1200))
    declarative_spec_json: Mapped[dict[str, Any] | None] = mapped_column(JsonCol)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class QuestionCodeValidationHistory(Base):
    __tablename__ = "question_code_validation_history"
    __table_args__ = (Index("ix_qcode_validation_history_job", "job_id", "lease_epoch"),)

    id: Mapped[str] = mapped_column(String(240), primary_key=True)
    job_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    lease_epoch: Mapped[int] = mapped_column(Integer, nullable=False)
    validation_json: Mapped[dict[str, Any]] = mapped_column(JsonCol, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class QuestionCodeWorkGrant(Base):
    """Read access to one immutable artifact, never to its job or source attachments."""

    __tablename__ = "question_code_work_grants"
    __table_args__ = (Index("ix_qcode_grants_version_account", "version_id", "account_id", "expires_at"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    version_id: Mapped[str] = mapped_column(ForeignKey("question_code_artifacts.id", ondelete="CASCADE"))
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(ForeignKey("auth_users.owner_key", ondelete="CASCADE"))
    school_id: Mapped[str] = mapped_column(String(200), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class QuestionCodeAccountErasure(Base):
    __tablename__ = "question_code_account_erasures"

    request_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    user_key: Mapped[str] = mapped_column(String(300), nullable=False)
    user_id: Mapped[str] = mapped_column(String(200), nullable=False)
    school_id: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    username: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="fenced")
    payload_json: Mapped[dict[str, Any]] = mapped_column(JsonCol, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class GenerationChannel(Base):
    __tablename__ = "generation_channels"
    __table_args__ = (Index("ix_generation_channels_purpose_priority", "purpose", "priority"),)

    id: Mapped[str] = mapped_column(String(100), primary_key=True)
    purpose: Mapped[str] = mapped_column(String(16), nullable=False)
    api: Mapped[str] = mapped_column(String(40), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    base_url: Mapped[str] = mapped_column(String(512), nullable=False)
    models_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonCol, nullable=False, default=list)
    selected_model: Mapped[str | None] = mapped_column(String(200))
    priority: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    revision: Mapped[str] = mapped_column(String(64), nullable=False, default="1")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class GenerationChannelKey(Base):
    __tablename__ = "generation_channel_keys"
    __table_args__ = (Index("ix_generation_channel_keys_channel", "channel_id", "enabled"),)

    id: Mapped[str] = mapped_column(String(100), primary_key=True)
    channel_id: Mapped[str] = mapped_column(
        String(100),
        ForeignKey("generation_channels.id", ondelete="CASCADE"),
        nullable=False,
    )
    purpose: Mapped[str] = mapped_column(String(16), nullable=False)
    label: Mapped[str] = mapped_column(String(120), nullable=False, default="default")
    key_tail: Mapped[str] = mapped_column(String(16), nullable=False, default="")
    sealed_secret_json: Mapped[dict[str, Any]] = mapped_column(JsonCol, nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    weight: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="active")
    cooldown_until: Mapped[int | None] = mapped_column(BigInteger)
    cooldown_reason: Mapped[str | None] = mapped_column(String(40))
    last_http_status: Mapped[int | None] = mapped_column(Integer)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    request_count: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    failure_count: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class GenerationChannelSettings(Base):
    __tablename__ = "generation_channel_settings"

    purpose: Mapped[str] = mapped_column(String(16), primary_key=True)
    retry_count: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    failure_threshold: Mapped[int] = mapped_column(Integer, nullable=False, default=3)
    cooldown_base_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=30_000)
    cooldown_max_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=600_000)
    auto_recover: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    request_budget_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=120_000)
    attempt_timeout_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=45_000)
    headers_timeout_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=15_000)
    revision: Mapped[str] = mapped_column(String(64), nullable=False, default="1")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
