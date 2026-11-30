"""Add the conversation rewind ledger without modifying existing events."""

import sqlalchemy as sa
from alembic import op

revision = "0015_session_rewind"
down_revision = "0014_agent_memory_store"
branch_labels = None
depends_on = None


def _schema() -> str | None:
    return None if op.get_context().dialect.name == "sqlite" else "physicsos_product"


def upgrade() -> None:
    schema = _schema()
    session_table = f"{schema}.agent_sessions" if schema else "agent_sessions"
    op.add_column(
        "agent_sessions", sa.Column("timeline_revision", sa.Integer(), nullable=False, server_default="0"),
        schema=schema,
    )
    op.create_table(
        "agent_session_rewinds",
        sa.Column("session_id", sa.String(200), sa.ForeignKey(f"{session_table}.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("revision", sa.Integer(), primary_key=True),
        sa.Column("request_id", sa.String(200), nullable=False),
        sa.Column("event_id", sa.String(200), nullable=False),
        sa.Column("retained_seq", sa.BigInteger(), nullable=False),
        sa.Column("through_seq", sa.BigInteger(), nullable=False),
        sa.UniqueConstraint("session_id", "request_id", name="uq_agent_session_rewind_request"),
        sa.CheckConstraint("revision > 0 AND retained_seq > 0 AND through_seq > retained_seq", name="ck_agent_session_rewinds_valid_interval"),
        schema=schema,
    )
    op.add_column("agent_memories", sa.Column("origin_run_id", sa.String(200)), schema=schema)


def downgrade() -> None:
    schema = _schema()
    table = sa.table("agent_session_rewinds", schema=schema)
    if op.get_bind().execute(sa.select(sa.literal(1)).select_from(table).limit(1)).first() is not None:
        raise RuntimeError("Cannot downgrade a database with rewound conversations")
    op.drop_table("agent_session_rewinds", schema=schema)
    op.drop_column("agent_sessions", "timeline_revision", schema=schema)
    op.drop_column("agent_memories", "origin_run_id", schema=schema)
