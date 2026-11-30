"""Add P7 native identity, sessions, RBAC, admin audit, devices, and moderation tables.

Revision ID: 0008_p7_identity
Revises: 0007_p6_ops_website
Create Date: 2026-11-24
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0008_p7_identity"
down_revision = "0007_p6_ops_website"
branch_labels = None
depends_on = None

SCHEMA = "physicsos_product"
JSONB = postgresql.JSONB(astext_type=sa.Text())


def upgrade() -> None:
    op.create_table(
        "auth_schools",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("short_name", sa.String(120), nullable=True),
        sa.Column("logo_url", sa.String(512), nullable=True),
        sa.Column("city", sa.String(120), nullable=True),
        sa.Column("county", sa.String(120), nullable=True),
        sa.Column("status", sa.String(24), nullable=False, server_default="active"),
        sa.Column("credential_version", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("review_state", sa.String(24), nullable=True),
        sa.Column("extra_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )

    op.create_table(
        "auth_users",
        sa.Column("owner_key", sa.String(300), primary_key=True),
        sa.Column("id", sa.String(128), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("username", sa.String(160), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("credential_version", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("display_name", sa.String(200), nullable=False),
        sa.Column("avatar_url", sa.String(512), nullable=True),
        sa.Column("role", sa.String(24), nullable=False, server_default="STUDENT"),
        sa.Column("status", sa.String(24), nullable=False, server_default="active"),
        sa.Column("email", sa.String(254), nullable=True),
        sa.Column("totp_secret", sa.String(128), nullable=True),
        sa.Column("totp_enabled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("totp_pending_secret", sa.String(128), nullable=True),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index("ix_auth_users_school_role", "auth_users", ["school_id", "role"], schema=SCHEMA)
    op.create_index("ix_auth_users_id", "auth_users", ["id"], unique=True, schema=SCHEMA)

    op.create_table(
        "auth_sessions",
        sa.Column("token_hash", sa.String(64), primary_key=True),
        sa.Column("id", sa.String(128), nullable=False),
        sa.Column("user_id", sa.String(128), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("username", sa.String(160), nullable=False),
        sa.Column("remember", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("credential_version", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("school_credential_version", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("ip", sa.String(128), nullable=True),
        sa.Column("user_agent", sa.String(512), nullable=True),
        sa.Column("device_id", sa.String(128), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        schema=SCHEMA,
    )
    op.create_index("ix_auth_sessions_owner_exp", "auth_sessions", ["owner_key", "expires_at"], schema=SCHEMA)

    op.create_table(
        "auth_api_tokens",
        sa.Column("token_hash", sa.String(64), primary_key=True),
        sa.Column("id", sa.String(128), nullable=False),
        sa.Column("user_id", sa.String(128), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("username", sa.String(160), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("scope", sa.String(16), nullable=False, server_default="read"),
        sa.Column("credential_version", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("school_credential_version", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        schema=SCHEMA,
    )
    op.create_index("ix_auth_api_tokens_owner", "auth_api_tokens", ["owner_key"], schema=SCHEMA)

    op.create_table(
        "auth_login_challenges",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("user_id", sa.String(128), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("username", sa.String(160), nullable=False),
        sa.Column("remember", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("credential_version", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("school_credential_version", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        schema=SCHEMA,
    )

    op.create_table(
        "auth_totp_recovery_codes",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("code_hash", sa.String(64), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        schema=SCHEMA,
    )

    op.create_table(
        "auth_invites",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("code_hash", sa.String(64), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("max_uses", sa.Integer(), nullable=False, server_default="50"),
        sa.Column("used_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_by", sa.String(200), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("disabled_at", sa.DateTime(timezone=True), nullable=True),
        schema=SCHEMA,
    )

    op.create_table(
        "auth_school_requests",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("school_name", sa.String(200), nullable=False),
        sa.Column("contact", sa.String(200), nullable=False, server_default=""),
        sa.Column("status", sa.String(24), nullable=False, server_default="pending"),
        sa.Column("requested_by", sa.String(300), nullable=True),
        sa.Column("school_id", sa.String(128), nullable=True),
        sa.Column("email", sa.String(254), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decided_by", sa.String(200), nullable=True),
        schema=SCHEMA,
    )

    op.create_table(
        "auth_pending_registrations",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("request_id", sa.String(128), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("school_name", sa.String(200), nullable=False),
        sa.Column("username", sa.String(160), nullable=False),
        sa.Column("display_name", sa.String(200), nullable=False),
        sa.Column("email", sa.String(254), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("status", sa.String(24), nullable=False, server_default="pending"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decided_by", sa.String(200), nullable=True),
        schema=SCHEMA,
    )

    op.create_table(
        "auth_reset_requests",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("username", sa.String(160), nullable=False),
        sa.Column("status", sa.String(24), nullable=False, server_default="pending"),
        sa.Column("delivery", sa.String(24), nullable=False, server_default="queue"),
        sa.Column("token_hash", sa.String(64), nullable=True),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("issued_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decided_by", sa.String(200), nullable=True),
        schema=SCHEMA,
    )

    op.create_table(
        "auth_password_reset_tokens",
        sa.Column("token_hash", sa.String(64), primary_key=True),
        sa.Column("id", sa.String(128), nullable=False),
        sa.Column("request_id", sa.String(128), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("username", sa.String(160), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        schema=SCHEMA,
    )

    op.create_table(
        "auth_admin_audit",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("actor_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("action", sa.String(80), nullable=False),
        sa.Column("target", sa.String(300), nullable=False),
        sa.Column("detail_json", JSONB, nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_auth_admin_audit_school_at", "auth_admin_audit", ["school_id", "created_at"], schema=SCHEMA
    )

    op.create_table(
        "auth_learning_counts",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("knowledge_id", sa.String(128), nullable=False),
        sa.Column("correct", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("wrong", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )

    op.create_table(
        "auth_devices",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("device_id", sa.String(128), nullable=False),
        sa.Column("primary_user_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("username", sa.String(160), nullable=False),
        sa.Column("platform", sa.String(32), nullable=True),
        sa.Column("app_version", sa.String(64), nullable=True),
        sa.Column("seen_count", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("first_seen_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )

    op.create_table(
        "auth_device_revocations",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("scope", sa.String(128), nullable=False),
        sa.Column("device_id", sa.String(128), nullable=False),
        sa.Column("revoked_by", sa.String(300), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )

    op.create_table(
        "auth_account_deletions",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("user_id", sa.String(128), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("status", sa.String(24), nullable=False, server_default="completed"),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        schema=SCHEMA,
    )

    op.create_table(
        "moderation_cases",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("username", sa.String(160), nullable=False),
        sa.Column("user_id", sa.String(128), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="pending"),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index("ix_moderation_cases_status", "moderation_cases", ["status", "created_at"], schema=SCHEMA)

    op.create_table(
        "moderation_settings",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("capture_failures", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_capture_failure", sa.String(64), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )


def downgrade() -> None:
    for table in (
        "moderation_settings",
        "moderation_cases",
        "auth_account_deletions",
        "auth_device_revocations",
        "auth_devices",
        "auth_learning_counts",
        "auth_admin_audit",
        "auth_password_reset_tokens",
        "auth_reset_requests",
        "auth_pending_registrations",
        "auth_school_requests",
        "auth_invites",
        "auth_totp_recovery_codes",
        "auth_login_challenges",
        "auth_api_tokens",
        "auth_sessions",
        "auth_users",
        "auth_schools",
    ):
        op.drop_table(table, schema=SCHEMA)
