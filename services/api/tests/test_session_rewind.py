from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.agent.context_history import project_history
from physicsos_api.agent.context_history_models import AgentContextCompaction
from physicsos_api.agent_os.models import AgentMemorySettings
from physicsos_api.api.routes import router
from physicsos_api.conversations.problem_models import (
    ConversationProblem,
    ConversationProblemVersion,
    RunProblemBinding,
)
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Base, Database
from physicsos_api.core.errors import register_error_handlers
from physicsos_api.db.models import (
    AgentAttachment,
    AgentEvent,
    AgentOutbox,
    AgentRun,
    AgentSession,
    AgentSessionRewind,
    AgentStepReceipt,
)
from physicsos_api.db.repository import RunRepository
from physicsos_api.experiments.models import QuestionCodeJob
from physicsos_api.identity.models import AuthAccountDeletion, AuthSchool, AuthSession, AuthUser
from physicsos_api.identity.provider import SESSION_COOKIE_NAME, NativeIdentityProvider, sha256_hex
from physicsos_api.schemas import Actor, RunStatus

OWNER = Actor(
    account_id="student-a", owner_key="school:student-a", school_id="school",
    username="student-a", role="STUDENT",
)
OTHER = Actor(
    account_id="student-b", owner_key="school:student-b", school_id="school",
    username="student-b", role="STUDENT",
)
SID = "rewind-session"
SESSION = f"/physicsos/v1/sessions/{SID}"
REWIND = f"{SESSION}/rewind"
RUNS = f"{SESSION}/runs"
TURNS = (
    ("Explain inertia.", "An object resists changes in velocity."),
    ("Explain impulse.", "Impulse equals the change in momentum."),
    ("Explain power.", "Power is the rate of energy transfer."),
)
INITIAL_SEQ = 2 * len(TURNS)


def _headers(actor: Actor) -> dict[str, str]:
    return {"cookie": f"{SESSION_COOKIE_NAME}=rewind-test-{actor.account_id}", "origin": "http://testserver"}


@pytest.fixture
async def database(tmp_path: Path) -> AsyncIterator[Database]:
    # Separate connections are needed to exercise concurrent requests on SQLite.
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'session-rewind.db'}",
        execution_options={"schema_translate_map": {"physicsos_product": None}},
    )
    models = (
        AgentSession, AgentRun, AgentEvent, AgentSessionRewind, AgentOutbox, AgentStepReceipt,
        AgentAttachment, AgentContextCompaction, AgentMemorySettings, QuestionCodeJob,
        ConversationProblem, ConversationProblemVersion, RunProblemBinding,
        AuthAccountDeletion, AuthSchool, AuthSession, AuthUser,
    )
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all, tables=[model.__table__ for model in models])
        database = Database(Settings(environment="test"), engine=engine)
        async with database.sessions.begin() as db:
            db.add(AuthSchool(id=OWNER.school_id, name="Rewind Test School"))
            for actor in (OWNER, OTHER):
                db.add(AuthUser(
                    id=actor.account_id,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    username=actor.username,
                    display_name=actor.username,
                    role=actor.role,
                    password_hash="unused-test-login",
                ))
                db.add(AuthSession(
                    id=f"cookie-{actor.account_id}",
                    token_hash=sha256_hex(f"rewind-test-{actor.account_id}"),
                    user_id=actor.account_id,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    username=actor.username,
                    expires_at=datetime.now(UTC) + timedelta(hours=1),
                ))
            db.add(AgentSession(
                id=SID,
                account_id=OWNER.account_id,
                owner_key=OWNER.owner_key,
                school_id=OWNER.school_id,
                next_seq=INITIAL_SEQ,
            ))
            for i, (prompt, answer) in enumerate(TURNS, 1):
                run_id = f"seed-run-{i}"
                db.add(AgentRun(
                    id=run_id,
                    session_id=SID,
                    account_id=OWNER.account_id,
                    owner_key=OWNER.owner_key,
                    school_id=OWNER.school_id,
                    role=OWNER.role,
                    request_id=f"seed-request-{i}",
                    graph_name="physicsos.tutor.v1",
                    input_sha256="a" * 64,
                    status=RunStatus.COMPLETED.value,
                ))
                messages = (
                    (2 * i - 1, "user.message", prompt),
                    (2 * i, "assistant.message", answer),
                )
                for seq, kind, text in messages:
                    db.add(AgentEvent(
                        id=f"seed-event-{seq}",
                        run_id=run_id,
                        account_id=OWNER.account_id,
                        session_id=SID,
                        seq=seq,
                        event_type=kind,
                        payload={"content": text},
                    ))
        yield database
    finally:
        await engine.dispose()


@pytest.fixture
def app(database: Database) -> FastAPI:
    app = FastAPI()
    app.include_router(router)
    register_error_handlers(app)
    app.state.database = database
    app.state.auth_provider = NativeIdentityProvider(database)
    app.state.knowledge_retriever = None
    app.state.settings = Settings(
        environment="test",
        session_rewind_enabled=True,
        pi_collision_enabled=False,
        pi_dialogue_enabled=False,
        pi_author_enabled=False,
        pi_tutor_enabled=False,
    )
    return app


@pytest.fixture
async def client(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver", headers=_headers(OWNER)
    ) as client:
        yield client


def _rewind(
    request_id: str, target: int | str, *, seq: int = INITIAL_SEQ, revision: int = 0,
) -> dict[str, Any]:
    return {
        "requestId": request_id,
        "eventId": f"seed-event-{target}" if isinstance(target, int) else target,
        "expectedSeq": seq,
        "timelineRevision": revision,
    }


def _run(request_id: str, *, revision: int | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {"sessionId": SID, "requestId": request_id, "content": f"Prompt for {request_id}"}
    if revision is not None:
        body["timelineRevision"] = revision
    return body


def _conflict(response: httpx.Response, code: str) -> None:
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == code


async def _history(client: httpx.AsyncClient, **params: int) -> list[dict[str, Any]]:
    response = await client.get(f"{SESSION}/history", params=params)
    assert response.status_code == 200, response.text
    return list(response.json())


async def _intervals(database: Database) -> list[tuple[int, str, str, int, int]]:
    table = AgentSessionRewind
    async with database.sessions() as db:
        rows = await db.execute(
            select(table.revision, table.request_id, table.event_id, table.retained_seq, table.through_seq)
            .where(table.session_id == SID)
            .order_by(table.revision)
        )
        return list(rows.tuples())


@pytest.mark.parametrize(("cutoff", "kind"), [(2, "assistant.message"), (3, "user.message")])
async def test_rewind_retains_target_in_forward_and_backward_history(
    client: httpx.AsyncClient, database: Database, cutoff: int, kind: str,
) -> None:
    before = await client.get(SESSION)
    assert before.status_code == 200, before.text
    assert before.json()["rewindEnabled"] is True
    assert (before.json()["seq"], before.json()["timelineRevision"]) == (INITIAL_SEQ, 0)

    response = await client.post(REWIND, json=_rewind("first-rewind", cutoff))
    assert response.status_code == 200, response.text
    summary = response.json()
    assert (summary["id"], summary["seq"], summary["timelineRevision"]) == (SID, INITIAL_SEQ + 1, 1)
    assert (await client.get(SESSION)).json() == summary

    target, marker = await _history(client, after=cutoff - 1, limit=2)
    assert (target["seq"], target["eventId"], target["eventType"]) == (cutoff, f"seed-event-{cutoff}", kind)
    assert (marker["seq"], marker["eventType"]) == (summary["seq"], "session.rewound")
    assert marker["data"] == {"retainedSeq": cutoff, "timelineRevision": 1}
    assert await _history(client, after=INITIAL_SEQ) == [marker]
    latest = await _history(client, before=marker["seq"], limit=2)
    assert [e["seq"] for e in latest] == [cutoff - 1, cutoff]
    earlier = await _history(client, before=latest[0]["seq"], limit=2)
    assert [e["seq"] for e in earlier] == list(range(1, cutoff - 1))
    assert await _intervals(database) == [(1, "first-rewind", f"seed-event-{cutoff}", cutoff, INITIAL_SEQ)]


async def test_competing_rewinds_exact_retry_and_stale_enqueues(
    client: httpx.AsyncClient, database: Database,
) -> None:
    contenders = [_rewind("rewind-a", 2), _rewind("rewind-b", 3)]
    results = await asyncio.gather(*(client.post(REWIND, json=body) for body in contenders))
    assert sorted(response.status_code for response in results) == [200, 409]
    winner = next(i for i, response in enumerate(results) if response.status_code == 200)
    _conflict(results[1 - winner], "SESSION_TIMELINE_CHANGED")
    body = contenders[winner]
    summary = results[winner].json()
    assert (summary["id"], summary["seq"], summary["timelineRevision"]) == (SID, INITIAL_SEQ + 1, 1)

    exact_retry = await client.post(REWIND, json=body)
    assert exact_retry.status_code == 200, exact_retry.text
    assert exact_retry.json() == summary
    reused_id = await client.post(REWIND, json={**body, "eventId": "seed-event-1"})
    _conflict(reused_id, "SESSION_TIMELINE_CHANGED")

    stale = await asyncio.gather(
        client.post(REWIND, json=_rewind("old-revision", 1, seq=summary["seq"])),
        client.post(REWIND, json=_rewind("old-seq", 1, seq=INITIAL_SEQ, revision=1)),
        client.post(RUNS, json=_run("stale-run", revision=0)),
        client.post(RUNS, json=_run("missing-revision")),
    )
    for response in stale:
        _conflict(response, "SESSION_TIMELINE_CHANGED")

    assert (await client.get(SESSION)).json() == summary
    assert await _intervals(database) == [(1, body["requestId"], body["eventId"], winner + 2, INITIAL_SEQ)]
    async with database.sessions() as db:
        assert list(await db.scalars(select(AgentEvent.seq).order_by(AgentEvent.seq))) == list(
            range(1, INITIAL_SEQ + 2)
        )
        assert list(await db.scalars(select(AgentRun.id).order_by(AgentRun.id))) == [
            "seed-run-1", "seed-run-2", "seed-run-3",
        ]


async def test_continuing_then_rewinding_again_keeps_both_retirement_intervals(
    client: httpx.AsyncClient, database: Database,
) -> None:
    first = await client.post(REWIND, json=_rewind("first-rewind", 2))
    assert first.status_code == 200, first.text
    assert first.json()["seq"] == 7

    admitted = await client.post(RUNS, json=_run("first-branch", revision=1))
    assert admitted.status_code == 202, admitted.text
    run_id = admitted.json()["runId"]
    async with database.sessions() as db:
        repo = RunRepository(db)
        claim = await repo.claim_specific_run(run_id, "rewind-test-worker")
        assert claim is not None
        await repo.commit_step(
            run_id=run_id,
            worker_id=claim.lease_owner,
            lease_epoch=claim.lease_epoch,
            expected_cursor=claim.cursor,
            expected_step=claim.step_index,
            step_key="test-answer",
            operation_id="test-answer",
            input_sha256=claim.input_sha256,
            output={},
            next_cursor="done",
            event_type="assistant.message",
            event_payload={"content": "Answer on the first branch."},
            workflow_state={},
            terminal_status=RunStatus.COMPLETED,
        )

    prompt, answer = await _history(client, after=7)
    assert (prompt["seq"], prompt["eventType"], answer["seq"], answer["eventType"]) == (
        8, "user.message", 9, "assistant.message",
    )
    hidden = await client.post(REWIND, json=_rewind("hidden-target", 5, seq=9, revision=1))
    _conflict(hidden, "SESSION_REWIND_TARGET_INVALID")

    second = await client.post(REWIND, json=_rewind("second-rewind", prompt["eventId"], seq=9, revision=1))
    assert second.status_code == 200, second.text
    assert (second.json()["id"], second.json()["seq"], second.json()["timelineRevision"]) == (SID, 10, 2)
    resumed = await client.post(RUNS, json=_run("second-branch", revision=2))
    assert resumed.status_code == 202, resumed.text
    assert [(e["seq"], e["eventType"]) for e in await _history(client)] == [
        (1, "user.message"), (2, "assistant.message"), (7, "session.rewound"),
        (8, "user.message"), (10, "session.rewound"), (11, "user.message"),
    ]
    assert [e["seq"] for e in await _history(client, before=10, limit=2)] == [7, 8]
    assert [e["seq"] for e in await _history(client, after=8, limit=2)] == [10, 11]
    assert await _intervals(database) == [
        (1, "first-rewind", "seed-event-2", 2, 6),
        (2, "second-rewind", prompt["eventId"], 8, 9),
    ]
    async with database.sessions() as db:
        query = select(AgentEvent).where(AgentEvent.session_id == SID).order_by(AgentEvent.seq)
        rows = list(await db.scalars(query))
        assert [row.seq for row in rows] == list(range(1, 12))
        original_messages = [text for turn in TURNS for text in turn]
        assert [(row.id, row.payload["content"]) for row in rows[:INITIAL_SEQ]] == [
            (f"seed-event-{seq}", text) for seq, text in enumerate(original_messages, 1)
        ]
        assert (rows[8].id, rows[8].payload["content"]) == (answer["eventId"], "Answer on the first branch.")
        retained_run = await db.get(AgentRun, run_id)
        assert retained_run is not None and retained_run.status == RunStatus.COMPLETED.value


@pytest.mark.parametrize("max_items", [None, 2])
async def test_rewind_removes_retired_context_and_invalidates_both_summary_caches(
    client: httpx.AsyncClient, database: Database, max_items: int | None,
) -> None:
    stale_summary = "Compacted context contains the retired impulse answer."
    async with database.sessions() as db:
        await RunRepository(db).save_compaction(OWNER, SID, stale_summary, 4)
    async with database.sessions.begin() as db:
        db.add(AgentContextCompaction(
            session_id=SID,
            account_id=OWNER.account_id,
            owner_key=OWNER.owner_key,
            school_id=OWNER.school_id,
            summary_id="a" * 64,
            policy_version="test",
            as_of_seq=5,
            covered_through_seq=4,
            source_set_digest="b" * 64,
            members=[],
            text=stale_summary,
        ))
    async with database.sessions() as db:
        prior = await RunRepository(db).load_session_context_excerpt(OWNER, SID)
        assert prior is not None and stale_summary in prior and TURNS[1][1] in prior
        assert await db.get(AgentContextCompaction, SID) is not None
        prior_projection = await project_history(
            db, OWNER, session_id=SID, run_id="seed-run-3", history_budget_tokens=8_000, max_items=max_items,
        )
        assert prior_projection.as_of_seq == 5
        assert prior_projection.dialogue == TURNS[:2]

    response = await client.post(REWIND, json=_rewind("context-rewind", 3))
    assert response.status_code == 200, response.text

    # An older worker must not be able to restore the discarded legacy summary.
    async with database.sessions() as db:
        await RunRepository(db).save_compaction(OWNER, SID, stale_summary, 4, timeline_revision=0)
    run_body = _run("context-branch", revision=1)
    admitted = await client.post(RUNS, json=run_body)
    assert admitted.status_code == 202, admitted.text
    async with database.sessions() as db:
        repo = RunRepository(db)
        claim = await repo.claim_specific_run(admitted.json()["runId"], "context-test-worker")
        assert claim is not None
        projection = await project_history(
            db, OWNER, session_id=SID, run_id=claim.run_id, scope="full", history_budget_tokens=8_000,
            persist_summary=True, max_items=max_items,
        )
        assert projection.as_of_seq == 8
        assert projection.dialogue == TURNS[:1]
        assert projection.unanswered == ("seed-event-3", TURNS[1][0])
        assert projection.summary is None
        retired = await project_history(
            db, OWNER, session_id=SID, run_id="seed-run-3", history_budget_tokens=8_000, max_items=max_items,
        )
        assert retired.as_of_seq is None
        assert await repo.recent_dialogue(claim, scope="full") == [TURNS[0], (TURNS[1][0], None)]
        excerpt = await repo.load_session_context_excerpt(OWNER, SID)
        assert excerpt is not None
        assert all(text in excerpt for text in (*TURNS[0], TURNS[1][0], run_body["content"]))
        assert all(text not in excerpt for text in (TURNS[1][1], *TURNS[2], stale_summary))
        session = await db.get(AgentSession, SID)
        assert session is not None and (session.compaction_summary, session.compacted_up_to_seq) == (None, 0)
        assert await db.get(AgentContextCompaction, SID) is None

    async with database.sessions() as db:
        fork = await RunRepository(db).fork_session(OWNER, SID)
    assert fork is not None and fork.legacy_summary is not None
    assert TURNS[1][0] in fork.legacy_summary
    assert all(text not in fork.legacy_summary for text in (TURNS[1][1], *TURNS[2], stale_summary))


async def test_queued_run_blocks_rewind_even_without_active_run(
    client: httpx.AsyncClient, database: Database,
) -> None:
    # Clients on revision zero can still enqueue without a timelineRevision field.
    admitted = await client.post(RUNS, json=_run("queued-run"))
    assert admitted.status_code == 202, admitted.text
    assert admitted.json()["queued"] is True
    session = (await client.get(SESSION)).json()
    assert (session["activeRunId"], session["seq"], session["timelineRevision"]) == (None, INITIAL_SEQ + 1, 0)

    response = await client.post(REWIND, json=_rewind("busy-rewind", 2, seq=session["seq"]))
    _conflict(response, "SESSION_BUSY")
    assert (await client.get(SESSION)).json() == session
    assert (await client.get(f"{SESSION}/receipts/queued-run")).json() == admitted.json()
    assert await _intervals(database) == []


@pytest.mark.parametrize("legacy", [False, True], ids=["archived", "legacy-archive"])
async def test_rewind_denies_foreign_and_archived_sessions(
    client: httpx.AsyncClient, database: Database, legacy: bool,
) -> None:
    body = _rewind("denied-rewind", 2)
    foreign = await client.post(REWIND, headers=_headers(OTHER), json=body)
    assert foreign.status_code == 404, foreign.text
    if legacy:
        async with database.sessions.begin() as db:
            session = await db.get(AgentSession, SID)
            assert session is not None
            session.is_legacy_archive = True
    else:
        archive = await client.patch(SESSION, json={"archived": True})
        assert archive.status_code == 200, archive.text

    assert (await client.get(SESSION)).json()["rewindEnabled"] is False
    _conflict(await client.post(REWIND, json=body), "SESSION_REWIND_UNAVAILABLE")
    assert await _intervals(database) == []
    assert [e["seq"] for e in await _history(client)] == list(range(1, INITIAL_SEQ + 1))


async def test_rewind_feature_flag_disables_endpoint(
    app: FastAPI, client: httpx.AsyncClient, database: Database,
) -> None:
    app.state.settings = app.state.settings.model_copy(update={"session_rewind_enabled": False})
    assert (await client.get(SESSION)).json()["rewindEnabled"] is False
    _conflict(await client.post(REWIND, json=_rewind("disabled-rewind", 2)), "SESSION_REWIND_UNAVAILABLE")
    assert await _intervals(database) == []
