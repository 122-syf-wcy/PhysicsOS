"""Add P2 conversation metadata, projects, attachments, feedback, legacy archive and RAG columns."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0003_p2_conversations_rag"
down_revision = "0002_legacy_migration_ledger"
branch_labels = None
depends_on = None

SCHEMA = "physicsos_product"


def upgrade() -> None:
    op.add_column("agent_sessions", sa.Column("workspace_id", sa.String(200)), schema=SCHEMA)
    op.add_column(
        "agent_sessions",
        sa.Column("mode", sa.String(32), nullable=False, server_default="tutor"),
        schema=SCHEMA,
    )
    op.add_column("agent_sessions", sa.Column("model_id", sa.String(200)), schema=SCHEMA)
    op.add_column("agent_sessions", sa.Column("parent_session_id", sa.String(200)), schema=SCHEMA)
    op.add_column(
        "agent_sessions",
        sa.Column("is_legacy_archive", sa.Boolean(), nullable=False, server_default=sa.false()),
        schema=SCHEMA,
    )
    op.add_column("agent_sessions", sa.Column("legacy_source_path", sa.String(1024)), schema=SCHEMA)
    op.add_column("agent_sessions", sa.Column("legacy_summary", sa.Text()), schema=SCHEMA)
    op.add_column("agent_sessions", sa.Column("compaction_summary", sa.Text()), schema=SCHEMA)
    op.add_column(
        "agent_sessions",
        sa.Column("compacted_up_to_seq", sa.BigInteger(), nullable=False, server_default="0"),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_agent_sessions_owner_workspace",
        "agent_sessions",
        ["account_id", "workspace_id"],
        schema=SCHEMA,
    )

    op.create_table(
        "agent_projects",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("account_id", sa.String(200), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(200), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_agent_projects_owner_updated",
        "agent_projects",
        ["account_id", "updated_at"],
        schema=SCHEMA,
    )

    op.create_table(
        "agent_attachments",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("account_id", sa.String(200), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(200), nullable=False),
        sa.Column(
            "session_id",
            sa.String(200),
            sa.ForeignKey(f"{SCHEMA}.agent_sessions.id", ondelete="SET NULL"),
        ),
        sa.Column("filename", sa.String(512), nullable=False),
        sa.Column("media_type", sa.String(120), nullable=False),
        sa.Column("byte_size", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("storage_path", sa.String(1024), nullable=False),
        sa.Column("extracted_text", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_agent_attachments_owner_created",
        "agent_attachments",
        ["account_id", "created_at"],
        schema=SCHEMA,
    )

    op.create_table(
        "agent_message_feedback",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("account_id", sa.String(200), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column(
            "session_id",
            sa.String(200),
            sa.ForeignKey(f"{SCHEMA}.agent_sessions.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("message_id", sa.String(200), nullable=False),
        sa.Column("rating", sa.String(24), nullable=False),
        sa.Column("note", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint(
            "account_id", "session_id", "message_id", name="uq_agent_message_feedback_owner_msg"
        ),
        schema=SCHEMA,
    )

    op.add_column(
        "knowledge_documents",
        sa.Column("source_metadata", postgresql.JSONB(astext_type=sa.Text())),
        schema=SCHEMA,
    )
    op.add_column(
        "knowledge_chunks",
        sa.Column("heading_path", sa.String(512)),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_column("knowledge_chunks", "heading_path", schema=SCHEMA)
    op.drop_column("knowledge_documents", "source_metadata", schema=SCHEMA)
    op.drop_table("agent_message_feedback", schema=SCHEMA)
    op.drop_index("ix_agent_attachments_owner_created", table_name="agent_attachments", schema=SCHEMA)
    op.drop_table("agent_attachments", schema=SCHEMA)
    op.drop_index("ix_agent_projects_owner_updated", table_name="agent_projects", schema=SCHEMA)
    op.drop_table("agent_projects", schema=SCHEMA)
    op.drop_index("ix_agent_sessions_owner_workspace", table_name="agent_sessions", schema=SCHEMA)
    for col in (
        "compacted_up_to_seq",
        "compaction_summary",
        "legacy_summary",
        "legacy_source_path",
        "is_legacy_archive",
        "parent_session_id",
        "model_id",
        "mode",
        "workspace_id",
    ):
        op.drop_column("agent_sessions", col, schema=SCHEMA)
