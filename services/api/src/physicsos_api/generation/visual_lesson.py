"""Public author/validation boundary for classroom visualizations. No local acceptance fallback."""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import math
import re
import secrets
from typing import Any

import httpx

from physicsos_api.config import Settings
from physicsos_api.physics.client import PhysicsRejected, PhysicsRuntimeClient, PhysicsUnavailable

from .visual_contract_validation import VisualLessonError, author_contract, canonical, digest, parse_author
from .visual_physics_validation import ENGINE_BUILD, compile_lesson

__all__ = ["VisualLessonError", "author_contract", "parse_lesson", "validate_lesson"]

Json = dict[str, Any]
RENDERER_BUILD = "physicsos-visual-lesson:1"
# Hash of the three teacher ESM files and pinned Three.js assets in the worker's ordered manifest.
RENDERER_ASSETS_SHA256 = "75fed5e318512657bc9a173bcbecfc133040dba69dd54752c51b277d6ec5a5b3"
WORKER_BUILD = "physicsos-visual-validation:1"
PROFILE = "composable-lesson-webgl-v1"
CHECKS = {"resource-binding", "engine-frame-agreement", "webgl2-paint", "motion-paint", "parameter-paint"}
SHA = re.compile(r"[0-9a-f]{64}")
OPAQUE = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9._:-]{0,189}")


def parse_lesson(raw: Json) -> Json:
    """Structural author capability check only. Not a publishable artifact or receipt."""
    return parse_author(raw).model_dump(mode="json")


def _num(value: Any) -> bool:
    try:
        return type(value) in (float, int) and math.isfinite(value)
    except OverflowError:
        return False


def _failed(code: str, message: str) -> VisualLessonError:
    return VisualLessonError(code, message)


def _verify_compute(part: Json, body: str, result: Json) -> Json:
    invalid = _failed("VISUAL_PHYSICS_VERIFICATION_FAILED", "可信引擎的单位、来源、物理量或验证回执不一致。")
    scene, eid = part["scene"], part["engineId"]
    checks = result.get("verification") if isinstance(result, dict) else None
    if (
        not isinstance(checks, dict)
        or checks.get("status") != "passed"
        or checks.get("errors") != []
        or not isinstance(checks.get("checks"), list)
        or not checks["checks"]
        or not all(
            isinstance(c, dict) and isinstance(c.get("id"), str) and c.get("passed") is True
            for c in checks["checks"]
        )
        or result.get("sceneId") != scene["id"]
        or type(result.get("revision")) is not int
        or result["revision"] != scene["revision"]
        or result.get("engineId") != eid
        or result.get("domain") != eid.removeprefix("engine-")
        or type(result.get("sampleCount")) is not int
        or result["sampleCount"] < 2
        or not isinstance(result.get("derived"), list)
    ):
        raise invalid
    measured = {}
    for key, expected in part["observables"].items():
        found = [
            d
            for d in result["derived"]
            if isinstance(d, dict) and d.get("key") == key and d.get("targetId") == body
        ]
        if len(found) != 1:
            raise invalid
        datum = found[0]
        prov = datum.get("provenance")
        if (
            not _num(datum.get("value"))
            or datum.get("unit") != expected["unit"]
            or not math.isclose(datum["value"], expected["value"], rel_tol=2e-7, abs_tol=1e-35)
            or not isinstance(prov, dict)
            or prov.get("sceneId") != scene["id"]
            or type(prov.get("sceneRevision")) is not int
            or prov["sceneRevision"] != scene["revision"]
            or prov.get("engineId") != eid
            or prov.get("engineVersion") != "1.0.0"
            or prov.get("verifierId") != "physics-verifier"
            or prov.get("verificationLevel")
            not in (
                "RULE_VERIFIED",
                "NUMERIC_VERIFIED",
                "SYMBOLIC_VERIFIED",
                "CONSERVATION_VERIFIED",
                "STRONGLY_VERIFIED",
            )
            or not isinstance(prov.get("evidence"), list)
            or not prov["evidence"]
            or not all(isinstance(c, dict) and c.get("passed") is True for c in prov["evidence"])
            or len(checks["checks"]) != len(prov["evidence"])
            or [c.get("id") for c in checks["checks"]] != [c.get("id") for c in prov["evidence"]]
        ):
            raise invalid
        measured[key] = {
            "unit": datum["unit"],
            "expected": expected["value"],
            "measured": datum["value"],
            "verifierId": prov["verifierId"],
            "level": prov["verificationLevel"],
        }
    return {
        "sceneId": scene["id"],
        "revision": scene["revision"],
        "sceneSha256": digest(scene),
        "engineId": eid,
        "engineVersion": "1.0.0",
        "sampleCount": result["sampleCount"],
        "measurements": measured,
        "checks": [c["id"] for c in checks["checks"]],
    }


def _worker_config(settings: Settings) -> tuple[str, str]:
    try:
        token = settings.resolved_validation_worker_token()
    except (AttributeError, ValueError, OSError):
        token = None
    url = getattr(settings, "validation_worker_url", None)
    if not isinstance(url, str) or not url or not isinstance(token, str) or len(token) < 24:
        raise _failed("VISUAL_VALIDATOR_UNAVAILABLE", "隔离浏览器验证未配置，不能发布。")
    return url, token


async def _call_worker(url: str, token: str, payload: Json) -> Json:
    try:
        async with httpx.AsyncClient(timeout=45.0, trust_env=False, follow_redirects=False) as client:
            async with client.stream(
                "POST",
                url + "/validate/visual-lesson",
                json=payload,
                headers={"Authorization": "Bearer " + token, "Accept": "application/json"},
            ) as response:
                if (
                    response.status_code == 422
                    and response.headers.get("x-validation-result") == "unresolved-paint"
                ):
                    raise _failed(
                        "VISUAL_PAINT_UNRESOLVED",
                        "场景运动或改参效果在实际播放器中不可辨，请调整物理尺度或参数档位。",
                    )
                if response.status_code in (400, 413, 422):
                    raise _failed("VISUAL_BROWSER_REJECTED", "原生帧或教师端渲染未通过隔离实测。")
                if response.status_code != 200:
                    raise _failed("VISUAL_VALIDATOR_UNAVAILABLE", "隔离验证服务未就绪，不能发布。")
                data = bytearray()
                async for chunk in response.aiter_bytes():
                    data.extend(chunk)
                    if len(data) > 96_000:
                        raise _failed("VISUAL_INVALID_RECEIPT", "浏览器回执超过大小限制。")
        result = json.loads(data)
        if not isinstance(result, dict):
            raise ValueError
        return result
    except VisualLessonError:
        raise
    except httpx.HTTPError:
        raise _failed("VISUAL_VALIDATOR_UNAVAILABLE", "隔离验证服务不可用，不能发布。") from None
    except (ValueError, UnicodeError, RecursionError):
        raise _failed("VISUAL_INVALID_RECEIPT", "无法读取隔离验证回执。") from None


def _receipt(reply: Json, expected: Json, lesson: Json) -> Json:
    bad = _failed("VISUAL_INVALID_RECEIPT", "隔离验证回执未绑定本次任务、场景、构建或实测证据。")
    if (
        not isinstance(reply, dict)
        or reply.get("passed") is not True
        or type(reply.get("schemaVersion")) is not int
        or reply["schemaVersion"] != 1
        or any(type(reply.get(k)) is not type(v) or reply[k] != v for k, v in expected.items())
    ):
        raise bad
    try:
        encoded = reply["evidenceBase64"]
        if not isinstance(encoded, str) or len(encoded) > 80_000:
            raise bad
        data = base64.b64decode(encoded, validate=True)
        evidence_sha = hashlib.sha256(data).hexdigest()
        if reply.get("evidenceSha256") != evidence_sha:
            raise bad
        raw = json.loads(data)
        if not isinstance(raw, dict) or canonical(raw.get("binding")) != canonical(expected):
            raise bad
        evidence = raw["observation"]
        checks = reply["checks"]
        if (
            not isinstance(checks, list)
            or len(checks) != len(CHECKS)
            or {c["name"] for c in checks} != CHECKS
            or not all(c.get("passed") is True and c.get("evidenceSha256") == evidence_sha for c in checks)
        ):
            raise bad
        variants = lesson["engine"]["variants"]
        samples = sum(len(v["frames"]) * len(v["bodyFacts"]) for v in variants)
        if (
            not isinstance(evidence, dict)
            or evidence.get("rendererAssetsSha256") != RENDERER_ASSETS_SHA256
            or evidence.get("surface") != "webgl2"
            or evidence.get("engineBuildId") != ENGINE_BUILD
            or type(evidence.get("nativeBodyFrames")) is not int
            or evidence["nativeBodyFrames"] != samples
            or evidence.get("width") != 760
            or evidence.get("height") != 480
        ):
            raise bad
        motion = evidence["motion"]
        by_id = {p["id"]: p for p in lesson["parameters"]}
        edits = evidence["parameters"]
        if (
            not isinstance(edits, list)
            or len(edits) != len(by_id)
            or {e["id"] for e in edits} != set(by_id)
            or not isinstance(motion, dict)
            or motion.get("variantId") != "default"
            or not _num(motion.get("fromTime"))
            or motion["fromTime"] != 0
            or not _num(motion.get("time"))
            or not 0 < motion["time"] <= lesson["durationSeconds"]
            or not any(f["t"] == motion["time"] for f in variants[0]["frames"])
        ):
            raise bad
        for evidence_pair in [motion, *edits]:
            if (
                not SHA.fullmatch(evidence_pair["beforeSha256"])
                or not SHA.fullmatch(evidence_pair["afterSha256"])
                or evidence_pair["beforeSha256"] == evidence_pair["afterSha256"]
                or type(evidence_pair.get("changedPixels")) is not int
                or not 12 <= evidence_pair["changedPixels"] <= 760 * 480
                or type(evidence_pair.get("paintedPixels")) is not int
                or not 80 <= evidence_pair["paintedPixels"] <= 760 * 480
            ):
                raise bad
        default = variants[0]["values"]
        for edit in edits:
            p = by_id[edit["id"]]
            vals = {**default, p["id"]: edit["to"]}
            if (
                not _num(edit.get("from"))
                or edit["from"] != p["default"]
                or not _num(edit.get("to"))
                or edit["to"] not in p["values"]
                or edit["to"] == p["default"]
                or not _num(edit.get("time"))
                or not any(
                    v["id"] == edit["variantId"]
                    and v["values"] == vals
                    and any(f["t"] == edit["time"] for f in v["frames"])
                    for v in variants
                )
            ):
                raise bad
    except (
        TypeError,
        KeyError,
        AttributeError,
        OverflowError,
        ValueError,
        UnicodeError,
        RecursionError,
        binascii.Error,
    ):
        raise bad from None
    return {
        "schemaVersion": 1,
        **expected,
        "passed": True,
        "checks": checks,
        "evidenceSha256": evidence_sha,
        "evidence": evidence,
    }


async def validate_lesson(
    raw: Json,
    *,
    settings: Settings,
    physics: PhysicsRuntimeClient,
    job_id: str,
    attempt_id: str,
    lease_epoch: int,
    owner_key: str,
) -> Json:
    author = parse_author(raw)
    if (
        not isinstance(job_id, str)
        or not OPAQUE.fullmatch(job_id)
        or not isinstance(attempt_id, str)
        or not OPAQUE.fullmatch(attempt_id)
        or type(lease_epoch) is not int
        or not 1 <= lease_epoch < 2**53
        or not isinstance(owner_key, str)
        or not owner_key.strip()
        or len(owner_key) > 512
    ):
        raise _failed("VISUAL_INVALID_BINDING", "缺少有效的任务、所有者或验证租约。")
    url, token = _worker_config(settings)
    if getattr(physics, "enabled", False) is not True or not callable(
        getattr(physics, "scene_operation", None)
    ):
        raise _failed("VISUAL_PHYSICS_UNAVAILABLE", "可信物理服务未启用，不能发布。")
    owner_sha = hashlib.sha256(owner_key.encode()).hexdigest()
    scene_id = "visual-" + digest([owner_sha, job_id])[:32]
    try:
        lesson, projections = compile_lesson(author, scene_id, lease_epoch)
        definition = canonical(lesson)
        programs = canonical(projections)
    except VisualLessonError:
        raise
    except (ArithmeticError, ValueError):
        raise _failed("VISUAL_NUMERIC_RANGE", "参数超出有限数值或采样精度范围。") from None
    if len(definition) > 2_000_000 or len(programs) > 256_000:
        raise _failed("VISUAL_WIRE_LIMIT", "课程超过验证帧预算，请减少物体或参数档位。")
    scene = canonical(author.model_dump(mode="json"))
    native: list[Json] = []
    for program in projections["programs"]:
        for part in program["parts"]:
            sub = part["scene"]
            try:
                result = await physics.scene_operation(
                    "simulate", sub, sub["revision"], "visual:" + digest([attempt_id, sub])[:40]
                )
            except PhysicsRejected:
                raise _failed(
                    "VISUAL_UNSUPPORTED_PHYSICS", "可信求解器不支持这个物理条件或采样窗口。"
                ) from None
            except (PhysicsUnavailable, httpx.HTTPError, TimeoutError):
                raise _failed("VISUAL_PHYSICS_UNAVAILABLE", "可信物理求解服务不可用，不能发布。") from None
            native.append(
                {
                    "variantId": program["variantId"],
                    "bodyId": program["bodyId"],
                    **_verify_compute(part, program["bodyId"], result),
                }
            )
    binding = {
        "jobId": job_id,
        "attemptId": attempt_id,
        "leaseEpoch": lease_epoch,
        "ownerSha256": owner_sha,
        "sceneId": scene_id,
        "revision": lease_epoch,
        "sceneRevision": lease_epoch,
        "sceneSha256": hashlib.sha256(scene).hexdigest(),
        "definitionSha256": hashlib.sha256(definition).hexdigest(),
        "framesSha256": digest(lesson["engine"]),
        "projectionsSha256": hashlib.sha256(programs).hexdigest(),
        "computeSha256": digest(native),
        "rendererBuildId": RENDERER_BUILD,
        "rendererAssetsSha256": RENDERER_ASSETS_SHA256,
        "engineBuildId": ENGINE_BUILD,
        "workerBuildId": WORKER_BUILD,
        "validationProfile": PROFILE,
        "nonce": secrets.token_hex(16),
    }
    engine_bytes = canonical(lesson["engine"])
    engine_offset = definition.index(b'"engine":' + engine_bytes) + len(b'"engine":')
    payload: Json = {
        "expected": binding,
        "engineOffset": engine_offset,
        "engineLength": len(engine_bytes),
        "sceneBase64": base64.b64encode(scene).decode(),
        "definitionBase64": base64.b64encode(definition).decode(),
        "projectionsBase64": base64.b64encode(programs).decode(),
    }
    report = _receipt(await _call_worker(url, token, payload), binding, lesson)
    report["physics"] = native
    return {"lesson": json.loads(definition), "report": report}
