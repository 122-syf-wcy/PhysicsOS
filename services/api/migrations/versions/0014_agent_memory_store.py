"""Version Agent OS memories, including existing startup-created tables."""

import sqlalchemy as sa
from alembic import op

revision = "0014_agent_memory_store"
down_revision = "0013_context_compaction"
branch_labels = None
depends_on = None


def _schema() -> str | None:
    return None if op.get_context().dialect.name == "sqlite" else "physicsos_product"


def _owner(*, primary_key: bool = True) -> tuple[sa.Column, ...]:
    return (
        sa.Column("account_id", sa.String(200), nullable=False, primary_key=primary_key),
        sa.Column("owner_key", sa.String(300), nullable=False, primary_key=primary_key),
        sa.Column("school_id", sa.String(200), nullable=False, primary_key=primary_key),
    )


def upgrade() -> None:
    schema = _schema()
    check = "ck_agent_memories_version_positive"
    # The Agent OS bootstrap already created this table in live databases. Own it in
    # Alembic now without rewriting its contents; fresh databases do not have it yet.
    op.create_table(
        "agent_memories",
        sa.Column("id", sa.String(200), primary_key=True),
        *_owner(primary_key=False),
        sa.Column("project_id", sa.String(200)),
        sa.Column("category", sa.String(40), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("confidence", sa.Float(), nullable=False),
        sa.Column("source", sa.String(32), nullable=False),
        sa.Column("pinned", sa.Boolean(), nullable=False),
        sa.Column("usage_count", sa.Integer(), nullable=False),
        sa.Column("last_used_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column(
            "version",
            sa.Integer(),
            sa.CheckConstraint("version >= 1", name=check),
            nullable=False,
            server_default="1",
        ),
        schema=schema,
        if_not_exists=True,
    )
    column = f"version INTEGER NOT NULL DEFAULT 1 CONSTRAINT {check} CHECK (version >= 1)"
    if schema is not None:
        op.execute(f"ALTER TABLE {schema}.agent_memories ADD COLUMN IF NOT EXISTS {column}")
    elif not op.get_context().as_sql and not any(
        col["name"] == "version" for col in sa.inspect(op.get_bind()).get_columns("agent_memories")
    ):
        op.execute(f"ALTER TABLE agent_memories ADD COLUMN {column}")

    op.create_index(
        "ix_agent_memories_owner_updated",
        "agent_memories",
        ["account_id", "updated_at"],
        schema=schema,
        if_not_exists=True,
    )
    op.create_index(
        "ix_agent_memories_owner_project",
        "agent_memories",
        ["account_id", "project_id"],
        schema=schema,
        if_not_exists=True,
    )
    op.create_table(
        "agent_memory_settings",
        *_owner(),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        schema=schema,
        if_not_exists=True,
    )
    op.create_table(
        "agent_memory_operations",
        *_owner(),
        sa.Column("operation_key", sa.String(64), primary_key=True),
        sa.Column("input_sha256", sa.String(64), nullable=False),
        sa.Column("memory_id", sa.String(200), nullable=False),
        schema=schema,
        if_not_exists=True,
    )
    op.create_table(
        "agent_memory_uses",
        *_owner(),
        sa.Column("memory_id", sa.String(200), primary_key=True),
        sa.Column("run_id", sa.String(200), primary_key=True),
        sa.Column("version", sa.Integer(), primary_key=True),
        schema=schema,
        if_not_exists=True,
    )


def downgrade() -> None:
    schema = _schema()
    for name in ("agent_memory_uses", "agent_memory_operations", "agent_memory_settings"):
        op.drop_table(name, schema=schema)
    # Keep the memory table and existing content for images that used startup bootstrap.
    op.drop_column("agent_memories", "version", schema=schema)
