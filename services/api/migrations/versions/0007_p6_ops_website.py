"""Add P6 model pool, notices, platform notice, ops, and official website admin tables.

Revision ID: 0007_p6_ops_website
Revises: 0006_p5_papers_bank
Create Date: 2026-11-24
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0007_p6_ops_website"
down_revision = "0006_p5_papers_bank"
branch_labels = None
depends_on = None

SCHEMA = "physicsos_product"
JSONB = postgresql.JSONB(astext_type=sa.Text())


def upgrade() -> None:
    op.create_table(
        "model_pool_channels",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("base_url", sa.String(512), nullable=False),
        sa.Column("models_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("priority", sa.Integer(), nullable=False, server_default="100"),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_by", sa.String(200), nullable=False, server_default="system"),
        schema=SCHEMA,
    )

    op.create_table(
        "model_pool_keys",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("channel_id", sa.String(128), nullable=False),
        sa.Column("label", sa.String(120), nullable=False, server_default="default"),
        sa.Column("key_tail", sa.String(16), nullable=False, server_default=""),
        sa.Column("sealed_secret_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("weight", sa.Integer(), nullable=False, server_default="100"),
        sa.Column("status", sa.String(24), nullable=False, server_default="active"),
        sa.Column("fail_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("cooldown_until", sa.BigInteger(), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("request_count", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("failure_count", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_by", sa.String(200), nullable=False, server_default="system"),
        schema=SCHEMA,
    )
    op.create_index("ix_model_pool_keys_channel", "model_pool_keys", ["channel_id", "enabled"], schema=SCHEMA)

    op.create_table(
        "model_pool_settings",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("retry_count", sa.Integer(), nullable=False, server_default="2"),
        sa.Column("failure_threshold", sa.Integer(), nullable=False, server_default="3"),
        sa.Column("cooldown_base_ms", sa.Integer(), nullable=False, server_default="30000"),
        sa.Column("cooldown_max_ms", sa.Integer(), nullable=False, server_default="600000"),
        sa.Column("auto_recover", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_by", sa.String(200), nullable=False, server_default="system"),
        schema=SCHEMA,
    )

    op.create_table(
        "model_pool_audit",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("actor_key", sa.String(200), nullable=False),
        sa.Column("action", sa.String(80), nullable=False),
        sa.Column("target", sa.String(200), nullable=False),
        sa.Column("detail_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        schema=SCHEMA,
    )
    op.create_index("ix_model_pool_audit_at", "model_pool_audit", ["at"], schema=SCHEMA)

    op.create_table(
        "notice_feedback",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("author_key", sa.String(300), nullable=False),
        sa.Column("kind", sa.String(24), nullable=False, server_default="other"),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("contact", sa.String(200), nullable=True),
        sa.Column("context", sa.String(500), nullable=True),
        sa.Column("status", sa.String(24), nullable=False, server_default="open"),
        sa.Column("reply", sa.Text(), nullable=True),
        sa.Column("replied_by", sa.String(200), nullable=True),
        sa.Column("replied_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_notice_feedback_school_status", "notice_feedback", ["school_id", "status"], schema=SCHEMA
    )

    op.create_table(
        "notice_announcements",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("school_id", sa.String(128), nullable=True),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("author_key", sa.String(300), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("retired_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_notice_announcements_school", "notice_announcements", ["school_id", "created_at"], schema=SCHEMA
    )

    op.create_table(
        "platform_notices",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_by", sa.String(200), nullable=False, server_default="system"),
        schema=SCHEMA,
    )

    op.create_table(
        "platform_notice_acks",
        sa.Column("user_key", sa.String(300), primary_key=True),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column(
            "acknowledged_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        schema=SCHEMA,
    )

    op.create_table(
        "website_content",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("testimonials_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("contributors_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_by", sa.String(200), nullable=False, server_default="system"),
        schema=SCHEMA,
    )

    op.create_table(
        "website_feedback",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("kind", sa.String(24), nullable=False, server_default="other"),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("contact", sa.String(200), nullable=True),
        sa.Column("context", sa.String(500), nullable=True),
        sa.Column("status", sa.String(24), nullable=False, server_default="open"),
        sa.Column("reply", sa.Text(), nullable=True),
        sa.Column("replied_by", sa.String(200), nullable=True),
        sa.Column("replied_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("images_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_website_feedback_status_created", "website_feedback", ["status", "created_at"], schema=SCHEMA
    )

    op.create_table(
        "website_audit_logs",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("actor_key", sa.String(300), nullable=False),
        sa.Column("action", sa.String(80), nullable=False),
        sa.Column("target", sa.String(200), nullable=False),
        sa.Column("status_code", sa.Integer(), nullable=False, server_default="200"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )


def downgrade() -> None:
    for table in (
        "website_audit_logs",
        "website_feedback",
        "website_content",
        "platform_notice_acks",
        "platform_notices",
        "notice_announcements",
        "notice_feedback",
        "model_pool_audit",
        "model_pool_settings",
        "model_pool_keys",
        "model_pool_channels",
    ):
        op.drop_table(table, schema=SCHEMA)
