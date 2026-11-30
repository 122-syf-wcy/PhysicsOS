"""Create the Python product run ledger and rebuildable knowledge index."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from pgvector.sqlalchemy import Vector
from sqlalchemy.dialects import postgresql

revision = "0001_product_agent_knowledge"
down_revision = None
branch_labels = None
depends_on = None

SCHEMA = "physicsos_product"


def upgrade() -> None:
    bind = op.get_bind()
    extension = bind.execute(
        sa.text("SELECT 1 FROM pg_extension WHERE extname = 'vector'")
    ).scalar_one_or_none()
    if extension is None:
        raise RuntimeError(
            "pgvector extension must be installed by the database administrator before migration"
        )
    op.execute(sa.text(f"CREATE SCHEMA IF NOT EXISTS {SCHEMA}"))

    op.create_table(
        "agent_sessions",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("account_id", sa.String(200), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(200), nullable=False),
        sa.Column("title", sa.String(512), nullable=False, server_default="新对话"),
        sa.Column("status", sa.String(24), nullable=False, server_default="active"),
        sa.Column("archived", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("next_seq", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("active_run_id", sa.String(200)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("next_seq >= 0", name="ck_agent_sessions_next_seq_nonnegative"),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_agent_sessions_owner_updated", "agent_sessions", ["account_id", "updated_at"], schema=SCHEMA
    )

    op.create_table(
        "agent_runs",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("account_id", sa.String(200), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(200), nullable=False),
        sa.Column("role", sa.String(24), nullable=False),
        sa.Column("session_id", sa.String(200), nullable=False),
        sa.Column("request_id", sa.String(200), nullable=False),
        sa.Column("graph_name", sa.String(100), nullable=False),
        sa.Column("input_sha256", sa.String(64), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("cursor", sa.String(100), nullable=False, server_default="accepted"),
        sa.Column("step_index", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("workflow_state_json", postgresql.JSONB(astext_type=sa.Text())),
        sa.Column(
            "state_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.Column("lease_owner", sa.String(200)),
        sa.Column("lease_epoch", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("lease_until", sa.DateTime(timezone=True)),
        sa.Column("error_code", sa.String(100)),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["session_id"], [f"{SCHEMA}.agent_sessions.id"], ondelete="CASCADE"),
        sa.UniqueConstraint("account_id", "session_id", "request_id", name="uq_agent_runs_request"),
        sa.CheckConstraint("lease_epoch >= 0", name="ck_agent_runs_lease_epoch_nonnegative"),
        schema=SCHEMA,
    )
    op.create_index("ix_agent_runs_status_lease", "agent_runs", ["status", "lease_until"], schema=SCHEMA)
    op.create_index("ix_agent_runs_owner_created", "agent_runs", ["account_id", "created_at"], schema=SCHEMA)

    op.create_table(
        "agent_events",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("run_id", sa.String(200)),
        sa.Column("account_id", sa.String(200), nullable=False),
        sa.Column("session_id", sa.String(200), nullable=False),
        sa.Column("seq", sa.BigInteger(), nullable=False),
        sa.Column("event_type", sa.String(100), nullable=False),
        sa.Column("payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["run_id"], [f"{SCHEMA}.agent_runs.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["session_id"], [f"{SCHEMA}.agent_sessions.id"], ondelete="CASCADE"),
        sa.UniqueConstraint("account_id", "session_id", "seq", name="uq_agent_events_session_seq"),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_agent_events_session_seq", "agent_events", ["account_id", "session_id", "seq"], schema=SCHEMA
    )

    op.create_table(
        "agent_scenes",
        sa.Column("session_id", sa.String(200), primary_key=True),
        sa.Column("scene_id", sa.String(200), primary_key=True),
        sa.Column("revision", sa.Integer(), primary_key=True),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("snapshot", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.ForeignKeyConstraint(["session_id"], [f"{SCHEMA}.agent_sessions.id"], ondelete="CASCADE"),
        schema=SCHEMA,
    )
    op.create_table(
        "agent_step_receipts",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("run_id", sa.String(200), nullable=False),
        sa.Column("step_key", sa.String(300), nullable=False),
        sa.Column("operation_id", sa.String(300), nullable=False),
        sa.Column("input_sha256", sa.String(64), nullable=False),
        sa.Column("result", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["run_id"], [f"{SCHEMA}.agent_runs.id"], ondelete="CASCADE"),
        sa.UniqueConstraint("run_id", "step_key", name="uq_agent_step_receipts_step"),
        schema=SCHEMA,
    )

    op.create_table(
        "agent_outbox",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("event_id", sa.String(200), nullable=False),
        sa.Column("run_id", sa.String(200), nullable=False),
        sa.Column("message_type", sa.String(100), nullable=False),
        sa.Column("payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("lease_until", sa.DateTime(timezone=True)),
        sa.Column("published_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["run_id"], [f"{SCHEMA}.agent_runs.id"], ondelete="CASCADE"),
        sa.UniqueConstraint("event_id", name="uq_agent_outbox_event"),
        schema=SCHEMA,
    )
    op.create_index("ix_agent_outbox_ready", "agent_outbox", ["published_at", "created_at"], schema=SCHEMA)

    op.create_table(
        "knowledge_documents",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("account_id", sa.String(200), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(200), nullable=False),
        sa.Column("title", sa.String(512), nullable=False),
        sa.Column("source_kind", sa.String(80), nullable=False),
        sa.Column("source_ref", sa.String(512), nullable=False),
        sa.Column("source_revision", sa.Integer(), nullable=False),
        sa.Column("source_sha256", sa.String(64), nullable=False),
        sa.Column("visibility", sa.String(24), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("rights_basis", sa.String(80), nullable=False),
        sa.Column("active_index_generation", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_by", sa.String(200), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("source_revision >= 1", name="ck_knowledge_documents_source_revision_positive"),
        sa.CheckConstraint(
            "active_index_generation >= 0", name="ck_knowledge_documents_index_generation_nonnegative"
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_knowledge_documents_scope",
        "knowledge_documents",
        ["school_id", "visibility", "status"],
        schema=SCHEMA,
    )
    op.create_index(
        "ix_knowledge_documents_owner", "knowledge_documents", ["account_id", "status"], schema=SCHEMA
    )

    op.create_table(
        "knowledge_chunks",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("document_id", sa.String(200), nullable=False),
        sa.Column("document_revision", sa.Integer(), nullable=False),
        sa.Column("index_generation", sa.Integer(), nullable=False),
        sa.Column("anchor", sa.String(512), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("lexical_text", sa.Text(), nullable=False),
        sa.Column("content_sha256", sa.String(64), nullable=False),
        sa.Column("character_count", sa.Integer(), nullable=False),
        sa.Column("page_number", sa.Integer()),
        sa.Column("embedding_model", sa.String(200)),
        sa.Column("embedding", Vector(1024)),
        sa.Column("is_current", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["document_id"], [f"{SCHEMA}.knowledge_documents.id"], ondelete="CASCADE"),
        sa.UniqueConstraint(
            "document_id", "document_revision", "anchor", name="uq_knowledge_chunks_revision_anchor"
        ),
        sa.CheckConstraint("document_revision >= 1", name="ck_knowledge_chunks_document_revision_positive"),
        sa.CheckConstraint("index_generation >= 1", name="ck_knowledge_chunks_index_generation_positive"),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_knowledge_chunks_doc_generation",
        "knowledge_chunks",
        ["document_id", "index_generation"],
        schema=SCHEMA,
    )
    op.execute(
        sa.text(
            f"CREATE INDEX ix_knowledge_chunks_lexical ON {SCHEMA}.knowledge_chunks "
            "USING gin (to_tsvector('simple', lexical_text))"
        )
    )
    op.execute(
        sa.text(
            f"CREATE INDEX ix_knowledge_chunks_embedding_hnsw ON {SCHEMA}.knowledge_chunks "
            "USING hnsw (embedding vector_cosine_ops) WHERE is_current AND embedding IS NOT NULL"
        )
    )


def downgrade() -> None:
    op.drop_index("ix_knowledge_chunks_embedding_hnsw", table_name="knowledge_chunks", schema=SCHEMA)
    op.drop_index("ix_knowledge_chunks_lexical", table_name="knowledge_chunks", schema=SCHEMA)
    op.drop_table("knowledge_chunks", schema=SCHEMA)
    op.drop_index("ix_knowledge_documents_owner", table_name="knowledge_documents", schema=SCHEMA)
    op.drop_index("ix_knowledge_documents_scope", table_name="knowledge_documents", schema=SCHEMA)
    op.drop_table("knowledge_documents", schema=SCHEMA)
    op.drop_index("ix_agent_outbox_ready", table_name="agent_outbox", schema=SCHEMA)
    op.drop_table("agent_outbox", schema=SCHEMA)
    op.drop_table("agent_step_receipts", schema=SCHEMA)
    op.drop_table("agent_scenes", schema=SCHEMA)
    op.drop_index("ix_agent_events_session_seq", table_name="agent_events", schema=SCHEMA)
    op.drop_table("agent_events", schema=SCHEMA)
    op.drop_index("ix_agent_runs_owner_created", table_name="agent_runs", schema=SCHEMA)
    op.drop_index("ix_agent_runs_status_lease", table_name="agent_runs", schema=SCHEMA)
    op.drop_table("agent_runs", schema=SCHEMA)
    op.drop_index("ix_agent_sessions_owner_updated", table_name="agent_sessions", schema=SCHEMA)
    op.drop_table("agent_sessions", schema=SCHEMA)
