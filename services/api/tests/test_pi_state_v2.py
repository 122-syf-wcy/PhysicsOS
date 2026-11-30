from __future__ import annotations

import asyncio
from copy import deepcopy
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select, update

from physicsos_api.agent.pi_contract import PI_GRAPH, PI_GRAPH_V2, PiFault, PiModel, RunTicket
from physicsos_api.agent.pi_state import PiAction, PiState
from physicsos_api.agent.pi_state_v2 import PiStateV2
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentEvent, AgentRun, AgentSession, AgentStepReceipt
from physicsos_api.db.repository import RunRepository
from physicsos_api.identity.models import AuthAccountDeletion, AuthSchool, AuthUser
from physicsos_api.schemas import AgentRequest, NewProblemRef
from test_p2_platform import STUDENT
from test_p2_platform import db as db

MODEL = PiModel(id="model-fixture", context_window=8192, max_output_tokens=1024)
KNOWLEDGE = "knowledge_retrieve"
EXPERIMENTS = "physics_list_experiments"
MANIFEST: dict[str, Any] = {
    "manifestId": "history-1",
    "asOfSeq": 7,
    "tokenBudget": 36,
    "items": [
        {"id": "summary-1", "kind": "summary", "estimatedTokens": 8, "contentDigest": "1" * 64},
        {"id": "turn-1", "kind": "turn", "estimatedTokens": 20, "contentDigest": "2" * 64},
        {"id": "turn-2", "kind": "turn", "estimatedTokens": 20, "contentDigest": "3" * 64},
    ],
}
SOURCE = {
    "kind": "knowledge",
    "documentId": "fixture-document",
    "documentRevision": 2,
    "chunkId": "fixture-chunk",
    "contentSha256": "a" * 64,
    "anchor": "Section 1",
    "quote": "Momentum is a vector.",
}


def _ticket(run_id: str, lease_epoch: int) -> RunTicket:
    return RunTicket(
        run_id=run_id,
        lease_epoch=lease_epoch,
        expires_at=int(datetime.now(UTC).timestamp()) + 60,
    )


async def _admit(
    db: Database,
    *,
    graph_name: str = PI_GRAPH_V2,
    bound: bool = False,
) -> RunTicket:
    async with db.sessions.begin() as session:
        session.add_all(
            [
                AuthSchool(id=STUDENT.school_id, name="Fixture school"),
                AuthUser(
                    id=STUDENT.account_id,
                    owner_key=STUDENT.owner_key,
                    school_id=STUDENT.school_id,
                    username=STUDENT.username,
                    role=STUDENT.role,
                    password_hash="unused-fixture-hash",
                    display_name="Fixture student",
                ),
            ]
        )
    async with db.sessions() as session:
        repo = RunRepository(session)
        sid = await repo.create_session(STUDENT)
        run = await repo.enqueue(
            STUDENT,
            AgentRequest(
                request_id="request-1",
                session_id=sid,
                content="How does momentum work?",
                problem_ref=NewProblemRef(new=True) if bound else None,
            ),
            graph_name,
        )
        claim = await repo.claim_specific_run(run.run_id, "fixture-worker")
    assert claim is not None
    return _ticket(claim.run_id, claim.lease_epoch)


@pytest.fixture
async def state(db: Database) -> PiStateV2:
    state = PiStateV2(db, await _admit(db))
    await state.pin_model(MODEL)
    await state.pin_manifest(MANIFEST)
    return state


async def _reclaim(state: PiStateV2) -> PiStateV2:
    db = state.database
    async with db.sessions.begin() as session:
        await session.execute(
            update(AgentRun)
            .where(AgentRun.id == state.ticket.run_id)
            .values(lease_until=datetime.now(UTC) - timedelta(seconds=2))
        )
    async with db.sessions() as session:
        claim = await RunRepository(session).claim_next("replacement-worker")
    assert claim is not None and claim.lease_epoch > state.ticket.lease_epoch
    return PiStateV2(db, _ticket(claim.run_id, claim.lease_epoch))


def _call(call_id: str, name: str = EXPERIMENTS, **arguments: Any) -> dict[str, Any]:
    return {"id": call_id, "name": name, "arguments": arguments}


def _offer(*calls: dict[str, Any]) -> dict[str, Any]:
    return {"text": "", "toolCalls": list(calls), "stopReason": "tool_use"}


def _stop() -> dict[str, Any]:
    return {"text": "Momentum is a vector.", "toolCalls": [], "stopReason": "stop"}


async def _reserve(
    state: PiStateV2, number: int = 1, after: list[str] | None = None, context: list[str] | None = None
) -> tuple[PiAction, list[tuple[dict[str, Any], list[dict[str, Any]]]]]:
    return await state.reserve_dialogue(number, after or [], MANIFEST["manifestId"], context or [])


async def _reserve_tool(state: PiStateV2, call: dict[str, Any]) -> PiAction:
    return await state.reserve_tool(call["id"], call["name"], call["arguments"])


async def test_manifest_is_pinned_by_content_and_round_replay_by_selection(db: Database) -> None:
    ticket = await _admit(db)
    state = PiStateV2(db, ticket)
    assert await state.read_manifest() is None
    await state.pin_model(MODEL)
    with pytest.raises(PiFault, match="PI_MANIFEST_CHANGED"):
        await _reserve(state)
    invalid = deepcopy(MANIFEST)
    invalid["items"][0]["text"] = "Candidate text must not enter run state"
    with pytest.raises(PiFault, match="PI_MANIFEST_INVALID"):
        await state.pin_manifest(invalid)

    await state.pin_manifest(MANIFEST)
    reopened = PiStateV2(db, ticket)
    assert await reopened.read_manifest() == MANIFEST
    assert (await reopened.read()).claim.state["pi_manifest"] == MANIFEST
    await reopened.pin_manifest(deepcopy(MANIFEST))
    changed = deepcopy(MANIFEST)
    changed["items"][0]["contentDigest"] = "4" * 64
    with pytest.raises(PiFault, match="PI_MANIFEST_CHANGED"):
        await reopened.pin_manifest(changed)

    for selection in (["unknown"], ["turn-1", "turn-1"], ["turn-1", "turn-2"], ["turn-1", "summary-1"]):
        with pytest.raises(PiFault, match="PI_CONTEXT_INVALID"):
            await _reserve(reopened, context=selection)
    with pytest.raises(PiFault, match="PI_MANIFEST_CHANGED"):
        await reopened.reserve_dialogue(1, [], "not-the-pinned-manifest", [])

    selection = ["summary-1", "turn-1"]
    action, trace = await _reserve(reopened, context=selection)
    assert trace == [] and action.cached is None
    await state.finish_dialogue(action, _stop())
    replacement = await _reclaim(reopened)
    assert await replacement.read_manifest() == MANIFEST
    replay, trace = await _reserve(replacement, context=selection)
    assert trace == [] and replay.cached == _stop() and replay.operation_id == action.operation_id
    with pytest.raises(PiFault, match="PI_ACTION_CONFLICT"):
        await _reserve(replacement, context=["summary-1"])


async def test_three_rounds_and_four_tools_rebuild_canonical_trace(state: PiStateV2) -> None:
    calls = [
        _call("first", KNOWLEDGE, query="momentum"),
        _call("second", keyword="collision", domain="mechanics"),
        _call("third"),
        _call("fourth"),
    ]
    first_frame, second_frame = _offer(*calls[:2]), _offer(*calls[2:])
    with pytest.raises(PiFault, match="PI_TOOL_NOT_OFFERED"):
        await _reserve_tool(state, calls[0])
    with pytest.raises(PiFault, match="PI_ROUND_INVALID"):
        await _reserve(state, 2, ["first", "second"])
    first, trace = await _reserve(state)
    assert trace == []
    with pytest.raises(PiFault, match="PI_ACTION_CONFLICT"):
        await state.finish_dialogue(replace(first, input_sha256="0" * 64), first_frame)
    await state.finish_dialogue(first, first_frame)

    with pytest.raises(PiFault, match="PI_ACTION_CONFLICT"):
        await state.reserve_tool("first", EXPERIMENTS, {})
    with pytest.raises(PiFault, match="PI_ACTION_CONFLICT"):
        await state.reserve_tool("first", KNOWLEDGE, {"query": "changed"})
    # Object key order in the callback is immaterial.
    second_tool = await state.reserve_tool(
        "second", EXPERIMENTS, {"domain": "mechanics", "keyword": "collision"}
    )
    await state.finish_tool(second_tool, {"result": "experiment list", "sourceRefs": []})
    with pytest.raises(PiFault, match="PI_TOOL_NOT_COMPLETED"):
        await _reserve(state, 2, ["first", "second"])

    first_tool = await _reserve_tool(state, calls[0])
    with pytest.raises(PiFault, match="PI_TOOL_RESULT_INVALID"):
        await state.finish_tool(first_tool, {"result": "invalid", "sourceRefs": [{"unknown": "source"}]})
    knowledge_result = {"result": "knowledge excerpt", "sourceRefs": [SOURCE]}
    await state.finish_tool(first_tool, knowledge_result)
    assert (await _reserve_tool(state, calls[0])).cached == {
        **knowledge_result,
        "name": KNOWLEDGE,
        "toolCallId": "first",
    }
    for bad_ids in (["second", "first"], ["first"], ["first", "first"]):
        with pytest.raises(PiFault, match="PI_ROUND_INVALID"):
            await _reserve(state, 2, bad_ids)

    second, trace = await _reserve(state, 2, ["first", "second"])
    assert trace[0][0] == first_frame
    assert [tool["toolCallId"] for tool in trace[0][1]] == ["first", "second"]
    assert trace[0][1][0]["sourceRefs"] == [SOURCE]
    await state.finish_dialogue(second, second_frame)
    replay = await _reserve_tool(state, calls[0])
    assert replay.cached is not None and replay.operation_id == first_tool.operation_id
    for call in reversed(calls[2:]):
        action = await _reserve_tool(state, call)
        await state.finish_tool(action, {"result": call["id"], "sourceRefs": []})

    with pytest.raises(PiFault, match="PI_DRAFT_NOT_READY"):
        await state.final_dialogue()
    third, trace = await _reserve(state, 3, ["third", "fourth"])
    assert [frame for frame, _ in trace] == [first_frame, second_frame]
    assert [tool["toolCallId"] for _, tools in trace for tool in tools] == [
        "first",
        "second",
        "third",
        "fourth",
    ]
    await state.finish_dialogue(third, _stop())
    with pytest.raises(PiFault, match="PI_ROUND_INVALID"):
        await _reserve(state, 4)

    reopened = PiStateV2(state.database, state.ticket)
    final, tools = await reopened.final_dialogue()
    assert final == _stop() and tools == [tool for _, batch in trace for tool in batch]
    assert await reopened.final_dialogue() == (final, tools)
    replay, saved_trace = await _reserve(reopened, 3, ["third", "fourth"])
    assert replay.cached == final and saved_trace == trace
    run = await reopened.read()
    assert "pending_model_step" not in run.claim.state
    async with state.database.sessions() as session:
        steps = await session.scalars(
            select(AgentStepReceipt).where(AgentStepReceipt.run_id == state.ticket.run_id)
        )
        event_types = await session.scalars(
            select(AgentEvent.event_type).where(AgentEvent.run_id == state.ticket.run_id)
        )
        assert len(steps.all()) == 7
        assert event_types.all() == ["user.message"]

    # A changed prior reference must not hit a cached model receipt even with identical callback inputs.
    changed_tool = {**tools[0], "sourceRefs": [{**SOURCE, "documentRevision": 3}]}
    async with state.database.sessions.begin() as session:
        await session.execute(
            update(AgentStepReceipt)
            .where(
                AgentStepReceipt.run_id == state.ticket.run_id,
                AgentStepReceipt.step_key == first_tool.step_key,
            )
            .values(result=changed_tool)
        )
    with pytest.raises(PiFault, match="PI_ACTION_CONFLICT"):
        await _reserve(reopened, 3, ["third", "fourth"])


@pytest.mark.parametrize(
    ("bad", "code"),
    [
        (_offer(), "PI_MODEL_TERMINAL_INVALID"),
        (_offer(_call("unknown", "not_an_allowed_tool")), "PI_MODEL_TERMINAL_INVALID"),
        (_offer(_call("duplicate"), _call("duplicate")), "PI_TOOL_CALL_CONFLICT"),
        (_offer(*(_call(str(i)) for i in range(5))), "PI_TOOL_BUDGET_EXCEEDED"),
    ],
)
async def test_incomplete_or_invalid_provider_tool_use_cannot_authorize_tools(
    state: PiStateV2, bad: dict[str, Any], code: str
) -> None:
    action, _ = await _reserve(state)
    with pytest.raises(PiFault, match=code):
        await state.finish_dialogue(action, bad)
    with pytest.raises(PiFault, match="PI_TOOL_NOT_OFFERED"):
        await state.reserve_tool("duplicate", EXPERIMENTS, {})
    with pytest.raises(PiFault, match="MODEL_OUTCOME_UNKNOWN"):
        await state.final_dialogue()


@pytest.mark.parametrize(
    ("bad", "code"),
    [
        (_offer(_call("a")), "PI_TOOL_CALL_CONFLICT"),
        (_offer(_call("d"), _call("e")), "PI_TOOL_BUDGET_EXCEEDED"),
    ],
)
async def test_tool_ids_and_budget_are_run_wide(state: PiStateV2, bad: dict[str, Any], code: str) -> None:
    calls = [_call(cid) for cid in ("a", "b", "c")]
    first, _ = await _reserve(state)
    await state.finish_dialogue(first, _offer(*calls))
    for call in calls:
        action = await _reserve_tool(state, call)
        await state.finish_tool(action, {"result": "done", "sourceRefs": []})
    second, _ = await _reserve(state, 2, ["a", "b", "c"])
    with pytest.raises(PiFault, match=code):
        await state.finish_dialogue(second, bad)
    assert (await _reserve_tool(state, calls[0])).cached is not None
    with pytest.raises(PiFault, match="PI_TOOL_NOT_OFFERED"):
        await state.reserve_tool("d", EXPERIMENTS, {})


async def test_last_round_cannot_offer_more_tools(state: PiStateV2) -> None:
    after: list[str] = []
    for number, tool_id in enumerate(("first", "second"), start=1):
        call = _call(tool_id)
        model, _ = await _reserve(state, number, after)
        await state.finish_dialogue(model, _offer(call))
        tool = await _reserve_tool(state, call)
        await state.finish_tool(tool, {"result": "list", "sourceRefs": []})
        after = [tool_id]
    last, _ = await _reserve(state, 3, after)
    with pytest.raises(PiFault, match="PI_TOOL_BUDGET_EXCEEDED"):
        await state.finish_dialogue(last, _offer(_call("third")))


async def test_reclaimed_pending_read_only_tool_cannot_be_finished_by_the_old_lease(state: PiStateV2) -> None:
    call = _call("pending")
    model, _ = await _reserve(state)
    await state.finish_dialogue(model, _offer(call))
    first, second = await asyncio.gather(
        _reserve_tool(state, call), _reserve_tool(state, call), return_exceptions=True
    )
    actions = [result for result in (first, second) if isinstance(result, PiAction)]
    faults = [result.code for result in (first, second) if isinstance(result, PiFault)]
    assert len(actions) == 1 and faults == ["PI_TOOL_IN_PROGRESS"]
    (old,) = actions
    with pytest.raises(PiFault, match="PI_TOOL_NOT_COMPLETED"):
        await state.final_dialogue()

    replacement = await _reclaim(state)
    result = {"result": "experiment list", "sourceRefs": []}
    with pytest.raises(PiFault, match="PI_LEASE_LOST"):
        await state.finish_tool(old, result)
    new = await _reserve_tool(replacement, call)
    assert (
        new.cached is None and new.operation_id == old.operation_id and new.input_sha256 == old.input_sha256
    )
    with pytest.raises(PiFault, match="PI_ACTION_CONFLICT"):
        await replacement.finish_tool(old, result)
    await replacement.finish_tool(new, result)
    assert (await _reserve_tool(replacement, call)).cached is not None


async def test_reclaimed_pending_model_is_never_redispatched(state: PiStateV2) -> None:
    outcomes = await asyncio.gather(_reserve(state), _reserve(state), return_exceptions=True)
    actions = [result[0] for result in outcomes if isinstance(result, tuple)]
    faults = [result.code for result in outcomes if isinstance(result, PiFault)]
    assert len(actions) == 1 and faults == ["PI_ROUND_IN_PROGRESS"]
    (old,) = actions
    replacement = await _reclaim(state)
    with pytest.raises(PiFault, match="MODEL_OUTCOME_UNKNOWN"):
        await _reserve(replacement)
    with pytest.raises(PiFault, match="PI_LEASE_LOST"):
        await state.finish_dialogue(old, _stop())
    with pytest.raises(PiFault, match="PI_ACTION_CONFLICT"):
        await replacement.finish_dialogue(old, _stop())


@pytest.mark.parametrize("change", ["user", "school", "role", "deletion"])
async def test_active_owner_is_required_even_for_cached_unbound_receipts(
    state: PiStateV2, change: str
) -> None:
    action, _ = await _reserve(state)
    await state.finish_dialogue(action, _stop())
    async with state.database.sessions.begin() as session:
        if change == "user":
            await session.execute(
                update(AuthUser).where(AuthUser.owner_key == STUDENT.owner_key).values(status="disabled")
            )
        elif change == "school":
            await session.execute(
                update(AuthSchool).where(AuthSchool.id == STUDENT.school_id).values(status="inactive")
            )
        elif change == "role":
            await session.execute(
                update(AuthUser).where(AuthUser.owner_key == STUDENT.owner_key).values(role="TEACHER")
            )
        else:
            session.add(
                AuthAccountDeletion(
                    id="deletion-1",
                    user_id=STUDENT.account_id,
                    owner_key=STUDENT.owner_key,
                    school_id=STUDENT.school_id,
                )
            )
    with pytest.raises(PiFault, match="OWNER_AUTHORIZATION_UNAVAILABLE"):
        await _reserve(state)
    with pytest.raises(PiFault, match="OWNER_AUTHORIZATION_UNAVAILABLE"):
        await state.final_dialogue()


async def test_graph_and_active_session_are_fenced(state: PiStateV2) -> None:
    with pytest.raises(PiFault, match="PI_LEASE_LOST"):
        await PiState(state.database, state.ticket).read()
    assert (await PiState(state.database, state.ticket, graph_name=PI_GRAPH_V2).read()).model == MODEL
    with pytest.raises(PiFault, match="PI_LEASE_LOST"):
        await state.reserve_model(1, None)
    async with state.database.sessions.begin() as session:
        await session.execute(
            update(AgentSession)
            .where(AgentSession.active_run_id == state.ticket.run_id)
            .values(active_run_id=None)
        )
    with pytest.raises(PiFault, match="PI_LEASE_LOST"):
        await _reserve(state)


@pytest.mark.parametrize(("graph", "bound"), [(PI_GRAPH, False), (PI_GRAPH_V2, True)])
async def test_v1_requires_binding_and_v2_refuses_it(db: Database, graph: str, bound: bool) -> None:
    ticket = await _admit(db, graph_name=graph, bound=bound)
    with pytest.raises(PiFault, match="PROBLEM_SOURCE_CHANGED"):
        await PiState(db, ticket, graph_name=graph).pin_model(MODEL)


@pytest.mark.parametrize(
    "restricted", [{"mode": "experiment"}, {"scene_id": "scene-1"}, {"search_enabled": True}]
)
async def test_v2_graph_alone_does_not_allow_non_plain_tutor(
    state: PiStateV2, restricted: dict[str, Any]
) -> None:
    run = await state.read()
    async with state.database.sessions.begin() as session:
        await session.execute(
            update(AgentRun)
            .where(AgentRun.id == state.ticket.run_id)
            .values(state_json={**run.claim.state, **restricted})
        )
    with pytest.raises(PiFault, match="PI_RUN_NOT_ELIGIBLE"):
        await _reserve(state)
