from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import BigInteger, Boolean, DateTime, Index, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from physicsos_api.db.base import Base

JsonValue = JSON().with_variant(JSONB(), "postgresql")


def _utcnow() -> datetime:
    return datetime.now(UTC)


class ModelPoolChannel(Base):
    __tablename__ = "model_pool_channels"

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    base_url: Mapped[str] = mapped_column(String(512), nullable=False)
    models_json: Mapped[list[str]] = mapped_column(JsonValue, nullable=False, default=list)
    context_windows_json: Mapped[dict[str, int]] = mapped_column(JsonValue, nullable=False, default=dict)
    model_profiles_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    route_role: Mapped[str] = mapped_column(String(24), nullable=False, default="main")
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    priority: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_by: Mapped[str] = mapped_column(String(200), nullable=False, default="system")


class ModelPoolKey(Base):
    __tablename__ = "model_pool_keys"
    __table_args__ = (Index("ix_model_pool_keys_channel", "channel_id", "enabled"),)

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    channel_id: Mapped[str] = mapped_column(String(128), nullable=False)
    label: Mapped[str] = mapped_column(String(120), nullable=False, default="default")
    key_tail: Mapped[str] = mapped_column(String(16), nullable=False, default="")
    sealed_secret_json: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False, default=dict)
    key_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    weight: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="active")
    fail_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cooldown_until: Mapped[int | None] = mapped_column(BigInteger)
    last_error: Mapped[str | None] = mapped_column(Text)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    request_count: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    failure_count: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_by: Mapped[str] = mapped_column(String(200), nullable=False, default="system")


class ModelPoolSettings(Base):
    __tablename__ = "model_pool_settings"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default="settings")
    retry_count: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    failure_threshold: Mapped[int] = mapped_column(Integer, nullable=False, default=3)
    cooldown_base_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=30_000)
    cooldown_max_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=600_000)
    auto_recover: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_by: Mapped[str] = mapped_column(String(200), nullable=False, default="system")


class ModelPoolAudit(Base):
    __tablename__ = "model_pool_audit"
    __table_args__ = (Index("ix_model_pool_audit_at", "at"),)

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    actor_key: Mapped[str] = mapped_column(String(200), nullable=False)
    action: Mapped[str] = mapped_column(String(80), nullable=False)
    target: Mapped[str] = mapped_column(String(200), nullable=False)
    detail_json: Mapped[list[str]] = mapped_column(JsonValue, nullable=False, default=list)


class NoticeFeedback(Base):
    __tablename__ = "notice_feedback"
    __table_args__ = (Index("ix_notice_feedback_school_status", "school_id", "status"),)

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    school_id: Mapped[str] = mapped_column(String(128), nullable=False)
    author_key: Mapped[str] = mapped_column(String(300), nullable=False)
    kind: Mapped[str] = mapped_column(String(24), nullable=False, default="other")
    body: Mapped[str] = mapped_column(Text, nullable=False)
    contact: Mapped[str | None] = mapped_column(String(200))
    context: Mapped[str | None] = mapped_column(String(500))
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="open")
    reply: Mapped[str | None] = mapped_column(Text)
    replied_by: Mapped[str | None] = mapped_column(String(200))
    replied_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class NoticeAnnouncement(Base):
    __tablename__ = "notice_announcements"
    __table_args__ = (Index("ix_notice_announcements_school", "school_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    school_id: Mapped[str | None] = mapped_column(String(128))
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    author_key: Mapped[str] = mapped_column(String(300), nullable=False)
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    retired_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class PlatformNotice(Base):
    __tablename__ = "platform_notices"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default="platform-notice")
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_by: Mapped[str] = mapped_column(String(200), nullable=False, default="system")


class PlatformNoticeAck(Base):
    __tablename__ = "platform_notice_acks"

    user_key: Mapped[str] = mapped_column(String(300), primary_key=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    acknowledged_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )


class WebsiteContent(Base):
    __tablename__ = "website_content"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default="website-content")
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    testimonials_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    contributors_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_by: Mapped[str] = mapped_column(String(200), nullable=False, default="system")


class WebsiteFeedback(Base):
    __tablename__ = "website_feedback"
    __table_args__ = (Index("ix_website_feedback_status_created", "status", "created_at"),)

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    kind: Mapped[str] = mapped_column(String(24), nullable=False, default="other")
    body: Mapped[str] = mapped_column(Text, nullable=False)
    contact: Mapped[str | None] = mapped_column(String(200))
    context: Mapped[str | None] = mapped_column(String(500))
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="open")
    reply: Mapped[str | None] = mapped_column(Text)
    replied_by: Mapped[str | None] = mapped_column(String(200))
    replied_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    images_json: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)


class WebsiteAuditLog(Base):
    __tablename__ = "website_audit_logs"

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    actor_key: Mapped[str] = mapped_column(String(300), nullable=False)
    action: Mapped[str] = mapped_column(String(80), nullable=False)
    target: Mapped[str] = mapped_column(String(200), nullable=False)
    status_code: Mapped[int] = mapped_column(Integer, nullable=False, default=200)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
