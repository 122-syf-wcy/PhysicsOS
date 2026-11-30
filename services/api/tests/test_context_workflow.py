from __future__ import annotations

from pathlib import Path
from uuid import uuid4

import httpx

from physicsos_api.agent.context_history_models import AgentContextCompaction
from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import build_workflows
from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentEvent, AgentRun, AgentSession
from test_p2_platform import TEACHER, TEACHER_HEADERS, FakePhysics, FakeStreamingGateway, MultiUserFakeAuth
from test_p2_platform import db as db
from test_pi_turn import URL, _one_final

QUESTION = "什么是惯性？"
REPLY = "惯性是物体保持原有运动状态的性质。"


async def seed_dialogue(db: Database, sid: str, *, turns: int = 32) -> None:
    async with db.sessions.begin() as session:
        events: list[AgentEvent] = []
        for i in range(turns):
            rid = uuid4().hex
            session.add(
                AgentRun(
                    id=rid,
                    session_id=sid,
                    account_id=TEACHER.account_id,
                    owner_key=TEACHER.owner_key,
                    school_id=TEACHER.school_id,
                    request_id=rid,
                    role=TEACHER.role,
                    graph_name="physicsos.tutor.v1",
                    input_sha256="0" * 64,
                    status="completed",
                    state_json={"mode": "tutor"},
                    cursor="done",
                )
            )
            for offset, event_type, content in (
                (1, "user.message", f"第{i}轮老师提问。" + "回顾此前讨论。" * 12),
                (2, "assistant.message", f"第{i}轮助教回答。" + "这是已经完成的讨论。" * 16),
            ):
                events.append(
                    AgentEvent(
                        id=uuid4().hex,
                        run_id=rid,
                        session_id=sid,
                        account_id=TEACHER.account_id,
                        seq=2 * i + offset,
                        event_type=event_type,
                        payload={"content": content},
                    )
                )
        await session.flush()
        session.add_all(events)
        row = await session.get(AgentSession, sid)
        assert row is not None
        row.next_seq = 2 * turns
        row.compaction_summary = "old-summary-must-not-be-sent"


async def test_snapshot_history_reaches_hot_and_cold_models_identically(db: Database, tmp_path: Path) -> None:
    projections = []
    for hot in (True, False):
        settings = Settings(
            environment="test",
            context_history_enabled=True,
            in_process_chat_streaming=hot,
            agent_max_run_seconds=120,
            blob_storage_dir=tmp_path,
        )
        models, auth, physics = FakeStreamingGateway([REPLY]), MultiUserFakeAuth(), FakePhysics()
        app = create_app(
            settings, database=db, auth_provider=auth, model_gateway=models, physics_runtime=physics
        )
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://testserver",
                headers=TEACHER_HEADERS,
            ) as api,
        ):
            sid = (await api.post(f"{URL}/sessions", json={})).raise_for_status().json()["id"]
            await seed_dialogue(db, sid)
            rid = (
                (
                    await api.post(
                        f"{URL}/sessions/{sid}/runs",
                        json={
                            "sessionId": sid,
                            "requestId": "snapshot",
                            "content": QUESTION,
                            "contextWindowTokens": 46_000,
                            "contextScope": "full",
                        },
                    )
                )
                .raise_for_status()
                .json()["runId"]
            )
            if not hot:
                worker = AgentWorker(
                    settings,
                    db,
                    auth,
                    app.state.knowledge_retriever,
                    physics,
                    build_workflows(settings, models),
                )
                assert await worker.run_once()
                assert await worker.run_once()
            run, _ = await _one_final(db, sid, rid)
            assert run.status == "completed" and models.bound.calls == 1
            messages = [(m.type, m.content) for m in models.bound.last_messages]
            assert messages[-1] == ("human", QUESTION)
            assert any("旧对话摘要，仅作参考" in m for _, m in messages)
            assert "old-summary-must-not-be-sent" not in str(messages)
            async with db.sessions() as session:
                head = await session.get(AgentContextCompaction, sid)
                assert head is not None and head.as_of_seq == 65
            projections.append(messages)
    assert projections[0] == projections[1]


async def test_snapshot_preflight_does_not_send_an_oversized_prompt(db: Database, tmp_path: Path) -> None:
    settings = Settings(environment="test", context_history_enabled=True, blob_storage_dir=tmp_path)
    models = FakeStreamingGateway([REPLY])
    app = create_app(
        settings,
        database=db,
        auth_provider=MultiUserFakeAuth(),
        model_gateway=models,
        physics_runtime=FakePhysics(),
    )
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            headers=TEACHER_HEADERS,
        ) as api,
    ):
        sid = (await api.post(f"{URL}/sessions", json={})).raise_for_status().json()["id"]
        rid = (
            (
                await api.post(
                    f"{URL}/sessions/{sid}/runs",
                    json={
                        "sessionId": sid,
                        "requestId": "snapshot-oversize",
                        "content": QUESTION + "x" * 9000,
                        "contextWindowTokens": 8192,
                        "contextScope": "single",
                    },
                )
            )
            .raise_for_status()
            .json()["runId"]
        )
        run, events = await _one_final(db, sid, rid)
        assert run.status == "failed" and models.bound.calls == 0
        assert any(event.data.get("code") == "CONTEXT_WINDOW_EXCEEDED" for event in events)
        meter = (await api.get(f"{URL}/runs/{rid}/metering")).raise_for_status().json()
        assert meter["attempts"] == []
