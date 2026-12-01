from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from sqlalchemy import DateTime, MetaData, func
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from physicsos_api.core.config import Settings

if TYPE_CHECKING:
    from physicsos_api.agent_os.observability import ObservationWriter

NAMING_CONVENTION = {
    "ix": "ix_%(column_0_label)s",
    "uq": "uq_%(table_name)s_%(column_0_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING_CONVENTION, schema="physicsos_product")


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


def utc_now() -> datetime:
    return datetime.now(UTC)


class Database:
    """Owns a bounded SQLAlchemy pool for one API or worker process."""

    def __init__(self, settings: Settings, engine: AsyncEngine | None = None) -> None:
        self._engine = engine or create_async_engine(
            settings.resolved_database_url(),
            pool_pre_ping=True,
            pool_size=5,
            max_overflow=5,
            pool_recycle=1_200,
        )
        self._owns_engine = engine is None
        self.sessions = async_sessionmaker(self._engine, expire_on_commit=False, autoflush=False)
        self.observation_writer: ObservationWriter | None = None

    @property
    def engine(self) -> AsyncEngine:
        return self._engine

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        async with self.sessions() as session:
            yield session

    async def ping(self) -> bool:
        from sqlalchemy import text

        try:
            async with self._engine.connect() as connection:
                await connection.execute(text("SELECT 1"))
            return True
        except Exception:
            return False

    async def close(self) -> None:
        if self._owns_engine:
            await self._engine.dispose()
