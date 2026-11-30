from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import httpx
import pytest
from physicsos_api.agent.collision_verification import (
    CollisionVerificationResult,
    extract_collision_facts,
    is_collision_candidate,
    verify_collision,
)
from physicsos_api.config import Settings
from physicsos_api.conversations.problem_facts import build_problem_facts
from physicsos_api.physics.client import PhysicsRuntimeClient

Json = dict[str, Any]
OPERATION = "run_collision:tool_1"
STEM = (
    "在光滑水平面上，A 在 B 左侧，取向右为正，"
    "A 的质量为 2 kg，B 的质量为 4 kg，A 的初速度为 +6 m/s，B 的初速度为 -3 m/s，"
    "碰后两球粘在一起，求碰后两球的共同速度。"
)
MISSING_B = STEM.replace("B 的初速度为 -3 m/s，", "")
IMAGE = {"attachmentId": "att_image", "sha256": "b" * 64}
PDF = {"attachmentId": "att_pdf", "sha256": "c" * 64}


def bound(stem: str = STEM, **changes: Any) -> Json:
    return {"problemId": "prob_collision", "revision": 1, "digest": "a" * 64, "stem": stem} | changes


@dataclass
class Compute:
    final: float = 0
    calls: list[Json] = field(default_factory=list)
    alter: Callable[[Json], None] | None = None
    failure: int | None = None

    def request(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(json.loads(request.content))
        assert request.method == "POST" and request.url.path == "/physics/v1/scenes/collision-evidence"
        assert request.headers["Authorization"] == "Bearer collision-test-token"
        scene = self.calls[-1]["scene"]
        assert set(self.calls[-1]) == {"scene", "expectedRevision", "operationId"}
        assert self.calls[-1]["expectedRevision"] == scene["revision"]
        assert self.calls[-1]["operationId"] == OPERATION
        if self.failure is not None:
            return httpx.Response(self.failure)
        rows = scene["bodies"]
        response = {
            "operationId": OPERATION,
            "sceneId": scene["id"],
            "revision": scene["revision"],
            "engineId": "engine-collision",
            "engineVersion": "1.0.0",
            "verificationStatus": "passed",
            "impact": {"bodyA": rows[0]["id"], "bodyB": rows[1]["id"], "timeSeconds": 1.0005},
            "bodies": [
                {
                    "id": row["id"],
                    "massKg": row["mass"]["value"],
                    "initialVxMps": row["velocity"]["vector"]["x"],
                    "finalVxMps": self.final,
                }
                for row in reversed(rows)  # The consumer must pair by ID, never by list position.
            ],
        }
        if self.alter is not None:
            self.alter(response)
        return httpx.Response(200, content=json.dumps(response))

    async def verify(self, problem: Json) -> CollisionVerificationResult:
        settings = Settings(
            physics_runtime_url="http://compute.invalid",
            physics_runtime_token="collision-test-token",
            physics_runtime_token_file=None,
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(self.request)) as http:
            return await verify_collision(
                problem, PhysicsRuntimeClient(settings, http), operation_id=OPERATION
            )


def refused(result: CollisionVerificationResult, status: str, code: str) -> None:
    assert result == {"status": status, "code": code, "receiptId": None, "quantities": [], "evidence": None}


@pytest.mark.parametrize(
    ("stem", "ua", "ub", "common"),
    [
        (STEM, 6, -3, "0"),
        (STEM.replace("B 的初速度为 -3 m/s", "B 静止"), 6, 0, "2"),
        (STEM.replace("-3 m/s", "−6 m/s"), 6, -6, "-2"),
        (STEM.replace("+6 m/s", "-1 m/s").replace("-3 m/s", "-4 m/s"), -1, -4, "-3"),
        (
            STEM.replace("向右为正", "向左为正").replace("+6 m/s", "-6 m/s").replace("-3 m/s", "+3 m/s"),
            6,
            -3,
            "0",
        ),
        (
            STEM.replace("取向右为正，", "")
            .replace("2 kg", "2000 g")
            .replace("4 kg", "4千克")
            .replace("+6 m/s", "21.6 km/h 向右运动")
            .replace("-3 m/s", "10.8 km/h 向左运动"),
            6,
            -3,
            "0",
        ),
        (
            "在光滑水平轨道上有两个小车 A 和 B，B 位于 A 的右侧，取水平向右为正方向。"
            "A、B 的质量分别为 2 kg、4 kg，两小车 A、B 的初速度分别为 +6 m/s 和 −3 m/s。"
            "二者发生碰撞后，粘在一起。求两车碰后的共同速度。",
            6,
            -3,
            "0",
        ),
    ],
)
async def test_collision_sources_motion_and_private_evidence(
    stem: str, ua: int, ub: int, common: str
) -> None:
    engine = Compute(float(common))
    problem = bound(stem, facts=[{"key": "velocity_b", "value": 45}])
    result = await engine.verify(problem)
    assert is_collision_candidate(stem)
    assert result["status"] == "verified" and result["code"] == "OK"
    assert result["receiptId"] and result["quantities"] == [
        {"quantity": "common_velocity", "value": common, "unit": "m/s"}
    ]
    evidence = result["evidence"]
    assert evidence is not None
    assert (
        evidence["schemaVersion"] == "collision-evidence/1"
        and evidence["verifierVersion"] == "collision-verifier/1"
    )
    assert evidence["problemRef"] == {"problemId": "prob_collision", "revision": 1, "digest": "a" * 64}
    assert evidence["expected"] == common and set(evidence["observed"]) == {"A", "B"}
    assert evidence["facts"]["velocityBMps"] == str(ub)
    assert evidence["factSources"]["velocityBMps"] == [{"source": "stem"}]
    assert len(bytes.fromhex(evidence["factsDigest"])) == len(bytes.fromhex(evidence["sceneDigest"])) == 32
    (call,) = engine.calls
    scene = call["scene"]
    assert evidence["sceneId"] == scene["id"] and evidence["sceneRevision"] == scene["revision"]
    assert scene["schemaVersion"] == "physics-scene/1.0" and not scene["fields"] and not scene["boundaries"]
    a, b = scene["bodies"]
    assert a["position"]["vector"]["x"] < b["position"]["vector"]["x"]
    assert [r["mass"]["value"] for r in (a, b)] == [2, 4]
    assert [r["velocity"]["vector"] for r in (a, b)] == [{"x": ua, "y": 0, "z": 0}, {"x": ub, "y": 0, "z": 0}]
    assert all(r["material"] == {"restitution": 0} for r in (a, b))


@pytest.mark.parametrize(
    "stem",
    [
        MISSING_B,
        STEM.replace("B 的初速度为 -3 m/s", "B 的初速度未知"),
        STEM.replace("B 的初速度为 -3 m/s，", "B 静止？，"),
        STEM.replace("取向右为正，", ""),
        STEM.replace("A 在 B 左侧，", ""),
        STEM.replace("光滑水平面", "水平面"),
        STEM.replace("碰后两球粘在一起", "两球发生碰撞"),
        STEM.replace("-3 m/s", "+8 m/s"),
        STEM.replace("-3 m/s", "-3 m/s 向右"),
        STEM.replace("-3 m/s", "-3 m/s²"),
        STEM.replace("-3 m/s", "-3 m/s，B 的初速度为 6 m/s"),
        MISSING_B + "答案：B 的初速度为 -3 m/s。",
        MISSING_B.replace("求碰后两球的共同速度。", "B 的初速度为 0 m/s？答案：是。"),
        MISSING_B.replace("求碰后两球的共同速度", "B 静止，求碰后两球的共同速度"),
    ],
)
async def test_missing_conflicting_and_ambiguous_facts_never_call_compute(stem: str) -> None:
    engine = Compute()
    result = await engine.verify(
        bound(stem, knowns=[{"key": "velocity_b", "value": -3}], factBundle={"status": "locked"}, prompt=STEM)
    )
    refused(result, "needs_input", "CONDITIONS_UNCONFIRMED")
    assert engine.calls == []


@pytest.mark.parametrize(
    "stem",
    [
        STEM.replace("光滑", "粗糙"),
        STEM.replace("碰后两球粘在一起", "完全弹性碰撞"),
        STEM.replace("共同速度", "动能损失"),
        STEM + "制作动画",
        "质量2 kg的滑块在斜面上滑动，求加速度。",
    ],
)
async def test_out_of_scope_models_do_not_route_or_simulate(stem: str) -> None:
    assert not is_collision_candidate(stem)
    engine = Compute()
    refused(await engine.verify(bound(stem)), "unverified", "UNSUPPORTED_PROBLEM")
    assert engine.calls == []


def test_candidate_allows_missing_numbers_but_does_not_unlock_visual_facts() -> None:
    assert is_collision_candidate(MISSING_B)
    assert not is_collision_candidate("如果" + STEM)
    assert not is_collision_candidate("原题求加速度。答案：" + STEM)
    bundle = build_problem_facts(STEM)
    assert bundle["factLock"] is None and bundle["status"] == "pending"
    assert "unresolved_structure" in {row["reason"] for row in bundle["pending"]}


@pytest.mark.parametrize(
    "changes",
    [
        {"confirmedBy": "assistant"},
        {"source": "scene_author"},
        {"sha256": "f" * 64},
        {"page": 1},
        {"attachmentId": "another"},
    ],
)
async def test_unattested_or_out_of_scope_transcription_does_not_supply_facts(changes: Json) -> None:
    engine = Compute()
    transcript = IMAGE | {"text": "B 的初速度为 -3 m/s", "confirmedBy": "teacher"} | changes
    refused(
        await engine.verify(
            bound(MISSING_B, sourceRefs=[IMAGE | {"mediaType": "image/png"}], transcriptions=[transcript])
        ),
        "needs_input",
        "CONDITIONS_UNCONFIRMED",
    )
    assert engine.calls == []


async def test_matching_teacher_transcription_fills_missing_fact_but_cannot_overwrite_explicit_source() -> (
    None
):
    image = IMAGE | {"mediaType": "image/png"}
    transcript = IMAGE | {"text": "B 的初速度为 -3 m/s", "confirmedBy": "teacher"}
    engine = Compute()
    result = await engine.verify(
        bound("如图所示，" + MISSING_B, sourceRefs=[image], transcriptions=[transcript])
    )
    assert result["status"] == "verified" and result["evidence"]
    assert result["evidence"]["factSources"]["velocityBMps"] == [
        {"source": "teacher_transcription", "sourceRef": IMAGE}
    ]
    conflict = transcript | {"text": "B 的初速度为 6 m/s"}
    for stem, transcripts in [(STEM, [conflict]), (MISSING_B, [transcript, conflict])]:
        refused(
            await engine.verify(bound(stem, sourceRefs=[image], transcriptions=transcripts)),
            "needs_input",
            "CONDITIONS_UNCONFIRMED",
        )
    assert len(engine.calls) == 1


async def test_only_authorized_pdf_page_material_and_its_transcription_can_supply_conditions() -> None:
    ref = PDF | {"mediaType": "application/pdf", "pages": [2]}
    page = PDF | {"page": 2}
    extra = PDF | {"page": 1, "text": "B 的初速度为 -3 m/s"}
    row = page | {"text": "求碰后两球的共同速度。"}
    problem = bound(MISSING_B, sourceRefs=[ref], sourceTextPages=[row, extra])
    engine = Compute()
    refused(await engine.verify(problem), "needs_input", "CONDITIONS_UNCONFIRMED")
    assert engine.calls == []
    problem["sourceTextPages"] = [
        page | {"text": "B 的初速度为 -3 m/s"},
        extra | {"text": "B 的初速度为 6 m/s"},
    ]
    result = await engine.verify(problem)
    assert result["status"] == "verified" and result["evidence"]
    assert result["evidence"]["factSources"]["velocityBMps"] == [{"source": "pdf_page", "sourceRef": page}]
    # With a figure on the same page, neither conflicting recording may be silently discarded.
    problem["sourceTextPages"][0]["requiresTranscription"] = True
    problem["transcriptions"] = [page | {"text": "B 的初速度为 6 m/s", "confirmedBy": "teacher"}]
    refused(await engine.verify(problem), "needs_input", "CONDITIONS_UNCONFIRMED")
    assert len(engine.calls) == 1


@pytest.mark.parametrize(
    "change",
    [
        "更正原题：B 的初速度由 -3 m/s 改为静止。",
        "B 的初速度不是 -3 m/s，而是 0 m/s。",
        "更正：B 的初速度为 0 m/s",
    ],
)
async def test_effective_teacher_revision_replaces_only_the_explicit_body_fact(change: str) -> None:
    problem = bound(
        revision=3,
        digest="d" * 64,
        provenance={"kind": "teacher.revision", "role": "TEACHER"},
        corrections=[{"revision": 2, "text": change}],
    )
    result = await Compute(2).verify(problem)
    evidence = result["evidence"]
    assert result["status"] == "verified" and evidence
    assert evidence["expected"] == "2" and evidence["problemRef"]["revision"] == 3
    assert evidence["factSources"]["velocityBMps"] == [
        {"source": "teacher_correction", "sourceRef": {"revision": 2}}
    ]
    unchanged = (await Compute().verify(bound()))["evidence"]
    assert unchanged is not None and evidence["factsDigest"] != unchanged["factsDigest"]
    assert extract_collision_facts(bound()).conditions()["velocityBMps"] == "-3"


@pytest.mark.parametrize(
    ("change", "role", "number"),
    [
        ("B 的初速度由 +3 m/s 改为 0 m/s", "TEACHER", 2),
        ("B 的初速度改为 0 m/s，如果这样会怎样？", "TEACHER", 2),
        ("初速度改为 0 m/s", "TEACHER", 2),
        ("B 的初速度改为 0 m/s", "STUDENT", 2),
        ("B 的初速度改为 0 m/s", "TEACHER", 3),
    ],
)
async def test_invalid_correction_cannot_create_a_receipt(change: str, role: str, number: int) -> None:
    engine = Compute(2)
    problem = bound(
        revision=2,
        provenance={"kind": "teacher.revision", "role": role},
        corrections=[{"revision": number, "text": change}],
    )
    refused(await engine.verify(problem), "needs_input", "CONDITIONS_UNCONFIRMED")
    assert engine.calls == []


async def test_teacher_can_explicitly_confirm_a_previously_unknown_velocity() -> None:
    problem = bound(
        STEM.replace("B 的初速度为 -3 m/s", "B 的初速度未知"),
        revision=2,
        provenance={"kind": "teacher.revision", "role": "TEACHER"},
        corrections=[{"revision": 2, "text": "更正原题：B 的初速度为 -3 m/s。"}],
    )
    result = await Compute().verify(problem)
    assert result["status"] == "verified" and result["quantities"][0]["value"] == "0"


@pytest.mark.parametrize(
    ("path", "value"),
    [
        (("operationId",), "replay"),
        (("sceneId",), "another-scene"),
        (("revision",), 1),
        (("revision",), False),
        (("engineId",), "engine-mechanics"),
        (("verificationStatus",), "failed"),
        (("impact", "bodyA"), "body_b"),
        (("impact", "timeSeconds"), -1),
        (("bodies", 0, "id"), "body_a"),
        (("bodies", 0, "initialVxMps"), 6),
        (("bodies", 0, "massKg"), 2),
        (("bodies", 0, "finalVxMps"), 6),
        (("bodies", 1, "finalVxMps"), 6),
    ],
)
async def test_green_status_cannot_override_receipt_identity_or_values(
    path: tuple[str | int, ...], value: Any
) -> None:
    def tamper(response: Json) -> None:
        row: Any = response
        for key in path[:-1]:
            row = row[key]
        row[path[-1]] = value

    engine = Compute(alter=tamper)
    refused(await engine.verify(bound()), "conflict", "ENGINE_RESULT_MISMATCH")
    assert len(engine.calls) == 1


@pytest.mark.parametrize(
    "alter",
    [
        lambda r: r.update(impact=None),
        lambda r: r.pop("operationId"),
        lambda r: r.update(engineVersion=""),
        lambda r: r["impact"].update(timeSeconds=float("inf")),
        lambda r: r["bodies"][0].pop("initialVxMps"),
        lambda r: r["bodies"][0].update(finalVxMps=float("nan")),
        lambda r: r["bodies"][0].update(finalVxMps=False),
    ],
)
async def test_malformed_or_nonfinite_evidence_never_verifies(alter: Callable[[Json], None]) -> None:
    refused(await Compute(alter=alter).verify(bound()), "unverified", "ENGINE_EVIDENCE_INCOMPLETE")


async def test_tolerance_uses_unrounded_values_for_each_body() -> None:
    assert (await Compute(0.9e-8).verify(bound()))["status"] == "verified"
    refused(await Compute(1.1e-8).verify(bound()), "conflict", "ENGINE_RESULT_MISMATCH")
    stationary = bound(STEM.replace("B 的初速度为 -3 m/s", "B 静止"))
    assert (await Compute(2 + 1.9e-6).verify(stationary))["status"] == "verified"
    refused(await Compute(2 + 2.1e-6).verify(stationary), "conflict", "ENGINE_RESULT_MISMATCH")
    refused(await Compute(6).verify(bound()), "conflict", "ENGINE_RESULT_MISMATCH")


async def test_engine_failure_or_stale_problem_never_reports_verified() -> None:
    refused(await Compute(failure=504).verify(bound()), "unverified", "ENGINE_UNAVAILABLE")
    engine = Compute()
    refused(await engine.verify(bound(stale=True)), "needs_input", "CONDITIONS_UNCONFIRMED")
    assert engine.calls == []
