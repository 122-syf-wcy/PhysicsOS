"""Delegate scene-optional visual jobs and grant read access to immutable artifact versions."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0010_visual_jobs"
down_revision = "0009_model_pool_context_windows"
branch_labels = None
depends_on = None


def _schema() -> str | None:
    return None if op.get_context().dialect.name == "sqlite" else "physicsos_product"


def upgrade() -> None:
    schema = _schema()
    with op.batch_alter_table("question_code_jobs", schema=schema) as jobs:
        jobs.alter_column("scene_id", existing_type=sa.String(200), nullable=True)
        jobs.alter_column("scene_revision", existing_type=sa.Integer(), nullable=True)
        jobs.alter_column("scene_sha256", existing_type=sa.String(64), nullable=True)
        jobs.add_column(sa.Column("parent_run_id", sa.String(200)))
        jobs.add_column(sa.Column("account_id", sa.String(128)))
        jobs.add_column(sa.Column("school_id", sa.String(200)))
        jobs.add_column(sa.Column("call_key", sa.String(200)))
        jobs.add_column(sa.Column("event_seq", sa.BigInteger()))
        jobs.add_column(sa.Column("lease_owner", sa.String(200)))
        jobs.add_column(sa.Column("lease_until", sa.DateTime(timezone=True)))
        jobs.create_foreign_key(
            "fk_question_code_jobs_parent_run_id_agent_runs",
            "agent_runs",
            ["parent_run_id"],
            ["id"],
            referent_schema=schema,
            ondelete="CASCADE",
        )
        jobs.create_unique_constraint("uq_qcode_jobs_run_call", ["parent_run_id", "call_key"])
        jobs.create_foreign_key(
            "fk_question_code_jobs_account_id_auth_users",
            "auth_users",
            ["account_id"],
            ["id"],
            referent_schema=schema,
            ondelete="CASCADE",
        )
        jobs.create_index("ix_qcode_jobs_claim", ["status", "lease_until", "created_at"])

    with op.batch_alter_table("question_code_artifacts", schema=schema) as artifacts:
        artifacts.alter_column("child_session_id", existing_type=sa.String(200), nullable=True)
        artifacts.add_column(sa.Column("visual_job_id", sa.String(200)))
        artifacts.create_foreign_key(
            "fk_question_code_artifacts_visual_job_id_question_code_jobs",
            "question_code_jobs",
            ["visual_job_id"],
            ["id"],
            referent_schema=schema,
            ondelete="CASCADE",
        )
        artifacts.create_unique_constraint("uq_question_code_artifacts_visual_job_id", ["visual_job_id"])

    target = f"{schema}.question_code_artifacts.id" if schema else "question_code_artifacts.id"
    user = f"{schema}.auth_users.owner_key" if schema else "auth_users.owner_key"
    op.create_table(
        "question_code_work_grants",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("version_id", sa.String(64), sa.ForeignKey(target, ondelete="CASCADE"), nullable=False),
        sa.Column("account_id", sa.String(200), nullable=False),
        sa.Column("owner_key", sa.String(300), sa.ForeignKey(user, ondelete="CASCADE"), nullable=False),
        sa.Column("school_id", sa.String(200), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=schema,
    )
    op.create_index(
        "ix_qcode_grants_version_account",
        "question_code_work_grants",
        ["version_id", "account_id", "expires_at"],
        schema=schema,
    )


def downgrade() -> None:
    schema = _schema()
    # Never turn a delegated private job into an unfenced legacy job during rollback.
    jobs = sa.table("question_code_jobs", sa.column("parent_run_id"), schema=schema)
    if (
        op.get_context().as_sql
        or op.get_bind().scalar(
            sa.select(jobs.c.parent_run_id).where(jobs.c.parent_run_id.is_not(None)).limit(1)
        )
        is not None
    ):
        raise RuntimeError("Archive delegated visual jobs before downgrading 0010_visual_jobs")
    op.drop_table("question_code_work_grants", schema=schema)
    with op.batch_alter_table("question_code_artifacts", schema=schema) as artifacts:
        artifacts.drop_constraint("uq_question_code_artifacts_visual_job_id", type_="unique")
        artifacts.drop_constraint(
            "fk_question_code_artifacts_visual_job_id_question_code_jobs", type_="foreignkey"
        )
        artifacts.drop_column("visual_job_id")
        artifacts.alter_column("child_session_id", existing_type=sa.String(200), nullable=False)
    with op.batch_alter_table("question_code_jobs", schema=schema) as batch:
        batch.drop_index("ix_qcode_jobs_claim")
        batch.drop_constraint("uq_qcode_jobs_run_call", type_="unique")
        batch.drop_constraint("fk_question_code_jobs_parent_run_id_agent_runs", type_="foreignkey")
        batch.drop_constraint("fk_question_code_jobs_account_id_auth_users", type_="foreignkey")
        for name in (
            "lease_until",
            "lease_owner",
            "event_seq",
            "call_key",
            "school_id",
            "account_id",
            "parent_run_id",
        ):
            batch.drop_column(name)
        batch.alter_column("scene_id", existing_type=sa.String(200), nullable=False)
        batch.alter_column("scene_revision", existing_type=sa.Integer(), nullable=False)
        batch.alter_column("scene_sha256", existing_type=sa.String(64), nullable=False)
