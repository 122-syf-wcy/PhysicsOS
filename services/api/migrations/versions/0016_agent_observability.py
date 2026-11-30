"""Add bounded, payload-free Agent runtime observation records."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0016_agent_observability"
down_revision = "0015_session_rewind"
branch_labels = None
depends_on = None


def _schema() -> str | None:
    return None if op.get_context().dialect.name == "sqlite" else "physicsos_product"


def _json_type() -> sa.types.TypeEngine:
    return sa.JSON().with_variant(JSONB(), "postgresql")


def upgrade() -> None:
    schema = _schema()
    run_table = f"{schema}.agent_runs" if schema else "agent_runs"
    op.create_index(
        "ix_agent_runs_created_at",
        "agent_runs",
        ["created_at"],
        schema=schema,
        if_not_exists=True,
    )
    op.create_table(
        "agent_observation_spans",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("dedupe_key", sa.String(300), nullable=False),
        sa.Column("run_id", sa.String(200), nullable=False),
        sa.Column("lease_epoch", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("attempt", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("stage", sa.String(80), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("duration_ms", sa.BigInteger()),
        sa.Column("error_code", sa.String(100)),
        sa.Column("attributes_json", _json_type(), nullable=False, server_default="{}"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["run_id"], [f"{run_table}.id"], ondelete="CASCADE"),
        sa.CheckConstraint(
            "lease_epoch >= 0 AND attempt >= 0", name="observation_epoch_attempt_nonnegative"
        ),
        sa.CheckConstraint(
            "duration_ms IS NULL OR duration_ms >= 0", name="observation_duration_nonnegative"
        ),
        sa.UniqueConstraint("dedupe_key", name="uq_agent_observation_spans_dedupe"),
        schema=schema,
        if_not_exists=True,
    )
    op.create_index(
        "ix_agent_observation_spans_run_created", "agent_observation_spans", ["run_id", "created_at"],
        schema=schema, if_not_exists=True,
    )
    op.create_index(
        "ix_agent_observation_spans_created", "agent_observation_spans", ["created_at"],
        schema=schema, if_not_exists=True,
    )
    op.create_table(
        "agent_observation_daily",
        sa.Column("day", sa.String(10), primary_key=True),
        sa.Column("stage", sa.String(80), primary_key=True),
        sa.Column("status", sa.String(24), primary_key=True),
        sa.Column("error_code", sa.String(100), primary_key=True, server_default=""),
        sa.Column("count", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("duration_total_ms", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("latency_buckets_json", _json_type(), nullable=False, server_default="{}"),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint(
            "count >= 0 AND duration_total_ms >= 0", name="observation_daily_values_nonnegative"
        ),
        schema=schema,
        if_not_exists=True,
    )
    op.create_index(
        "ix_agent_observation_daily_day", "agent_observation_daily", ["day"],
        schema=schema, if_not_exists=True,
    )


def downgrade() -> None:
    schema = _schema()
    op.drop_table("agent_observation_daily", schema=schema)
    op.drop_table("agent_observation_spans", schema=schema)
    op.drop_index("ix_agent_runs_created_at", table_name="agent_runs", schema=schema)
