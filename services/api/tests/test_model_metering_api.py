from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any, AsyncIterator

import pytest
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.api.routes import run_metering
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Base, Database
from physicsos_api.db.models import AgentRun, AgentSession
from physicsos_api.schemas import Actor, RunStatus
from physicsos_api.teaching.models import UsageReceipt

ACTOR = Actor(account_id="acct", owner_key="sch:teacher", school_id="sch", username="teacher", role="TEACHER")


@pytest.mark.asyncio
async def test_metering_api_is_scoped_to_authenticated_same_session_and_run_state(tmp_path):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'metering-api.db'}",
        execution_options={"schema_translate_map": {"physicsos_product": None, "physicsos_migration": None}},
    )
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(UsageReceipt.__table__.create, checkfirst=True)
    database = Database(Settings(environment="test"), engine=engine)
    start = datetime.now(UTC) - timedelta(seconds=8)
    async with database.sessions.begin() as db:
        db.add(
            AgentSession(
                id="s",
                account_id=ACTOR.account_id,
                owner_key=ACTOR.owner_key,
                school_id=ACTOR.school_id,
                title="offline",
                status="active",
                archived=False,
                mode="tutor",
                next_seq=1,
            )
        )
        db.add(
            AgentRun(
                id="r",
                account_id=ACTOR.account_id,
                owner_key=ACTOR.owner_key,
                school_id=ACTOR.school_id,
                role=ACTOR.role,
                session_id="s",
                request_id="q",
                graph_name="physicsos.tutor.v1",
                input_sha256="a" * 64,
                status=RunStatus.RUNNING.value,
                cursor="model",
                created_at=start,
                lease_epoch=0,
                state_json={},
                step_index=0,
            )
        )
    async with database.sessions() as db:
        running = await run_metering("r", ACTOR, db)
        assert running["runId"] == "r" and running["sessionId"] == "s"
        assert running["taskWallMs"] >= 7_000 and running["attempts"] == []
        with pytest.raises(HTTPException) as error:
            await run_metering("foreign", ACTOR, db)
        assert error.value.status_code == 404
        other = Actor(
            account_id="other", owner_key="sch:other", school_id="sch", username="other", role="TEACHER"
        )
        with pytest.raises(HTTPException) as error:
            await run_metering("r", other, db)
        assert error.value.status_code == 404
    await database.close()
