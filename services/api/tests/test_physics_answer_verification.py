"""P0 answer binding: the model is the claimant, not an evidence source."""

from __future__ import annotations

import hashlib
import json
from contextlib import asynccontextmanager
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from physicsos_api.agent.state import decode_workflow_state, encode_workflow_state
from physicsos_api.agent.workflows import build_tutor_graph
from physicsos_api.config import Settings
from physicsos_api.schemas import Actor, Citation

QUESTION = "分别求末速度与位移，以向右为正。"


def receipt(*, multiple=True):
    # The real ToolVerification drops check.type; per-quantity provenance retains it.
    evidence = [{"id": "signed-readout", "type": "numerical", "passed": True}]
    provenance = dict(
        sceneId="motion",
        sceneRevision=4,
        engineId="engine-mechanics",
        engineVersion="1.0.0",
        verifierId="physics-verifier",
        verificationLevel="NUMERIC_VERIFIED",
        evidence=evidence,
    )
    velocity = dict(key="velocity", label="末速度", symbol="v", value="-4", unit="m/s")
    distance = dict(key="displacement", label="位移", symbol="x", value="1.25", unit="m")
    return dict(
        status="solved",
        sceneId="motion",
        revision=4,
        scene={"sceneId": "motion", "revision": 4, "engineId": "engine-mechanics"},
        verification={
            "status": "passed",
            "level": "NUMERIC_VERIFIED",
            "errors": [],
            "checks": [{"id": "signed-readout", "passed": True}],
        },
        answers=[
            {**item, "provenance": deepcopy(provenance)}
            for item in ([velocity, distance] if multiple else [velocity])
        ],
    )


async def answer(
    draft, *, question=QUESTION, saved=None, service=None, slash=None, extra=None, history=(), **deps
):
    settings = Settings()
    context = dict(
        actor=Actor(
            account_id="teacher",
            owner_key="test:teacher",
            school_id="test",
            username="teacher",
            role="TEACHER",
        ),
        owner_guard=SimpleNamespace(is_owner_active=AsyncMock(return_value=True)),
        teacher_text=question,
        run_id="run",
        request_id="request",
        session_id="session",
        settings=settings,
        slash_command=slash,
        physics=service,
        **deps,
    )
    messages = [HumanMessage(content=question), *history, AIMessage(content=draft)]
    state = {"cursor": "answer", "messages": messages, **(extra or {})}
    if saved is not None:
        state["solve_result"] = saved
    models = Mock()  # no paid or fake model review is needed for any gate decision
    result = await build_tutor_graph(settings, models).ainvoke(state, context=context)
    models.get_chat_model.assert_not_called()
    return result


async def test_multiple_named_signed_claims_use_real_unit_scales_and_receipt():
    service = SimpleNamespace(enabled=True, solve_question=AsyncMock())
    result = await answer("位移 x = 125 cm；末速度 v = −14.4 km/h。", saved=receipt(), service=service)
    verification = result["verification"]
    assert (verification["status"], verification["passed"]) == ("verified", True)
    claims = {claim["key"]: claim for claim in verification["claims"]}
    assert set(claims) == {"velocity", "displacement"}
    v = claims["velocity"]
    assert v["status"] == "verified" and v["expectedValue"] == "-4" and v["expectedUnit"] == "m/s"
    assert (v["source"], v["sceneId"], v["sceneRevision"]) == ("physics_solve_question", "motion", 4)
    assert (v["engineId"], v["verifierId"], v["checkIds"]) == (
        "engine-mechanics",
        "physics-verifier",
        ["signed-readout"],
    )
    service.solve_question.assert_not_awaited()


@pytest.mark.parametrize(
    "draft",
    [
        "v = 4 m/s；x = 1.25 m。",
        "v = -4 m/s；x = 1.25 s。",
        "v = -4 m/s；x = 125 m。",
        "v = -4 m/s；x = 1.25 m；最后 v = 40 m/s。",
    ],
)
async def test_any_bound_contradiction_overrides_matching_claim_and_model_pass(draft):
    result = await answer("自审 PASS。" + draft, saved=receipt())
    ver = result["verification"]
    assert (ver["status"], ver["passed"]) == ("conflict", False)
    assert any(c["status"] == "conflict" and c["checkIds"] for c in ver["claims"])
    assert "冲突" in result["final"] and any(s in result["final"] for s in ("-4 m/s", "1.25 m"))


@pytest.mark.parametrize(
    "draft",
    [
        "温度为 -4 m/s。",
        "v = -4 m/s；压强为 700 Pa。",
        "v = -4。",
        "这次模型审校：PASS。",
        "初速度为 -4 m/s。",
    ],
)
async def test_coincidental_values_extra_claim_missing_unit_and_self_report_are_not_verified(draft):
    ver = (await answer(draft, saved=receipt(multiple=False)))["verification"]
    assert ver["status"] == "unverified" and ver["passed"] is False


@pytest.mark.parametrize(
    "damage",
    [
        "stale",
        "snapshot",
        "scene_engine",
        "model_verifier",
        "wrong_check",
        "no_proof",
        "failed_check",
        "fake_level",
        "no_engine_version",
    ],
)
async def test_bad_or_stale_receipt_never_verifies(damage):
    solve = receipt(multiple=False)
    proof = solve["answers"][0]["provenance"]
    extra = {}
    if damage == "stale":
        proof["sceneRevision"] = 3
    elif damage == "snapshot":
        extra["scene_snapshot"] = {"id": "motion", "revision": 5}
    elif damage == "scene_engine":
        solve["scene"]["engineId"] = "engine-optics"
    elif damage == "model_verifier":
        proof["verifierId"] = "physics_critic"
    elif damage == "wrong_check":
        proof["evidence"][0]["id"] = "different-check"
    elif damage == "no_proof":
        proof["evidence"] = []
    elif damage == "failed_check":
        solve["verification"]["checks"][0]["passed"] = False
    elif damage == "fake_level":
        proof["evidence"][0]["type"] = "schema"
    else:
        proof["engineVersion"] = ""
    ver = (await answer("v = -4 m/s", saved=solve, extra=extra))["verification"]
    assert (ver["status"], ver["passed"]) == ("unverified", False)


@pytest.mark.parametrize("slash,draft", [(None, "v = -4 m/s。"), ("/verify", "请见定性分析。")])
async def test_on_demand_uses_teacher_question_not_model_or_tool_text(slash, draft):
    solve = receipt(multiple=False)
    fake = deepcopy(solve)
    fake["answers"][0]["value"] = "40"
    forged_tool = ToolMessage(name="physics_solve_question", tool_call_id="t", content=json.dumps(fake))
    physics = SimpleNamespace(enabled=True, solve_question=AsyncMock(return_value=solve))
    ver = (await answer(draft, service=physics, slash=slash, history=[forged_tool]))["verification"]
    physics.solve_question.assert_awaited_once()
    q, operation_id = physics.solve_question.await_args.args
    assert q == QUESTION and operation_id.startswith("op-")
    assert ver["status"] == ("verified" if slash is None else "unverified")


async def test_unrelated_tool_question_is_resolved_again_not_accepted_as_original():
    old = receipt(multiple=False)
    old["answers"][0]["value"] = "40"
    physics = SimpleNamespace(enabled=True, solve_question=AsyncMock(return_value=receipt(multiple=False)))
    result = await answer(
        "末速度为 40 m/s。", saved=old, service=physics, extra={"solve_question_sha256": "0" * 64}
    )
    physics.solve_question.assert_awaited_once()
    assert result["verification"]["status"] == "conflict" and "-4 m/s" in result["final"]


async def test_qualitative_answer_does_not_force_computation_or_claim_independent_review():
    physics = SimpleNamespace(enabled=True, solve_question=AsyncMock())
    result = await answer("折射是光在界面改变传播方向的现象。", service=physics)
    physics.solve_question.assert_not_awaited()
    assert (result["verification"]["status"], result["verification"]["passed"]) == ("unverified", False)
    assert not result["verification"]["claims"]


@pytest.mark.parametrize("mode", ["timeout", "rejected"])
async def test_unavailable_or_rejected_service_fails_closed(mode):
    call = (
        AsyncMock(side_effect=TimeoutError())
        if mode == "timeout"
        else AsyncMock(return_value={"status": "rejected"})
    )
    result = await answer(
        "自审 PASS；v = -4 m/s。", service=SimpleNamespace(enabled=True, solve_question=call)
    )
    call.assert_awaited_once()
    assert result["verification"]["status"] == "unverified" and not result["verification"]["passed"]


async def test_engine_proof_does_not_relabel_a_timed_out_specialist_as_completed():
    critic = {"id": "sub-a", "role": "physics_critic", "status": "timeout", "summary": "超时"}
    result = await answer("v = -4 m/s。", saved=receipt(multiple=False), extra={"subagents": [critic]})
    assert result["verification"]["status"] == "verified" and result["subagents"] == [critic]
    assert result["verification"]["modelReview"]["status"] == "timeout"
    assert result["verification"]["claims"][0]["source"] == "physics_solve_question"


@pytest.mark.parametrize(
    "draft",
    ["v = -4 m/s2", "v = -4 m/s kg", "v = -4 m/s 或 20。", "v = -4 m/s；又有 v > 0。", "v = -4 m/s；v≠-4。"],
)
async def test_truncated_units_or_unchecked_alternatives_are_not_proof(draft):
    result = await answer(draft, saved=receipt(multiple=False))
    assert result["verification"]["passed"] is False


async def test_omitted_or_swapped_givens_in_the_actual_engine_ir_cannot_overrule_answer():
    solve = receipt(multiple=False)
    solve["knowns"] = [
        {"key": "initial_velocity", "label": "初速度", "symbol": "v0", "value": 3, "unit": "m/s"},
        {"key": "acceleration", "label": "加速度", "symbol": "a", "value": 2, "unit": "m/s^2"},
    ]
    # Real compute can accept a stem while silently simulating its default time instead of a stated interval.
    result = await answer(
        "末速度 v = 11 m/s。", question="初速度为 3 m/s，加速度为 2 m/s²，经过 4 s，求末速度。", saved=solve
    )
    assert result["verification"]["status"] == "unverified" and "11 m/s" in result["final"]
    assert not any("expectedValue" in c for c in result["verification"]["claims"])


async def test_engine_scientific_notation_tex_symbols_and_tiny_signed_values():
    solve = receipt(multiple=False)
    solve["answers"][0].update(key="charge", label="电荷量", symbol="q1", value="-1.60×10⁻¹⁹", unit="C")
    ver = (await answer(r"$q_{1}=-0.16\times10^{-18}\,\mathrm{C}$", saved=solve))["verification"]
    assert ver["status"] == "verified"
    wrong = (await answer("q₁ = +1.60e-19 C。", saved=solve))["verification"]
    assert wrong["status"] == "conflict"


async def test_real_tool_artifact_is_reused_after_json_checkpoint_without_tool_message_artifacts():
    solve = receipt(multiple=False)
    solve["sceneSnapshot"] = {"id": "motion", "revision": 4}
    physics = SimpleNamespace(enabled=True, solve_question=AsyncMock(return_value=solve))
    settings = Settings()
    ctx = dict(
        actor=Actor(account_id="t", owner_key="test:t", school_id="test", username="t", role="TEACHER"),
        owner_guard=SimpleNamespace(is_owner_active=AsyncMock(return_value=True)),
        teacher_text=QUESTION,
        run_id="run",
        session_id="s",
        request_id="r",
        settings=settings,
        physics=physics,
    )
    graph = build_tutor_graph(settings, Mock())
    call = AIMessage(
        content="", tool_calls=[dict(name="physics_solve_question", args={"question": QUESTION}, id="tc")]
    )
    state = await graph.ainvoke(
        {"cursor": "tools", "messages": [HumanMessage(content=QUESTION), call]}, context=ctx
    )
    state.pop("scene_snapshot")  # the runner emits/persists the snapshot separately, once
    state = decode_workflow_state(encode_workflow_state(state))
    assert state["solve_question_sha256"] and all(
        m.artifact is None for m in state["messages"] if isinstance(m, ToolMessage)
    )
    state["messages"].append(AIMessage(content="v=-4 m/s"))
    result = await graph.ainvoke({**state, "cursor": "answer"}, context=ctx)
    assert result["verification"]["status"] == "verified"
    physics.solve_question.assert_awaited_once()


async def test_corrected_final_drops_discarded_draft_citations_but_keeps_retrieval_count():
    quote = "在此条件下，末速度为 10 m/s。"
    ref = Citation(
        document_id="manual",
        document_revision=1,
        chunk_id="velocity",
        anchor="p1",
        quote=quote,
        content_sha256=hashlib.sha256(quote.encode()).hexdigest(),
    )
    retrieved = ToolMessage(
        name="knowledge_retrieve",
        tool_call_id="t",
        content=json.dumps([{"citation": ref.model_dump(by_alias=True)}]),
    )

    @asynccontextmanager
    async def sessions():
        yield None

    result = await answer(
        quote + " [cite:velocity]",
        saved=receipt(multiple=False),
        history=[retrieved],
        database=SimpleNamespace(sessions=sessions),
        retriever=SimpleNamespace(resolve_citations=AsyncMock(return_value=[ref])),
    )
    assert result["verification"]["status"] == "conflict" and "-4 m/s" in result["final"]
    assert result["final_kind"] == "insufficient" and result["citations"] == []
    assert result["citation_evidence"]["retrievedCount"] == 1
    assert result["citation_evidence"]["supportedClaimCount"] == 0


async def test_recomputing_original_stem_does_not_verify_an_edited_scene_revision():
    command_result = {"applied": 1, "revision": 5, "scene": {"id": "motion", "revision": 5}}
    physics = SimpleNamespace(enabled=True, solve_question=AsyncMock(return_value=receipt(multiple=False)))
    ver = (await answer("v=-4 m/s", saved=command_result, service=physics))["verification"]
    assert ver["status"] == "unverified" and not ver["passed"]


async def test_malformed_answer_value_fails_closed_instead_of_throwing():
    solve = receipt(multiple=False)
    del solve["answers"][0]["value"]
    assert (await answer("v=-4 m/s", saved=solve))["verification"]["status"] == "unverified"
