"""Add P4 teaching tools tables: learning sync, product state, canvas, whiteboard, courseware, usage, activity, experiment runs.

Revision ID: 0005_p4_teaching_tools
Revises: 0004_p3_experiments_gen
Create Date: 2026-11-24
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0005_p4_teaching_tools"
down_revision = "0004_p3_experiments_gen"
branch_labels = None
depends_on = None

SCHEMA = "physicsos_product"
JSONB = postgresql.JSONB(astext_type=sa.Text())


def upgrade() -> None:
    op.create_table(
        "learning_attempts",
        sa.Column("id", sa.String(240), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("attempt_id", sa.String(128), nullable=False),
        sa.Column("question_id", sa.String(200), nullable=False),
        sa.Column("question_title", sa.String(500), nullable=False, server_default=""),
        sa.Column("self_check_id", sa.String(200), nullable=False),
        sa.Column("prompt", sa.Text(), nullable=False, server_default=""),
        sa.Column("answer_id", sa.String(200), nullable=False),
        sa.Column("answer_label", sa.String(1000), nullable=False, server_default=""),
        sa.Column("correct", sa.Boolean(), nullable=False),
        sa.Column("mistake_type", sa.String(32), nullable=True),
        sa.Column("knowledge_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("experiment_id", sa.String(200), nullable=True),
        sa.Column("grading_source", sa.String(32), nullable=True),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("owner_key", "attempt_id", name="uq_learning_attempts_owner_attempt"),
        schema=SCHEMA,
    )
    op.create_index("ix_learning_attempts_owner_at", "learning_attempts", ["owner_key", "at"], schema=SCHEMA)

    op.create_table(
        "learning_saved_scenes",
        sa.Column("id", sa.String(240), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("scene_id", sa.String(128), nullable=False),
        sa.Column("title", sa.String(300), nullable=False, server_default=""),
        sa.Column("domain", sa.String(64), nullable=False, server_default="mechanics"),
        sa.Column("kind", sa.String(32), nullable=False, server_default="experiment"),
        sa.Column("scene_json", JSONB, nullable=True),
        sa.Column("origin_scene_json", JSONB, nullable=True),
        sa.Column("build_mode", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("mutations_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("checkpoint_ref_json", JSONB, nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("saved_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("owner_key", "scene_id", name="uq_learning_saved_scenes_owner_scene"),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_learning_saved_scenes_owner_updated",
        "learning_saved_scenes",
        ["owner_key", "updated_at"],
        schema=SCHEMA,
    )

    op.create_table(
        "personal_product_states",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("resource_kind", sa.String(32), nullable=False),
        sa.Column("resource_id", sa.String(128), nullable=False),
        sa.Column("generation", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("version", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("state", sa.String(16), nullable=False, server_default="live"),
        sa.Column("restore_state", sa.String(16), nullable=True),
        sa.Column("last_operation_json", JSONB, nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("owner_key", "resource_kind", "resource_id", name="uq_personal_product_state"),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_personal_product_state_owner_kind",
        "personal_product_states",
        ["owner_key", "resource_kind", "state"],
        schema=SCHEMA,
    )

    op.create_table(
        "session_project_assignments",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("session_id", sa.String(128), nullable=False),
        sa.Column("project_id", sa.String(128), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_operation_json", JSONB, nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("owner_key", "session_id", name="uq_session_project_owner_session"),
        schema=SCHEMA,
    )

    op.create_table(
        "canvas_heads",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("canvas_id", sa.String(128), nullable=False),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("generation", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("change_seq", sa.BigInteger(), nullable=False, server_default="1"),
        sa.Column("manifest_digest", sa.String(64), nullable=False),
        sa.Column("last_commit_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("history_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("owner_key", "canvas_id", name="uq_canvas_heads_owner_canvas"),
        schema=SCHEMA,
    )
    op.create_index("ix_canvas_heads_owner_seq", "canvas_heads", ["owner_key", "change_seq"], schema=SCHEMA)

    op.create_table(
        "canvas_objects",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("canvas_id", sa.String(128), nullable=False),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("kind", sa.String(24), nullable=False),
        sa.Column("bytes", sa.BigInteger(), nullable=False),
        sa.Column("refs_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("status", sa.String(16), nullable=False, server_default="ready"),
        sa.Column("blob_path", sa.String(512), nullable=True),
        sa.Column("reserved_until", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("owner_key", "canvas_id", "digest", name="uq_canvas_objects_owner_digest"),
        schema=SCHEMA,
    )

    op.create_table(
        "canvas_receipts",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("canvas_id", sa.String(128), nullable=False),
        sa.Column("mutation_id", sa.String(128), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("operation", sa.String(24), nullable=False),
        sa.Column("head_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("activity_success_json", JSONB, nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("owner_key", "canvas_id", "mutation_id", name="uq_canvas_receipts_owner_mut"),
        schema=SCHEMA,
    )

    op.create_table(
        "canvas_verifications",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("canvas_id", sa.String(128), nullable=False),
        sa.Column("receipt_id", sa.String(128), nullable=False),
        sa.Column("capture_digest", sa.String(64), nullable=False),
        sa.Column("mutation_id", sa.String(128), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("receipt_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("result_digest", sa.String(64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_canvas_verifications_lookup",
        "canvas_verifications",
        ["owner_key", "canvas_id", "capture_digest"],
        schema=SCHEMA,
    )

    op.create_table(
        "canvas_assistant_jobs",
        sa.Column("id", sa.String(160), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("canvas_id", sa.String(128), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="queued"),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_canvas_assistant_owner_canvas",
        "canvas_assistant_jobs",
        ["owner_key", "canvas_id"],
        schema=SCHEMA,
    )

    op.create_table(
        "whiteboards",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("board_id", sa.String(160), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("generation", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("document_digest", sa.String(64), nullable=False),
        sa.Column("document_bytes", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("owner_key", "board_id", name="uq_whiteboards_owner_board"),
        schema=SCHEMA,
    )
    op.create_index("ix_whiteboards_owner_updated", "whiteboards", ["owner_key", "updated_at"], schema=SCHEMA)

    op.create_table(
        "whiteboard_images",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("board_id", sa.String(160), nullable=False),
        sa.Column("image_id", sa.String(160), nullable=False),
        sa.Column("source_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("attachment_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("blob_path", sa.String(512), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("owner_key", "board_id", "image_id", name="uq_whiteboard_images_owner"),
        schema=SCHEMA,
    )

    op.create_table(
        "whiteboard_jobs",
        sa.Column("id", sa.String(160), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("board_id", sa.String(160), nullable=False),
        sa.Column("image_id", sa.String(160), nullable=False),
        sa.Column("status", sa.String(24), nullable=False, server_default="queued"),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_whiteboard_jobs_owner_board", "whiteboard_jobs", ["owner_key", "board_id"], schema=SCHEMA
    )

    op.create_table(
        "whiteboard_receipts",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("board_id", sa.String(160), nullable=False),
        sa.Column("operation_id", sa.String(160), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("kind", sa.String(24), nullable=False),
        sa.Column("response_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("owner_key", "operation_id", name="uq_whiteboard_receipts_owner_op"),
        schema=SCHEMA,
    )

    op.create_table(
        "courseware_decks",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("lifecycle", sa.String(16), nullable=False, server_default="active"),
        sa.Column("restore_lifecycle", sa.String(16), nullable=False, server_default="active"),
        sa.Column("sharing", sa.String(16), nullable=False, server_default="private"),
        sa.Column("active_version_id", sa.String(128), nullable=False),
        sa.Column("versions_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_courseware_decks_school_lifecycle",
        "courseware_decks",
        ["school_id", "lifecycle"],
        schema=SCHEMA,
    )
    op.create_index(
        "ix_courseware_decks_owner_updated", "courseware_decks", ["owner_key", "updated_at"], schema=SCHEMA
    )

    op.create_table(
        "courseware_lessons",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("deck_id", sa.String(128), nullable=False),
        sa.Column("version_id", sa.String(128), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("blank_pages_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("pages_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("activity_json", JSONB, nullable=True),
        sa.Column("activity_delivered", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_courseware_lessons_owner_deck",
        "courseware_lessons",
        ["owner_key", "deck_id", "version_id"],
        schema=SCHEMA,
    )

    op.create_table(
        "courseware_receipts",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("operation_hash", sa.String(64), nullable=False),
        sa.Column("kind", sa.String(24), nullable=False),
        sa.Column("deck_id", sa.String(128), nullable=False),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("owner_key", "operation_hash", name="uq_courseware_receipts_owner_op"),
        schema=SCHEMA,
    )

    op.create_table(
        "courseware_tickets",
        sa.Column("token", sa.String(64), primary_key=True),
        sa.Column("nonce", sa.String(64), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("deck_id", sa.String(128), nullable=False),
        sa.Column("version_id", sa.String(128), nullable=False),
        sa.Column("content_digest", sa.String(64), nullable=False),
        sa.Column("csp", sa.Text(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )

    op.create_table(
        "usage_events",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("event_id", sa.String(128), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("surface", sa.String(64), nullable=False),
        sa.Column("action", sa.String(64), nullable=True),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("owner_key", "event_id", name="uq_usage_events_owner_event"),
        schema=SCHEMA,
    )
    op.create_index("ix_usage_events_school_date", "usage_events", ["school_id", "date"], schema=SCHEMA)
    op.create_index("ix_usage_events_owner_date", "usage_events", ["owner_key", "date"], schema=SCHEMA)

    op.create_table(
        "usage_receipts",
        sa.Column("id", sa.String(240), primary_key=True),
        sa.Column("source", sa.String(32), nullable=False),
        sa.Column("scope", sa.String(16), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=True),
        sa.Column("school_id", sa.String(128), nullable=True),
        sa.Column("provider", sa.String(200), nullable=False),
        sa.Column("model", sa.String(200), nullable=False),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("usage_json", JSONB, nullable=True),
        sa.Column("session_id", sa.String(200), nullable=True),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index("ix_usage_receipts_school_date", "usage_receipts", ["school_id", "date"], schema=SCHEMA)
    op.create_index("ix_usage_receipts_owner_date", "usage_receipts", ["owner_key", "date"], schema=SCHEMA)

    op.create_table(
        "activity_buckets",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("day", sa.String(10), nullable=False),
        sa.Column("shard", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("visits", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("opens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("uses", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("modules_json", JSONB, nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("dedup_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("sealed_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("owner_key", "day", "shard", name="uq_activity_buckets_owner_day_shard"),
        schema=SCHEMA,
    )
    op.create_index("ix_activity_buckets_school_day", "activity_buckets", ["school_id", "day"], schema=SCHEMA)

    op.create_table(
        "activity_receipts",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("source", sa.String(32), nullable=False),
        sa.Column("operation_hash", sa.String(64), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("state", sa.String(16), nullable=False, server_default="applied"),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("expired_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("owner_key", "source", "operation_hash", name="uq_activity_receipts_owner_op"),
        schema=SCHEMA,
    )

    op.create_table(
        "experiment_runs",
        sa.Column("run_id", sa.String(64), primary_key=True),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("experiment_id", sa.String(128), nullable=False),
        sa.Column("state", sa.String(16), nullable=False, server_default="prepared"),
        sa.Column("capability_generation", sa.String(64), nullable=False),
        sa.Column("prepare_hash", sa.String(64), nullable=False),
        sa.Column("permit_hash", sa.String(64), nullable=False),
        sa.Column("stable_hash", sa.String(64), nullable=True),
        sa.Column("activity_json", JSONB, nullable=True),
        sa.Column("prepared_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("recorded_at", sa.DateTime(timezone=True), nullable=True),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_experiment_runs_owner_prepared", "experiment_runs", ["owner_key", "prepared_at"], schema=SCHEMA
    )

    op.create_table(
        "teaching_account_erasures",
        sa.Column("id", sa.String(260), primary_key=True),
        sa.Column("unit_name", sa.String(64), nullable=False),
        sa.Column("owner_key", sa.String(300), nullable=False),
        sa.Column("school_id", sa.String(128), nullable=False),
        sa.Column("request_id", sa.String(128), nullable=False),
        sa.Column("complete", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("payload_json", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("unit_name", "owner_key", name="uq_teaching_erasure_unit_owner"),
        schema=SCHEMA,
    )


def downgrade() -> None:
    for table in (
        "teaching_account_erasures",
        "experiment_runs",
        "activity_receipts",
        "activity_buckets",
        "usage_receipts",
        "usage_events",
        "courseware_tickets",
        "courseware_receipts",
        "courseware_lessons",
        "courseware_decks",
        "whiteboard_receipts",
        "whiteboard_jobs",
        "whiteboard_images",
        "whiteboards",
        "canvas_assistant_jobs",
        "canvas_verifications",
        "canvas_receipts",
        "canvas_objects",
        "canvas_heads",
        "session_project_assignments",
        "personal_product_states",
        "learning_saved_scenes",
        "learning_attempts",
    ):
        op.drop_table(table, schema=SCHEMA)
