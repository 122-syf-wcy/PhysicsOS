from __future__ import annotations

from typing import Any

from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from physicsos_api.db.base import Base
from physicsos_api.db.models import JsonValue


class AgentContextCompaction(Base):
    """Current cache head; older projections can be rebuilt from their event cutoff."""

    __tablename__ = "agent_context_compactions"
    __table_args__ = (
        CheckConstraint("covered_through_seq > 0 AND covered_through_seq < as_of_seq", name="coverage"),
    )

    session_id: Mapped[str] = mapped_column(
        ForeignKey("physicsos_product.agent_sessions.id", ondelete="CASCADE"), primary_key=True
    )
    account_id: Mapped[str] = mapped_column(String(200), nullable=False)
    owner_key: Mapped[str] = mapped_column(String(300), nullable=False)
    school_id: Mapped[str] = mapped_column(String(200), nullable=False)
    summary_id: Mapped[str] = mapped_column(String(64), nullable=False)
    parent_id: Mapped[str | None] = mapped_column(String(64))
    policy_version: Mapped[str] = mapped_column(String(32), nullable=False)
    as_of_seq: Mapped[int] = mapped_column(BigInteger, nullable=False)
    covered_through_seq: Mapped[int] = mapped_column(BigInteger, nullable=False)
    source_set_digest: Mapped[str] = mapped_column(String(64), nullable=False)
    members: Mapped[list[dict[str, Any]]] = mapped_column(JsonValue, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
