from __future__ import annotations

from collections.abc import AsyncIterator

import pytest_asyncio
from fastapi import Request
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.app import create_app
from physicsos_api.config import Settings
from physicsos_api.db.base import Base
from physicsos_api.db.session import Database
from physicsos_api.schemas import Actor as ActorIdentity


@pytest_asyncio.fixture
async def database() -> AsyncIterator[Database]:
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        execution_options={"schema_translate_map": {"physicsos_product": None}},
    )
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    db = Database(Settings(database_url="sqlite+aiosqlite:///:memory:"), engine=engine)
    try:
        yield db
    finally:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.drop_all)
        await db.close()


class FakeAuth:
    async def resolve(self, request: Request) -> ActorIdentity:
        if request.cookies.get("physicsos_session") != "valid":
            from fastapi import HTTPException

            raise HTTPException(status_code=401, detail="authentication required")
        return ActorIdentity(
            account_id="acct-1",
            owner_key="school-a:student",
            school_id="school-a",
            username="student",
            role="STUDENT",
        )

    async def close(self) -> None:
        return None


class FakePhysics:
    enabled = True

    async def capabilities(self) -> dict[str, object]:
        return {"schemaVersion": 1, "engines": []}

    async def close(self) -> None:
        return None


def make_client(database: Database) -> TestClient:
    settings = Settings(
        environment="test",
        legacy_auth_url="http://legacy-app:3080",
        trusted_hosts=("testserver",),
    )
    return TestClient(
        create_app(settings, database=database, auth_provider=FakeAuth(), physics_runtime=FakePhysics())
    )


def test_cookie_writes_create_owner_scoped_sessions_and_idempotent_runs(database: Database) -> None:
    with make_client(database) as client:
        assert client.get("/healthz").status_code == 200
        assert client.get("/physicsos/v1/sessions").status_code == 401
        headers = {
            "cookie": "physicsos_session=valid",
            "origin": "http://testserver",
            "sec-fetch-site": "same-origin",
        }
        created = client.post("/physicsos/v1/sessions", headers=headers, json={"title": "物理课"})
        assert created.status_code == 201, created.text
        session_id = created.json()["id"]

        request = {"requestId": "req-1", "sessionId": session_id, "content": "求小球的速度", "mode": "tutor"}
        first = client.post(f"/physicsos/v1/sessions/{session_id}/runs", headers=headers, json=request)
        assert first.status_code == 202, first.text
        retry = client.post(f"/physicsos/v1/sessions/{session_id}/runs", headers=headers, json=request)
        assert retry.status_code == 202
        assert retry.json()["runId"] == first.json()["runId"]

        conflict = client.post(
            f"/physicsos/v1/sessions/{session_id}/runs",
            headers=headers,
            json={**request, "content": "different question"},
        )
        assert conflict.status_code == 409

        with client.stream(
            "GET",
            f"/physicsos/v1/sessions/{session_id}/events",
            headers={"cookie": "physicsos_session=valid"},
        ) as events:
            assert events.status_code == 200
            assert "text/event-stream" in events.headers["content-type"]
            lines = iter(events.iter_lines())
            assert next(lines) == ": connected"
            assert next(lines) == ""
            assert next(lines).startswith("id: 1")
            assert next(lines) == "event: user.message"
            assert next(lines).startswith("data: {")
        assert client.get("/readyz").status_code == 200


def test_writes_require_same_origin_and_cookie_session(database: Database) -> None:
    with make_client(database) as client:
        foreign_origin = {
            "cookie": "physicsos_session=valid",
            "origin": "https://attacker.example",
            "sec-fetch-site": "cross-site",
        }
        assert client.post("/physicsos/v1/sessions", headers=foreign_origin, json={}).status_code == 403
        assert (
            client.post(
                "/physicsos/v1/sessions",
                headers={
                    "authorization": "Bearer read-only-token",
                    "origin": "http://testserver",
                    "sec-fetch-site": "same-origin",
                },
                json={},
            ).status_code
            == 403
        )
