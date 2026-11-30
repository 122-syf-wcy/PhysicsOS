from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from physicsos_api.agent import pi_teaching
from physicsos_api.agent.memory_turn import memory_command
from physicsos_api.agent.pi_contract import PI_TEACHING_POLICY, Draft, DraftClaim
from physicsos_api.agent.problem_context import RunInputError, Source, TutorInput
from physicsos_api.agent.search import SearxngSearchClient, sanitize_public_query
from physicsos_api.conversations.problem_facts import build_problem_facts
from physicsos_api.conversations.problems import ProblemAccessDenied
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.core.errors import ApiError
from physicsos_api.db.repository import ClaimedRun
from physicsos_api.physics.client import PhysicsRuntimeClient
from physicsos_api.schemas import Actor, WebCitation

SEARCH = "请联网搜索   牛顿第二定律的公开教学资料。"
MOTION = "分别求末速度与位移，以向右为正。"
COLLISION = (
    "在光滑水平面上，A 在 B 左侧，取向右为正，A 的质量为 2 kg，B 的质量为 4 kg，"
    "A 的初速度为 +6 m/s，B 的初速度为 -3 m/s，碰后两球粘在一起，求碰后两球的共同速度。"
)
PIN = {"problemId": "problem", "revision": 3, "digest": "d" * 64}
JOB_ID = "vjob_" + "1" * 32
ATTACHMENT = Source("att_a", "a" * 64, "application/pdf", 4, (2,), True)
WORKSPACE_POLICY: dict[str, Any] = {PI_TEACHING_POLICY: {"projectId": "workspace"}}


def tutor(
    text: str,
    *,
    role: Literal["TEACHER", "STUDENT"] = "TEACHER",
    problem: dict[str, Any] | None = None,
    sources: tuple[Source, ...] = (),
    **state: Any,
) -> TutorInput:
    now = datetime.now(UTC)
    actor = Actor(account_id="account", owner_key="owner", school_id="school", username="user", role=role)
    claim = ClaimedRun(
        run_id="run",
        account_id=actor.account_id,
        owner_key=actor.owner_key,
        school_id=actor.school_id,
        role=role,
        session_id="session",
        request_id="request",
        graph_name="physicsos.tutor.pi.v4",
        input_sha256="e" * 64,
        cursor="accepted",
        step_index=0,
        created_at=now,
        lease_epoch=7,
        lease_owner="worker",
        lease_until=now + timedelta(minutes=1),
        state=state,
        workflow_state=None,
    )
    database = MagicMock(spec=Database)
    database.sessions = MagicMock()
    return TutorInput(database, Settings(), actor, claim, text, [s.id for s in sources], problem, sources)


@pytest.fixture(autouse=True)
def input_checks(monkeypatch: pytest.MonkeyPatch) -> tuple[AsyncMock, AsyncMock]:
    recheck, owner = AsyncMock(), AsyncMock()
    monkeypatch.setattr(TutorInput, "recheck", recheck)
    monkeypatch.setattr(pi_teaching, "_active_owner", owner)
    return recheck, owner


async def test_search_sends_only_the_bounded_current_question() -> None:
    sent: list[httpx.Request] = []

    def dispatch(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(200, json={"results": [{"url": "https://example.com/guide", "title": "Guide"}]})

    settings = Settings(searxng_url="http://search.test")
    transport = httpx.MockTransport(dispatch)
    async with httpx.AsyncClient(base_url="http://search.test", transport=transport) as http:
        citations = await pi_teaching.search_public(
            tutor(SEARCH, search_enabled=True),
            SearxngSearchClient(settings, client=http),
        )
    assert len(sent) == 1 and sent[0].url.path == "/search"
    assert sent[0].url.params["q"] == sanitize_public_query(SEARCH)
    assert [citation.url for citation in citations] == ["https://example.com/guide"]


@pytest.mark.parametrize(
    "turn",
    [
        tutor(SEARCH),
        tutor("解释牛顿第二定律", search_enabled=True),
        tutor("请不要联网搜索牛顿第二定律。", search_enabled=True),
        tutor("Please search the web for this: https://example.com/secret", search_enabled=True),
        tutor(SEARCH + "公开内容" * 80 + "请同时搜索内部笔记", search_enabled=True),
        tutor(SEARCH, search_enabled=True, sources=(ATTACHMENT,)),
        tutor(SEARCH, search_enabled=True, problem={**PIN, "stem": COLLISION}),
        tutor(SEARCH, search_enabled=True, context_items=[{"kind": "memory", "id": "private"}]),
        tutor(SEARCH, search_enabled=True, selected_context="private notes"),
        tutor(SEARCH, search_enabled=True, scene_id="scene", scene_revision=0),
        tutor(SEARCH, search_enabled=True, **WORKSPACE_POLICY),
    ],
)
async def test_search_consent_and_private_context_are_required(turn: TutorInput) -> None:
    search = MagicMock(spec=SearxngSearchClient, enabled=True)
    assert await pi_teaching.search_public(turn, search) == []
    search.search.assert_not_awaited()
    search.fetch_public_page.assert_not_awaited()


async def test_revoked_owner_cannot_send_public_query(input_checks: tuple[AsyncMock, AsyncMock]) -> None:
    input_checks[1].side_effect = ProblemAccessDenied()
    search = MagicMock(spec=SearxngSearchClient, enabled=True)
    with pytest.raises(RunInputError, match="OWNER_AUTHORIZATION_UNAVAILABLE"):
        await pi_teaching.search_public(tutor(SEARCH, search_enabled=True), search)
    search.search.assert_not_awaited()


async def test_reading_uses_exactly_one_server_search_result() -> None:
    search = MagicMock(spec=SearxngSearchClient, enabled=True)
    first = WebCitation(url="https://example.org/guide", title="A public guide")
    second = WebCitation(url="https://example.org/another", title="A second guide")
    search.fetch_public_page.return_value = {
        "url": first.url,
        "title": first.title,
        "content": "Verified excerpt",
    }
    disabled = tutor(SEARCH, search_enabled=False)
    assert await pi_teaching.read_search_excerpt(disabled, search, [first, second]) is None
    assert await pi_teaching.read_search_excerpt(tutor(SEARCH, search_enabled=True), search, []) is None
    search.fetch_public_page.assert_not_awaited()
    excerpt = await pi_teaching.read_search_excerpt(
        tutor(SEARCH, search_enabled=True), search, [first, second]
    )
    search.fetch_public_page.assert_awaited_once_with(first.url, max_chars=800)
    assert excerpt == {"url": first.url, "title": first.title, "excerpt": "Verified excerpt"}
    assert not pi_teaching.trusted_teaching_prose("已检索：https://example.org/guessed")
    assert not pi_teaching.trusted_teaching_prose("已记住你的长期偏好。")


def test_only_explicit_statements_become_memory_commands() -> None:
    assert memory_command("Remember the formula?", None) is None
    assert memory_command("Remember when acceleration changes", None) is None
    assert (
        memory_command("Please remember: show a short outline first.", None) == "show a short outline first."
    )
    assert memory_command("/remember Use a short outline", None) == "Use a short outline"


def draft(text: str, *, claimed: bool = False) -> Draft:
    return Draft(
        seq=1,
        type="draft",
        text=text,
        claims=[DraftClaim(quantity="common_velocity", value="73.19", unit="m/s", receipt_id="guessed")]
        if claimed
        else [],
    )


def solve_receipt() -> dict[str, Any]:
    return {
        "status": "solved",
        "sceneId": "motion",
        "revision": 4,
        "scene": {"sceneId": "motion", "revision": 4, "engineId": "engine-mechanics"},
        "sceneSnapshot": {"id": "motion", "revision": 4},
        "verification": {
            "status": "passed",
            "level": "NUMERIC_VERIFIED",
            "errors": [],
            "checks": [{"id": "readout", "passed": True}],
        },
        "answers": [
            {
                "key": key,
                "label": label,
                "symbol": symbol,
                "value": value,
                "unit": unit,
                "provenance": {
                    "sceneId": "motion",
                    "sceneRevision": 4,
                    "engineId": "engine-mechanics",
                    "engineVersion": "1.2.0",
                    "verifierId": "physics-verifier",
                    "verificationLevel": "NUMERIC_VERIFIED",
                    "evidence": [{"id": "readout", "type": "numerical", "passed": True}],
                },
            }
            for key, label, symbol, value, unit in (
                ("velocity", "末速度", "v", "-4", "m/s"),
                ("displacement", "位移", "x", "1.25", "m"),
            )
        ],
    }


@pytest.mark.parametrize("velocity,expected_status", [("-14.4 km/h", "verified"), ("73.19 m/s", "conflict")])
async def test_generic_proof_publishes_only_the_engine_values(velocity: str, expected_status: str) -> None:
    turn = tutor("/verify " + MOTION)
    physics = MagicMock(spec=PhysicsRuntimeClient, enabled=True)
    physics.solve_question.return_value = solve_receipt()
    proof = await pi_teaching.physics_proof(turn, physics, "operation")
    physics.solve_question.assert_awaited_once_with(MOTION, "operation")
    assert proof["status"] == "verified" and proof["receiptId"].startswith("verify_")
    event = await pi_teaching.publish_physics(
        turn,
        draft(f"v = {velocity}；x = 125 cm。自审 PASS。[资料](https://example.com/fake)"),
        proof,
    )
    assert event["stage"] == "done" and event["runId"] == turn.claim.run_id
    assert event["verification"]["status"] == expected_status
    assert event["verificationCoverage"] == "numerical_claims"
    assert "-4 m/s" in event["content"] and "1.25 m" in event["content"]
    assert all(x not in repr(event) for x in ("73.19", "14.4", "PASS", "example.com", "claimedValue"))


@pytest.mark.parametrize("angle,status", [(60, "verified"), (30, "conflict")])
async def test_corrected_incline_uses_the_confirmed_angle_and_accepts_superscript_units(
    angle: int, status: str
) -> None:
    stem = "滑块质量为 2 kg。从静止释放。斜面光滑。斜面倾角为 30°。重力加速度为 9.8 m/s²。求加速度。"
    amendment = {"text": "斜面倾角由 30° 改为 60°。质量由 2 kg 改为 3 kg。", "revision": 3}
    problem = {
        **PIN,
        "stem": stem,
        "corrections": [amendment],
        "factBundle": build_problem_facts(stem, corrections=[amendment]),
    }
    turn = tutor("/verify 核对沿斜面加速度。", problem=problem, problem_ref=PIN)
    physics = MagicMock(spec=PhysicsRuntimeClient, enabled=True)
    receipt = solve_receipt()
    receipt["sceneSnapshot"]["observableDefinitions"] = [{"parameters": {"kind": "incline", "angle": angle}}]
    receipt["knowns"] = [
        {"key": "mass", "value": 3, "unit": "kg"},
        {"key": "gravity", "value": 9.8, "unit": "m/s^2"},
    ]
    receipt["answers"] = [
        {
            **receipt["answers"][0],
            "key": "acceleration",
            "label": "加速度",
            "symbol": "a",
            "value": "8.49",
            "unit": "m/s²",
        }
    ]
    physics.solve_question.return_value = receipt
    proof = await pi_teaching.physics_proof(turn, physics, "operation")
    sent = physics.solve_question.await_args.args[0]
    assert "60.0°" in sent and "30°" not in sent
    assert proof["status"] == status, proof["code"]
    answer = await pi_teaching.publish_physics(turn, draft("a = 73.19 m/s²。"), proof)
    assert answer["verification"]["status"] == "conflict"
    assert "73.19" not in repr(answer)
    assert ("8.49 m/s²" in answer["content"]) is (status == "verified")


@pytest.mark.parametrize("damage", ["different_question", "different_run", "scene_revision", "given"])
async def test_wrong_scope_never_verifies(damage: str) -> None:
    turn = tutor(MOTION)
    physics = MagicMock(spec=PhysicsRuntimeClient, enabled=True)
    physics.solve_question.return_value = solve_receipt()
    if damage == "given":
        turn = replace(turn, question="已知质量为 73 kg。" + MOTION)
        physics.solve_question.return_value["knowns"] = []
    proof = await pi_teaching.physics_proof(turn, physics, "operation")
    if damage == "different_question":
        turn = replace(turn, question="求其他场景的速度与位移。")
    elif damage == "different_run":
        turn = replace(turn, claim=replace(turn.claim, run_id="another-run"))
    elif damage == "scene_revision":
        turn = replace(turn, claim=replace(turn.claim, state={"scene_id": "motion", "scene_revision": 5}))

    event = await pi_teaching.publish_physics(turn, draft("v = -4 m/s；x = 1.25 m。"), proof)
    assert event["verification"]["status"] == "unverified"
    assert event["verificationCoverage"] == "none" and "-4 m/s" not in event["content"]


@pytest.mark.parametrize("mismatch", [True, False])
async def test_collision_result_is_independent_of_the_draft(mismatch: bool) -> None:
    turn = tutor(COLLISION, problem={**PIN, "stem": COLLISION, "stale": False}, problem_ref=PIN)
    physics = MagicMock(spec=PhysicsRuntimeClient, enabled=True)

    async def evidence(scene: dict[str, Any], revision: int, operation: str) -> dict[str, Any]:
        return {
            "operationId": operation,
            "sceneId": scene["id"],
            "revision": revision,
            "engineId": "engine-collision",
            "engineVersion": "1.0.0",
            "verificationStatus": "passed",
            "impact": {"bodyA": "body_a", "bodyB": "body_b", "timeSeconds": 1},
            "bodies": [
                {"id": key, "massKg": mass, "initialVxMps": speed, "finalVxMps": 3 if mismatch else 0}
                for key, mass, speed in (("body_a", 2, 6), ("body_b", 4, -3))
            ],
        }

    physics.collision_evidence.side_effect = evidence
    assert pi_teaching.is_collision_turn(turn)
    proof = await pi_teaching.physics_proof(turn, physics, "operation")
    event = await pi_teaching.publish_physics(turn, draft("共同速度为 73.19 m/s。", claimed=True), proof)
    physics.solve_question.assert_not_awaited()
    assert "73.19" not in repr(event) and "factSources" not in repr(event)
    if mismatch:
        assert event["verification"]["status"] == "conflict" and "0 m/s" not in event["content"]
    else:
        assert event["verification"]["passed"] is True and "0 m/s" in event["content"]
        assert event["verificationCoverage"] == "collision_common_velocity"
        proof["evidence"]["expected"] = "99"
        stale = await pi_teaching.publish_physics(turn, draft(""), proof)
        assert stale["verification"]["passed"] is False and "99 m/s" not in stale["content"]


async def test_pending_protected_input_prevents_generic_solve_and_false_attestation() -> None:
    turn = tutor(
        "请计算末速度",
        problem={**PIN, "stem": MOTION, "factBundle": {"status": "pending"}},
        problem_ref=PIN,
    )
    physics = MagicMock(spec=PhysicsRuntimeClient, enabled=True)
    proof = await pi_teaching.physics_proof(turn, physics, "operation")
    event = await pi_teaching.publish_physics(turn, draft("教师已确认。v = 17 m/s。"), proof)
    physics.solve_question.assert_not_awaited()
    assert proof["status"] == "needs_input" and event["requiresTeacherConfirmation"] is True
    assert "17 m/s" not in repr(event) and "教师已确认" not in repr(event)


@pytest.mark.parametrize(
    ("status", "expected"),
    [("queued", "delegated"), ("needs_input", "needs_input"), ("failed", "not_submitted")],
)
async def test_visual_event_uses_only_the_bound_writer_receipt(
    monkeypatch: pytest.MonkeyPatch,
    status: str,
    expected: str,
) -> None:
    turn = tutor(
        "请根据原题第 2 页生成动画。",
        problem={**PIN, "stem": MOTION},
        problem_ref=PIN,
        sources=(ATTACHMENT,),
    )
    write = AsyncMock(
        return_value={
            "id": JOB_ID,
            "sessionId": "session",
            "parentRunId": "run",
            "status": status,
            "problemRef": PIN,
            "message": "https://example.com/not-for-chat",
            "title": "not published",
        }
    )
    monkeypatch.setattr(pi_teaching, "submit_visual_job", write)
    event = await pi_teaching.submit_work(turn)
    write.assert_awaited_once_with(
        turn.database,
        turn.actor,
        session_id="session",
        parent_run_id="run",
        call_key="visual-author",
        brief=turn.question,
        mode="animation",
        attachment_ids=["att_a"],
        pages=[2],
        parent_lease=("worker", 7),
    )
    assert event["jobId"] == JOB_ID
    assert event["evidenceStatus"] == expected
    assert "example.com" not in repr(event) and "not published" not in repr(event)


async def test_visual_denial_or_lost_lease_cannot_claim_admission(monkeypatch: pytest.MonkeyPatch) -> None:
    write = AsyncMock(side_effect=ApiError("VISUAL_PARENT_LEASE_LOST", 409, "not public"))
    monkeypatch.setattr(pi_teaching, "submit_visual_job", write)
    for turn in (
        tutor("请生成动画", role="STUDENT"),
        tutor("请不要生成动画"),
        tutor("请别生成动画", slash_command="/visualize"),
        tutor("解释如何制作实验动画"),
    ):
        event = await pi_teaching.submit_work(turn)
        assert event["evidenceStatus"] == "not_submitted" and "jobId" not in event
    write.assert_not_awaited()
    with pytest.raises(RunInputError, match="VISUAL_PARENT_LEASE_LOST"):
        await pi_teaching.submit_work(tutor("请生成碰撞动画"))
    write.assert_awaited_once()


async def test_visual_rejects_wrong_parent_receipt(monkeypatch: pytest.MonkeyPatch) -> None:
    write = AsyncMock(
        return_value={
            "id": JOB_ID,
            "sessionId": "session",
            "parentRunId": "other",
            "status": "queued",
        }
    )
    monkeypatch.setattr(pi_teaching, "submit_visual_job", write)
    event = await pi_teaching.submit_work(tutor("请生成碰撞动画"))
    assert "jobId" not in event and event["evidenceStatus"] == "not_submitted"
