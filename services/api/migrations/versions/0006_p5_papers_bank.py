"""Add P5 papers and question bank tables.

Revision ID: 0006_p5_papers_bank
Revises: 0005_p4_teaching_tools
Create Date: 2026-11-24
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0006_p5_papers_bank"
down_revision = "0005_p4_teaching_tools"
branch_labels = None
depends_on = None

SCHEMA = "physicsos_product"
JSONB = postgresql.JSONB(astext_type=sa.Text())


def upgrade() -> None:
    op.create_table(
        "paper_sources",
        sa.Column("id", sa.String(160), primary_key=True),
        sa.Column("school_id", sa.String(128), nullable=True),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False, server_default="2026"),
        sa.Column("region", sa.String(120), nullable=False, server_default=""),
        sa.Column("level", sa.String(32), nullable=False, server_default="gaokao"),
        sa.Column("subject", sa.String(32), nullable=False, server_default="physics"),
        sa.Column("status", sa.String(24), nullable=False, server_default="pending"),
        sa.Column("entered_by", sa.String(200), nullable=False, server_default=""),
        sa.Column("verified_by", sa.String(200), nullable=True),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("entered_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index("ix_paper_sources_school_status", "paper_sources", ["school_id", "status"], schema=SCHEMA)

    op.create_table(
        "paper_annotations",
        sa.Column("id", sa.String(160), primary_key=True),
        sa.Column("school_id", sa.String(128), nullable=True),
        sa.Column("source_paper_id", sa.String(160), nullable=False),
        sa.Column("question_no", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("score", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("status", sa.String(24), nullable=False, server_default="pending"),
        sa.Column("knowledge_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_paper_annotations_source", "paper_annotations", ["source_paper_id", "status"], schema=SCHEMA
    )

    op.create_table(
        "paper_blueprints",
        sa.Column("id", sa.String(160), primary_key=True),
        sa.Column("school_id", sa.String(128), nullable=True),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("level", sa.String(32), nullable=False, server_default="gaokao"),
        sa.Column("subject", sa.String(32), nullable=False, server_default="physics"),
        sa.Column("status", sa.String(24), nullable=False, server_default="pending"),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_paper_blueprints_school_status", "paper_blueprints", ["school_id", "status"], schema=SCHEMA
    )

    op.create_table(
        "paper_bank_items",
        sa.Column("id", sa.String(160), primary_key=True),
        sa.Column("school_id", sa.String(128), nullable=True),
        sa.Column("level", sa.String(32), nullable=False, server_default="gaokao"),
        sa.Column("subject", sa.String(32), nullable=False, server_default="physics"),
        sa.Column("kind", sa.String(64), nullable=False, server_default="single-choice"),
        sa.Column("stem", sa.Text(), nullable=False, server_default=""),
        sa.Column("stem_hash", sa.String(64), nullable=False, server_default=""),
        sa.Column("status", sa.String(24), nullable=False, server_default="pending"),
        sa.Column("anomalies_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("reuse_modes_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("entered_by", sa.String(200), nullable=False, server_default=""),
        sa.Column("verified_by", sa.String(200), nullable=True),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("entered_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_paper_bank_items_school_status", "paper_bank_items", ["school_id", "status"], schema=SCHEMA
    )
    op.create_index("ix_paper_bank_items_stem_hash", "paper_bank_items", ["stem_hash"], schema=SCHEMA)

    op.create_table(
        "paper_bank_usage",
        sa.Column("id", sa.String(240), primary_key=True),
        sa.Column("item_id", sa.String(160), nullable=False),
        sa.Column("paper_id", sa.String(160), nullable=False),
        sa.Column("mode", sa.String(24), nullable=False, server_default="verbatim"),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )

    op.create_table(
        "paper_jobs",
        sa.Column("id", sa.String(160), primary_key=True),
        sa.Column("school_id", sa.String(128), nullable=True),
        sa.Column("owner_key", sa.String(300), nullable=False, server_default=""),
        sa.Column("blueprint_id", sa.String(160), nullable=False, server_default=""),
        sa.Column("status", sa.String(32), nullable=False, server_default="spec"),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index("ix_paper_jobs_school_updated", "paper_jobs", ["school_id", "updated_at"], schema=SCHEMA)

    op.create_table(
        "paper_exports",
        sa.Column("id", sa.String(160), primary_key=True),
        sa.Column("job_id", sa.String(160), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=True),
        sa.Column("files_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index("ix_paper_exports_job", "paper_exports", ["job_id", "created_at"], schema=SCHEMA)

    op.create_table(
        "paper_pipeline_stages",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("job_id", sa.String(160), nullable=False),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        schema=SCHEMA,
    )

    op.create_table(
        "paper_check_outcomes",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("job_id", sa.String(160), nullable=False),
        sa.Column("input_hash", sa.String(64), nullable=False, server_default=""),
        sa.Column("corrected_hash", sa.String(64), nullable=False, server_default=""),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )


def downgrade() -> None:
    for table in (
        "paper_check_outcomes",
        "paper_pipeline_stages",
        "paper_exports",
        "paper_jobs",
        "paper_bank_usage",
        "paper_bank_items",
        "paper_blueprints",
        "paper_annotations",
        "paper_sources",
    ):
        op.drop_table(table, schema=SCHEMA)
