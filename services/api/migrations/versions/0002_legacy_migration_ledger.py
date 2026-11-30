"""Create the physicsos_migration ETL tracking and probe tables."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0002_legacy_migration_ledger"
down_revision = "0001_product_agent_knowledge"
branch_labels = None
depends_on = None

SCHEMA = "physicsos_migration"


def upgrade() -> None:
    op.execute(sa.text(f"CREATE SCHEMA IF NOT EXISTS {SCHEMA}"))

    op.create_table(
        "etl_runs",
        sa.Column("id", postgresql.UUID(as_uuid=False), primary_key=True),
        sa.Column("domain", sa.Text(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("dry_run", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column(
            "stats",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        schema=SCHEMA,
    )

    op.create_table(
        "etl_records",
        sa.Column("domain", sa.Text(), nullable=False),
        sa.Column("legacy_unit", sa.Text(), nullable=False),
        sa.Column("legacy_table", sa.Text(), nullable=False),
        sa.Column("legacy_key_hash", sa.Text(), nullable=False),
        sa.Column("target_table", sa.Text(), nullable=False),
        sa.Column("target_id", sa.Text(), nullable=False),
        sa.Column("content_digest", sa.Text(), nullable=False),
        sa.Column(
            "run_id",
            postgresql.UUID(as_uuid=False),
            sa.ForeignKey(
                f"{SCHEMA}.etl_runs.id",
                name="fk_etl_records_run_id_etl_runs",
                ondelete="RESTRICT",
            ),
            nullable=False,
        ),
        sa.Column("migrated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint(
            "domain", "legacy_unit", "legacy_table", "legacy_key_hash", name="pk_etl_records"
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_etl_records_domain_target",
        "etl_records",
        ["domain", "target_table", "target_id"],
        schema=SCHEMA,
    )

    op.create_table(
        "etl_probe",
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("digest", sa.Text(), nullable=False),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_table("etl_probe", schema=SCHEMA)
    op.drop_index("ix_etl_records_domain_target", table_name="etl_records", schema=SCHEMA)
    op.drop_table("etl_records", schema=SCHEMA)
    op.drop_table("etl_runs", schema=SCHEMA)
    op.execute(sa.text(f"DROP SCHEMA IF EXISTS {SCHEMA}"))
