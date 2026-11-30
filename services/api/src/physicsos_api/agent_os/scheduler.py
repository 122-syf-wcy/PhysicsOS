from __future__ import annotations

import asyncio
import logging
from contextlib import suppress
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent.turn_router import STUDY_COMMANDS, TeachingFeatures
from physicsos_api.agent_os.cron import next_cron_run
from physicsos_api.agent_os.memory import owned_project, ownership
from physicsos_api.agent_os.models import AgentAutomation
from physicsos_api.agent_os.service import serialize_automation
from physicsos_api.core.db import Database
from physicsos_api.core.errors import ApiError
from physicsos_api.db.repository import RunRepository, canonical_digest
from physicsos_api.identity.models import AuthAccountDeletion, AuthSchool, AuthUser
from physicsos_api.schemas import Actor, AgentRequest, RunReceipt

logger = logging.getLogger("physicsos.agent_os.scheduler")
_AUTOMATION_COMMANDS = STUDY_COMMANDS | {"/plan", "/lab", "/verify"}


async def lock_automation_owner(session: AsyncSession, owner_key: str, school_id: str) -> None:
    # Match the erasure scope, including sessions imported under previous account IDs.
    if session.get_bind().dialect.name == "postgresql":
        lock_id = int(canonical_digest(["physicsos:automation", owner_key, school_id])[:16], 16) - 2**63
        await session.execute(select(func.pg_advisory_xact_lock(lock_id)))


async def _active_owner(session: AsyncSession, row: AgentAutomation) -> Actor | None:
    owner = (await session.execute(
        select(AuthUser.username, AuthUser.role)
        .join(AuthSchool, AuthSchool.id == AuthUser.school_id)
        .where(
            AuthUser.id == row.account_id,
            AuthUser.owner_key == row.owner_key,
            AuthUser.school_id == row.school_id,
            AuthUser.status == "active",
            AuthSchool.status == "active",
            ~exists().where(AuthAccountDeletion.owner_key == AuthUser.owner_key),
        )
    )).one_or_none()
    if owner is None:
        return None
    return Actor(
        account_id=row.account_id, owner_key=row.owner_key, school_id=row.school_id,
        username=owner.username, role=owner.role,
    )


class AutomationScheduler:
    """In-process background cron loop executing due AgentAutomation schedules into real Agent sessions."""

    def __init__(
        self,
        *,
        database: Database,
        coordinator: Any,
        hub: Any,
        teaching_features: TeachingFeatures = TeachingFeatures(),
        poll_interval_seconds: float = 30.0,
    ) -> None:
        self._database = database
        self._coordinator = coordinator
        self._hub = hub
        self._teaching_features = teaching_features
        self._poll_interval = poll_interval_seconds
        self._task: asyncio.Task[None] | None = None
        self._stopped = False

    def start(self) -> None:
        if self._task is None:
            self._stopped = False
            self._task = asyncio.create_task(self._loop(), name="agent-automation-scheduler")

    async def close(self) -> None:
        self._stopped = True
        if self._task is not None:
            self._task.cancel()
            with suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    async def _loop(self) -> None:
        while not self._stopped:
            await asyncio.sleep(self._poll_interval)
            try:
                await self.tick_once()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("AutomationScheduler tick failed (%s)", type(exc).__name__)

    async def tick_once(self) -> int:
        now = datetime.now(UTC)
        due = (AgentAutomation.enabled.is_(True), AgentAutomation.next_run_at <= now)
        async with self._database.sessions() as db_session:
            ids = list(await db_session.scalars(select(AgentAutomation.id).where(*due)))
        triggered = 0
        for automation_id in ids:
            try:
                async with self._database.sessions.begin() as db_session:
                    row = await db_session.scalar(select(AgentAutomation).where(
                        AgentAutomation.id == automation_id, *due,
                    ).with_for_update(skip_locked=True))
                    if row is None:
                        continue
                    next_run_at = next_cron_run(row.cron_expr, after=now)
                    # Roll back a partial dispatch, but still record failure and advance this slot.
                    try:
                        async with db_session.begin_nested():
                            receipt = await self._dispatch(db_session, row, now)
                    except Exception as exc:
                        logger.warning("Automation dispatch failed (%s)", type(exc).__name__)
                        row.last_status = "failed"
                        row.last_summary = exc.message if isinstance(exc, ApiError) else "未能触发：暂时无法创建运行"
                        row.last_session_id = None
                        row.last_run_at = now
                        receipt = None
                    row.next_run_at = next_run_at
                if receipt is not None:
                    self._launch(receipt)
                    triggered += 1
            except Exception as exc:
                logger.warning("Automation trigger failed (%s)", type(exc).__name__)
        return triggered

    async def trigger_now(self, actor: Actor, automation_id: str) -> dict[str, Any] | None:
        async with self._database.sessions.begin() as db_session:
            row = await db_session.scalar(select(AgentAutomation).where(
                AgentAutomation.id == automation_id, *ownership(AgentAutomation, actor),
            ).with_for_update())
            if row is None:
                return None
            receipt = await self._dispatch(db_session, row, datetime.now(UTC), caller=actor)
        self._launch(receipt)
        return {
            "automation": serialize_automation(row, receipt.status.value),
            "sessionId": receipt.session_id,
            "runId": receipt.run_id,
        }

    async def _dispatch(
        self, db_session: AsyncSession, row: AgentAutomation, now: datetime, *, caller: Actor | None = None,
    ) -> RunReceipt:
        await lock_automation_owner(db_session, row.owner_key, row.school_id)
        actor = await _active_owner(db_session, row)
        if actor is None or (caller is not None and caller.role != actor.role):
            message = "账号授权已变更，请重新登录后再试。" if caller else "未能触发：账号授权不可用"
            raise ApiError("OWNER_AUTHORIZATION_UNAVAILABLE", 409, message)
        if row.project_id is not None and await db_session.scalar(
            owned_project(actor, row.project_id).with_for_update(read=True)
        ) is None:
            raise ApiError("AUTOMATION_PROJECT_UNAVAILABLE", 409, "未能触发：任务的项目不可用")

        repo = RunRepository(db_session)
        title = f"[自动化] {row.name} · {now.strftime('%m-%d %H:%M')} UTC"
        session_id = await repo.create_session(
            actor,
            title,
            mode="tutor",
            workspace_id=row.project_id,
            model_id=row.model_id,
            commit=False,
        )
        words = row.prompt.split(maxsplit=1)
        command = words[0].lower() if words else ""
        study = self._teaching_features.enabled and command in STUDY_COMMANDS
        agent_req = AgentRequest(
            request_id=f"auto-{uuid4().hex[:14]}",
            session_id=session_id,
            content=row.prompt,
            mode="tutor",
            model_id=row.model_id,
            search_enabled=not study,
            slash_command=command if command in _AUTOMATION_COMMANDS else None,
            autonomy_mode=row.autonomy_mode if row.autonomy_mode in {"auto", "plan", "turbo", "fast"} else "auto",
            project_id=row.project_id,
        )
        in_process = bool(self._coordinator is not None and self._coordinator.can_handle("tutor"))
        receipt = await repo.enqueue(
            actor,
            agent_req,
            graph_name="physicsos.tutor.v1",
            in_process=in_process,
            teaching_features=self._teaching_features if study else TeachingFeatures(),
            scheduled_study=study,
            commit=False,
        )
        row.last_run_at = now
        row.last_status = receipt.status.value
        row.last_session_id = session_id
        row.last_summary = "已排队"
        row.run_count = (row.run_count or 0) + 1
        row.updated_at = now
        return receipt

    def _launch(self, receipt: RunReceipt) -> None:
        if self._hub is not None:
            self._hub.publish_committed(receipt.session_id)
        if self._coordinator is not None and receipt.queued:
            self._coordinator.launch(receipt.run_id, receipt.session_id, "tutor")
