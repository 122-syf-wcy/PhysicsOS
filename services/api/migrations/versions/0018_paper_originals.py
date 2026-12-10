"""Store immutable, manually reviewed original exam revisions."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0018_paper_originals"
down_revision = "0017_moderation_cursors"
branch_labels = None
depends_on = None


def _schema() -> str | None:
    return None if op.get_context().dialect.name == "sqlite" else "physicsos_product"


def upgrade() -> None:
    schema = _schema()
    prefix = f"{schema}." if schema else ""
    op.create_table(
        "paper_original_revisions",
        sa.Column(
            "source_id",
            sa.String(160),
            sa.ForeignKey(prefix + "paper_sources.id", ondelete="RESTRICT"),
            primary_key=True,
        ),
        sa.Column("revision", sa.Integer(), primary_key=True),
        sa.Column("school_id", sa.String(128)),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("edition", sa.String(120), nullable=False),
        sa.Column("manifest_json", sa.JSON().with_variant(JSONB(), "postgresql"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True)),
        sa.Column("imported_by", sa.String(200), nullable=False),
        sa.Column("imported_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("approved_by", sa.String(200)),
        sa.Column("approved_at", sa.DateTime(timezone=True)),
        sa.Column("withdrawn_by", sa.String(200)),
        sa.Column("withdrawn_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("revision >= 1", name="revision_positive"),
        sa.CheckConstraint("status IN ('pending', 'approved', 'withdrawn')", name="status_valid"),
        sa.CheckConstraint("(approved_at IS NULL) = (approved_by IS NULL)", name="approval_record_complete"),
        sa.CheckConstraint(
            "(status = 'withdrawn') = (withdrawn_at IS NOT NULL AND withdrawn_by IS NOT NULL) "
            "AND (withdrawn_at IS NULL) = (withdrawn_by IS NULL)",
            name="withdrawal_record_complete",
        ),
        sa.CheckConstraint(
            "(status <> 'approved' OR approved_at IS NOT NULL) AND "
            "(status <> 'pending' OR approved_at IS NULL)",
            name="approval_status_consistent",
        ),
        schema=schema,
    )
    op.create_index(
        "ix_paper_original_revisions_status_approval",
        "paper_original_revisions",
        ["status", "approved_at"],
        schema=schema,
    )
    op.create_index(
        "uq_paper_original_revisions_current",
        "paper_original_revisions",
        ["source_id"],
        schema=schema,
        unique=True,
        sqlite_where=sa.text("status = 'approved'"),
        postgresql_where=sa.text("status = 'approved'"),
    )
    op.create_table(
        "paper_original_urls",
        sa.Column("source_id", sa.String(160), primary_key=True),
        sa.Column("revision", sa.Integer(), primary_key=True),
        sa.Column("url", sa.String(2048), primary_key=True),
        sa.ForeignKeyConstraint(
            ["source_id", "revision"],
            [prefix + "paper_original_revisions.source_id", prefix + "paper_original_revisions.revision"],
            ondelete="CASCADE",
        ),
        schema=schema,
    )
    op.create_index("ix_paper_original_urls_url", "paper_original_urls", ["url"], schema=schema)

    # Review may change lifecycle fields, never the content bound to the revision/digest.
    immutable = (
        "source_id, revision, school_id, digest, edition, manifest_json, expires_at, imported_by, imported_at"
    )
    trigger = f"BEFORE UPDATE OF {immutable} ON {prefix}paper_original_revisions FOR EACH ROW"
    if schema:
        op.execute(
            f"CREATE FUNCTION {prefix}reject_paper_original_rewrite() RETURNS trigger LANGUAGE plpgsql "
            "AS $$ BEGIN RAISE EXCEPTION 'immutable original exam revision'; END; $$"
        )
        op.execute(
            f"CREATE TRIGGER reject_paper_original_rewrite {trigger} "
            f"EXECUTE FUNCTION {prefix}reject_paper_original_rewrite()"
        )
    else:
        op.execute(
            f"CREATE TRIGGER reject_paper_original_rewrite {trigger} "
            "BEGIN SELECT RAISE(ABORT, 'immutable original exam revision'); END"
        )


def downgrade() -> None:
    schema = _schema()
    op.drop_table("paper_original_urls", schema=schema)
    op.drop_table("paper_original_revisions", schema=schema)
    if schema:
        op.execute(f"DROP FUNCTION {schema}.reject_paper_original_rewrite()")
