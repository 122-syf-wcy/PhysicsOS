"""Immutable conversation problem revisions, revocable sources and per-run bindings."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0011_problem_ledger"
down_revision = "0010_visual_jobs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    schema = None if op.get_context().dialect.name == "sqlite" else "physicsos_product"
    prefix = f"{schema}." if schema else ""
    json = sa.JSON().with_variant(JSONB(), "postgresql")
    op.add_column("agent_attachments", sa.Column("revoked_at", sa.DateTime(timezone=True)), schema=schema)
    op.create_table(
        "conversation_problems",
        sa.Column(
            "session_id",
            sa.String(200),
            sa.ForeignKey(prefix + "agent_sessions.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("current_revision", sa.Integer(), nullable=False),
        sa.Column("selected_seq", sa.BigInteger(), nullable=False),
        sa.CheckConstraint("current_revision >= 1", name="current_revision_positive"),
        schema=schema,
    )
    op.create_index(
        "ix_conversation_problems_session_selected",
        "conversation_problems",
        ["session_id", "selected_seq"],
        schema=schema,
    )
    op.create_table(
        "conversation_problem_versions",
        sa.Column("session_id", sa.String(200), primary_key=True),
        sa.Column("problem_id", sa.String(200), primary_key=True),
        sa.Column("revision", sa.Integer(), primary_key=True),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("stem", sa.Text(), nullable=False),
        sa.Column("source_refs", json, nullable=False),
        sa.Column("corrections", json, nullable=False),
        sa.Column("transcriptions", json, nullable=False),
        sa.Column("provenance", json, nullable=False),
        sa.Column("mutation_id", sa.String(200)),
        sa.Column("mutation_sha256", sa.String(64)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(
            ["session_id", "problem_id"],
            [prefix + "conversation_problems.session_id", prefix + "conversation_problems.id"],
            ondelete="CASCADE",
        ),
        sa.CheckConstraint("revision >= 1", name="revision_positive"),
        sa.UniqueConstraint("session_id", "problem_id", "mutation_id", name="uq_problem_version_mutation"),
        schema=schema,
    )
    op.create_table(
        "agent_run_problem_bindings",
        sa.Column(
            "run_id",
            sa.String(200),
            sa.ForeignKey(prefix + "agent_runs.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("session_id", sa.String(200), nullable=False),
        sa.Column("problem_id", sa.String(200), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("scope", sa.String(16), nullable=False),
        sa.ForeignKeyConstraint(
            ["session_id", "problem_id", "revision"],
            [prefix + "conversation_problem_versions." + c for c in ("session_id", "problem_id", "revision")],
            ondelete="CASCADE",
        ),
        sa.CheckConstraint("scope IN ('auto','full','single')", name="valid_scope"),
        schema=schema,
    )
    op.create_index(
        "ix_run_problem_version",
        "agent_run_problem_bindings",
        ["session_id", "problem_id", "revision"],
        schema=schema,
    )
    op.create_table(
        "agent_problem_scene_sources",
        sa.Column("session_id", sa.String(200), primary_key=True),
        sa.Column("scene_id", sa.String(200), primary_key=True),
        sa.Column("scene_revision", sa.Integer(), primary_key=True),
        sa.Column(
            "run_id",
            sa.String(200),
            sa.ForeignKey(prefix + "agent_run_problem_bindings.run_id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.ForeignKeyConstraint(
            ["session_id", "scene_id", "scene_revision"],
            [prefix + "agent_scenes." + c for c in ("session_id", "scene_id", "revision")],
            ondelete="CASCADE",
        ),
        schema=schema,
    )
    # Updates to receipts cannot be used to retarget an existing run/event. Parent deletion can still cascade.
    if schema:
        op.execute(
            "CREATE FUNCTION physicsos_product.reject_problem_rewrite() RETURNS trigger LANGUAGE plpgsql "
            "AS $$ BEGIN RAISE EXCEPTION 'immutable problem record'; END $$"
        )
    for table in (
        "conversation_problem_versions",
        "agent_run_problem_bindings",
        "agent_problem_scene_sources",
    ):
        if schema:
            op.execute(
                f"CREATE TRIGGER reject_rewrite BEFORE UPDATE ON {prefix}{table} "
                f"FOR EACH ROW EXECUTE FUNCTION {prefix}reject_problem_rewrite()"
            )
        else:
            op.execute(
                f"CREATE TRIGGER reject_rewrite_{table} BEFORE UPDATE ON {table} "
                "BEGIN SELECT RAISE(ABORT, 'immutable problem record'); END"
            )


def downgrade() -> None:
    schema = None if op.get_context().dialect.name == "sqlite" else "physicsos_product"
    # An older service cannot enforce these grants. Never revive a revoked upload or declassify bound events.
    versions = sa.table("conversation_problem_versions", sa.column("revision"), schema=schema)
    uploads = sa.table("agent_attachments", sa.column("revoked_at"), schema=schema)
    if (
        op.get_context().as_sql
        or op.get_bind().scalar(sa.select(versions.c.revision).limit(1)) is not None
        or op.get_bind().scalar(
            sa.select(uploads.c.revoked_at).where(uploads.c.revoked_at.is_not(None)).limit(1)
        )
        is not None
    ):
        raise RuntimeError("Archive the problem ledger and withdrawn uploads before downgrading 0011")
    for name in (
        "agent_problem_scene_sources",
        "agent_run_problem_bindings",
        "conversation_problem_versions",
        "conversation_problems",
    ):
        op.drop_table(name, schema=schema)
    if schema:
        op.execute("DROP FUNCTION physicsos_product.reject_problem_rewrite()")
    op.drop_column("agent_attachments", "revoked_at", schema=schema)
