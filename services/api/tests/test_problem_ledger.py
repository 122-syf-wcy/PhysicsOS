from __future__ import annotations

import asyncio
import hashlib
import json
import os
from collections.abc import AsyncIterator
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import Request
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.agent_os.models import AgentRunTrace
from physicsos_api.agent_os.service import AgentOsService
from physicsos_api.api.routes import _public_event, session_events
from physicsos_api.conversations.problem_models import ConversationProblem as Problem
from physicsos_api.conversations.problem_models import ConversationProblemVersion as Version
from physicsos_api.conversations.problem_models import RunProblemBinding as Binding
from physicsos_api.conversations.problems import (
    ProblemAccessDenied,
    ProblemError,
    ProblemPatch,
    get_problem,
    list_problems,
    load_problem_context,
    patch_problem,
)
from physicsos_api.conversations.pubsub import SessionEventHub
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Base, Database
from physicsos_api.db.models import (
    AgentAttachment,
    AgentEvent,
    AgentOutbox,
    AgentRun,
    AgentSession,
    AgentStepReceipt,
)
from physicsos_api.db.repository import ClaimedRun, RunConflict, RunRepository
from physicsos_api.identity.models import AuthSchool, AuthUser
from physicsos_api.schemas import Actor, AgentRequest, RunStatus, SessionRewindInput


@dataclass
class Ledger:
    db: Database
    actor: Actor
    sid: str
    root: Path

    async def new_session(self) -> str:
        async with self.db.sessions() as s:
            return await RunRepository(s).create_session(self.actor)

    async def submit(
        self, content: str, *, key: str | None = None, sid: str | None = None, **fields: Any
    ) -> str:
        req = AgentRequest(
            request_id=key or str(uuid4()), session_id=sid or self.sid, content=content, **fields
        )
        async with self.db.sessions() as s:
            return (await RunRepository(s).enqueue(self.actor, req, "physicsos.tutor.v1")).run_id

    async def load(
        self, rid: str, *, sid: str | None = None, actor: Actor | None = None
    ) -> dict[str, Any] | None:
        return await load_problem_context(
            self.db, actor or self.actor, session_id=sid or self.sid, run_id=rid
        )

    async def patch(self, pid: str, **changes: Any) -> dict[str, Any]:
        async with self.db.sessions() as s:
            return await patch_problem(s, self.actor, self.sid, pid, ProblemPatch(**changes))

    async def file(
        self, name: str = "原题.txt", raw: bytes = b"m = 2 kg", media: str = "text/plain", **fields: Any
    ) -> str:
        key = "att_" + uuid4().hex
        path = self.root / key
        path.write_bytes(raw)
        async with self.db.sessions.begin() as s:
            s.add(
                AgentAttachment(
                    id=key,
                    account_id=self.actor.account_id,
                    owner_key=self.actor.owner_key,
                    school_id=self.actor.school_id,
                    sha256=hashlib.sha256(raw).hexdigest(),
                    byte_size=len(raw),
                    filename=name,
                    storage_path=str(path),
                    media_type=media,
                    **fields,
                )
            )
        return key

    async def claim(self, rid: str) -> ClaimedRun:
        async with self.db.sessions() as s:
            claim = await RunRepository(s).claim_specific_run(rid, "reader", 120)
            assert claim
            return claim

    async def commit(self, claim: ClaimedRun, payload: dict[str, Any], **kwargs: Any) -> AgentStepReceipt:
        async with self.db.sessions() as s:
            return await RunRepository(s).commit_step(
                run_id=claim.run_id,
                worker_id=claim.lease_owner,
                lease_epoch=claim.lease_epoch,
                expected_cursor=claim.cursor,
                expected_step=claim.step_index,
                step_key="final",
                operation_id="op-final",
                input_sha256=claim.input_sha256,
                output={"answer": "untrusted"},
                next_cursor="done",
                event_type="assistant.message",
                event_payload=payload,
                workflow_state={},
                terminal_status=RunStatus.COMPLETED,
                **kwargs,
            )

    async def rewind(self, rid: str, event_type: str) -> None:
        async with self.db.sessions() as s:
            sess = await s.get(AgentSession, self.sid)
            target = await s.scalar(
                select(AgentEvent.id).where(
                    AgentEvent.session_id == self.sid,
                    AgentEvent.run_id == rid,
                    AgentEvent.event_type == event_type,
                )
            )
            assert sess is not None and target is not None
            body = SessionRewindInput(
                request_id=uuid4().hex,
                event_id=target,
                expected_seq=sess.next_seq,
                timeline_revision=sess.timeline_revision,
            )
        async with self.db.sessions() as s:
            assert await RunRepository(s).rewind_session(self.actor, self.sid, body) is not None

    async def history(self) -> list[Any]:
        async with self.db.sessions() as s:
            events = await RunRepository(s).events_after(self.actor, self.sid, 0)
            assert events is not None
            return [await _public_event(s, self.actor, ev, None) for ev in events]  # type: ignore[arg-type]

    async def sse(self, last_seq: int) -> dict[str, Any]:
        async def resolve(_: Request) -> Actor:
            return self.actor

        async def receive() -> dict[str, Any]:
            await asyncio.Event().wait()
            return {"type": "http.disconnect"}

        state = SimpleNamespace(
            database=self.db,
            event_hub=SessionEventHub(),
            knowledge_retriever=None,
            auth_provider=SimpleNamespace(resolve=resolve),
        )
        req = Request({"type": "http", "app": SimpleNamespace(state=state)}, receive=receive)
        response = await session_events(self.sid, req, self.actor, last_event_id=str(last_seq))
        stream = response.body_iterator
        try:
            assert await anext(stream) == ": connected\n\n"
            frame = await asyncio.wait_for(anext(stream), timeout=5)
            assert isinstance(frame, str) and frame.startswith(f"id: {last_seq + 1}\n")
            return json.loads(frame.split("\ndata: ", 1)[1])
        finally:
            await stream.aclose()


@pytest_asyncio.fixture(params=("sqlite", "postgres"))
async def ledger(request: pytest.FixtureRequest, tmp_path: Path) -> AsyncIterator[Ledger]:
    pg = request.param == "postgres"
    if pg:
        value = os.environ.get("PHYSICSOS_TEST_POSTGRES_URL")
        if not value:
            pytest.skip("set PHYSICSOS_TEST_POSTGRES_URL to the migrated, isolated physicsos_verify database")
        url = make_url(value)
        assert url.drivername == "postgresql+asyncpg" and url.database == "physicsos_verify"
        engine = create_async_engine(url)
        async with engine.connect() as c:
            assert await c.scalar(
                text(
                    "SELECT current_database()='physicsos_verify' AND NOT rolsuper "
                    "FROM pg_roles WHERE rolname=current_user"
                )
            )
    else:
        engine = create_async_engine(
            f"sqlite+aiosqlite:///{tmp_path / 'test.db'}",
            execution_options={"schema_translate_map": {"physicsos_product": None}},
        )
        async with engine.begin() as c:
            await c.run_sync(Base.metadata.create_all)
    db = Database(Settings(), engine=engine)
    actor = Actor(
        account_id=f"p1-{uuid4().hex}",
        username="teacher",
        role="TEACHER",
        school_id=f"s-{uuid4().hex}",
        owner_key=f"o-{uuid4().hex}",
    )
    async with db.sessions.begin() as s:
        s.add(AuthSchool(id=actor.school_id, name="验证学校"))
        await s.flush()
        s.add(
            AuthUser(
                id=actor.account_id,
                owner_key=actor.owner_key,
                school_id=actor.school_id,
                username=actor.username,
                role=actor.role,
                display_name="验证教师",
                password_hash="disabled-test-login",
            )
        )
    async with db.sessions() as s:
        sid = await RunRepository(s).create_session(actor)
    try:
        yield Ledger(db, actor, sid, tmp_path)
    finally:
        if pg:
            async with db.sessions.begin() as s:
                for table, predicate in (
                    (AgentSession, AgentSession.account_id == actor.account_id),
                    (AgentAttachment, AgentAttachment.account_id == actor.account_id),
                    (AuthUser, AuthUser.id == actor.account_id),
                    (AuthSchool, AuthSchool.id == actor.school_id),
                ):
                    await s.execute(delete(table).where(predicate))
        await engine.dispose()


async def test_equal_admissions_and_competing_revision_cas(ledger: Ledger) -> None:
    aid = await ledger.file()
    accepted = await asyncio.gather(
        *(ledger.submit("看原附件", key="same-key", attachments=[aid]) for _ in range(4))
    )
    assert len(set(accepted)) == 1
    orig = await ledger.load(accepted[0])
    assert orig
    pid = orig["problemId"]
    with pytest.raises(RunConflict):
        await ledger.submit("不一样的正文", key="same-key", attachments=[aid])
    changes = [
        dict(expectedRevision=1, requestId=f"patch-{i}", correction=f"质量更正为 {i + 3} kg。")
        for i in range(2)
    ]
    outcomes = await asyncio.gather(
        *(ledger.patch(pid, **params) for params in changes), return_exceptions=True
    )
    ok = [r for r in outcomes if isinstance(r, dict)]
    conflicts = [r for r in outcomes if isinstance(r, ProblemError)]
    assert len(ok) == len(conflicts) == 1 and conflicts[0].code == "PROBLEM_REVISION_CONFLICT", outcomes
    winner = changes[outcomes.index(ok[0])]
    third = await ledger.patch(pid, expectedRevision=2, stem="完整替换：质量为 10 kg", requestId="third")
    assert third["revision"] == 3 and third["corrections"] == []
    replay = await ledger.patch(pid, **winner)
    assert replay["revision"] == 2 and replay["digest"] == ok[0]["digest"] and replay["stale"]
    with pytest.raises(ProblemError, match="请求编号"):
        await ledger.patch(pid, **{**winner, "correction": "另一条"})
    assert (await ledger.load(accepted[0])) == {**orig, "stale": True}
    events = await ledger.history()
    assert [e.event_type for e in events] == ["user.message", "problem.revised", "problem.revised"]
    assert [e.data["superseded"] for e in events] == [True, True, False]
    async with ledger.db.sessions() as s:
        assert (
            await s.scalar(select(func.count()).select_from(Binding).where(Binding.session_id == ledger.sid))
            == 1
        )
        notices = (await s.scalars(select(AgentOutbox).where(AgentOutbox.run_id == accepted[0]))).all()
        assert {o.event_id for o in notices} == {e.event_id for e in events}


async def test_explicit_single_ambiguity_and_followup_do_not_copy_previous_solution(ledger: Ledger) -> None:
    a, b = await ledger.file(raw=b"m = 2 kg"), await ledger.file(raw=b"m = 8 kg")
    r1 = await ledger.submit("请看原题", attachments=[a])
    one = await ledger.load(r1)
    assert one
    await ledger.commit(
        await ledger.claim(r1), {"content": "假的已知条件：m = 314159 kg", "problemRef": {"revision": 400}}
    )
    r2 = await ledger.submit("请看另一个文件", attachments=[b])
    two = await ledger.load(r2)
    assert two
    assert one["title"] == two["title"] and one["problemId"] != two["problemId"]
    assert (await ledger.load(await ledger.submit("再算一次")))["problemId"] == two["problemId"]
    assert await ledger.load(await ledger.submit("换个话题，学校几点放学？")) is None
    assert await ledger.load(await ledger.submit("再算一次", context_scope="single")) is None
    with pytest.raises(ProblemError) as denied:
        await ledger.submit("再讲一遍原题.txt 的解法")
    assert denied.value.code == "PROBLEM_SELECTION_REQUIRED"
    selected = await ledger.load(
        await ledger.submit(
            "重算", context_scope="single", problem_ref={"problemId": one["problemId"], "revision": 1}
        )
    )
    assert selected and selected["scope"] == "single" and selected["sourceRefs"] == one["sourceRefs"]
    assert (
        "314159" not in str(selected)
        and (await ledger.load(await ledger.submit("这个数怎么来的？")))["problemId"] == one["problemId"]
    )
    with pytest.raises(ProblemError) as extra:
        await ledger.submit("不要混入不同题目", problem_ref={"problemId": one["problemId"]}, attachments=[b])
    assert extra.value.code == "PROBLEM_SOURCE_CONFLICT"


async def test_teacher_correction_and_late_commit_cannot_publish_as_current(ledger: Ledger) -> None:
    before = await ledger.submit("新题：小车的质量为 2 kg，速度为 3 m/s，求动能。")
    claim = await ledger.claim(before)
    old = await ledger.load(before)
    assert old
    for whatif in ("假设质量不是 2 kg，是 7 kg 呢？", "先别更正原题，如果质量是 8 kg 呢？"):
        conditional = await ledger.load(await ledger.submit(whatif))
        assert conditional and conditional["revision"] == 1 and conditional["corrections"] == []
    revised = await ledger.load(
        await ledger.submit("我更正原题：质量不是 2 kg，是 5 kg，旧答案还适用吗？", key="chat-correction")
    )
    assert (
        revised
        and revised["revision"] == 2
        and revised["corrections"] == [{"revision": 2, "text": "我更正原题：质量不是 2 kg，是 5 kg"}]
    )
    await ledger.submit("我更正原题：质量不是 2 kg，是 5 kg，旧答案还适用吗？", key="chat-correction")
    await ledger.commit(claim, {"content": "旧解", "problemRef": {"revision": 2}, "superseded": False})
    public = await ledger.history()
    assert len([event for event in public if event.event_type == "problem.revised"]) == 1
    revision_event = next(event for event in public if event.event_type == "problem.revised")
    assert (await ledger.sse(revision_event.seq - 1))["data"] == revision_event.data
    assert public[-1].data == {
        "content": "旧解",
        "problemRef": {k: old[k] for k in ("digest", "revision", "problemId")},
        "superseded": True,
    }
    with pytest.raises(ProblemError) as exc:
        await ledger.submit("重算", problem_ref={"problemId": old["problemId"], "revision": 1})
    assert exc.value.code == "PROBLEM_REVISION_CONFLICT"


async def test_rewind_restores_problem_heads_and_keeps_retired_audit(ledger: Ledger) -> None:
    aid = await ledger.file()
    first = await ledger.submit("请看原题", attachments=[aid])
    original = await ledger.load(first)
    assert original is not None
    pid = original["problemId"]
    await ledger.commit(await ledger.claim(first), {"content": "保留的解答"})

    edit = dict(expected_revision=1, request_id="discarded-edit", correction="质量更正为 3 kg。")
    assert (await ledger.patch(pid, **edit))["revision"] == 2
    correction = await ledger.submit("我更正原题：质量不是 3 kg，是 5 kg。")
    await ledger.commit(await ledger.claim(correction), {"content": "稍后回溯的解答"})
    other = await ledger.submit("新题：质量为 8 kg，求重力。")
    second = await ledger.load(other)
    assert second is not None and second["problemId"] != pid
    await ledger.commit(await ledger.claim(other), {"content": "稍后回溯的新题"})
    async with ledger.db.sessions.begin() as s:
        for rid in (first, correction):
            s.add(
                AgentRunTrace(
                    id=rid,
                    session_id=ledger.sid,
                    account_id=ledger.actor.account_id,
                    owner_key=ledger.actor.owner_key,
                )
            )

    await ledger.rewind(correction, "user.message")
    # The correction's input and binding survive even though its later notice and answer do not.
    rewound = await ledger.load(correction)
    assert rewound is not None
    assert (rewound["problemId"], rewound["revision"], rewound["active"]) == (pid, 3, True)
    async with ledger.db.sessions() as s:
        svc = AgentOsService(s)
        assert await svc.get_trace(ledger.actor, correction) is None
        assert [r["runId"] for r in await svc.list_traces(ledger.actor, session_id=ledger.sid)] == [first]
        assert await s.get(AgentRunTrace, correction) is not None

    await ledger.rewind(first, "assistant.message")
    assert await ledger.load(first) == original
    async with ledger.db.sessions() as s:
        heads = await list_problems(s, ledger.actor, ledger.sid)
        assert [(p["problemId"], p["revision"], p["active"]) for p in heads] == [(pid, 1, True)]
        for problem_id, revision in ((pid, 2), (pid, 3), (second["problemId"], None)):
            with pytest.raises(ProblemAccessDenied):
                await get_problem(s, ledger.actor, ledger.sid, problem_id, revision)
        assert await s.get(Version, (ledger.sid, pid, 2)) is not None
        assert await s.get(Binding, other) is not None
    with pytest.raises(ProblemAccessDenied):
        await ledger.load(other)
    with pytest.raises(ProblemAccessDenied):
        await ledger.patch(pid, **edit)

    newest = await ledger.patch(pid, expected_revision=1, correction="质量更正为 6 kg。")
    assert newest["revision"] == 4 and newest["corrections"] == [{"revision": 4, "text": "质量更正为 6 kg。"}]
    async with ledger.db.sessions.begin() as s:
        await s.execute(
            update(AgentAttachment).where(AgentAttachment.id == aid).values(revoked_at=func.now())
        )
    await ledger.rewind(first, "assistant.message")
    with pytest.raises(ProblemAccessDenied):
        await ledger.load(first)
    async with ledger.db.sessions() as s:
        assert await list_problems(s, ledger.actor, ledger.sid) == []


@pytest.mark.parametrize(
    "change", ["revoked", "session", "owner", "sha", "inactive", "school", "missing", "replaced"]
)
async def test_every_read_and_commit_rechecks_grants(ledger: Ledger, change: str) -> None:
    aid = await ledger.file(raw=b"PRIVATE MATERIAL 61937")
    rid = await ledger.submit("查看私有来源", attachments=[aid])
    old = await ledger.load(rid)
    assert old
    await ledger.commit(await ledger.claim(rid), {"content": "derived: PRIVATE MATERIAL"})
    pending = await ledger.submit("怎么推导？")
    claim = await ledger.claim(pending)
    async with ledger.db.sessions.begin() as s:
        if change == "inactive":
            await s.execute(
                update(AuthUser).where(AuthUser.owner_key == ledger.actor.owner_key).values(status="disabled")
            )
        elif change == "school":
            await s.execute(
                update(AuthSchool).where(AuthSchool.id == ledger.actor.school_id).values(status="disabled")
            )
        elif change in ("missing", "replaced"):
            path = ledger.root / aid
            if change == "missing":
                path.unlink()
            else:
                path.write_bytes(b"SHIFT" * 4)
        else:
            fields = {
                "revoked": {"revoked_at": func.now()},
                "session": {"session_id": None},
                "owner": {"owner_key": "different"},
                "sha": {"sha256": "c" * 64},
            }[change]
            await s.execute(update(AgentAttachment).where(AgentAttachment.id == aid).values(**fields))
    with pytest.raises(ProblemAccessDenied):
        await ledger.load(pending)
    with pytest.raises(ProblemAccessDenied):
        await ledger.commit(claim, {"content": "late secret"})
    with pytest.raises(ProblemAccessDenied):
        async with ledger.db.sessions() as s:
            await get_problem(s, ledger.actor, ledger.sid, old["problemId"])
    events = await ledger.history()
    assert all(e.data == {"code": "PROBLEM_SOURCE_CHANGED"} for e in events)
    if change == "revoked":
        frame = await ledger.sse(1)
        assert frame["eventType"] == "assistant.message" and frame["data"] == {
            "code": "PROBLEM_SOURCE_CHANGED"
        }
    assert len(events) == 3
    async with ledger.db.sessions() as s:
        assert not await s.scalar(select(AgentStepReceipt.id).where(AgentStepReceipt.run_id == pending))


async def test_cross_session_claim_race_and_interrupt_rollback(ledger: Ledger) -> None:
    other = await ledger.new_session()
    aid = await ledger.file()
    results = await asyncio.gather(
        *(ledger.submit("读题", attachments=[aid], sid=sid) for sid in (ledger.sid, other)),
        return_exceptions=True,
    )
    assert (
        sum(isinstance(r, str) for r in results)
        == sum(isinstance(r, ProblemAccessDenied) for r in results)
        == 1
    )
    sid, wrong = (ledger.sid, other) if isinstance(results[0], str) else (other, ledger.sid)
    rid = next(r for r in results if isinstance(r, str))
    ctx = await ledger.load(rid, sid=sid)
    assert ctx
    with pytest.raises(ProblemAccessDenied):
        await ledger.load(rid, sid=wrong)
    with pytest.raises(ProblemAccessDenied):
        await ledger.load(rid, sid=sid, actor=ledger.actor.model_copy(update={"school_id": "another"}))
    with pytest.raises(ProblemAccessDenied):
        await ledger.submit("窃取来源", interrupt=True, attachments=["missing"], sid=sid)
    async with ledger.db.sessions() as s:
        assert (await s.get(AgentRun, rid)).status == "queued"
    interrupted = await ledger.submit("新题：断开旧对话", key="interrupt", interrupt=True, sid=sid)
    later = await ledger.submit("任意闲聊", sid=sid)
    assert interrupted == await ledger.submit("新题：断开旧对话", key="interrupt", interrupt=True, sid=sid)
    async with ledger.db.sessions() as s:
        assert (await s.get(AgentRun, rid)).status == "cancelled" and (
            await s.get(AgentRun, later)
        ).status == "queued"
    async with ledger.db.sessions() as s:
        assert await RunRepository(s).delete_session(ledger.actor, sid)
    async with ledger.db.sessions() as s:
        assert (await s.get(AgentAttachment, aid)).revoked_at is not None
    with pytest.raises(ProblemAccessDenied):
        await ledger.submit("不要重新开放已删除会话的附件", attachments=[aid], sid=wrong)


def _pdf(lines: list[str]) -> bytes:
    writer = PdfWriter()
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    for line in lines:
        page = writer.add_blank_page(250, 120)
        page[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
        )
        contents = DecodedStreamObject()
        contents.set_data(f"BT /F1 12 Tf 20 40 Td ({line}) Tj ET".encode())
        page[NameObject("/Contents")] = writer._add_object(contents)
    buffer = BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


async def test_pdf_pages_are_real_authorization_units_and_transcription_is_scoped(ledger: Ledger) -> None:
    aid = await ledger.file(
        "P.pdf", _pdf(["PRIVATE_UNSELECTED", "m = 7 kg", *["OTHER"] * 5]), "application/pdf"
    )
    with pytest.raises(ProblemError) as error:
        await ledger.submit("请读 PDF", attachments=[aid])
    assert error.value.code == "PROBLEM_INVALID_PAGES"
    rid = await ledger.submit("请读第二页", attachments=[aid])
    ctx = await ledger.load(rid)
    assert ctx
    assert ctx["sourceRefs"][0]["pages"] == [2] and "PRIVATE_UNSELECTED" not in str(ctx)
    assert [p["page"] for p in ctx["sourceTextPages"]] == [2] and "7 kg" in str(ctx["sourceTextPages"])
    with pytest.raises(ProblemError):
        await ledger.patch(
            ctx["problemId"],
            expectedRevision=1,
            transcription={"attachmentId": aid, "page": 1, "text": "不应读取第一页"},
        )
    revised = await ledger.patch(
        ctx["problemId"],
        expectedRevision=1,
        transcription={"attachmentId": aid, "page": 2, "text": "质量是7 kg"},
    )
    assert revised["transcriptions"] == [
        {
            "attachmentId": aid,
            "page": 2,
            "text": "质量是7 kg",
            "confirmedBy": "teacher",
            "sha256": ctx["sourceRefs"][0]["sha256"],
        }
    ]


async def test_bound_scene_is_scoped_and_never_relabels_stale_answers(ledger: Ledger) -> None:
    aid = await ledger.file()
    rid = await ledger.submit("读取附件", attachments=[aid])
    ctx = await ledger.load(rid)
    assert ctx
    scene = {"id": "bound-scene", "revision": 1, "objects": ["PRIVATE"]}
    await ledger.commit(
        await ledger.claim(rid), {"scene": {"id": scene["id"], "revision": 1}}, scene_snapshot=scene
    )
    await ledger.submit("新题：另一辆车的运动", problem_ref={"new": True})
    related = await ledger.submit("使用现有场景", scene_id=scene["id"], scene_revision=1)
    assert (await ledger.load(related))["problemId"] == ctx["problemId"]
    async with ledger.db.sessions() as s:
        assert await RunRepository(s).load_scene(ledger.actor, ledger.sid, "bound-scene", 1)
    await ledger.patch(ctx["problemId"], expectedRevision=1, correction="数据应为 3 kg")
    async with ledger.db.sessions() as s:
        assert await RunRepository(s).load_scene(ledger.actor, ledger.sid, "bound-scene", 1) is None
    with pytest.raises(ProblemError) as stale:
        await ledger.submit("按旧快照重算", scene_id="bound-scene", scene_revision=1)
    assert stale.value.code == "PROBLEM_REVISION_CONFLICT"
    async with ledger.db.sessions.begin() as s:
        await s.execute(
            update(AgentAttachment).where(AgentAttachment.id == aid).values(revoked_at=func.now())
        )
    with pytest.raises(ProblemAccessDenied):
        await ledger.submit("按撤权场景重算", scene_id="bound-scene", scene_revision=1)


async def test_unauthorized_correction_never_updates_head(ledger: Ledger) -> None:
    rid = await ledger.submit("新题：一个物体质量为 3 kg")
    ctx = await ledger.load(rid)
    assert ctx
    async with ledger.db.sessions.begin() as s:
        await s.execute(update(AuthUser).where(AuthUser.id == ledger.actor.account_id).values(role="STUDENT"))
    student = ledger.actor.model_copy(update={"role": "STUDENT"})
    async with ledger.db.sessions() as s:
        with pytest.raises(ProblemError) as denied:
            await patch_problem(
                s, student, ledger.sid, ctx["problemId"], ProblemPatch(expected_revision=1, correction="4 kg")
            )
        assert denied.value.code == "PROBLEM_TEACHER_REQUIRED"
        with pytest.raises(ProblemError) as denied:
            await RunRepository(s).enqueue(
                student,
                AgentRequest(request_id="try", session_id=ledger.sid, content="我更正原题：质量为 4 kg"),
                "physicsos.tutor.v1",
            )
        assert denied.value.code == "PROBLEM_TEACHER_REQUIRED"
        assert len(await list_problems(s, student, ledger.sid)) == 1
        assert not await s.scalar(
            select(Version.revision).where(Version.session_id == ledger.sid, Version.revision == 2)
        )


async def test_write_failure_rolls_back_version_and_notifications(
    ledger: Ledger, monkeypatch: pytest.MonkeyPatch
) -> None:
    from physicsos_api.conversations import problems

    rid = await ledger.submit("新题：质量为 6 kg 的小车。")
    ctx = await ledger.load(rid)
    assert ctx

    async def refuse(*args: Any) -> None:
        raise RuntimeError("synthetic notification failure")

    monkeypatch.setattr(problems, "emit_pg_notify", refuse)
    with pytest.raises(RuntimeError, match="synthetic"):
        await ledger.submit("我抄错了：质量为 7 kg", key="must-rollback", interrupt=True)
    async with ledger.db.sessions() as s:
        assert await s.scalar(select(Problem.current_revision).where(Problem.session_id == ledger.sid)) == 1
        assert (
            await s.scalar(
                select(func.count()).select_from(AgentEvent).where(AgentEvent.session_id == ledger.sid)
            )
            == 1
        )
        assert (await s.get(AgentRun, rid)).status == "queued"
        assert (await s.get(AgentSession, ledger.sid)).next_seq == 1


def test_sqlite_alembic_delta_enforces_immutable_versions() -> None:
    from importlib.util import module_from_spec, spec_from_file_location

    import sqlalchemy as sa
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy.exc import IntegrityError

    # Rehearse the additive migration against the 0010 parent tables it references. Earlier revisions
    # install PG extensions, so they are exercised only by the dedicated PostgreSQL verification profile.
    location = Path(__file__).resolve().parents[1] / "migrations/versions/0011_problem_ledger.py"
    spec = spec_from_file_location("ledger_migration", location)
    assert spec and spec.loader
    migration = module_from_spec(spec)
    spec.loader.exec_module(migration)
    assert migration.down_revision == "0010_visual_jobs"
    engine = sa.create_engine("sqlite://")
    with engine.begin() as conn, Operations.context(MigrationContext.configure(connection=conn)):
        for table in ("agent_sessions", "agent_runs", "agent_attachments"):
            conn.exec_driver_sql(f"CREATE TABLE {table}(id VARCHAR(200) PRIMARY KEY)")
        conn.exec_driver_sql(
            "CREATE TABLE agent_scenes(session_id TEXT, scene_id TEXT, revision INT, "
            "PRIMARY KEY(session_id,scene_id,revision))"
        )
        migration.upgrade()
        version = sa.Table("conversation_problem_versions", sa.MetaData(), autoload_with=conn)
        assert {"digest", "source_refs", "provenance"} <= set(version.c.keys())
        assert "revoked_at" in {col["name"] for col in sa.inspect(conn).get_columns("agent_attachments")}
        migration.downgrade()
        assert "conversation_problems" not in sa.inspect(conn).get_table_names()
        migration.upgrade()
        conn.exec_driver_sql("INSERT INTO agent_sessions VALUES ('s')")
        conn.exec_driver_sql("INSERT INTO conversation_problems VALUES ('s','p',1,1)")
        conn.execute(
            version.insert().values(
                session_id="s",
                problem_id="p",
                revision=1,
                digest="a" * 64,
                title="t",
                stem="source",
                source_refs=[],
                transcriptions=[],
                corrections=[],
                provenance={},
            )
        )
        with pytest.raises(IntegrityError, match="immutable problem record"):
            conn.execute(version.update().values(stem="rewrite"))
        with pytest.raises(RuntimeError, match="Archive"):
            migration.downgrade()
    engine.dispose()
