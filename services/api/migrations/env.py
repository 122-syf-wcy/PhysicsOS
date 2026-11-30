from __future__ import annotations

import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy import pool
from sqlalchemy.ext.asyncio import async_engine_from_config

from physicsos_api.agent import context_history_models  # noqa: F401 — register the context cache
from physicsos_api.agent_os import models as agent_os_models  # noqa: F401 — register Agent OS tables
from physicsos_api.config import get_settings
from physicsos_api.conversations import problem_models  # noqa: F401 -- register immutable problem ledger
from physicsos_api.db import models  # noqa: F401 — register metadata tables
from physicsos_api.db.base import Base
from physicsos_api.experiments import models as experiments_models  # noqa: F401 — register P3 tables
from physicsos_api.identity import models as identity_models  # noqa: F401 — register P7 tables
from physicsos_api.ops import models as ops_models  # noqa: F401 — register P6 tables
from physicsos_api.papers import models as papers_models  # noqa: F401 — register P5 tables
from physicsos_api.teaching import models as teaching_models  # noqa: F401 — register P4 tables

config = context.config
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

config.set_main_option("sqlalchemy.url", get_settings().resolved_database_url().replace("%", "%%"))
target_metadata = Base.metadata


def run_migrations_offline() -> None:
    context.configure(
        url=config.get_main_option("sqlalchemy.url"),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        version_table=config.get_main_option("version_table"),
        compare_type=True,
        include_schemas=True,
    )
    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection) -> None:
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        version_table=config.get_main_option("version_table"),
        compare_type=True,
        include_schemas=True,
    )
    with context.begin_transaction():
        context.run_migrations()


async def run_migrations_online() -> None:
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)
    await connectable.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    asyncio.run(run_migrations_online())
