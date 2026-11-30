"""Configure per-channel context windows for chat models.

Revision ID: 0009_model_pool_context_windows
Revises: 0008_p7_identity
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0009_model_pool_context_windows"
down_revision = "0008_p7_identity"
branch_labels = None
depends_on = None

SCHEMA = "physicsos_product"


def upgrade() -> None:
    op.add_column(
        "model_pool_channels",
        sa.Column(
            "context_windows_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_column("model_pool_channels", "context_windows_json", schema=SCHEMA)
