"""Durable cursor for automated moderation capture."""

import sqlalchemy as sa
from alembic import op

revision = "0017_moderation_cursors"
down_revision = "0016_agent_observability"
branch_labels = None
depends_on = None


def _schema() -> str | None:
    return None if op.get_context().dialect.name == "sqlite" else "physicsos_product"


def upgrade() -> None:
    schema = _schema()
    op.create_table(
        "moderation_cursors",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("last_event_created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_event_id", sa.String(200), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=schema,
        if_not_exists=True,
    )
    op.create_index(
        "ix_agent_events_type_created",
        "agent_events",
        ["event_type", "created_at", "id"],
        schema=schema,
        if_not_exists=True,
    )


def downgrade() -> None:
    schema = _schema()
    op.drop_index("ix_agent_events_type_created", table_name="agent_events", schema=schema)
    op.drop_table("moderation_cursors", schema=schema)
