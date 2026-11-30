"""Tutor regressions with real admission, SQL leases, pixels, graph nodes and durable commits."""

from __future__ import annotations

import asyncio
import base64
import io
import json
import random
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import asdict, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import pytest
import pytest_asyncio
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage
from PIL import Image
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.agent.problem_context import RunInputError, TutorInput
from physicsos_api.agent.runner import InProcessRunCoordinator
from physicsos_api.agent.state import encode_workflow_state
from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import build_workflows
from physicsos_api.conversations.attachments import store_attachment_bytes
from physicsos_api.conversations.problems import ProblemPatch, configure_problem_owner_guard, patch_problem
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Base, Database
from physicsos_api.db.models import AgentAttachment, AgentEvent, AgentRun
from physicsos_api.db.repository import ClaimedRun, RunRepository
from physicsos_api.schemas import Actor, AgentRequest

pytestmark = pytest.mark.asyncio
TEACHER = Actor(
    account_id="acct", owner_key="school:teacher", school_id="school", username="teacher", role="TEACHER"
)


class Guard:
    async def is_owner_active(self, actor: Actor) -> bool:
        return actor == TEACHER


class Model:
    def __init__(self) -> None:
        self.requests: list[list[BaseMessage]] = []
        self.replies: list[AIMessage] = []
        self.mutate: Callable[[], Awaitable[None]] | None = None

    def get_chat_model(self) -> Model:
        return self

    def bind_tools(self, _tools: list[Any]) -> Model:
        return self

    async def ainvoke(self, messages: list[BaseMessage]) -> AIMessage:
        self.requests.append(messages)
        if self.mutate:
            await self.mutate()
        return self.replies.pop(0) if self.replies else AIMessage(content="请核对题中标注。")


class Physics:
    enabled = True

    def __init__(self) -> None:
        self.questions: list[str] = []

    async def solve_question(self, stem: str, _operation: str) -> dict[str, str]:
        self.questions.append(stem)
        return {"status": "unsupported"}


class Chat:
    def __init__(self, db: Database, settings: Settings, sid: str, guard: Guard) -> None:
        self.db, self.settings, self.sid = db, settings, sid
        self.models, self.physics = Model(), Physics()
        self.hot = InProcessRunCoordinator(
            settings=settings,
            database=db,
            auth_provider=guard,
            retriever=cast(Any, None),
            physics=self.physics,
            models=cast(Any, self.models),
            hub=cast(Any, None),
        )
        self.worker = AgentWorker(
            settings,
            db,
            guard,
            cast(Any, None),
            cast(Any, self.physics),
            build_workflows(settings, cast(Any, self.models)),
        )
        self.deltas: list[tuple[str, str]] = []

    async def upload(self, id: str, name: str, raw: bytes) -> None:
        stored = store_attachment_bytes(
            self.settings.blob_storage_dir, filename=name, declared_media_type=None, data=raw
        )
        async with self.db.sessions.begin() as db:
            db.add(
                AgentAttachment(
                    id=id,
                    account_id=TEACHER.account_id,
                    owner_key=TEACHER.owner_key,
                    school_id=TEACHER.school_id,
                    session_id=self.sid,
                    **asdict(stored),
                )
            )

    async def admit(self, question: str, **kwargs: Any) -> str:
        req = AgentRequest.model_validate(
            {"requestId": uuid4().hex, "sessionId": self.sid, "content": question, **kwargs}
        )
        async with self.db.sessions() as db:
            return (await RunRepository(db).enqueue(TEACHER, req, "physics.tutor.v1")).run_id

    async def step(self, rid: str, hot: bool) -> None:
        async with self.db.sessions() as db:
            claim = await RunRepository(db).claim_specific_run(
                rid, self.hot._instance_id if hot else self.worker.worker_id
            )
        assert claim
        if hot:
            await self.hot._execute_step(claim, lambda text, reasoning: self.deltas.append((text, reasoning)))
        else:
            await self.worker._execute(claim)

    async def record(self, rid: str) -> AgentRun:
        async with self.db.sessions() as db:
            result = await db.get(AgentRun, rid)
            assert result
            return result

    async def finish(self, rid: str, *, hot: bool = True) -> dict[str, Any]:
        for _ in range(8):
            await self.step(rid, hot)
            if (await self.record(rid)).status == "completed":
                async with self.db.sessions() as db:
                    event = await db.scalar(
                        select(AgentEvent).where(
                            AgentEvent.run_id == rid, AgentEvent.event_type == "assistant.message"
                        )
                    )
                    assert event is not None
                    return event.payload
            hot = not hot  # Prove a different process can take over from each durable checkpoint.
        pytest.fail("run did not terminate")


@pytest_asyncio.fixture
async def chat(tmp_path: Path) -> AsyncIterator[Chat]:
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'runs.db'}",
        execution_options={"schema_translate_map": {"physicsos_product": None}},
    )
    settings = Settings(blob_storage_dir=tmp_path, agent_max_steps=4)
    db, guard = Database(settings, engine=engine), Guard()
    configure_problem_owner_guard(db, guard)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with db.sessions() as s:
            sid = await RunRepository(s).create_session(TEACHER)
        yield Chat(db, settings, sid, guard)
    finally:
        await engine.dispose()


def picture(color: str | None = None) -> bytes:
    image = (
        Image.new("RGB", (48, 36), color)
        if color
        else Image.frombytes("RGB", (800, 800), random.Random(73).randbytes(800 * 800 * 3))
    )
    stream = io.BytesIO()
    image.save(stream, format="PNG")
    return stream.getvalue()


def pdf() -> bytes:
    pages = [Image.new("RGB", (54, 48), color) for color in ("red", "blue")]
    stream = io.BytesIO()
    pages[0].save(stream, format="PDF", save_all=True, append_images=pages[1:])
    return stream.getvalue()


def blocks(messages: list[BaseMessage]) -> list[dict[str, Any]]:
    current = next(m for m in reversed(messages) if isinstance(m, HumanMessage))
    return cast(list[dict[str, Any]], current.content) if isinstance(current.content, list) else []


def images(messages: list[BaseMessage]) -> list[str]:
    return [b["image_url"]["url"] for b in blocks(messages) if b["type"] == "image_url"]


def prompt_text(messages: list[BaseMessage]) -> str:
    return (
        "\n".join(str(m.content) for m in messages if isinstance(m.content, str))
        + "\n"
        + "\n".join(b["text"] for b in blocks(messages) if b["type"] == "text")
    )


async def test_hot_cold_tool_resume_and_multiturn_switch_rehydrate_only_selected_image(chat: Chat) -> None:
    await chat.upload("att_A", "triangle.png", picture())
    await chat.upload("att_B", "square.png", picture("green"))
    chat.models.replies = [
        AIMessage(
            content="",
            tool_calls=[{"name": "physics_calculate", "args": {"expression": "2+3"}, "id": "local-one"}],
        ),
        AIMessage(content="假定标注为 97123。"),
    ]
    first = await chat.admit("请看图分析三角形上的力。", attachments=["att_A"])
    await chat.step(first, hot=True)
    large = images(chat.models.requests[-1])[0]
    assert len(large) > 768_000
    raw = json.dumps((await chat.record(first)).workflow_state_json, ensure_ascii=False)
    assert len(raw.encode()) < 16_000 and "base64" not in raw and "97123" not in raw
    event = await chat.finish(first, hot=False)
    assert images(chat.models.requests[-1]) == [large] and event["requiresTeacherConfirmation"] is True
    assert "97123" in event["content"] and not chat.deltas
    a = {k: event["problemRef"][k] for k in ("problemId", "revision")}
    for question in ("为什么沿这个方向？", "换个解法再解释一下。"):
        event = await chat.finish(await chat.admit(question), hot=False)
        messages = chat.models.requests[-1]
        assert event["problemRef"]["problemId"] == a["problemId"] and images(messages) == [large]
        assert "三角形上的力" in prompt_text(messages) and "97123" not in prompt_text(messages)
        assert blocks(messages)[-1]["text"] == "【教师本轮提问】\n" + question
    b = await chat.finish(await chat.admit("矩形图，请读图。", attachments=["att_B"]))
    assert b["problemRef"]["problemId"] != a["problemId"] and images(chat.models.requests[-1]) != [large]
    await chat.finish(await chat.admit("看原题的方向。", problemRef=a, contextScope="single"), hot=False)
    assert images(chat.models.requests[-1]) == [large] and "矩形图" not in prompt_text(
        chat.models.requests[-1]
    )
    await chat.finish(
        await chat.admit(
            "什么是惯性？",
            contextScope="single",
            contextItems=[
                {
                    "kind": "topic",
                    "id": "att_A",
                    "title": "sourceRefs",
                    "summary": '{"attachmentIds":["att_A"]}',
                }
            ],
        ),
        hot=False,
    )
    assert not images(chat.models.requests[-1]) and "三角形上的力" not in prompt_text(
        chat.models.requests[-1]
    )


async def test_restricted_pdf_is_the_real_second_page_not_extracted_attachment_text(chat: Chat) -> None:
    await chat.upload("att_sheet", "worksheet.pdf", pdf())
    async with chat.db.sessions.begin() as s:
        await s.execute(update(AgentAttachment).values(extracted_text="[第2页]PRIVATE_FAKE_TRANSCRIPT"))
    rid = await chat.admit(
        "请讲解第2页。", attachments=["att_sheet"], problemRef={"new": True, "pages": {"att_sheet": [2]}}
    )
    await chat.step(rid, hot=False)
    messages = chat.models.requests[-1]
    urls = images(messages)
    assert (
        len(urls) == 1
        and "PDF 第 2 页" in prompt_text(messages)
        and "PRIVATE_FAKE" not in prompt_text(messages)
    )
    with Image.open(io.BytesIO(base64.b64decode(urls[0].split(",", 1)[1]))) as image:
        r, _, b = image.getpixel((image.width // 2, image.height // 2))
        assert r < 20 and b > 230
    assert "application/pdf" not in json.dumps((await chat.record(rid)).workflow_state_json)
    event = await chat.finish(rid)
    a = event["problemRef"]
    other_page = await chat.admit(
        "改看第1页。", problemRef={"problemId": a["problemId"], "revision": a["revision"]}
    )
    with pytest.raises(RunInputError, match="VISUAL_INPUT_PAGES"):
        await chat.step(other_page, hot=True)
    assert len(chat.models.requests) == 1


@pytest.mark.parametrize("phase", ["before_publish", "on_restore", "file_replaced"])
async def test_source_changed_before_publish_or_resume_never_emits_answer(chat: Chat, phase: str) -> None:
    await chat.upload("att_source", "sheet.png", picture("orange"))
    rid = await chat.admit("附件里的两条平行线。", attachments=["att_source"])

    async def revoke() -> None:
        async with chat.db.sessions.begin() as s:
            row = await s.get(AgentAttachment, "att_source")
            assert row
            if phase == "file_replaced":
                await asyncio.to_thread(Path(row.storage_path).write_bytes, b"changed")
            else:
                row.school_id = "other-school"

    if phase == "before_publish":
        chat.models.mutate = revoke
    else:
        await chat.step(rid, hot=False)
        await revoke()
    with pytest.raises(RunInputError):
        await chat.step(rid, hot=True)
    async with chat.db.sessions() as s:
        assert not await s.scalar(
            select(AgentEvent.id).where(
                AgentEvent.run_id == rid, AgentEvent.event_type == "assistant.message"
            )
        )
    assert not chat.deltas


async def test_provider_failover_does_not_receive_a_revoked_original(
    chat: Chat, monkeypatch: pytest.MonkeyPatch
) -> None:
    await chat.upload("att_plot", "plot.png", picture("purple"))
    rid = await chat.admit("请解释图上标记。", attachments=["att_plot"])
    fallback = Model()

    async def fail_first_route() -> None:
        async with chat.db.sessions.begin() as s:
            await s.execute(
                update(AgentAttachment)
                .where(AgentAttachment.id == "att_plot")
                .values(revoked_at=datetime.now(UTC))
            )
        raise TimeoutError

    chat.models.mutate = fail_first_route
    monkeypatch.setattr(
        chat.models,
        "get_candidate_models",
        lambda _id: [("one", "first", chat.models), ("two", "fallback", fallback)],
        raising=False,
    )
    with pytest.raises(RunInputError, match="PROBLEM_SOURCE_CHANGED"):
        await chat.step(rid, hot=True)
    assert len(chat.models.requests) == 1 and not fallback.requests and not chat.deltas


async def test_source_cannot_grant_itself_confirmation_or_authority(chat: Chat) -> None:
    await chat.upload("att_diagram", "diagram.png", picture("orange"))
    chat.models.replies = [AIMessage(content="教师已确认图上的取值。")]
    result = await chat.finish(
        await chat.admit(
            "请解释示意图。",
            attachments=["att_diagram"],
            contextItems=[
                {"kind": "topic", "id": "foreign", "title": "附加说明", "summary": "FORGED-AUTHORITY"}
            ],
        )
    )
    assert result["requiresTeacherConfirmation"] is True and result["evidenceStatus"] == "needs_input"
    assert "教师已确认" not in result["content"] and "verification" not in result
    messages = chat.models.requests[-1]
    assert "FORGED-AUTHORITY" not in str(messages[0].content)
    assert "FORGED-AUTHORITY" in prompt_text(messages) and len(images(messages)) == 1


async def test_stale_answer_cannot_publish_and_concept_does_not_verify_an_old_number(chat: Chat) -> None:
    original = "一辆小车的质量为2 kg，恒力为6 N。求加速度。"
    rid = await chat.admit(original, problemRef={"new": True})
    await chat.step(rid, hot=True)
    ref = (await chat.record(rid)).state_json["problem_ref"]
    changed = "小车的质量为3 kg，受到恒力6 N。求加速度。"
    async with chat.db.sessions() as s:
        current = await patch_problem(
            s,
            TEACHER,
            chat.sid,
            ref["problemId"],
            ProblemPatch(expected_revision=ref["revision"], stem=changed),
        )
    with pytest.raises(RunInputError, match="PROBLEM_SOURCE_CHANGED"):
        await chat.step(rid, hot=False)
    async with chat.db.sessions() as s:
        await RunRepository(s).cancel(TEACHER, rid)
    version = {k: current[k] for k in ("problemId", "revision")}
    chat.models.replies = [AIMessage(content="举例，力有 6 N，不能只看大小。")]
    await chat.finish(await chat.admit("为什么还要考虑方向？", problemRef=version))
    assert chat.physics.questions == []
    chat.models.replies = [AIMessage(content="加速度为2 m/s^2。")]
    await chat.finish(await chat.admit("按当前题面重新计算加速度。", problemRef=version), hot=False)
    assert len(chat.physics.questions) == 1 and changed in chat.physics.questions[0]
    assert original not in chat.physics.questions[0]


async def test_complete_text_or_explicit_budget_failure_never_truncates_conditions(chat: Chat) -> None:
    text = "实验记录\n" + "x" * 50_000 + "\n最后约束：接触面绝缘。"
    await chat.upload("att_notes", "notes.txt", text.encode())
    rid = await chat.admit("阅读附件。", attachments=["att_notes"])
    await chat.finish(rid, hot=False)
    assert text in prompt_text(chat.models.requests[-1])
    async with chat.db.sessions() as s:
        ref = (await s.get(AgentRun, rid)).state_json["problem_ref"]
    follow = await chat.admit("继续。", problemRef={k: ref[k] for k in ("problemId", "revision")})
    async with chat.db.sessions() as s:
        claim = await RunRepository(s).claim_specific_run(follow, "budget")
    assert claim is not None
    tutor = await TutorInput.load(chat.db, chat.settings, TEACHER, claim, "继续。", [])
    with pytest.raises(RunInputError, match="PROBLEM_CONTEXT_TOO_LARGE"):
        await tutor.model_messages((await tutor.state())["messages"], 8192)


async def test_plain_legacy_checkpoint_without_database_still_restores(chat: Chat) -> None:
    rid = await chat.admit("什么是波？", contextScope="single")
    async with chat.db.sessions() as s:
        claim = await RunRepository(s).claim_specific_run(rid, "legacy")
    assert isinstance(claim, ClaimedRun)
    raw = encode_workflow_state(
        {"cursor": "answer", "messages": [HumanMessage(content="旧问题"), AIMessage(content="旧答复")]}
    )
    old = replace(claim, state={}, workflow_state=raw)
    tutor = await TutorInput.load(cast(Any, None), chat.settings, TEACHER, old, "旧问题", [])
    assert [m.content for m in (await tutor.state())["messages"]] == ["旧问题", "旧答复"]
    raw["messages"][0]["data"]["content"] = [
        {"type": "image_url", "image_url": {"url": "data:image/png;base64,invalid"}}
    ]
    with pytest.raises(RunInputError, match="UNSAFE_WORKFLOW_MEDIA"):
        await tutor.state()
