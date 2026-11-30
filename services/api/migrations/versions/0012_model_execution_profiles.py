"""Operator-declared, role-scoped chat routes. Legacy rows claim no capabilities."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0012_model_execution_profiles"
down_revision = "0011_problem_ledger"
branch_labels = None
depends_on = None


def upgrade() -> None:
    schema = None if op.get_context().dialect.name == "sqlite" else "physicsos_product"
    json = sa.JSON().with_variant(JSONB(), "postgresql")
    for column in (
        sa.Column("model_profiles_json", json, nullable=False, server_default=sa.text("'{}'")),
        sa.Column("route_role", sa.String(24), nullable=False, server_default="main"),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
    ):
        op.add_column("model_pool_channels", column, schema=schema)
    op.add_column("model_pool_keys", sa.Column("key_version", sa.Integer(), nullable=False, server_default="1"),
                  schema=schema)


def downgrade() -> None:
    schema = None if op.get_context().dialect.name == "sqlite" else "physicsos_product"
    op.drop_column("model_pool_keys", "key_version", schema=schema)
    for name in ("revision", "route_role", "model_profiles_json"):
        op.drop_column("model_pool_channels", name, schema=schema)
