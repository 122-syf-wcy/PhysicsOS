"""Cache only source-linked summaries made by the new history policy."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0013_context_compaction"
down_revision = "0012_model_execution_profiles"
branch_labels = None
depends_on = None


def upgrade() -> None:
    schema = None if op.get_context().dialect.name == "sqlite" else "physicsos_product"
    sessions = f"{schema}.agent_sessions" if schema else "agent_sessions"
    op.create_table(
        "agent_context_compactions",
        sa.Column("session_id", sa.String(200), nullable=False),
        sa.Column("account_id", sa.String(200), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(200), nullable=False),
        sa.Column("summary_id", sa.String(64), nullable=False),
        sa.Column("parent_id", sa.String(64)),
        sa.Column("policy_version", sa.String(32), nullable=False),
        sa.Column("as_of_seq", sa.BigInteger(), nullable=False),
        sa.Column("covered_through_seq", sa.BigInteger(), nullable=False),
        sa.Column("source_set_digest", sa.String(64), nullable=False),
        sa.Column("members", sa.JSON().with_variant(JSONB(), "postgresql"), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.CheckConstraint("covered_through_seq > 0 AND covered_through_seq < as_of_seq", name="coverage"),
        sa.ForeignKeyConstraint(["session_id"], [f"{sessions}.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("session_id"),
        schema=schema,
    )


def downgrade() -> None:
    schema = None if op.get_context().dialect.name == "sqlite" else "physicsos_product"
    op.drop_table("agent_context_compactions", schema=schema)
