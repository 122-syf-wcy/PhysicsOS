from __future__ import annotations

import json
from copy import deepcopy
from typing import Any, cast

import pytest

from physicsos_api.agent.physics_claim_gate import make_event, stale_event
from physicsos_api.db.repository import canonical_digest

Json = dict[str, Any]
RUN = "run-current"
REF = {"problemId": "problem-a", "revision": 3, "digest": canonical_digest("original stem")}
SCOPE = {"kind": "original"}


def _target(target_id: str, *, form: str = "numeric", status: str = "sufficient", **fields: Any) -> Json:
    collision = target_id.startswith("common_vx")
    return {
        "targetId": target_id,
        "form": form,
        "status": status,
        "subject": ["A", "B"] if collision else "block",
        "quantityOrPredicate": target_id,
        "label": "碰后共同速度" if collision else "沿面加速度" if target_id == "a_parallel" else "支持力",
        "frame": (
            "ground_right_positive"
            if collision
            else "incline_down_positive"
            if target_id == "a_parallel"
            else "incline_normal_outward_positive"
        ),
        "event": "after_first_impact" if collision else "while_on_incline",
        "usedFacts": ["private-fact-id"],
        "missing": [],
        "conflicts": [],
        "freeSymbols": [],
        "basisDigest": canonical_digest([target_id, "original basis"]),
        **fields,
    }


def _assessment(*targets: Json) -> Json:
    return {
        "schema": "physics.condition-assessment/1",
        "assessmentId": "assessment-live",
        "runId": RUN,
        "problemRef": dict(REF),
        "modelRule": {"id": "fixed_smooth_incline", "version": 1},
        "scope": dict(SCOPE),
        "targets": list(targets),
    }


def _receipt(assessment: Json, target: Json, value: str = "4.9") -> Json:
    target_id = target["targetId"]
    claim = {
        "kind": "quantity",
        "subject": deepcopy(target["subject"]),
        "quantity": target_id,
        "scope": dict(SCOPE),
        "value": value,
        "unit": {"a_parallel": "m/s²", "normal_force": "N", "common_vx": "m/s"}[target_id],
        **{key: target[key] for key in ("frame", "event") if key in target},
    }
    engine, *other = (
        ("both_final_velocities", "momentum_balance", "impact_of_A_and_B")
        if target_id == "common_vx"
        else ("incline_engine_agreement", "incline_scene_conditions", "incline_independent_calculation")
    )
    return {
        "schema": "physics.verification-receipt/1",
        "receiptId": f"receipt-{target_id}",
        "runId": RUN,
        "operationId": "op-tool",
        "assessmentId": assessment["assessmentId"],
        "targetId": target_id,
        "basisDigest": target["basisDigest"],
        "problemRef": dict(REF),
        "scope": dict(SCOPE),
        "claim": claim,
        "claimDigest": canonical_digest(claim),
        "coverage": [target_id],
        "status": "verified",
        "code": "OK",
        "evidence": [
            {
                "checkId": engine,
                "sceneId": "private-scene-id",
                "sceneRevision": 0,
                "sceneDigest": canonical_digest("conditions"),
                "engineId": "engine-test",
                "engineVersion": "2.1",
            },
            *({"checkId": check} for check in other),
        ],
    }


def _draft(assessment: Json, *references: tuple[str, str]) -> str:
    return json.dumps(
        {
            "schema": "physics.pi-claims/1",
            "assessmentId": assessment["assessmentId"],
            "claims": [
                {"targetId": target_id, "receiptId": receipt_id} for target_id, receipt_id in references
            ],
        }
    )


def _event(assessment: Json, receipts: list[Json], text: str) -> Json:
    return make_event(assessment, receipts, text, run_id=RUN, problem_ref=REF)


def _row(event: Json) -> Json:
    (row,) = event["physicsContract"]["claims"]
    return cast(Json, row)


def _assert_withheld(event: Json, code: str, value: str = "4.9 m/s²") -> None:
    assert _row(event)["code"] == code
    assert _row(event)["status"] != "verified"
    assert "claim" not in _row(event)
    assert "receiptId" not in _row(event)
    assert "verification" not in event
    assert value not in event["content"] and code not in event["content"]


def test_incline_publishes_only_acceleration_alongside_missing_mass_and_safe_formula() -> None:
    acceleration = _target("a_parallel")
    mass = {"key": "mass", "subject": "block", "label": "物块质量"}
    normal = _target("normal_force", status="needs_input", missing=[{**mass, "private": "attachment text"}])
    expr = _target("normal_force_expr", form="expression", formula="N = m g cos(theta)", freeSymbols=["m"])
    assessment = _assessment(acceleration, normal, expr)
    receipt = _receipt(assessment, acceleration)
    event = _event(assessment, [receipt], _draft(assessment, ("a_parallel", receipt["receiptId"])))
    contract = event["physicsContract"]
    assert event["problemRef"] == contract["problemRef"] == REF
    assert contract["schema"] == "physics.claim-publication/1"
    assert contract["assessmentId"] == assessment["assessmentId"]
    assert contract["status"] == "partial"
    verified, missing, formula = contract["claims"]
    assert verified["status"] == "verified" and verified["claim"] == receipt["claim"]
    assert verified["receiptId"] == receipt["receiptId"]
    assert missing["status"] == "needs_input" and missing["missing"] == [mass]
    assert formula["status"] == "expression" and "claim" not in formula and "receiptId" not in formula
    numeric_line, missing_line, formula_line = event["content"].splitlines()
    assert "原题第 3 版仿真回执" in numeric_line and "4.9 m/s²" in numeric_line
    assert "物块质量" in missing_line
    assert "N = m g cos(theta)" in formula_line and "仅表达式" in formula_line
    assert "verification" not in event
    assert not any(
        private in str(event) for private in ("attachment text", "private-scene-id", "private-fact-id")
    )


def test_no_requested_receipt_does_not_publish_available_number() -> None:
    target = _target("a_parallel")
    assessment = _assessment(target)
    receipt = _receipt(assessment, target)
    _assert_withheld(_event(assessment, [receipt], _draft(assessment)), "VERIFICATION_REQUIRED")
    _assert_withheld(
        _event(assessment, [receipt], _draft(assessment, ("a_parallel", "forged-receipt"))),
        "VERIFICATION_REQUIRED",
    )


@pytest.mark.parametrize(
    "mutation", ["prose", "fenced", "extra-root", "extra-claim", "duplicate-key", "adjacent"]
)
def test_never_publishes_zero_with_prose_or_unsupported_adjacent_claim(mutation: str) -> None:
    target = _target("common_vx")
    assessment = _assessment(target)
    receipt = _receipt(assessment, target, "0")
    draft = _draft(assessment, ("common_vx", receipt["receiptId"]))
    event = _event(assessment, [receipt], draft)
    assert _row(event)["status"] == "verified" and _row(event)["claim"]["value"] == "0"
    assert "0 m/s" in event["content"] and "动能守恒" not in event["content"]
    changed = json.loads(draft)
    if mutation == "prose":
        draft += "\n0 m/s，且动能守恒。"
    elif mutation == "fenced":
        draft = f"```json\n{draft}\n```"
    elif mutation == "extra-root":
        draft = json.dumps({**changed, "paragraph": "动能守恒"})
    elif mutation == "extra-claim":
        changed["claims"][0]["value"] = "4"
        draft = json.dumps(changed)
    elif mutation == "duplicate-key":
        draft = draft.replace('"targetId":', '"targetId": "动能守恒", "targetId":')
    else:
        draft = _draft(assessment, ("common_vx", receipt["receiptId"]), ("动能守恒", receipt["receiptId"]))
    rejected = _event(assessment, [receipt], draft)
    _assert_withheld(rejected, "CLAIM_NOT_COVERED", "0 m/s")
    assert "动能守恒" not in str(rejected)


@pytest.mark.parametrize(
    ("field", "replacement", "code"),
    [
        ("schema", "physics.verification-receipt/0", "CLAIM_NOT_COVERED"),
        ("operationId", "", "CLAIM_NOT_COVERED"),
        ("runId", "run-old", "RECEIPT_STALE"),
        ("assessmentId", "assessment-old", "RECEIPT_STALE"),
        ("problemRef", {**REF, "revision": 2}, "RECEIPT_STALE"),
        ("problemRef", {**REF, "digest": "f" * 64}, "RECEIPT_STALE"),
        ("basisDigest", "f" * 64, "RECEIPT_STALE"),
        ("scope", {"kind": "exploration"}, "CLAIM_NOT_COVERED"),
        ("targetId", "normal_force", "CLAIM_NOT_COVERED"),
        ("coverage", ["a_parallel", "normal_force"], "CLAIM_NOT_COVERED"),
        ("claimDigest", "f" * 64, "CLAIM_MISMATCH"),
        ("status", "unverified", "VERIFICATION_REQUIRED"),
        ("code", "NON_OK", "VERIFICATION_REQUIRED"),
        ("evidence", [{"checkId": "structure_valid"}], "CLAIM_NOT_COVERED"),
    ],
)
def test_receipt_must_match_full_binding(field: str, replacement: object, code: str) -> None:
    target = _target("a_parallel")
    assessment = _assessment(target)
    receipt = _receipt(assessment, target)
    receipt[field] = replacement
    event = _event(assessment, [receipt], _draft(assessment, ("a_parallel", receipt["receiptId"])))
    _assert_withheld(event, code)


@pytest.mark.parametrize(
    ("field", "replacement"),
    [
        ("kind", "predicate"),
        ("subject", "other-block"),
        ("quantity", "normal_force"),
        ("scope", {"kind": "hypothesis"}),
        ("frame", "incline_up_positive"),
        ("event", "after_first_impact"),
        ("unit", "cm/s²"),
        ("value", 4.9),
        ("value", "NaN"),
        ("value", "Infinity"),
        ("value", "4.9\n动能守恒"),
        ("prose", "动能守恒"),
    ],
)
def test_matching_digest_does_not_authorize_wrong_claim_semantics(field: str, replacement: object) -> None:
    target = _target("a_parallel")
    assessment = _assessment(target)
    receipt = _receipt(assessment, target)
    receipt["claim"][field] = replacement
    receipt["claimDigest"] = canonical_digest(receipt["claim"])
    event = _event(assessment, [receipt], _draft(assessment, ("a_parallel", receipt["receiptId"])))
    _assert_withheld(event, "CLAIM_MISMATCH")
    assert "动能守恒" not in str(event)


def test_proposal_is_bound_to_assessment_and_unique_stored_receipt() -> None:
    target = _target("a_parallel")
    assessment = _assessment(target)
    receipt = _receipt(assessment, target)
    ref = ("a_parallel", receipt["receiptId"])
    _assert_withheld(
        _event(assessment, [receipt], _draft({"assessmentId": "assessment-old"}, ref)), "RECEIPT_STALE"
    )
    _assert_withheld(_event(assessment, [receipt, receipt], _draft(assessment, ref)), "CLAIM_NOT_COVERED")
    _assert_withheld(_event(assessment, [receipt], _draft(assessment, ref, ref)), "CLAIM_NOT_COVERED")


def test_missing_provenance_and_conflicting_evidence_withhold_all_values() -> None:
    target = _target("a_parallel")
    assessment = _assessment(target)
    receipt = _receipt(assessment, target)
    draft = _draft(assessment, ("a_parallel", receipt["receiptId"]))
    del receipt["evidence"][0]["sceneDigest"]
    _assert_withheld(_event(assessment, [receipt], draft), "CLAIM_NOT_COVERED")
    receipt.update(
        status="conflict",
        code="EVIDENCE_DISAGREEMENT",
        claim=None,
        claimDigest=None,
        coverage=[],
        evidence=[{"observed": "99.9", "expected": "4.9"}],
    )
    for proposal in (draft, _draft(assessment)):
        event = _event(assessment, [receipt], proposal)
        _assert_withheld(event, "EVIDENCE_DISAGREEMENT")
        assert "独立验算与仿真证据不一致" in event["content"] and "99.9" not in str(event)
    receipt["runId"] = "old-run"
    _assert_withheld(_event(assessment, [receipt], _draft(assessment)), "VERIFICATION_REQUIRED")


def test_unconfirmed_conditions_and_noncanonical_formula_do_not_gain_verification() -> None:
    target = _target(
        "common_vx",
        status="needs_input",
        missing=[{"key": "velocity_direction", "subject": "B", "label": "B 球碰前运动方向"}],
    )
    expr = _target("common_vx_expr", form="expression", formula="v = 0 m/s，且动能守恒")
    assessment = _assessment(target, expr)
    receipt = _receipt(assessment, target, "0")
    event = _event(assessment, [receipt], _draft(assessment, ("common_vx", receipt["receiptId"])))
    assert [row["status"] for row in event["physicsContract"]["claims"]] == ["needs_input", "unsupported"]
    assert "B 球碰前运动方向" in event["content"]
    assert "0 m/s" not in str(event) and "动能守恒" not in str(event)


def test_stale_readback_bypasses_old_prose_metadata_and_claims_without_mutating_history() -> None:
    target = _target("a_parallel")
    assessment = _assessment(target)
    receipt = _receipt(assessment, target)
    live = _event(assessment, [receipt], _draft(assessment, ("a_parallel", receipt["receiptId"])))
    live["verification"] = {"status": "verified", "passed": True, "claims": [receipt["claim"]]}
    live["evidenceStatus"] = "verified"
    stale = stale_event(live)
    assert stale == stale_event(stale)
    assert stale["problemRef"] == REF
    assert stale["physicsContract"] == {
        "schema": "physics.claim-publication/1",
        "assessmentId": assessment["assessmentId"],
        "problemRef": REF,
        "status": "stale",
        "stale": True,
        "claims": [],
    }
    assert "已隐藏旧结论" in stale["content"]
    assert "4.9" not in str(stale) and "verified" not in str(stale) and "receiptId" not in str(stale)
    assert _row(live)["status"] == "verified" and "4.9 m/s²" in live["content"]
