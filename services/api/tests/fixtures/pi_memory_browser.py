"""Serve a built Web candidate against real Pi and a disposable, migrated database."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import uvicorn
from fastapi.staticfiles import StaticFiles
from langchain_core.messages import AIMessage
from sqlalchemy import text

from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.crypto import hash_password
from physicsos_api.core.db import Database
from physicsos_api.identity.models import AuthSchool, AuthUser
from test_pi_v4 import TeachingModel


class BrowserModel(TeachingModel):
    async def ainvoke(self, messages: list[Any]) -> AIMessage:
        context = "\n".join(str(message.content) for message in messages[:-1])
        if "先给提示再讲解" in context:
            return AIMessage(content="先想一想：物体会保持原来的运动状态。")
        if "先给结论再解释" in context:
            return AIMessage(content="结论：惯性不是一种力。")
        return AIMessage(content="惯性是物体保持原来运动状态的性质。")


async def main(password: str) -> None:
    settings = Settings()
    if settings.environment != "test" or settings.pi_agent_url != "http://memory-pi:8100":
        raise RuntimeError("the fixture needs the isolated memory Pi sidecar")
    database = Database(settings)
    async with database.sessions.begin() as db:
        isolated = await db.scalar(text(
            "SELECT current_database() = 'physicsos_verify' AND NOT rolsuper "
            "FROM pg_roles WHERE rolname = current_user"
        ))
        if isolated is not True:
            raise RuntimeError("the fixture needs the dedicated non-superuser verification database")
        db.add(AuthSchool(id="memory-browser", name="记忆验收学校"))
        db.add(AuthUser(
            id="memory-browser-teacher", school_id="memory-browser", owner_key="memory-browser:teacher",
            username="teacher", display_name="验收教师", role="TEACHER",
            password_hash=hash_password(password),
        ))
    app = create_app(settings, database=database, model_gateway=BrowserModel())
    app.mount("/", StaticFiles(directory="/web", html=True))
    await uvicorn.Server(uvicorn.Config(app, host="0.0.0.0", port=8000, access_log=False)).serve()


if __name__ == "__main__":
    asyncio.run(main(Path("/run/configs/browser-password").read_text().strip()))
