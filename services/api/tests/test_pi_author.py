from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from langchain_core.messages import AIMessage
from sqlalchemy import select

from physicsos_api.agent import pi_turn
from physicsos_api.agent.pi_contract import PI_GRAPH_AUTHOR, frame
from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import build_workflows
from physicsos_api.app import create_app
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentRun
from physicsos_api.db.repository import RunRepository
from physicsos_api.experiments.models import QuestionCodeJob
from physicsos_api.generation.visual_jobs import cancel_visual_job, submit_visual_job
from physicsos_api.identity.models import AuthSchool, AuthUser
from test_p2_platform import TEACHER, TEACHER_HEADERS, FakePhysics, MultiUserFakeAuth
from test_p2_platform import db as db
from test_pi_turn import URL, ScriptedModel, _configured, _one_final

REQUEST = "请制作一个演示滑块下滑的斜面动画，可调倾角。"
DURING = "什么是惯性？"
CONCEPT = "惯性是物体保持原有运动状态的性质。"
PRESENTATION = "可以打开演示观察倾角的影响。"
PROPOSAL = "viz_submit"


class ScriptedAuthor(ScriptedModel):
    def __init__(self, *, propose: bool = True, finish_reason: str = "tool_calls") -> None:
        super().__init__(False)
        self.propose = propose
        self.finish_reason = finish_reason

    def bind_tools(self, tools: list[dict[str, Any]]) -> ScriptedAuthor:
        assert [tool["function"]["name"] for tool in tools] == [PROPOSAL]
        return self

    async def ainvoke(self, messages: list[Any]) -> AIMessage:
        self.requests.append(messages)
        question = messages[-1].content
        if question == REQUEST:
            if self.propose:
                return AIMessage(
                    content="",
                    tool_calls=[{"id": "author-proposal", "name": PROPOSAL, "args": {}}],
                    response_metadata={"finish_reason": self.finish_reason},
                )
            return AIMessage(content="暂不派单。")
        if question == DURING:
            return AIMessage(content=CONCEPT)
        assert "作品已由平台验收" in messages[0].content
        return AIMessage(content=PRESENTATION)


async def seed_teacher(database: Database) -> None:
    async with database.sessions.begin() as session:
        session.add(AuthSchool(id=TEACHER.school_id, name="验证学校"))
        session.add(
            AuthUser(
                id=TEACHER.account_id,
                owner_key=TEACHER.owner_key,
                school_id=TEACHER.school_id,
                username=TEACHER.username,
                display_name="验证教师",
                role=TEACHER.role,
                password_hash="unused",
            )
        )


@pytest.mark.parametrize("case", ["submit", "decline", "forged", "cancelled", "incomplete", "cancelled-job"])
async def test_author_requires_a_committed_proposal_before_queue_admission(
    db: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    case: str,
) -> None:
    await seed_teacher(db)
    settings = _configured(tmp_path, False).model_copy(update={"pi_author_enabled": True})
    auth, physics = MultiUserFakeAuth(), FakePhysics()
    model = ScriptedAuthor(
        propose=case != "decline", finish_reason="stop" if case == "incomplete" else "tool_calls"
    )
    app = create_app(settings, database=db, auth_provider=auth, physics_runtime=physics, model_gateway=model)
    transport = httpx.ASGITransport(app=app)

    async def pi_fixture(request: httpx.Request) -> httpx.Response:
        assert request.url.path == f"/internal/pi/v3/runs/{rid}/turn"
        payload = json.loads(request.content)
        assert payload["prompt"] == REQUEST and payload["problemRef"] is None
        assert payload["limits"] == {"maxModelRounds": 1, "maxToolCalls": 1}
        if case != "forged":
            async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as callback:
                callback_path = f"/internal/agent/v3/runs/{rid}/model-rounds/1"
                kwargs = {
                    "json": {"afterToolCallId": None},
                    "headers": {"authorization": "Bearer " + payload["runTicket"]},
                }
                first = (await callback.post(callback_path, **kwargs)).raise_for_status().json()
                if case == "incomplete":
                    assert first["type"] == "error" and first["code"] == "PI_MODEL_TERMINAL_INVALID"
                    return httpx.Response(200, content=frame(1, "error", code=first["code"]))
                assert first == (await callback.post(callback_path, **kwargs)).raise_for_status().json()
                assert first["stopReason"] == ("stop" if case == "decline" else "tool_use")
            if case == "cancelled":
                async with db.sessions() as session:
                    assert await RunRepository(session).cancel(TEACHER, rid)
            elif case == "cancelled-job":
                async with db.sessions() as session:
                    row = await session.get(AgentRun, rid)
                    assert row and row.lease_owner
                    lease = (row.lease_owner, row.lease_epoch)
                job = await submit_visual_job(
                    db,
                    TEACHER,
                    session_id=sid,
                    parent_run_id=rid,
                    call_key="visual-author",
                    brief=REQUEST,
                    mode="animation",
                    attachment_ids=[],
                    parent_lease=lease,
                )
                assert (await cancel_visual_job(db, TEACHER, job["id"]))["status"] == "cancelled"
        return httpx.Response(
            200, content=frame(1, "draft", text="declined" if case == "decline" else PROPOSAL, claims=[])
        )

    monkeypatch.setattr(
        pi_turn, "_new_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(pi_fixture))
    )
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=transport,
            base_url="http://testserver",
            headers=TEACHER_HEADERS,
        ) as api,
    ):
        sid = (await api.post(f"{URL}/sessions", json={})).raise_for_status().json()["id"]
        url = f"{URL}/sessions/{sid}/runs"
        request = {"sessionId": sid, "requestId": "author-fixture", "content": REQUEST}
        rid = (await api.post(url, json=request)).raise_for_status().json()["runId"]
        worker = AgentWorker(
            settings, db, auth, app.state.knowledge_retriever, physics, build_workflows(settings, model)
        )
        assert await worker.run_once()
        assert (await api.post(url, json=request)).raise_for_status().json()["runId"] == rid
        assert not await worker.run_once()
        run, events = await _one_final(db, sid, rid)
        async with db.sessions() as session:
            accepted = await session.get(AgentRun, rid)
            jobs = list(
                await session.scalars(select(QuestionCodeJob).where(QuestionCodeJob.parent_run_id == rid))
            )
        assert accepted is not None and accepted.graph_name == PI_GRAPH_AUTHOR
        assert len(model.requests) == (0 if case == "forged" else 1)
        assert len(jobs) == int(case in {"submit", "cancelled-job"})
        answers = [event.data for event in events if event.event_type == "assistant.message"]
        if case == "submit":
            assert run.status == "completed" and jobs[0].status == "queued"
            (answer,) = answers
            assert answer["jobId"] == jobs[0].id and answer["evidenceStatus"] == "delegated"
            assert "versionId" not in answer
        elif case == "decline":
            assert run.status == "completed" and answers[0]["evidenceStatus"] == "not_submitted"
        elif case == "cancelled-job":
            (answer,) = answers
            assert run.status == "completed" and jobs[0].status == "cancelled"
            assert answer["jobId"] == jobs[0].id and answer["evidenceStatus"] == "not_submitted"
            assert "已取消" in answer["content"]
        else:
            assert not answers and run.status == ("cancelled" if case == "cancelled" else "failed")
            if case == "forged":
                assert events[-1].data["code"] == "PI_DRAFT_NOT_READY"
            elif case == "incomplete":
                assert events[-1].data["code"] == "PI_MODEL_TERMINAL_INVALID"
