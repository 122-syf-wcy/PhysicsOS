from __future__ import annotations

import base64
import hashlib
import json
import math
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest
from pydantic import SecretStr

from physicsos_api.config import Settings
from physicsos_api.generation import visual_lesson as api
from physicsos_api.generation.visual_contract_validation import VisualLessonError, canonical, parse_author
from physicsos_api.generation.visual_physics_validation import compile_lesson
from physicsos_api.physics.client import PhysicsUnavailable

Json = dict[str, Any]
BINDING = {"job_id": "job-1", "attempt_id": "attempt-2", "lease_epoch": 5, "owner_key": "test-owner-only"}


def raw(name: str = "incline") -> Json:
    return json.loads((Path(__file__).parent / "fixtures" / "visual-lessons.json").read_text())[name]


def build(r: Json) -> tuple[Json, Json]:
    return compile_lesson(parse_author(r), "visual-fixture", 5)


def test_contract_and_incident_rejection() -> None:
    example = json.loads(api.author_contract().split("不是模板）：")[1])
    assert api.parse_lesson(example)["interactions"][1]["kind"] == "incline"
    for new, code in [
        ({"program": "not allowed"}, "VISUAL_INVALID_CONTRACT"),
        ({"schemaVersion": True}, "VISUAL_INVALID_CONTRACT"),
        ({"title": "https://untrusted.invalid/"}, "VISUAL_INVALID_CONTRACT"),
        ({"durationSeconds": math.inf}, "VISUAL_INVALID_CONTRACT"),
        (
            {"steps": [{"at": 0, "title": "a", "text": "a"}, {"at": 0, "title": "b", "text": "b"}]},
            "VISUAL_INVALID_CONTRACT",
        ),
        ({"interactions": [{"kind": "unknown", "id": "law", "body": "cart"}]}, "VISUAL_UNSUPPORTED_PHYSICS"),
    ]:
        with pytest.raises(VisualLessonError) as error:
            api.parse_lesson({**raw(), **new})
        assert error.value.code == code
    for status, code in [
        ("needs_material", "VISUAL_NEEDS_MATERIAL"),
        ("unsupported", "VISUAL_UNSUPPORTED_PHYSICS"),
    ]:
        with pytest.raises(VisualLessonError) as error:
            api.parse_lesson({"status": status, "reason": "缺少可验证的初始条件"})
        assert error.value.code == code and error.value.repairable is False


def test_incline_matches_contact_forces_and_trajectory() -> None:
    lesson, projections = build(raw())
    v = lesson["engine"]["variants"][0]
    b = v["frames"][len(v["frames"]) // 2]["bodies"]["cart"]
    angle = math.pi / 6
    c, s = math.cos(angle), math.sin(angle)
    a = 10 * (s - 0.1 * c)
    assert b["position"] == pytest.approx((0.5 * a * c, -0.5 * a * s, 0))
    assert b["velocity"] == pytest.approx((a * c, -a * s, 0))
    assert b["forces"]["weight"] == (0, -20, 0)
    assert b["forces"]["ramp:normal"] == pytest.approx((20 * c * s, 20 * c * c, 0))
    assert b["forces"]["ramp:friction"] == pytest.approx((-2 * c * c, 2 * c * s, 0))
    assert b["netForce"] == pytest.approx((2 * a * c, -2 * a * s, 0))
    assert [p["parts"][0]["scene"]["schemaVersion"] for p in projections["programs"]] == [
        "physics-scene/1.0"
    ] * 3
    assert (
        len({tuple(v["frames"][-1]["bodies"]["cart"]["position"]) for v in lesson["engine"]["variants"]}) == 3
    )
    assert v["apparatus"]["ramp:surface"]["rotation"][2] == pytest.approx(-angle)


def test_contact_sticks_after_uphill_stop_without_unphysical_reversal() -> None:
    r = raw()
    r["interactions"][1].update({"speed": -1, "friction": 1.2})
    lesson, _ = build(r)
    v = lesson["engine"]["variants"][0]
    first, last = (v["frames"][i]["bodies"]["cart"] for i in (0, -1))
    assert first["forces"]["ramp:friction"][0] > 0 and last["forces"]["ramp:friction"][0] < 0
    assert last["velocity"] == pytest.approx((0, 0, 0)) and last["netForce"] == pytest.approx(
        (0, 0, 0), abs=1e-13
    )


@pytest.mark.parametrize("charge", [1, -1])
def test_helix_has_correct_handedness_pitch_radius_and_zero_magnetic_work(charge: int) -> None:
    r = raw("helix")
    r["bodies"][0]["charge"] = charge
    lesson, proof = build(r)
    v = lesson["engine"]["variants"][0]
    frames = v["frames"]
    b = frames[(len(frames) - 1) // 4]["bodies"]["ion"]
    assert b["position"] == pytest.approx((1, -charge, math.pi / 4))
    assert b["velocity"] == pytest.approx((0, -charge, 0.5))
    assert b["netForce"] == pytest.approx((-1, 0, 0))
    assert frames[-1]["bodies"]["ion"]["position"] == pytest.approx((0, 0, math.pi), abs=1e-12)
    assert {p["engineId"] for p in proof["programs"][0]["parts"]} == {"engine-magnetic", "engine-mechanics"}
    for frame in frames:
        state = frame["bodies"]["ion"]
        assert sum(x * y for x, y in zip(state["velocity"], state["netForce"], strict=True)) == pytest.approx(
            0, abs=1e-12
        )


def test_drift_with_crossed_fields_and_no_catalog_id() -> None:
    r = raw("helix")
    r["bodies"][0]["velocity"] = [0, 0, 0.5]
    r["interactions"].append({"kind": "electric", "id": "plate", "body": "ion", "field": [0, 1, 0]})
    lesson, _ = build(r)
    f = lesson["engine"]["variants"][0]["frames"]
    b = f[(len(f) - 1) // 4]["bodies"]["ion"]
    assert b["position"] == pytest.approx((math.pi / 2 - 1, 1, math.pi / 4))
    assert b["velocity"] == pytest.approx((1, 1, 0.5))
    assert b["netForce"] == pytest.approx((1, 0, 0))
    lesson, _ = build(raw("composition"))
    b = lesson["engine"]["variants"][0]["frames"][32]["bodies"]
    assert b["load"]["position"] == pytest.approx((1.5, -1, 0.5))
    assert b["ref"]["position"] == pytest.approx((1, -1, 1))
    assert b["load"]["forces"] == {"g1": (0, -4, 0), "plate": (0, 0, 2), "pull": (2, 0, 0)}


def test_units_unbound_and_unsupported_constraints_are_never_silently_ignored() -> None:
    r = raw()
    r["parameters"][0]["unit"] = "m"
    with pytest.raises(VisualLessonError) as e:
        build(r)
    assert e.value.code == "VISUAL_UNIT_MISMATCH" and e.value.repairable
    r = raw()
    r["parameters"].append({"id": "unused", "label": "无绑定", "unit": "kg", "default": 1, "values": [1, 2]})
    with pytest.raises(VisualLessonError) as e:
        build(r)
    assert e.value.code == "VISUAL_PARAMETER_UNBOUND"
    r = raw()
    r["interactions"].append({"id": "pull", "kind": "force", "body": "cart", "vector": [3, 0, 0]})
    with pytest.raises(VisualLessonError) as e:
        build(r)
    assert e.value.code == "VISUAL_UNSUPPORTED_PHYSICS"
    r = raw("composition")
    r["parameters"].append({"id": "m", "label": "质量", "unit": "kg", "default": 2, "values": [1, 2]})
    r["bodies"][0]["mass"] = {"param": "m"}
    lesson, _ = build(r)
    assert (
        len(lesson["engine"]["variants"]) == 6
        and len({tuple(v["values"].values()) for v in lesson["engine"]["variants"]}) == 6
    )


class InclineCompute:
    enabled = True

    async def scene_operation(self, operation: str, scene: Json, revision: int, operation_id: str) -> Json:
        assert operation == "simulate" and operation_id.startswith("visual:")
        angle = math.radians(scene["observableDefinitions"][0]["parameters"]["angle"])
        n = 20 * math.cos(angle)
        checks = [{"id": "gold", "passed": True}]
        prov = {
            "sceneId": scene["id"],
            "sceneRevision": revision,
            "engineId": "engine-mechanics",
            "engineVersion": "1.0.0",
            "verifierId": "physics-verifier",
            "verificationLevel": "NUMERIC_VERIFIED",
            "evidence": checks,
        }
        return {
            "sceneId": scene["id"],
            "revision": revision,
            "engineId": "engine-mechanics",
            "domain": "mechanics",
            "sampleCount": 65,
            "verification": {"status": "passed", "checks": checks, "errors": []},
            "derived": [
                {"key": k, "value": v, "unit": u, "targetId": "cart", "provenance": prov}
                for k, v, u in (
                    ("normal_force", n, "N"),
                    ("friction_force", 0.1 * n, "N"),
                    ("incline_acceleration", 10 * math.sin(angle) - 0.05 * n, "m/s^2"),
                )
            ],
        }


def fake_browser(payload: Json) -> Json:
    expected = payload["expected"]
    lesson = json.loads(base64.b64decode(payload["definitionBase64"]))
    variants = lesson["engine"]["variants"]
    count = sum(len(v["frames"]) * len(v["bodyFacts"]) for v in variants)
    pair = {"beforeSha256": "a" * 64, "afterSha256": "b" * 64, "changedPixels": 120, "paintedPixels": 330}
    observation = {
        "surface": "webgl2",
        "width": 760,
        "height": 480,
        "rendererAssetsSha256": api.RENDERER_ASSETS_SHA256,
        "nativeBodyFrames": count,
        "engineBuildId": api.ENGINE_BUILD,
        "motion": {**pair, "fromTime": 0, "time": 1, "variantId": "default"},
        "parameters": [{**pair, "id": "theta", "from": 30, "to": 20, "variantId": "v1", "time": 1}],
    }
    data = canonical({"binding": expected, "observation": observation})
    sha = hashlib.sha256(data).hexdigest()
    return {
        **expected,
        "schemaVersion": 1,
        "passed": True,
        "evidenceSha256": sha,
        "evidenceBase64": base64.b64encode(data).decode(),
        "checks": [{"name": c, "passed": True, "evidenceSha256": sha} for c in api.CHECKS],
    }


def configured() -> Settings:
    return Settings(
        validation_worker_url="http://validator.test",
        validation_worker_token=SecretStr("fixture-token-private-only"),
    )


async def test_publication_binds_frozen_json_native_results_and_browser_evidence(monkeypatch) -> None:
    async def worker(url, token, payload):
        assert (
            url == "http://validator.test"
            and token not in str(payload)
            and BINDING["owner_key"] not in str(payload)
        )
        return fake_browser(payload)

    monkeypatch.setattr(api, "_call_worker", worker)
    result = await api.validate_lesson(raw(), settings=configured(), physics=InclineCompute(), **BINDING)
    lesson, report = result["lesson"], result["report"]
    assert report["passed"] and report["revision"] == report["leaseEpoch"] == lesson["revision"] == 5
    assert report["sceneId"] == lesson["sceneId"] and report["attemptId"] == "attempt-2"
    assert report["definitionSha256"] == hashlib.sha256(canonical(lesson)).hexdigest()
    assert report["framesSha256"] == hashlib.sha256(canonical(lesson["engine"])).hexdigest()
    assert report["computeSha256"] == hashlib.sha256(canonical(report["physics"])).hexdigest()
    assert len(report["physics"]) == 3 and report["evidence"]["nativeBodyFrames"] == 195


@pytest.mark.parametrize(
    "change",
    [
        {"attemptId": "old"},
        {"leaseEpoch": 5.0},
        {"ownerSha256": "f" * 64},
        {"sceneRevision": 4},
        {"framesSha256": "f" * 64},
        {"rendererBuildId": "old"},
        {"checks": []},
        {"evidenceBase64": "e30="},
        {"passed": False},
        {"nonce": "0" * 32},
    ],
)
async def test_tampered_stale_or_incomplete_worker_reply_is_never_repairable(monkeypatch, change) -> None:
    async def worker(url, token, payload):
        return {**fake_browser(payload), **change}

    monkeypatch.setattr(api, "_call_worker", worker)
    with pytest.raises(VisualLessonError) as e:
        await api.validate_lesson(raw(), settings=configured(), physics=InclineCompute(), **BINDING)
    assert e.value.code == "VISUAL_INVALID_RECEIPT" and not e.value.repairable


async def test_service_absence_and_forged_compute_units_fail_closed(monkeypatch) -> None:
    worker = AsyncMock()
    monkeypatch.setattr(api, "_call_worker", worker)
    with pytest.raises(VisualLessonError) as e:
        await api.validate_lesson(
            raw(), settings=Settings(_env_file=None), physics=InclineCompute(), **BINDING
        )
    assert e.value.code == "VISUAL_VALIDATOR_UNAVAILABLE" and not e.value.repairable
    with pytest.raises(VisualLessonError) as e:
        await api.validate_lesson(raw(), settings=configured(), physics=None, **BINDING)
    assert e.value.code == "VISUAL_PHYSICS_UNAVAILABLE"
    compute = InclineCompute()
    sim = compute.scene_operation

    async def bad(*args):
        response = await sim(*args)
        response["derived"][0]["unit"] = "m"
        return response

    monkeypatch.setattr(compute, "scene_operation", bad)
    with pytest.raises(VisualLessonError) as e:
        await api.validate_lesson(raw(), settings=configured(), physics=compute, **BINDING)
    assert e.value.code == "VISUAL_PHYSICS_VERIFICATION_FAILED" and not e.value.repairable
    monkeypatch.setattr(compute, "scene_operation", AsyncMock(side_effect=PhysicsUnavailable()))
    with pytest.raises(VisualLessonError) as e:
        await api.validate_lesson(raw(), settings=configured(), physics=compute, **BINDING)
    assert e.value.code == "VISUAL_PHYSICS_UNAVAILABLE" and not e.value.repairable
    worker.assert_not_awaited()


@pytest.mark.parametrize(
    ("status", "tag", "code", "repairable"),
    [
        (None, None, "VISUAL_VALIDATOR_UNAVAILABLE", False),
        (401, None, "VISUAL_VALIDATOR_UNAVAILABLE", False),
        (404, None, "VISUAL_VALIDATOR_UNAVAILABLE", False),
        (503, None, "VISUAL_VALIDATOR_UNAVAILABLE", False),
        (422, None, "VISUAL_BROWSER_REJECTED", False),
        (422, "unresolved-paint", "VISUAL_PAINT_UNRESOLVED", True),
    ],
)
async def test_unavailable_worker_is_not_a_soft_pass_or_a_content_retry(
    monkeypatch, status, tag, code, repairable
):
    async def respond(request):
        assert request.url.path == "/validate/visual-lesson"
        if status is None:
            raise httpx.ReadTimeout("timed out")
        return httpx.Response(
            status, headers={"x-validation-result": tag} if tag else {}, json={"passed": True}
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    monkeypatch.setattr(api.httpx, "AsyncClient", lambda **kw: client)
    with pytest.raises(VisualLessonError) as error:
        await api._call_worker("http://validator.test", "test-token", {})
    assert error.value.code == code and error.value.repairable is repairable
