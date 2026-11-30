from __future__ import annotations

import json
import math
import re
from collections.abc import Callable, Sequence
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update

from physicsos_api.agent import physics_goal_turn
from physicsos_api.agent.physics_goal_contract import (
    ASSESSMENT_SCHEMA,
    EVIDENCE_CHECK_IDS,
    FORMULAS,
    RECEIPT_SCHEMA,
    assess,
    recognizes,
    verify_targets,
)
from physicsos_api.agent.physics_goal_turn import GoalState, GoalToolRequest
from physicsos_api.agent.pi_contract import (
    CHECKING_STAGE,
    CHECKING_TEXT,
    PI_GRAPH_V5,
    Draft,
    PiFault,
    RunTicket,
    authorize_ticket,
)
from physicsos_api.agent.problem_context import TutorInput
from physicsos_api.config import Settings
from physicsos_api.conversations import problems
from physicsos_api.conversations.problem_facts import build_problem_facts
from physicsos_api.db.models import AgentEvent, AgentOutbox, AgentRun, AgentStepReceipt
from physicsos_api.db.repository import ClaimedRun, RunRepository, canonical_digest
from physicsos_api.physics.client import PhysicsRuntimeClient
from physicsos_api.schemas import AgentRequest
from test_problem_ledger import Ledger
from test_problem_ledger import ledger as ledger

Json = dict[str, Any]
RUN = "run_goals"
OP = "op-goals"
INCLINE = (
    "固定光滑斜面，倾角为30°，g=9.8 m/s²。一个物块从静止释放，只受重力和支持力。"
    "求沿斜面加速度和支持力，能给公式就给公式。"
)
LEGACY = "滑块质量为 2 kg。从静止释放。斜面光滑。斜面倾角为 30°。重力加速度为 9.8 m/s²。请计算加速度。"
COLLISION = (
    "在光滑水平面上，A 在 B 左侧，取向右为正，A 的质量为 2 kg，B 的质量为 4 kg，"
    "A 的初速度为 +6 m/s，B 的初速度为 -3 m/s，碰后两球粘在一起，求碰后两球的共同速度。"
)
SPEED_ONLY = COLLISION.replace("B 的初速度为 -3", "B 的速率为 3")


def bound(stem: str = INCLINE, **updates: Any) -> Json:
    return {"problemId": "prob_goals", "revision": 1, "digest": "a" * 64, "stem": stem} | updates


def targets(assessment: Json) -> dict[str, Json]:
    return {target["targetId"]: target for target in assessment["targets"]}


@pytest.mark.parametrize(
    ("question", "numeric", "symbol"),
    [
        (INCLINE.replace("，能给公式就给公式", ""), "normal_force", "m"),
        (SPEED_ONLY, "common_vx", "v_B"),
    ],
)
def test_missing_numeric_input_retains_an_applicable_expression(
    question: str, numeric: str, symbol: str
) -> None:
    goals = targets(assess(bound(question), question, run_id=RUN))
    assert goals[numeric]["status"] == "needs_input"
    expression = goals[numeric + "_expr"]
    assert expression["status"] == "sufficient" and symbol in expression["freeSymbols"]


def vector(x: float = 0, y: float = 0, z: float = 0) -> Json:
    return {"x": x, "y": y, "z": z}


def incline_reply(question: str) -> Json:
    # The same envelope as Compute: rounded answers, a physical scene and
    # separate per-answer provenance. No operationId echo on the solve route.
    match = re.fullmatch(
        r"质量为 ([\d.]+) kg 的物体在倾角 ([\d.]+)° 的固定光滑斜面上从静止释放，"
        r"g = ([\d.]+) m/s\^2，摩擦系数 = 0。求沿斜面加速度和支持力。",
        question,
    )
    assert match
    mass, angle, gravity = map(float, match.groups())
    scene_id = "question-agent-question-1"
    snapshot = {
        "schemaVersion": "physics-scene/1.0",
        "dimension": "2d",
        "id": scene_id,
        "revision": 0,
        "coordinateSystem": {
            "type": "cartesian",
            "lengthUnit": "m",
            "origin": vector(),
            "axes": {"x": vector(x=1), "y": vector(y=1), "z": vector(z=1)},
        },
        "bodies": [
            {
                "id": "body-1",
                "type": "rigid_body",
                "mass": {"value": mass, "unit": "kg", "dimension": "mass"},
                "velocity": {"vector": vector(), "unit": "m/s", "dimension": "velocity"},
                "material": {"frictionCoefficient": 0},
            }
        ],
        "fields": [
            {
                "type": "uniform_gravity",
                "acceleration": {"vector": vector(y=-gravity), "unit": "m/s^2", "dimension": "acceleration"},
            }
        ],
        "forces": [{"type": "normal", "targetId": "body-1", "model": "surface_normal"}],
        "observableDefinitions": [{"type": "geometry", "parameters": {"kind": "incline", "angle": angle}}],
        **dict.fromkeys(
            (
                "particles",
                "regions",
                "boundaries",
                "constraints",
                "circuits",
                "opticalBenches",
                "acousticBenches",
                "fluidTanks",
                "thermalBenches",
                "leverBenches",
            ),
            [],
        ),
    }
    checks = [{"id": key, "passed": True} for key in ("gravity_parallel", "gravity_normal", "normal_force")]
    provenance = {
        "engineId": "engine-mechanics",
        "engineVersion": "1.0.0",
        "verifierId": "physics-verifier",
        "sceneId": scene_id,
        "sceneRevision": 0,
        "verificationLevel": "NUMERIC_VERIFIED",
        "evidence": [row | {"type": "numerical"} for row in checks],
    }
    return {
        "status": "solved",
        "workflowState": "READY",
        "domain": "mechanics",
        "model": "inclined_plane",
        "sceneId": scene_id,
        "revision": 0,
        "sceneSnapshot": snapshot,
        "scene": {"sceneId": scene_id, "revision": 0, "engineId": "engine-mechanics"},
        "verification": {"status": "passed", "level": "NUMERIC_VERIFIED", "checks": checks, "errors": []},
        "answers": [
            {
                "key": "acceleration",
                "value": f"{gravity * math.sin(math.radians(angle)):.2f}",
                "unit": "m/s²",
                "provenance": deepcopy(provenance),
            },
            {
                "key": "normal_force",
                "value": f"{mass * gravity * math.cos(math.radians(angle)):.2f}",
                "unit": "N",
                "provenance": deepcopy(provenance),
            },
        ],
    }


@dataclass
class Compute:
    alter: Callable[[Json], None] | None = None
    failure: int | None = None
    calls: list[tuple[str, Json]] = field(default_factory=list)

    def request(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        self.calls.append((request.url.path, body))
        assert body["operationId"] == OP and request.method == "POST"
        assert request.headers["Authorization"] == "Bearer goal-test-token"
        if self.failure is not None:
            return httpx.Response(self.failure)
        if request.url.path == "/physics/v1/questions/solve":
            response = incline_reply(body["question"])
        else:
            assert request.url.path == "/physics/v1/scenes/collision-evidence"
            scene = body["scene"]
            assert body["expectedRevision"] == scene["revision"] == 0
            a, b = scene["bodies"]
            ma, mb = a["mass"]["value"], b["mass"]["value"]
            va, vb = a["velocity"]["vector"]["x"], b["velocity"]["vector"]["x"]
            final = (ma * va + mb * vb) / (ma + mb)
            response = {
                "sceneId": scene["id"],
                "revision": 0,
                "engineId": "engine-collision",
                "engineVersion": "1.0.0",
                "operationId": OP,
                "verificationStatus": "passed",
                "impact": {"bodyA": a["id"], "bodyB": b["id"], "timeSeconds": 1.001},
                "bodies": [
                    {"id": b["id"], "massKg": mb, "initialVxMps": vb, "finalVxMps": final},
                    {"id": a["id"], "massKg": ma, "initialVxMps": va, "finalVxMps": final},
                ],
            }
        if self.alter:
            self.alter(response)
        return httpx.Response(200, content=json.dumps(response))

    async def verify(
        self,
        problem: Json,
        ids: Sequence[str] = ("a_parallel", "normal_force", "common_vx"),
        *,
        assessment: Json | None = None,
        question: str | None = None,
    ) -> list[Json]:
        question = problem["stem"] if question is None else question
        if assessment is None:
            assessment = assess(problem, question, run_id=RUN)
        settings = Settings(
            physics_runtime_url="http://compute.invalid", physics_runtime_token="goal-test-token"
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(self.request)) as http:
            return await verify_targets(
                problem,
                question,
                assessment,
                ids,
                PhysicsRuntimeClient(settings, http),
                run_id=RUN,
                operation_id=OP,
            )


async def test_missing_mass_keeps_independent_numeric_and_symbolic_targets() -> None:
    stem = INCLINE.replace("一个物块从", "一个物块质量未给出。物块从")
    problem = bound(stem, factBundle=build_problem_facts(stem))
    before = deepcopy(problem)
    assert recognizes(INCLINE, INCLINE) and recognizes(stem, stem)
    assessment = assess(problem, stem, run_id=RUN)
    assert problem == before
    assert assessment == assess(problem, stem, run_id=RUN)
    assert assessment["schema"] == ASSESSMENT_SCHEMA and assessment["scope"] == {"kind": "original"}
    assert assessment["modelRule"] == {"id": "fixed_smooth_incline", "version": 1}
    goals = targets(assessment)
    assert goals["a_parallel"]["status"] == "sufficient"
    assert goals["normal_force"]["status"] == "needs_input"
    assert goals["normal_force"]["missing"] == [{"key": "mass", "subject": "block", "label": "物块质量"}]
    assert goals["normal_force_expr"]["freeSymbols"] == ["m"]
    assert goals["normal_force_expr"]["status"] == "sufficient"
    assert goals["normal_force_expr"]["formula"] == FORMULAS["normal_force_expr"]
    assert goals["a_parallel_expr"]["freeSymbols"] == []
    assert all(isinstance(fact, str) for fact in goals["a_parallel"]["usedFacts"])
    engine = Compute()
    (receipt,) = await engine.verify(problem, (*goals, "a_parallel", "energy"), assessment=assessment)
    assert len(engine.calls) == 1 and "质量为 1 kg" in engine.calls[0][1]["question"]
    assert receipt["schema"] == RECEIPT_SCHEMA and receipt["status"] == "verified" and receipt["code"] == "OK"
    assert receipt["problemRef"] == assessment["problemRef"]
    assert receipt["basisDigest"] == goals["a_parallel"]["basisDigest"]
    assert receipt["assessmentId"] == assessment["assessmentId"]
    assert receipt["runId"] == RUN and receipt["operationId"] == OP and receipt["coverage"] == ["a_parallel"]
    assert receipt["claim"] == {
        "kind": "quantity",
        "subject": "block",
        "quantity": "a_parallel",
        "frame": "incline_down_positive",
        "event": "while_on_incline",
        "scope": {"kind": "original"},
        "value": "4.9",
        "unit": "m/s²",
    }
    assert receipt["claimDigest"] == canonical_digest(receipt["claim"])
    assert [check["checkId"] for check in receipt["evidence"]] == list(EVIDENCE_CHECK_IDS["a_parallel"])
    assert receipt["evidence"][1]["referenceMassKg"] == "1"
    assert "normal_force" not in json.dumps(receipt, ensure_ascii=False)


async def test_known_mass_uses_one_solve_and_covers_each_goal_separately() -> None:
    problem = bound(INCLINE.replace("一个物块", "质量为2 kg的物块").replace("倾角为30°", "θ=60°"))
    engine = Compute()
    a, normal = await engine.verify(problem, ("a_parallel", "normal_force"))
    assert [r["status"] for r in (a, normal)] == ["verified", "verified"]
    assert [r["claim"]["value"] for r in (a, normal)] == ["8.49", "9.8"]
    assert [r["coverage"] for r in (a, normal)] == [["a_parallel"], ["normal_force"]]
    assert a["receiptId"] != normal["receiptId"] and len(engine.calls) == 1
    assert "质量为 2 kg" in engine.calls[0][1]["question"]
    assert "referenceMassKg" not in a["evidence"][1]
    assert normal["claim"]["frame"] == "incline_normal_outward_positive"


def test_question_selects_only_its_requested_forms_and_is_not_a_fact_source() -> None:
    assert recognizes(LEGACY, LEGACY) and recognizes(LEGACY, "/verify")
    assert list(targets(assess(bound(LEGACY), "/verify", run_id=RUN))) == ["a_parallel"]
    ask = "请给出沿斜面加速度数值和支持力公式。"
    assert recognizes(INCLINE, ask)
    selected = targets(assess(bound(), ask, run_id=RUN))
    assert list(selected) == ["a_parallel", "normal_force_expr"]
    assert all(row["status"] == "sufficient" for row in selected.values())
    for ask in ("给物块施加外力，求加速度。", "质量为20 kg，求支持力。", "求离开斜面后的加速度。"):
        assert all(
            row["status"] == "unsupported" for row in targets(assess(bound(), ask, run_id=RUN)).values()
        )
    for stem, ask in (
        (INCLINE, "解释一下为什么沿斜面加速度与质量无关。"),
        (INCLINE, "做一个演示作品，帮我算出斜面加速度。"),
        (INCLINE, "如果倾角改为60°，加速度多大？"),
        ("固定光滑斜面支持力公式是什么？", "固定光滑斜面支持力公式是什么？"),
        (COLLISION, "完全非弹性碰撞的定义是什么？"),
    ):
        assert not recognizes(stem, ask)


@pytest.mark.parametrize(
    ("stem", "status", "key"),
    [
        (INCLINE.replace("g=9.8 m/s²", ""), "needs_input", "gravity"),
        (INCLINE.replace("倾角为30°", "倾角为30°，倾角为60°"), "conflict", "incline_angle"),
        (INCLINE.replace("光滑", "粗糙").replace("，只受重力和支持力", ""), "unsupported", None),
        (INCLINE.replace("只受重力和支持力", "又受绳拉力"), "unsupported", None),
    ],
)
async def test_unusable_incline_conditions_are_not_filled_by_defaults(
    stem: str, status: str, key: str | None
) -> None:
    assert recognizes(stem, stem)
    problem = bound(stem, factBundle=build_problem_facts(INCLINE))
    goal = targets(assess(problem, stem, run_id=RUN))["a_parallel"]
    assert goal["status"] == status
    if key:
        assert goal["missing" if status == "needs_input" else "conflicts"][0]["key"] == key
    engine = Compute()
    assert await engine.verify(problem) == [] and engine.calls == []


async def test_teacher_revision_supersedes_old_givens_and_stale_or_forged_assessments_do_not_compute() -> (
    None
):
    problem = bound(LEGACY)
    assessment = assess(problem, LEGACY, run_id=RUN)
    revised = problem | {
        "revision": 2,
        "digest": "b" * 64,
        "provenance": {"kind": "teacher.revision", "role": "TEACHER"},
        "corrections": [{"revision": 2, "text": "更正原题：斜面倾角由 30° 改为 60°。"}],
    }
    engine = Compute()
    for snapshot, question, submitted in (
        (revised, LEGACY, assessment),
        (problem | {"stale": True}, LEGACY, assessment),
        (problem, "/verify", assessment),
        (problem, LEGACY, assessment | {"runId": "another"}),
        (problem, LEGACY, assessment | {"targets": [assessment["targets"][0] | {"basisDigest": "b" * 64}]}),
        (
            problem,
            LEGACY,
            assessment | {"targets": [assessment["targets"][0] | {"usedFacts": [float("nan")]}]},
        ),
    ):
        assert await engine.verify(snapshot, assessment=submitted, question=question) == []
    assert engine.calls == []
    (new,) = await engine.verify(revised)
    assert new["problemRef"]["revision"] == 2 and new["claim"]["value"] == "8.49"
    assert new["basisDigest"] != assessment["targets"][0]["basisDigest"]


@pytest.mark.parametrize(
    ("change", "status"),
    [
        (lambda r: r.update(operationId="other-run"), "conflict"),
        (lambda r: r["sceneSnapshot"]["bodies"][0]["mass"].update(value=2), "conflict"),
        (lambda r: r["sceneSnapshot"]["bodies"][0]["material"].update(frictionCoefficient=0.1), "conflict"),
        (lambda r: r["sceneSnapshot"]["fields"][0]["acceleration"]["vector"].update(y=-10), "conflict"),
        (lambda r: r["sceneSnapshot"]["observableDefinitions"][0]["parameters"].update(angle=60), "conflict"),
        (lambda r: r["answers"][0]["provenance"].update(sceneRevision=False), "conflict"),
        (lambda r: r["answers"][0].update(value="4.91"), "conflict"),
        (lambda r: r["answers"][0].update(value="4.900"), "unverified"),
        (lambda r: r["answers"][0].update(value=float("nan")), "unverified"),
        (lambda r: r["answers"][0]["provenance"].update(evidence=[]), "unverified"),
        (lambda r: r["answers"][0]["provenance"]["evidence"][0].update(type="schema"), "unverified"),
    ],
)
async def test_incline_engine_status_alone_does_not_prove_a_target(
    change: Callable[[Json], None], status: str
) -> None:
    engine = Compute(alter=change)
    (receipt,) = await engine.verify(bound())
    assert receipt["status"] == status and receipt["code"] != "OK"
    assert receipt["claim"] is None and receipt["claimDigest"] is None and receipt["coverage"] == []
    assert len(engine.calls) == 1


async def test_broken_normal_answer_does_not_invalidate_acceleration_and_timeout_fails_closed() -> None:
    problem = bound(INCLINE.replace("一个物块", "质量为2 kg的物块"))
    a, normal = await Compute(alter=lambda r: r["answers"][1].update(value="3.00")).verify(problem)
    assert a["status"] == "verified" and normal["code"] == "EVIDENCE_DISAGREEMENT"
    assert normal["status"] == "conflict" and normal["coverage"] == []
    a, normal = await Compute(alter=lambda r: r.update(answers=[r["answers"][0], None])).verify(problem)
    assert a["status"] == "verified" and normal["status"] == "unverified"
    (failure,) = await Compute(failure=504).verify(bound())
    assert failure["status"] == "unverified" and failure["code"] == "ENGINE_UNAVAILABLE"


async def test_collision_speed_only_needs_direction_and_does_not_authorize_energy_or_guess() -> None:
    engine = Compute()
    stem = SPEED_ONLY.replace("共同速度", "共同速度和动能损失，能给公式就给公式")
    assert recognizes(stem, stem)
    problem = bound(stem)
    goal = targets(assess(problem, stem, run_id=RUN))
    assert set(goal) == {"common_vx", "common_vx_expr"}
    assert goal["common_vx"]["status"] == "needs_input"
    assert goal["common_vx"]["missing"] == [
        {"key": "directionB", "subject": "B", "label": "B 的碰前运动方向"}
    ]
    assert goal["common_vx_expr"]["freeSymbols"] == ["v_B"]
    assert goal["common_vx_expr"]["formula"] == FORMULAS["common_vx_expr"]
    assert await engine.verify(problem, ["common_vx", "common_vx_expr", "energy"]) == []
    assert not engine.calls
    energy = COLLISION.replace("共同速度", "动能损失")
    assert recognizes(energy, energy) and not assess(bound(energy), energy, run_id=RUN)["targets"]
    assert await engine.verify(bound(energy)) == [] and not engine.calls


@pytest.mark.parametrize(
    "stem",
    [
        COLLISION,
        COLLISION.replace("-3 m/s", "-3 m/s，B 的速率为 3 m/s"),
        SPEED_ONLY.replace("碰后两球粘在一起", "两球相向运动，碰后两球粘连"),
        COLLISION.replace("+6 m/s", "+21.6 km/h").replace("-3 m/s", "-10.8 km/h"),
    ],
)
async def test_collision_reuses_two_body_impact_and_independent_expected_value(stem: str) -> None:
    engine = Compute()
    (result,) = await engine.verify(bound(stem))
    assert result["status"] == "verified" and result["coverage"] == ["common_vx"]
    assert result["claim"] == {
        "kind": "quantity",
        "subject": ["A", "B"],
        "quantity": "common_vx",
        "frame": "ground_right_positive",
        "event": "after_first_impact",
        "scope": {"kind": "original"},
        "value": "0",
        "unit": "m/s",
    }
    assert result["claimDigest"] == canonical_digest(result["claim"])
    assert [row["checkId"] for row in result["evidence"]] == list(EVIDENCE_CHECK_IDS["common_vx"])
    _, request = engine.calls[0]
    assert [body["velocity"]["vector"]["x"] for body in request["scene"]["bodies"]] == [6, -3]
    assert result["evidence"][0]["sceneDigest"] == canonical_digest(request["scene"])


async def test_collision_needs_named_mass_and_detects_conflicting_velocity_or_compute() -> None:
    missing = COLLISION.replace("B 的质量为 4 kg，", "")
    goal = targets(assess(bound(missing), missing, run_id=RUN))["common_vx"]
    assert recognizes(missing, missing) and goal["missing"][0]["subject"] == "B"
    conflicting = COLLISION.replace("-3 m/s", "-3 m/s，B 的初速度为 +2 m/s")
    conflict = targets(assess(bound(conflicting), conflicting, run_id=RUN))["common_vx"]
    assert conflict["status"] == "conflict" and conflict["conflicts"][0]["key"] == "velocityBMps"
    engine = Compute(alter=lambda r: r["bodies"][0].update(finalVxMps=1))
    assert await engine.verify(bound(missing)) == await engine.verify(bound(conflicting)) == []
    assert engine.calls == []
    (receipt,) = await engine.verify(bound(COLLISION))
    assert receipt["status"] == "conflict" and receipt["code"] == "EVIDENCE_DISAGREEMENT"
    assert receipt["coverage"] == [] and receipt["claim"] is None


async def test_unconfirmed_attachment_is_not_a_given_and_confirmed_source_text_stays_private() -> None:
    ref = {"attachmentId": "att_source", "sha256": "b" * 64}
    stem = INCLINE.replace("倾角为30°", "如图所示")
    problem = bound(stem, sourceRefs=[ref | {"mediaType": "image/png"}])
    reading = ref | {"text": "倾角为30°"}
    engine = Compute()
    assert await engine.verify(problem | {"transcriptions": [reading | {"confirmedBy": "assistant"}]}) == []
    assert not engine.calls
    confirmed = problem | {"transcriptions": [reading | {"confirmedBy": "teacher"}]}
    assessment = assess(confirmed, stem, run_id=RUN)
    assert targets(assessment)["a_parallel"]["status"] == "sufficient"
    (receipt,) = await engine.verify(confirmed, assessment=assessment)
    assert receipt["status"] == "verified"
    assert all(reading["text"] not in json.dumps(row, ensure_ascii=False) for row in (assessment, receipt))


_CHECKING = {"stage": CHECKING_STAGE, "statusText": CHECKING_TEXT}
_ASSESS_TOOL = GoalToolRequest(name="physics_assess_conditions", arguments={})


async def _claim_goal(ledger: Ledger) -> ClaimedRun:
    async with ledger.db.sessions() as db:
        reply = await RunRepository(db).enqueue(
            ledger.actor,
            AgentRequest(session_id=ledger.sid, request_id="private-goal-test-request", content=INCLINE),
            "physicsos.tutor.v1",
            pi_goals_enabled=True,
        )
    claim = await ledger.claim(reply.run_id)
    assert claim.graph_name == PI_GRAPH_V5
    return claim


def _verify_tool(assessment_id: str) -> GoalToolRequest:
    return GoalToolRequest(
        name="physics_verify_claims", arguments={"assessmentId": assessment_id, "targetIds": ["a_parallel"]}
    )


def _goal_ticket(claim: ClaimedRun) -> RunTicket:
    return RunTicket(
        run_id=claim.run_id, lease_epoch=claim.lease_epoch, expires_at=int(datetime.now(UTC).timestamp()) + 60
    )


@pytest.mark.parametrize("hot,available", [(True, True), (False, False)])
async def test_v5_checking_is_fixed_and_durable_before_receipt_publication(
    ledger: Ledger,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    hot: bool,
    available: bool,
) -> None:
    claim = await _claim_goal(ledger)
    settings = Settings(physics_runtime_url="http://compute.invalid", physics_runtime_token="goal-test-token")
    signing_key = b"synthetic-goal-ticket-key"
    monkeypatch.setattr(physics_goal_turn, "ticket_key", lambda _: signing_key)
    if hot:
        monkeypatch.setenv("PHYSICSOS_PI_V5_TIMING_SAMPLE_PERCENT", "100")
    else:
        monkeypatch.delenv("PHYSICSOS_PI_V5_TIMING_SAMPLE_PERCENT", raising=False)
    owner_checks: list[bool] = []
    real_active_owner = problems._active_owner

    async def count_owner(db: Any, actor: Any, *, lock: bool = False) -> None:
        owner_checks.append(lock)
        await real_active_owner(db, actor, lock=lock)

    monkeypatch.setattr(problems, "_active_owner", count_owner)
    compute_calls: list[Json] = []

    def compute(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST" and request.url.path == "/physics/v1/questions/solve"
        body = json.loads(request.content)
        compute_calls.append(body)
        if not available:
            return httpx.Response(503, json={"error": {"code": "COMPUTE_UNAVAILABLE"}})
        return httpx.Response(200, json=incline_reply(body["question"]))

    emitted: list[tuple[str, str]] = []
    async with httpx.AsyncClient(transport=httpx.MockTransport(compute)) as http:
        physics = PhysicsRuntimeClient(settings, http)

        async def sidecar(tutor: TutorInput, version: int, payload: Json) -> Draft:
            assert tutor.claim == claim and version == 5
            assert set(payload) == {"runTicket", "deadlineAt", "prompt", "problemRef", "limits"}
            assert payload["limits"] == {"maxToolCalls": 2}
            assert emitted == ([(CHECKING_STAGE, CHECKING_TEXT)] if hot else [])
            state = GoalState(ledger.db, authorize_ticket(signing_key, payload["runTicket"], claim.run_id))

            before = len(owner_checks)
            assessed = await state.tool("assess", _ASSESS_TOOL, physics)
            assert owner_checks[before:] == [True]
            assert await state.tool("assess", _ASSESS_TOOL, physics) == assessed
            assert owner_checks[before:] == [True, True]

            async with ledger.db.sessions() as db:
                events = list(await db.scalars(select(AgentEvent).where(AgentEvent.run_id == claim.run_id)))
                (progress,) = [event for event in events if event.event_type == "run.progress"]
                assert progress.payload == _CHECKING
                assert not any(event.event_type == "assistant.message" for event in events)
                outbox = await db.scalar(select(AgentOutbox).where(AgentOutbox.event_id == progress.id))
                assert outbox and outbox.message_type == "agent.event.committed"
            sse = await ledger.sse(progress.seq - 1)
            assert sse["eventType"] == "run.progress"
            assert {key: sse["data"][key] for key in _CHECKING} == _CHECKING
            assert set(sse["data"]) <= {*_CHECKING, "problemRef", "superseded"}

            assessment_id = assessed["assessment"]["assessmentId"]
            before = len(owner_checks)
            (proof,) = (await state.tool("verify", _verify_tool(assessment_id), physics))["receipts"]
            # Fresh authorization at start and finish, never twice in the start transaction.
            assert owner_checks[before:] == [True, True]
            assert proof["status"] == ("verified" if available else "unverified")
            assert proof["code"] == ("OK" if available else "ENGINE_UNAVAILABLE")
            refs = [{"targetId": "a_parallel", "receiptId": proof["receiptId"]}] if available else []
            return Draft(
                seq=1,
                type="draft",
                text=json.dumps(
                    {"schema": "physics.pi-claims/1", "assessmentId": assessment_id, "claims": refs}
                ),
                claims=[],
            )

        monkeypatch.setattr(physics_goal_turn, "sidecar_draft", sidecar)
        await physics_goal_turn.execute_goal_turn(
            ledger.db, settings, claim, (lambda stage, text: emitted.append((stage, text))) if hot else None
        )

    assert len(compute_calls) == 1
    history = await ledger.history()
    (answer,) = [event.data for event in history if event.event_type == "assistant.message"]
    acceleration = next(row for row in answer["physicsContract"]["claims"] if row["targetId"] == "a_parallel")
    assert acceleration["status"] == ("verified" if available else "unverified")
    assert ("4.9 m/s²" in answer["content"]) is available
    assert ("receiptId" in acceleration) is available
    logs = [
        record.getMessage()
        for record in caplog.records
        if record.name == "physicsos.agent.physics_goals.timing"
    ]
    if hot:
        assert len(logs) == 4  # turn, first assessment, replayed assessment, verification
        assert any("phase=verify" in line and "finish_lock" in line for line in logs)
        assert any("phase=turn" in line and "publication" in line for line in logs)
        log_text = "\n".join(logs)
        assert not any(secret in log_text for secret in (claim.run_id, claim.request_id, INCLINE, "4.9"))
    else:
        assert not logs


async def test_v5_rechecks_current_problem_after_compute(ledger: Ledger) -> None:
    claim = await _claim_goal(ledger)
    state = GoalState(ledger.db, _goal_ticket(claim))
    assessment = (await state.conditions())["assessment"]

    async def compute(request: httpx.Request) -> httpx.Response:
        await ledger.patch(
            assessment["problemRef"]["problemId"],
            expectedRevision=1,
            correction="更正原题：斜面倾角由 30° 改为 60°。",
        )
        return httpx.Response(200, json=incline_reply(json.loads(request.content)["question"]))

    settings = Settings(physics_runtime_url="http://compute.invalid", physics_runtime_token="goal-test-token")
    async with httpx.AsyncClient(transport=httpx.MockTransport(compute)) as http:
        physics = PhysicsRuntimeClient(settings, http)
        with pytest.raises(PiFault, match="PROBLEM_SOURCE_CHANGED"):
            await state.tool("verify", _verify_tool(assessment["assessmentId"]), physics)
        with pytest.raises(PiFault, match="PROBLEM_SOURCE_CHANGED"):
            await state.tool("assess", _ASSESS_TOOL, physics)
    async with ledger.db.sessions() as db:
        rows = await db.scalars(
            select(AgentStepReceipt.step_key).where(AgentStepReceipt.run_id == claim.run_id)
        )
        assert rows.all() == ["pi.v5.assess"]


async def test_v5_progress_does_not_repeat_after_lease_takeover(ledger: Ledger) -> None:
    claim = await _claim_goal(ledger)
    first = GoalState(ledger.db, _goal_ticket(claim))
    assessment = await first.conditions()
    async with ledger.db.sessions.begin() as db:
        await db.execute(
            update(AgentRun)
            .where(AgentRun.id == claim.run_id)
            .values(lease_until=datetime.now(UTC) - timedelta(seconds=5))
        )
    async with ledger.db.sessions() as db:
        reclaimed = await RunRepository(db).claim_next("recovery", lease_seconds=120)
    assert reclaimed and reclaimed.run_id == claim.run_id
    assert reclaimed.lease_epoch == claim.lease_epoch + 1
    with pytest.raises(PiFault, match="PI_LEASE_LOST"):
        await first.conditions()
    assert await GoalState(ledger.db, _goal_ticket(reclaimed)).conditions() == assessment
    async with ledger.db.sessions() as db:
        progress = await db.scalars(
            select(AgentEvent).where(
                AgentEvent.run_id == claim.run_id, AgentEvent.event_type == "run.progress"
            )
        )
        (event,) = progress.all()
        assert event.payload == _CHECKING
