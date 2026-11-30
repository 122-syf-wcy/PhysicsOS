from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import Table, delete, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from physicsos_api.agent import context_history
from physicsos_api.agent.context_history import HistoryProjection, project_history
from physicsos_api.agent.context_history_models import AgentContextCompaction
from physicsos_api.conversations.problem_models import (
    ConversationProblem,
    ConversationProblemVersion,
    RunProblemBinding,
)
from physicsos_api.db.base import Base
from physicsos_api.db.models import AgentEvent, AgentRun, AgentSession, AgentSessionRewind
from physicsos_api.schemas import Actor

ACTOR = Actor(
    account_id="acct", owner_key="school:teacher", school_id="school", username="teacher", role="TEACHER"
)


class History:
    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self.sessions = sessions
        self.session_id = uuid4().hex
        self.other_session_id = uuid4().hex

    def run_id(self, name: str) -> str:
        return f"{self.session_id}:{name}"

    async def turn(
        self,
        db: AsyncSession,
        name: str,
        prompt_seq: int | None,
        answer_seq: int | None = None,
        *,
        prompt: dict[str, Any] | None = None,
        answer: dict[str, Any] | None = None,
        state: dict[str, Any] | None = None,
        status: str = "completed",
        account: str = ACTOR.account_id,
        owner: str = ACTOR.owner_key,
        school: str = ACTOR.school_id,
        session_id: str | None = None,
        graph: str = "physicsos.tutor.v1",
    ) -> None:
        session_id = session_id or self.session_id
        run_id = self.run_id(name)
        db.add(
            AgentRun(
                id=run_id,
                session_id=session_id,
                account_id=account,
                owner_key=owner,
                school_id=school,
                request_id=run_id,
                role=ACTOR.role,
                graph_name=graph,
                input_sha256="0" * 64,
                status=status,
                state_json=state or {},
                cursor="done" if status == "completed" else "accepted",
            )
        )
        await db.flush()
        for suffix, seq, event_type, payload in (
            ("p", prompt_seq, "user.message", {"content": f"{name}:question", **(prompt or {})}),
            ("a", answer_seq, "assistant.message", {"content": f"{name}:answer", **(answer or {})}),
        ):
            if seq is not None:
                db.add(
                    AgentEvent(
                        id=f"{run_id}:{suffix}",
                        run_id=run_id,
                        session_id=session_id,
                        account_id=account,
                        seq=seq,
                        event_type=event_type,
                        payload=payload,
                    )
                )

    async def build(
        self,
        name: str,
        budget: int = 40_000,
        *,
        persist: bool = False,
        actor: Actor = ACTOR,
        scope: context_history.HistoryScope = "full",
        max_items: int | None = None,
    ) -> HistoryProjection:
        async with self.sessions.begin() as db:
            return await project_history(
                db,
                actor,
                session_id=self.session_id,
                run_id=self.run_id(name),
                scope=scope,
                history_budget_tokens=budget,
                persist_summary=persist,
                max_items=max_items,
            )

    async def head(self) -> AgentContextCompaction | None:
        async with self.sessions() as db:
            return await db.get(AgentContextCompaction, self.session_id)


_TABLES = cast(
    list[Table],
    [
        AgentSession.__table__,
        AgentRun.__table__,
        AgentEvent.__table__,
        AgentSessionRewind.__table__,
        ConversationProblem.__table__,
        ConversationProblemVersion.__table__,
        RunProblemBinding.__table__,
        AgentContextCompaction.__table__,
    ],
)


@pytest_asyncio.fixture(params=["sqlite", "postgresql"])
async def hist(request: pytest.FixtureRequest, tmp_path: Path) -> AsyncIterator[History]:
    if request.param == "postgresql":
        url = os.environ.get("PHYSICSOS_TEST_POSTGRES_URL")
        if not url:
            pytest.skip("set PHYSICSOS_TEST_POSTGRES_URL to a migrated verification database")
        engine = create_async_engine(url)
    else:
        engine = create_async_engine(
            f"sqlite+aiosqlite:///{tmp_path / 'history.db'}",
            execution_options={"schema_translate_map": {"physicsos_product": None}},
        )
        async with engine.begin() as conn:
            await conn.run_sync(lambda sync: Base.metadata.create_all(sync, tables=_TABLES))

    history = History(async_sessionmaker(engine, expire_on_commit=False, autoflush=False))
    try:
        async with history.sessions.begin() as db:
            for sid in (history.session_id, history.other_session_id):
                db.add(
                    AgentSession(
                        id=sid,
                        account_id=ACTOR.account_id,
                        owner_key=ACTOR.owner_key,
                        school_id=ACTOR.school_id,
                    )
                )
        yield history
    finally:
        if request.param == "postgresql":
            async with history.sessions.begin() as db:
                await db.execute(
                    delete(AgentSession).where(
                        AgentSession.id.in_((history.session_id, history.other_session_id))
                    )
                )
        await engine.dispose()


def _names(projection: HistoryProjection) -> list[str]:
    return [q.split(":", 1)[0] for q, _ in projection.dialogue]


async def test_both_endpoints_must_be_before_the_cutoff_and_in_scope(hist: History) -> None:
    async with hist.sessions.begin() as db:
        await hist.turn(db, "first", 1, 5)
        await hist.turn(db, "second", 2, 3)
        await hist.turn(db, "late", 6, 103)
        await hist.turn(db, "only-prompt", 7)
        await hist.turn(db, "only-answer", None, 8)
        await hist.turn(db, "reversed", 10, 9)
        await hist.turn(db, "duplicate", 11, 12)
        db.add(
            AgentEvent(
                id=hist.run_id("duplicate2"),
                run_id=hist.run_id("duplicate"),
                session_id=hist.session_id,
                account_id=ACTOR.account_id,
                seq=13,
                event_type="assistant.message",
                payload={"content": "second"},
            )
        )
        await hist.turn(db, "draft", 14, 15, answer={"stage": "model"})
        await hist.turn(db, "draft-flag", 34, 35, answer={"is_draft": True})
        await hist.turn(db, "cancelled", 16, 17, status="cancelled")
        await hist.turn(db, "failed", 18, 19, status="failed")
        await hist.turn(db, "in-progress", 20, 21, status="running")
        await hist.turn(db, "foreign-owner", 22, 23, owner="school:other")
        await hist.turn(db, "foreign-school", 24, 25, school="other")
        await hist.turn(db, "foreign-account", 26, 27, account="other")
        await hist.turn(db, "foreign-session", 28, 29, session_id=hist.other_session_id)
        await hist.turn(db, "mismatched-event", 30)
        db.add(
            AgentEvent(
                id=hist.run_id("bad-event"),
                run_id=hist.run_id("mismatched-event"),
                session_id=hist.session_id,
                account_id="other",
                seq=31,
                event_type="assistant.message",
                payload={"content": "wrong account"},
            )
        )
        await hist.turn(db, "mismatched-session", 32)
        db.add(
            AgentEvent(
                id=hist.run_id("bad-session"),
                run_id=hist.run_id("mismatched-session"),
                session_id=hist.other_session_id,
                account_id=ACTOR.account_id,
                seq=33,
                event_type="assistant.message",
                payload={"content": "wrong session"},
            )
        )
        await hist.turn(db, "current", 100, 101)
        await hist.turn(db, "future", 104, 105)
    projection = await hist.build("current")
    assert projection.as_of_seq == 100
    assert _names(projection) == ["first", "second"]
    assert [ref.answer_seq for ref in projection.tail_members] == [5, 3]
    assert (
        await hist.build("current", actor=ACTOR.model_copy(update={"owner_key": "school:other"}))
    ).as_of_seq is None
    assert (await hist.build("foreign-session")).as_of_seq is None
    assert (await hist.build("current", scope="single")).dialogue == ()


async def test_protected_sources_and_visualizations_exclude_the_whole_turn(hist: History) -> None:
    async with hist.sessions.begin() as db:
        await hist.turn(db, "plain", 1, 2, answer={"sourceRefs": [], "toolTrace": []})
        variants: list[dict[str, Any]] = [
            {"answer": {"sourceRefs": [{"id": "PRIVATE"}]}},
            {"prompt": {"attachments": ["PRIVATE"]}},
            {"state": {"attachment_ids": ["PRIVATE"]}},
            {"prompt": {"problemRef": {"problemId": "PRIVATE"}}},
            {"answer": {"requiresTeacherConfirmation": False}},
            {"answer": {"webCitations": [{"id": "PRIVATE"}]}},
            {"answer": {"citationEvidence": {}, "toolTrace": [{"tool": "knowledge_retrieve"}]}},
            {"answer": {"visualizationJobId": "PRIVATE"}},
            {"graph": "visualization.present"},
            {"state": {"context_items": [{"kind": "session", "id": "PRIVATE"}]}},
            {"answer": {"parentSessionId": "PRIVATE"}},
            {"answer": {"evidenceStatus": "budget_exhausted"}},
        ]
        for i, variant in enumerate(variants, 2):
            await hist.turn(db, f"private{i}", 2 * i + 1, 2 * i + 2, **variant)
        await hist.turn(db, "ledger-bound", 79, 80)
        await hist.turn(db, "protected-current", 82, status="queued", prompt={"attachments": ["PRIVATE"]})
        await hist.turn(db, "single-current", 84, status="queued", state={"context_scope": "single"})
        await hist.turn(db, "plain-current", 90, status="queued")
        db.add(ConversationProblem(session_id=hist.session_id, id="p", current_revision=1, selected_seq=79))
        await db.flush()
        db.add(
            ConversationProblemVersion(
                session_id=hist.session_id,
                problem_id="p",
                revision=1,
                digest="0" * 64,
                title="p",
                stem="PRIVATE",
                source_refs=[],
                corrections=[],
                transcriptions=[],
                provenance={},
            )
        )
        await db.flush()
        db.add(
            RunProblemBinding(
                run_id=hist.run_id("ledger-bound"),
                session_id=hist.session_id,
                problem_id="p",
                revision=1,
                digest="0" * 64,
                scope="auto",
            )
        )
    assert _names(await hist.build("plain-current")) == ["plain"]
    assert (await hist.build("ledger-bound")).dialogue == ()
    assert (await hist.build("protected-current")).dialogue == ()
    assert (await hist.build("single-current")).dialogue == ()


async def test_pi_text_history_distinguishes_search_permission_from_search_work(hist: History) -> None:
    from physicsos_api.agent.pi_contract import PI_DIALOGUE_TEXT_ONLY, PI_GRAPH_V2

    search = {"search_enabled": True}
    pi_text = {**search, PI_DIALOGUE_TEXT_ONLY: True}
    async with hist.sessions.begin() as db:
        await hist.turn(db, "ordinary", 1, 2, graph=PI_GRAPH_V2, state=pi_text, prompt={"searchEnabled": True})
        await hist.turn(db, "legacy-search", 3, 4, state=search)
        await hist.turn(db, "not-text", 5, 6, graph=PI_GRAPH_V2, state=search)
        await hist.turn(
            db, "source-bound", 7, 8, graph=PI_GRAPH_V2, state=pi_text,
            answer={"sourceRefs": [{"id": "private"}]},
        )
        await hist.turn(db, "current", 9, graph=PI_GRAPH_V2, state=pi_text, status="queued")
    assert _names(await hist.build("current")) == ["ordinary"]


async def test_fork_does_not_inherit_legacy_summary_or_derived_turns(hist: History) -> None:
    async with hist.sessions.begin() as db:
        await db.execute(
            update(AgentSession)
            .where(AgentSession.id == hist.session_id)
            .values(
                parent_session_id=hist.other_session_id,
                legacy_summary="PRIVATE",
                compaction_summary="LEGACY",
                compacted_up_to_seq=500,
            )
        )
        await hist.turn(db, "parent", 1, 2, session_id=hist.other_session_id)
        await hist.turn(db, "legacy-derived", 3, 4)
        await hist.turn(db, "single-local", 5, 6, state={"context_scope": "single"})
        await hist.turn(db, "snapshot-local", 7, 8, state={"context_policy": "snapshot-v1"})
        await hist.turn(db, "current", 9, status="queued")
    assert _names(await hist.build("current", persist=True)) == ["single-local", "snapshot-local"]
    assert await hist.head() is None


async def _long_history(hist: History) -> None:
    async with hist.sessions.begin() as db:
        for i in range(1, 65):
            await hist.turn(
                db,
                f"t{i}",
                i * 3,
                i * 3 + 1,
                prompt={"content": f"t{i}: 加速度 " + "q" * 205},
                answer={"content": f"t{i}: 速度 " + "a" * 205},
            )
        await hist.turn(
            db,
            "long-tool",
            134,
            137,
            answer={"content": "PRIVATE" * 2_000, "toolTrace": [{"tool": "viz_submit"}]},
        )
        await hist.turn(db, "old", 140, status="queued")
        await hist.turn(db, "async-work", None, 143, graph="visualization.present")
        await hist.turn(db, "new", 200, status="queued")


async def test_two_compactions_and_replay_use_exact_members_and_budget(hist: History) -> None:
    await _long_history(hist)
    async with hist.sessions.begin() as db:
        # The oldest prompt finishes after the four newest answers, but before the new anchor.
        await db.execute(update(AgentEvent).where(AgentEvent.id == f"{hist.run_id('t1')}:a").values(seq=194))
    budget = 21_000
    old = await hist.build("old", budget, persist=True)
    assert old.summary is not None
    assert await hist.build("old", budget, persist=True) == old
    first = await hist.head()
    assert first and first.summary_id == old.summary.summary_id and first.parent_id is None

    latest = await hist.build("new", budget, persist=True)
    assert latest.summary is not None
    assert latest.summary.covered_through_seq > old.summary.covered_through_seq
    head = await hist.head()
    assert head and head.summary_id == latest.summary.summary_id and head.parent_id == first.summary_id
    assert latest.estimated_tokens <= budget * 55 // 100
    assert _names(latest)[-4:] == ["t61", "t62", "t63", "t64"]
    assert "PRIVATE" not in latest.summary.text
    assert len(latest.summary.members) > 12  # No invisible coverage from the legacy 12-bullet cap.
    assert latest.summary.text.count("\n- 问：") == len(latest.summary.members)
    assert latest.summary.covered_through_seq == 194
    assert all(ref.answer_seq < latest.summary.covered_through_seq for ref in latest.tail_members)
    assert all(ref.answer_seq < 200 for ref in (*latest.summary.members, *latest.tail_members))
    assert {ref.run_id for ref in latest.summary.members}.isdisjoint(
        ref.run_id for ref in latest.tail_members
    )
    assert await hist.build("old", budget, persist=True) == old
    reread_head = await hist.head()
    assert reread_head and reread_head.summary_id == head.summary_id

    # Neither a rejected summary nor a historical watermark can suppress otherwise eligible raw text.
    raw = await hist.build("new", 100_000, persist=True)
    assert raw.summary is None and _names(raw) == [f"t{i}" for i in range(1, 65)]
    single = await hist.build("new", scope="single", persist=True)
    assert single.as_of_seq == 200 and single.summary is None and not single.dialogue


async def test_cache_is_optional_and_invalid_body_is_not_used(hist: History) -> None:
    await _long_history(hist)
    original = await hist.build("new", 21_000)
    assert original.summary is not None and await hist.head() is None
    assert await hist.build("new", 21_000, persist=True) == original
    async with hist.sessions.begin() as db:
        await db.execute(
            update(AgentContextCompaction)
            .where(AgentContextCompaction.session_id == hist.session_id)
            .values(text="UNLINKED TEXT")
        )
    assert await hist.build("new", 21_000, persist=True) == original


async def test_count_compaction_keeps_authorized_members_and_rebuilds_legacy_replay(hist: History) -> None:
    await _long_history(hist)
    legacy = await hist.build("old", 21_000, persist=True)
    assert legacy.summary is not None
    projection = await hist.build("new", 100_000, scope="auto", max_items=12, persist=True)
    summary = projection.summary
    assert summary is not None and summary.policy_version != legacy.summary.policy_version
    assert len(summary.prompt_text.encode()) <= 12_000
    assert _names(projection) == [f"t{i}" for i in range(54, 65)]
    assert len(summary.members) + len(projection.tail_members) == 64
    assert {ref.run_id for ref in summary.members}.isdisjoint(ref.run_id for ref in projection.tail_members)
    assert "PRIVATE" not in summary.text
    assert projection == await hist.build("new", 100_000, scope="auto", max_items=12)
    assert legacy == await hist.build("old", 21_000, persist=True)
    head = await hist.head()
    assert head is not None and head.summary_id == summary.summary_id


async def test_full_keeps_raw_turns_until_a_hard_limit(hist: History) -> None:
    await _long_history(hist)
    raw = await hist.build("old", 100_000, scope="full", max_items=48)
    budget = raw.estimated_tokens * 11 // 10
    assert raw.summary is None and len(raw.dialogue) > 8
    assert await hist.build("old", budget, scope="full", max_items=48) == raw
    compacted = await hist.build("old", budget, scope="auto", max_items=48)
    assert compacted.summary is not None
    assert compacted.estimated_tokens < raw.estimated_tokens and compacted.dialogue[-4:] == raw.dialogue[-4:]


async def test_modified_source_is_rebuilt_without_the_protected_turn(hist: History) -> None:
    await _long_history(hist)
    initial = await hist.build("new", 21_000, persist=True)
    assert initial.summary is not None
    protected = initial.summary.members[0]
    async with hist.sessions.begin() as db:
        await db.execute(
            update(AgentEvent)
            .where(AgentEvent.id == protected.answer_event_id)
            .values(
                payload={"content": "PRIVATE", "sourceRefs": [{"id": "source"}]},
            )
        )
    replay = await hist.build("new", 21_000, persist=True)
    assert (
        replay.summary is not None and replay.summary.source_set_digest != initial.summary.source_set_digest
    )
    assert "t1:" not in replay.summary.text and "PRIVATE" not in replay.summary.text
    assert all(ref.run_id != protected.run_id for ref in (*replay.summary.members, *replay.tail_members))


@pytest.mark.parametrize("seed_head", [False, True])
async def test_slower_compaction_cannot_replace_newer_head(
    hist: History,
    monkeypatch: pytest.MonkeyPatch,
    seed_head: bool,
) -> None:
    await _long_history(hist)
    if seed_head:
        async with hist.sessions.begin() as db:
            await hist.turn(db, "base", 131, status="queued")
        original = await hist.build("base", 21_000, persist=True)
        assert original.summary is not None

    read_old_head = asyncio.Event()
    allow_old_write = asyncio.Event()
    advance = context_history._advance_head

    async def delayed(*args: Any, **kwargs: Any) -> bool:
        if args[3] == 140:
            read_old_head.set()
            await allow_old_write.wait()
        return await advance(*args, **kwargs)

    monkeypatch.setattr(context_history, "_advance_head", delayed)
    older_task = asyncio.create_task(hist.build("old", 21_000, persist=True))
    try:
        # This is a deadlock guard for the fixture, not a compaction latency assertion.
        await asyncio.wait_for(read_old_head.wait(), timeout=30)
        new = await hist.build("new", 21_000, persist=True)
        assert new.summary is not None
    finally:
        allow_old_write.set()
        old = await older_task
    assert old.summary is not None and old.summary.summary_id != new.summary.summary_id
    head = await hist.head()
    assert head and head.summary_id == new.summary.summary_id and head.as_of_seq == 200


async def test_only_complete_turns_are_selected_with_small_budgets(hist: History) -> None:
    async with hist.sessions.begin() as db:
        for i in range(6):
            await hist.turn(db, f"t{i}", i * 2 + 1, i * 2 + 2)
        await hist.turn(db, "current", 20, status="queued")
    small = await hist.build("current", 50)
    assert small.summary is None and _names(small) == ["t5"] and small.estimated_tokens == 28
    assert (await hist.build("current", 27)).dialogue == ()
    assert (await hist.build("current", 0)).dialogue == ()
