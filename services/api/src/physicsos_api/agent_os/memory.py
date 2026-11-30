from __future__ import annotations

import hashlib
import json
from typing import Any

from sqlalchemy import delete, exists, false, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent_os.models import (
    AgentMemory,
    AgentMemoryOperation,
    AgentMemorySettings,
    AgentMemoryUse,
)
from physicsos_api.core.errors import ApiError
from physicsos_api.db.models import AgentProject
from physicsos_api.identity.models import AuthAccountDeletion, AuthSchool, AuthUser
from physicsos_api.schemas import Actor


class MemoryResolutionError(ApiError):
    def __init__(
        self, code: str = "MEMORY_UNAVAILABLE", *, status: int = 409, message: str = "memory unavailable"
    ) -> None:
        super().__init__(code, status, message)


def ownership(model: Any, actor: Actor) -> tuple[Any, ...]:
    return (
        model.account_id == actor.account_id,
        model.owner_key == actor.owner_key,
        model.school_id == actor.school_id,
    )


def owner_key(actor: Actor) -> tuple[str, str, str]:
    return actor.account_id, actor.owner_key, actor.school_id


async def memory_owner_active(db: AsyncSession, actor: Actor, *, lock: bool = False) -> bool:
    # create_app registers the injected (non-native) owner guard on its session factory.
    guard = db.info.get("problem_owner_guard")
    if guard is not None:
        return bool(await guard.is_owner_active(actor))
    stmt = (
        select(AuthUser.id)
        .join(AuthSchool, AuthSchool.id == AuthUser.school_id)
        .where(
            AuthUser.id == actor.account_id,
            AuthUser.owner_key == actor.owner_key,
            AuthUser.school_id == actor.school_id,
            AuthUser.role == actor.role,
            AuthUser.status == "active",
            AuthSchool.status == "active",
            ~exists().where(AuthAccountDeletion.owner_key == AuthUser.owner_key),
        )
    )
    # Publication may already hold a SHARE lock here for the problem binding. Never upgrade it.
    if lock:
        stmt = stmt.with_for_update(read=True, of=AuthUser)
    return await db.scalar(stmt) is not None


async def lock_memory_writes(db: AsyncSession, actor: Actor) -> None:
    dialect = db.get_bind().dialect.name
    if dialect == "postgresql":
        # Serialize settings, version changes, use receipts, and erasure even before any row exists.
        lock_id = bytes.fromhex(_digest(("physicsos:memory", *owner_key(actor))))[:8]
        await db.execute(select(func.pg_advisory_xact_lock(int.from_bytes(lock_id, "big", signed=True))))
    elif dialect == "sqlite":
        # SQLite ignores row locks. Reserve its write lock before taking a snapshot; no row is changed.
        await db.execute(
            update(AgentMemorySettings).where(false()).values(enabled=AgentMemorySettings.enabled)
        )


async def erase_memory_data(db: AsyncSession, actor: Actor) -> None:
    """Purge all memories and metadata for the locked principal."""
    for model in (AgentMemoryUse, AgentMemoryOperation, AgentMemorySettings, AgentMemory):
        await db.execute(delete(model).where(*ownership(model, actor)))


def enabled_for(actor: Actor) -> Any:
    return ~exists().where(*ownership(AgentMemorySettings, actor), AgentMemorySettings.enabled.is_(False))


def owned_project(actor: Actor, project_id: Any) -> Any:
    return select(AgentProject.id).where(AgentProject.id == project_id, *ownership(AgentProject, actor))


async def require_project(
    db: AsyncSession, actor: Actor, project_id: str | None, *, lock: bool = False
) -> None:
    if project_id is not None:
        stmt = owned_project(actor, project_id)
        if await db.scalar(stmt.with_for_update(read=True) if lock else stmt) is None:
            raise MemoryResolutionError("MEMORY_UNAVAILABLE", status=404, message="project not found")


def _digest(value: Any) -> str:
    data = json.dumps(value, sort_keys=True, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(data.encode()).hexdigest()


def operation_fingerprint(
    actor: Actor, operation_id: str | None, verb: str, payload: dict[str, Any]
) -> tuple[str, str] | None:
    if operation_id is None:
        return None
    scope = owner_key(actor)
    # Store neither the client key nor the payload. Payload digests are separated per client key.
    return _digest(("key", scope, operation_id)), _digest(("input", scope, operation_id, verb, payload))
