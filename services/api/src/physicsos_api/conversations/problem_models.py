"""A session selects one problem; a run always cites one immutable version, never the head."""

from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from physicsos_api.db.base import Base
from physicsos_api.db.models import JsonValue

SCHEMA = "physicsos_product."


class ConversationProblem(Base):
    __tablename__ = "conversation_problems"
    __table_args__ = (
        CheckConstraint("current_revision >= 1", name="current_revision_positive"),
        Index("ix_conversation_problems_session_selected", "session_id", "selected_seq"),
    )

    session_id: Mapped[str] = mapped_column(
        ForeignKey(SCHEMA + "agent_sessions.id", ondelete="CASCADE"), primary_key=True
    )
    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    current_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    selected_seq: Mapped[int] = mapped_column(BigInteger, nullable=False)


class ConversationProblemVersion(Base):
    __tablename__ = "conversation_problem_versions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["session_id", "problem_id"],
            [SCHEMA + "conversation_problems.session_id", SCHEMA + "conversation_problems.id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint("session_id", "problem_id", "mutation_id", name="uq_problem_version_mutation"),
        CheckConstraint("revision >= 1", name="revision_positive"),
    )

    session_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    problem_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, primary_key=True)
    digest: Mapped[str] = mapped_column(String(64), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    stem: Mapped[str] = mapped_column(Text, nullable=False)
    source_refs: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False)
    corrections: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False)
    transcriptions: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False)
    provenance: Mapped[dict[str, Any]] = mapped_column(JsonValue, nullable=False)
    mutation_id: Mapped[str | None] = mapped_column(String(200))
    mutation_sha256: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class RunProblemBinding(Base):
    __tablename__ = "agent_run_problem_bindings"
    __table_args__ = (
        ForeignKeyConstraint(
            ["session_id", "problem_id", "revision"],
            [SCHEMA + "conversation_problem_versions." + c for c in ("session_id", "problem_id", "revision")],
            ondelete="CASCADE",
        ),
        CheckConstraint("scope IN ('auto','full','single')", name="valid_scope"),
        Index("ix_run_problem_version", "session_id", "problem_id", "revision"),
    )

    run_id: Mapped[str] = mapped_column(
        ForeignKey(SCHEMA + "agent_runs.id", ondelete="CASCADE"), primary_key=True
    )
    session_id: Mapped[str] = mapped_column(String(200), nullable=False)
    problem_id: Mapped[str] = mapped_column(String(200), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False)
    digest: Mapped[str] = mapped_column(String(64), nullable=False)
    scope: Mapped[str] = mapped_column(String(16), nullable=False)


class ProblemSceneSource(Base):
    __tablename__ = "agent_problem_scene_sources"
    __table_args__ = (
        ForeignKeyConstraint(
            ["session_id", "scene_id", "scene_revision"],
            [SCHEMA + "agent_scenes." + c for c in ("session_id", "scene_id", "revision")],
            ondelete="CASCADE",
        ),
    )

    session_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    scene_id: Mapped[str] = mapped_column(String(200), primary_key=True)
    scene_revision: Mapped[int] = mapped_column(Integer, primary_key=True)
    run_id: Mapped[str] = mapped_column(
        ForeignKey(SCHEMA + "agent_run_problem_bindings.run_id", ondelete="CASCADE"), primary_key=True
    )
