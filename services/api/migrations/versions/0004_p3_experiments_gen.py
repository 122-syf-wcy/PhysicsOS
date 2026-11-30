"""Add P3 experiments, developer prompts, question-code/declarative 3D generation, generation channels, and adopt visual material SQL tables."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0004_p3_experiments_gen"
down_revision = "0003_p2_conversations_rag"
branch_labels = None
depends_on = None

SCHEMA = "physicsos_product"
LEGACY_VM_SCHEMA = "physicsos"


def upgrade() -> None:
    jsonb = postgresql.JSONB(astext_type=sa.Text())

    op.create_table(
        "experiment_packages",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("experiment_id", sa.String(100), nullable=False),
        sa.Column("version", sa.String(64), nullable=False),
        sa.Column("schema_version", sa.Integer(), nullable=False, server_default="3"),
        sa.Column("protocol_version", sa.Integer(), nullable=False, server_default="3"),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("author_key", sa.String(300), nullable=False),
        sa.Column("author_json", jsonb, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("note", sa.String(600)),
        sa.Column("status", sa.String(24), nullable=False, server_default="pending"),
        sa.Column("entry", sa.String(200), nullable=False, server_default="dist/index.html"),
        sa.Column("avatar_path", sa.String(240)),
        sa.Column("assets_json", jsonb, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("rejection_reason", sa.String(600)),
        sa.Column("published_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_experiment_packages_exp_status",
        "experiment_packages",
        ["experiment_id", "status", "created_at"],
        schema=SCHEMA,
    )
    op.create_index(
        "ix_experiment_packages_author",
        "experiment_packages",
        ["author_key", "created_at"],
        schema=SCHEMA,
    )

    op.create_table(
        "experiment_active_releases",
        sa.Column("experiment_id", sa.String(100), primary_key=True),
        sa.Column("active_package_id", sa.String(64)),
        sa.Column("sequence", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )

    op.create_table(
        "experiment_release_log",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("sequence", sa.Integer(), nullable=False),
        sa.Column("experiment_id", sa.String(100), nullable=False),
        sa.Column("package_id", sa.String(64), nullable=False),
        sa.Column("action", sa.String(24), nullable=False),
        sa.Column("actor_key", sa.String(300), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_experiment_release_log_exp_seq",
        "experiment_release_log",
        ["experiment_id", "sequence"],
        schema=SCHEMA,
    )

    op.create_table(
        "developer_prompt_state",
        sa.Column("prompt_key", sa.String(100), primary_key=True),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("active_id", sa.String(64)),
        sa.Column("draft_json", jsonb),
        sa.Column("releases_json", jsonb, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )

    op.create_table(
        "developer_prompt_versions",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("prompt_key", sa.String(100), nullable=False, server_default="convex-lens"),
        sa.Column("version", sa.String(32), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("binding_json", jsonb, nullable=False),
        sa.Column("note", sa.String(600), nullable=False, server_default=""),
        sa.Column("published_by", sa.String(300), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("prompt_key", "version", name="uq_developer_prompt_versions_key_ver"),
        schema=SCHEMA,
    )

    op.create_table(
        "question_code_artifacts",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("owner_session_id", sa.String(200), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("child_session_id", sa.String(200), nullable=False),
        sa.Column("generation_id", sa.String(200)),
        sa.Column("attempt", sa.Integer()),
        sa.Column("publication_policy", sa.String(40)),
        sa.Column("request_sha256", sa.String(64)),
        sa.Column("scene_id", sa.String(200), nullable=False),
        sa.Column("scene_revision", sa.Integer(), nullable=False),
        sa.Column("scene_sha256", sa.String(64), nullable=False),
        sa.Column("experiment_id", sa.String(100), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("renderer_kind", sa.String(40), nullable=False, server_default="independent"),
        sa.Column("summary", sa.String(1200), nullable=False, server_default=""),
        sa.Column("style_version", sa.String(100), nullable=False, server_default="declarative-3d-v1"),
        sa.Column("files_json", jsonb, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("declarative_definition_json", jsonb),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_question_code_artifacts_owner_scene",
        "question_code_artifacts",
        ["owner_key", "scene_id", "scene_revision"],
        schema=SCHEMA,
    )

    op.create_table(
        "question_code_jobs",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("owner_session_id", sa.String(200), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("scene_id", sa.String(200), nullable=False),
        sa.Column("scene_revision", sa.Integer(), nullable=False),
        sa.Column("scene_sha256", sa.String(64), nullable=False),
        sa.Column("request_sha256", sa.String(64)),
        sa.Column("status", sa.String(32), nullable=False, server_default="queued"),
        sa.Column("lease_epoch", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("attempts_json", jsonb, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("validation_json", jsonb),
        sa.Column("result_ref", sa.String(300)),
        sa.Column("result_sha256", sa.String(64)),
        sa.Column("code", sa.String(100)),
        sa.Column("message", sa.String(1200)),
        sa.Column("declarative_spec_json", jsonb),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_question_code_jobs_owner_updated",
        "question_code_jobs",
        ["owner_key", "updated_at"],
        schema=SCHEMA,
    )

    op.create_table(
        "question_code_validation_history",
        sa.Column("id", sa.String(240), primary_key=True),
        sa.Column("job_id", sa.String(200), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("lease_epoch", sa.Integer(), nullable=False),
        sa.Column("validation_json", jsonb, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_qcode_validation_history_job",
        "question_code_validation_history",
        ["job_id", "lease_epoch"],
        schema=SCHEMA,
    )

    op.create_table(
        "question_code_account_erasures",
        sa.Column("request_id", sa.String(200), primary_key=True),
        sa.Column("user_key", sa.String(300), nullable=False),
        sa.Column("user_id", sa.String(200), nullable=False),
        sa.Column("school_id", sa.String(200), nullable=False, server_default=""),
        sa.Column("username", sa.String(200), nullable=False, server_default=""),
        sa.Column("status", sa.String(32), nullable=False, server_default="fenced"),
        sa.Column("payload_json", jsonb, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )

    op.create_table(
        "generation_channels",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("purpose", sa.String(16), nullable=False),
        sa.Column("api", sa.String(40), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("base_url", sa.String(512), nullable=False),
        sa.Column("models_json", jsonb, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("selected_model", sa.String(200)),
        sa.Column("priority", sa.Integer(), nullable=False, server_default="100"),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("revision", sa.String(64), nullable=False, server_default="1"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_generation_channels_purpose_priority",
        "generation_channels",
        ["purpose", "priority"],
        schema=SCHEMA,
    )

    op.create_table(
        "generation_channel_keys",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column(
            "channel_id",
            sa.String(100),
            sa.ForeignKey(f"{SCHEMA}.generation_channels.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("purpose", sa.String(16), nullable=False),
        sa.Column("label", sa.String(120), nullable=False, server_default="default"),
        sa.Column("key_tail", sa.String(16), nullable=False, server_default=""),
        sa.Column("sealed_secret_json", jsonb, nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("weight", sa.Integer(), nullable=False, server_default="100"),
        sa.Column("status", sa.String(24), nullable=False, server_default="active"),
        sa.Column("cooldown_until", sa.BigInteger()),
        sa.Column("cooldown_reason", sa.String(40)),
        sa.Column("last_http_status", sa.Integer()),
        sa.Column("last_used_at", sa.DateTime(timezone=True)),
        sa.Column("request_count", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("failure_count", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_generation_channel_keys_channel",
        "generation_channel_keys",
        ["channel_id", "enabled"],
        schema=SCHEMA,
    )

    op.create_table(
        "generation_channel_settings",
        sa.Column("purpose", sa.String(16), primary_key=True),
        sa.Column("retry_count", sa.Integer(), nullable=False, server_default="2"),
        sa.Column("failure_threshold", sa.Integer(), nullable=False, server_default="3"),
        sa.Column("cooldown_base_ms", sa.Integer(), nullable=False, server_default="30000"),
        sa.Column("cooldown_max_ms", sa.Integer(), nullable=False, server_default="600000"),
        sa.Column("auto_recover", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("request_budget_ms", sa.Integer(), nullable=False, server_default="120000"),
        sa.Column("attempt_timeout_ms", sa.Integer(), nullable=False, server_default="45000"),
        sa.Column("headers_timeout_ms", sa.Integer(), nullable=False, server_default="15000"),
        sa.Column("revision", sa.String(64), nullable=False, server_default="1"),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )

    # Adopt the 6 existing normalized visual-material SQL tables in `physicsos` schema if absent.
    op.execute(sa.text(f'CREATE SCHEMA IF NOT EXISTS "{LEGACY_VM_SCHEMA}"'))
    op.execute(
        sa.text(
            f"""
            CREATE TABLE IF NOT EXISTS "{LEGACY_VM_SCHEMA}"."physicsos_visual_material_migrations" (
              "version" INTEGER PRIMARY KEY CHECK ("version" > 0),
              "applied_at" BIGINT NOT NULL
            )
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            CREATE TABLE IF NOT EXISTS "{LEGACY_VM_SCHEMA}"."physicsos_visual_materials" (
              "id" TEXT COLLATE "C" PRIMARY KEY CHECK ("id" ~ '^vmat_[a-f0-9]{{32}}$'),
              "owner_key" TEXT NOT NULL CHECK (length("owner_key") BETWEEN 1 AND 200),
              "school_id" TEXT NOT NULL CHECK (length("school_id") <= 200),
              "operation_id" TEXT NOT NULL CHECK (length("operation_id") BETWEEN 1 AND 200),
              "revision" INTEGER NOT NULL CHECK ("revision" >= 1),
              "sha256" TEXT NOT NULL CHECK ("sha256" ~ '^[a-f0-9]{{64}}$'),
              "byte_length" BIGINT NOT NULL CHECK ("byte_length" BETWEEN 1 AND 6291456),
              "media_type" TEXT NOT NULL CHECK ("media_type" = 'image/png'),
              "width" INTEGER NOT NULL CHECK ("width" BETWEEN 64 AND 4096),
              "height" INTEGER NOT NULL CHECK ("height" BETWEEN 64 AND 4096),
              "kind" TEXT NOT NULL CHECK ("kind" IN ('environment', 'material')),
              "theme" TEXT NOT NULL CHECK (length("theme") BETWEEN 1 AND 256),
              "purpose" TEXT NOT NULL CHECK (length("purpose") BETWEEN 1 AND 256),
              "style" TEXT CHECK (length("style") BETWEEN 1 AND 128),
              "tags" TEXT[] NOT NULL CHECK (cardinality("tags") <= 32),
              "model" TEXT NOT NULL CHECK (length("model") BETWEEN 1 AND 128),
              "theme_key" TEXT NOT NULL,
              "purpose_key" TEXT NOT NULL,
              "style_key" TEXT NOT NULL,
              "tag_keys" TEXT[] NOT NULL,
              "terms" TEXT[] NOT NULL CHECK (cardinality("terms") <= 512),
              "private_prompt" TEXT CHECK (octet_length("private_prompt") <= 20000),
              "source_job_id" TEXT CHECK (length("source_job_id") BETWEEN 1 AND 200),
              "lifecycle" TEXT NOT NULL CHECK ("lifecycle" IN ('pending', 'ready', 'deleted', 'canceled', 'failed')),
              "visibility" TEXT NOT NULL CHECK ("visibility" IN ('private', 'school')),
              "created_at" BIGINT NOT NULL CHECK ("created_at" >= 0),
              "updated_at" BIGINT NOT NULL CHECK ("updated_at" >= "created_at"),
              "blob_durable" BOOLEAN NOT NULL DEFAULT FALSE,
              "publication_pending" BOOLEAN NOT NULL DEFAULT TRUE,
              "retention_charged" BOOLEAN NOT NULL DEFAULT TRUE,
              "generation_channel_id" TEXT,
              "generation_config_revision" TEXT,
              "generation_usage" JSONB,
              UNIQUE ("owner_key", "operation_id"),
              UNIQUE ("id", "owner_key")
            )
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            CREATE TABLE IF NOT EXISTS "{LEGACY_VM_SCHEMA}"."physicsos_visual_material_terms" (
              "material_id" TEXT NOT NULL REFERENCES "{LEGACY_VM_SCHEMA}"."physicsos_visual_materials"("id") ON DELETE RESTRICT,
              "term" TEXT NOT NULL CHECK (length("term") BETWEEN 1 AND 64),
              "field" TEXT NOT NULL CHECK ("field" IN ('theme', 'purpose', 'tags', 'style', 'kind')),
              "weight" INTEGER NOT NULL CHECK ("weight" BETWEEN 1 AND 8),
              PRIMARY KEY ("material_id", "term", "field")
            )
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            CREATE TABLE IF NOT EXISTS "{LEGACY_VM_SCHEMA}"."physicsos_visual_material_refs" (
              "material_id" TEXT PRIMARY KEY,
              "owner_key" TEXT NOT NULL,
              "kind" TEXT NOT NULL CHECK ("kind" = 'school'),
              "school_id" TEXT NOT NULL CHECK (length("school_id") BETWEEN 1 AND 200),
              "created_at" BIGINT NOT NULL,
              FOREIGN KEY ("material_id", "owner_key") REFERENCES "{LEGACY_VM_SCHEMA}"."physicsos_visual_materials"("id", "owner_key") ON DELETE RESTRICT
            )
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            CREATE TABLE IF NOT EXISTS "{LEGACY_VM_SCHEMA}"."physicsos_visual_material_operations" (
              "owner_key" TEXT NOT NULL,
              "operation_id" TEXT NOT NULL,
              "kind" TEXT NOT NULL CHECK ("kind" IN ('generated', 'manage')),
              "fingerprint" TEXT CHECK ("fingerprint" ~ '^[a-f0-9]{{64}}$'),
              "state" TEXT NOT NULL CHECK ("state" IN ('pending', 'applied', 'canceled')),
              "material_id" TEXT REFERENCES "{LEGACY_VM_SCHEMA}"."physicsos_visual_materials"("id") ON DELETE RESTRICT,
              "result" JSONB,
              "last_error_code" TEXT,
              "created_at" BIGINT NOT NULL,
              "updated_at" BIGINT NOT NULL,
              PRIMARY KEY ("owner_key", "operation_id")
            )
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            CREATE TABLE IF NOT EXISTS "{LEGACY_VM_SCHEMA}"."physicsos_visual_material_quotas" (
              "scope" TEXT NOT NULL CHECK ("scope" IN ('global', 'owner')),
              "subject" TEXT NOT NULL,
              "bytes" BIGINT NOT NULL DEFAULT 0 CHECK ("bytes" >= 0),
              "count" BIGINT NOT NULL DEFAULT 0 CHECK ("count" >= 0),
              "operations" BIGINT NOT NULL DEFAULT 0 CHECK ("operations" >= 0),
              "active_count" BIGINT NOT NULL DEFAULT 0 CHECK ("active_count" >= 0),
              "stage_bytes" BIGINT NOT NULL DEFAULT 0 CHECK ("stage_bytes" >= 0),
              PRIMARY KEY ("scope", "subject")
            )
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            INSERT INTO "{LEGACY_VM_SCHEMA}"."physicsos_visual_material_quotas" ("scope", "subject")
            VALUES ('global', '') ON CONFLICT DO NOTHING
            """
        )
    )


def downgrade() -> None:
    # Do not drop adopted `physicsos.physicsos_visual_material_*` tables on downgrade (preserves live data).
    op.drop_table("generation_channel_settings", schema=SCHEMA)
    op.drop_index("ix_generation_channel_keys_channel", table_name="generation_channel_keys", schema=SCHEMA)
    op.drop_table("generation_channel_keys", schema=SCHEMA)
    op.drop_index("ix_generation_channels_purpose_priority", table_name="generation_channels", schema=SCHEMA)
    op.drop_table("generation_channels", schema=SCHEMA)
    op.drop_table("question_code_account_erasures", schema=SCHEMA)
    op.drop_index(
        "ix_qcode_validation_history_job", table_name="question_code_validation_history", schema=SCHEMA
    )
    op.drop_table("question_code_validation_history", schema=SCHEMA)
    op.drop_index("ix_question_code_jobs_owner_updated", table_name="question_code_jobs", schema=SCHEMA)
    op.drop_table("question_code_jobs", schema=SCHEMA)
    op.drop_index(
        "ix_question_code_artifacts_owner_scene", table_name="question_code_artifacts", schema=SCHEMA
    )
    op.drop_table("question_code_artifacts", schema=SCHEMA)
    op.drop_table("developer_prompt_versions", schema=SCHEMA)
    op.drop_table("developer_prompt_state", schema=SCHEMA)
    op.drop_index("ix_experiment_release_log_exp_seq", table_name="experiment_release_log", schema=SCHEMA)
    op.drop_table("experiment_release_log", schema=SCHEMA)
    op.drop_table("experiment_active_releases", schema=SCHEMA)
    op.drop_index("ix_experiment_packages_author", table_name="experiment_packages", schema=SCHEMA)
    op.drop_index("ix_experiment_packages_exp_status", table_name="experiment_packages", schema=SCHEMA)
    op.drop_table("experiment_packages", schema=SCHEMA)
