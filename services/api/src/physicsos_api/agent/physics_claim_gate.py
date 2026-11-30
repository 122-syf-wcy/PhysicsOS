"""Publish only scoped physics claims backed by the caller's live, stored receipts."""

from __future__ import annotations

import json
import re
from typing import Any, TypeGuard

from physicsos_api.agent.physics_goal_contract import (
    ASSESSMENT_SCHEMA,
    EVIDENCE_CHECK_IDS,
    FORMULAS,
    RECEIPT_SCHEMA,
)

Json = dict[str, Any]
PUBLICATION_SCHEMA = "physics.claim-publication/1"
_PROPOSAL_SCHEMA = "physics.pi-claims/1"
_ORIGINAL = {"kind": "original"}

_UNITS = {"a_parallel": "m/s²", "normal_force": "N", "common_vx": "m/s"}
_FRAME_LABELS = {
    "incline_down_positive": "沿斜面向下为正",
    "incline_normal_outward_positive": "垂直斜面向外为正",
    "ground_right_positive": "以地面为参考，向右为正",
}
_REASONS = {
    "VERIFICATION_REQUIRED": "未取得本轮可用的核验回执，暂不发布数值。",
    "CLAIM_NOT_COVERED": "本轮回执未能覆盖这项结论，暂不发布数值。",
    "CLAIM_MISMATCH": "回执与所求结论不符，暂不发布数值。",
    "EVIDENCE_DISAGREEMENT": "独立验算与仿真证据不一致，暂不发布数值。",
    "RECEIPT_STALE": "题目版本或采用的条件已变更，暂不发布结论。",
    "CONDITION_CONFLICT": "题设条件有冲突，需先确认条件。",
    "UNSUPPORTED": "现有规则无法判定这项结论。",
}


def _text(value: object, limit: int = 256) -> TypeGuard[str]:
    return isinstance(value, str) and 0 < len(value) <= limit and value.isprintable() and bool(value.strip())


def _id(value: object) -> TypeGuard[str]:
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9._:-]{0,199}", value) is not None


def _sha256(value: object) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def _revision(value: object, *, minimum: int = 1) -> bool:
    return type(value) is int and value >= minimum


def _problem_ref(ref: object) -> Json | None:
    if (
        isinstance(ref, dict)
        and ref.keys() == {"problemId", "revision", "digest"}
        and _id(ref["problemId"])
        and _revision(ref["revision"])
        and _sha256(ref["digest"])
    ):
        return dict(ref)
    return None


def _unique_object(pairs: list[tuple[str, Any]]) -> Json:
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("duplicate proposal key")
    return obj


def _proposal(text: str, assessment_id: str, numeric_ids: set[str]) -> tuple[dict[str, str], str]:
    if not text.strip():
        return {}, "VERIFICATION_REQUIRED"
    try:
        proposal = json.loads(text, object_pairs_hook=_unique_object) if len(text) <= 8192 else None
    except (ValueError, RecursionError):
        proposal = None
    if (
        not isinstance(proposal, dict)
        or proposal.keys() != {"schema", "assessmentId", "claims"}
        or proposal["schema"] != _PROPOSAL_SCHEMA
        or not _id(proposal["assessmentId"])
        or not isinstance(proposal["claims"], list)
    ):
        return {}, "CLAIM_NOT_COVERED"
    refs: dict[str, str] = {}
    for item in proposal["claims"]:
        if (
            not isinstance(item, dict)
            or item.keys() != {"targetId", "receiptId"}
            or not _id(item["targetId"])
            or item["targetId"] not in numeric_ids
            or item["targetId"] in refs
            or not _id(item["receiptId"])
            or item["receiptId"] in refs.values()
        ):
            return {}, "CLAIM_NOT_COVERED"
        refs[item["targetId"]] = item["receiptId"]
    if proposal["assessmentId"] != assessment_id:
        return {}, "RECEIPT_STALE"
    return refs, "VERIFICATION_REQUIRED"


def _missing(items: object) -> list[Json]:
    if not isinstance(items, list):
        return []
    return [
        {key: item[key] for key in ("key", "subject", "label")}
        for item in items
        if isinstance(item, dict) and all(_text(item.get(key)) for key in ("key", "subject", "label"))
    ]


def _has_evidence(evidence: object, target_id: str) -> bool:
    if not isinstance(evidence, list):
        return False
    checks: dict[str, Json] = {}
    for item in evidence:
        if not isinstance(item, dict) or not _text(item.get("checkId")) or item["checkId"] in checks:
            return False
        checks[item["checkId"]] = item
    engine_check, *other_checks = EVIDENCE_CHECK_IDS[target_id]
    engine = checks.get(engine_check)
    return (
        engine is not None
        and all(check in checks for check in other_checks)
        and all(_text(engine.get(key)) for key in ("sceneId", "engineId", "engineVersion"))
        and _revision(engine.get("sceneRevision"), minimum=0)
        and _sha256(engine.get("sceneDigest"))
    )


def _binding_error(
    receipt: Json, target: Json, assessment_id: str, run_id: str, problem_ref: Json
) -> str | None:
    if (
        receipt.get("schema") != RECEIPT_SCHEMA
        or not _id(receipt.get("receiptId"))
        or not _id(receipt.get("operationId"))
    ):
        return "CLAIM_NOT_COVERED"
    if (
        receipt.get("runId") != run_id
        or receipt.get("assessmentId") != assessment_id
        or _problem_ref(receipt.get("problemRef")) != problem_ref
        or not _sha256(target.get("basisDigest"))
        or receipt.get("basisDigest") != target["basisDigest"]
    ):
        return "RECEIPT_STALE"
    if receipt.get("targetId") != target["targetId"] or receipt.get("scope") != _ORIGINAL:
        return "CLAIM_NOT_COVERED"
    return None


def _receipt_claim(receipt: Json, target: Json) -> tuple[str, Json | None]:
    target_id = target["targetId"]
    status, code = receipt.get("status"), receipt.get("code")
    if status == "conflict" and code == "CLAIM_MISMATCH":
        return "CLAIM_MISMATCH", None
    if status != "verified" or code != "OK":
        return "VERIFICATION_REQUIRED", None
    if receipt.get("coverage") != [target_id] or not _has_evidence(receipt.get("evidence"), target_id):
        return "CLAIM_NOT_COVERED", None

    # Reconstruct the only claim the selected target can authorize, with no extra prose or fields.
    subject = ["A", "B"] if target_id == "common_vx" else "block"
    if target.get("quantityOrPredicate") != target_id or target.get("subject") != subject:
        return "CLAIM_NOT_COVERED", None
    claim = receipt.get("claim")
    value = claim.get("value") if isinstance(claim, dict) else None
    if not _text(value, 128) or re.fullmatch(r"[+-]?[0-9]+(?:\.[0-9]+)?", value) is None:
        return "CLAIM_MISMATCH", None
    expected: Json = {
        "kind": "quantity",
        "subject": subject,
        "quantity": target_id,
        "scope": dict(_ORIGINAL),
        "value": value,
        "unit": _UNITS[target_id],
    }
    for key in ("frame", "event"):
        if target.get(key) is not None:
            if not _text(target[key]):
                return "CLAIM_NOT_COVERED", None
            expected[key] = target[key]
    if claim != expected:
        return "CLAIM_MISMATCH", None

    # The repository also imports the replay projection; keep the shared digest import cycle-free.
    from physicsos_api.db.repository import canonical_digest

    if receipt.get("claimDigest") != canonical_digest(expected):
        return "CLAIM_MISMATCH", None
    return "OK", expected


def _quantity(
    target: Json,
    receipts: list[Json],
    receipt_id: str | None,
    absent_code: str,
    *,
    assessment_id: str,
    run_id: str,
    problem_ref: Json,
) -> tuple[str, Json | None]:
    # A current disagreement can only block publication, even when Pi omits failed references.
    if any(
        receipt.get("status") == "conflict"
        and receipt.get("code") == "EVIDENCE_DISAGREEMENT"
        and _binding_error(receipt, target, assessment_id, run_id, problem_ref) is None
        for receipt in receipts
    ):
        return "EVIDENCE_DISAGREEMENT", None
    if receipt_id is None:
        return absent_code, None
    matching = [receipt for receipt in receipts if receipt.get("receiptId") == receipt_id]
    if not matching:
        return "VERIFICATION_REQUIRED", None
    if len(matching) != 1:
        return "CLAIM_NOT_COVERED", None
    receipt = matching[0]
    if code := _binding_error(receipt, target, assessment_id, run_id, problem_ref):
        return code, None
    return _receipt_claim(receipt, target)


def _event(publication: Json, content: str) -> Json:
    return {"content": content, "problemRef": publication["problemRef"], "physicsContract": publication}


def make_event(
    assessment: Json, receipts: list[Json], draft_text: str, *, run_id: str, problem_ref: Json
) -> Json:
    """Return an assistant.message payload. The caller authorizes and loads receipts in its transaction."""
    ref = _problem_ref(problem_ref)
    assessment_id = assessment.get("assessmentId")
    claims: list[Json] = []
    publication: Json = {
        "schema": PUBLICATION_SCHEMA,
        "assessmentId": assessment_id if _id(assessment_id) else None,
        "problemRef": ref,
        "status": "withheld",
        "claims": claims,
    }
    if (
        assessment.get("schema") != ASSESSMENT_SCHEMA
        or assessment.get("scope") != _ORIGINAL
        or not _id(assessment_id)
        or not isinstance(targets := assessment.get("targets"), list)
    ):
        return _event(publication, _REASONS["UNSUPPORTED"])
    if (
        ref is None
        or not _id(run_id)
        or assessment.get("runId") != run_id
        or _problem_ref(assessment.get("problemRef")) != ref
    ):
        return _event(publication, _REASONS["RECEIPT_STALE"])
    publication["scope"] = dict(_ORIGINAL)
    targets_by_id: dict[str, Json] = {}
    for target in targets:
        if (
            not isinstance(target, dict)
            or not _id(target.get("targetId"))
            or target["targetId"] in targets_by_id
            or target.get("form") not in ("numeric", "expression", "predicate")
        ):
            return _event(publication, _REASONS["UNSUPPORTED"])
        targets_by_id[target["targetId"]] = target
    numeric_ids = {
        target_id
        for target_id, target in targets_by_id.items()
        if target_id in _UNITS and target.get("form") == "numeric"
    }
    refs, absent_code = _proposal(draft_text, assessment_id, numeric_ids)
    receipts = [receipt for receipt in receipts if isinstance(receipt, dict)]
    lines: list[str] = []
    for target_id, target in targets_by_id.items():
        label = target.get("label")
        if not _text(label):
            label = "所求结论"
        form, status = target.get("form"), target.get("status")
        row: Json = {"targetId": target_id, "form": form, "label": label}
        code = "UNSUPPORTED"
        if status == "needs_input":
            missing = _missing(target.get("missing"))
            reason = "、".join(item["label"] for item in missing) or "尚未确认的必要条件"
            row.update(status="needs_input", code="NEEDS_INPUT", missing=missing)
            lines.append(f"- {label}（待补条件）：请确认{reason}。")
        elif status == "conflict":
            code = "CONDITION_CONFLICT"
        elif status == "sufficient" and form == "expression" and target_id in FORMULAS:
            formula = FORMULAS[target_id]
            if target.get("formula") == formula:
                row.update(status="expression", code="FORMULA_ONLY", formula=formula)
                lines.append(f"- {label}（仅表达式，未核验数值）：{formula}。")
        elif status == "sufficient" and target_id in numeric_ids:
            receipt_id = refs.get(target_id)
            code, claim = _quantity(
                target,
                receipts,
                receipt_id,
                absent_code,
                assessment_id=assessment_id,
                run_id=run_id,
                problem_ref=ref,
            )
            if claim is not None:
                row.update(status="verified", code="OK", claim=claim, receiptId=receipt_id)
                frame = _FRAME_LABELS.get(claim.get("frame", ""), "")
                suffix = f"（{frame}）" if frame else ""
                lines.append(
                    f"- {label}（原题第 {ref['revision']} 版仿真回执）："
                    f"{claim['value']} {claim['unit']}{suffix}。"
                )
        if "status" not in row:
            if code in ("CONDITION_CONFLICT", "EVIDENCE_DISAGREEMENT", "CLAIM_MISMATCH"):
                row_status = "conflict"
            elif code == "UNSUPPORTED":
                row_status = "unsupported"
            else:
                row_status = "unverified"
            row.update(status=row_status, code=code)
            lines.append(f"- {label}：{_REASONS[code]}")
        claims.append(row)
    published = sum(row["status"] in ("verified", "expression") for row in claims)
    if published:
        publication["status"] = "published" if published == len(claims) else "partial"
    return _event(publication, "\n".join(lines) or _REASONS["UNSUPPORTED"])


def stale_event(payload: Json) -> Json:
    """Rebuild an old publication without any claim, prose, or badge from the old version."""
    old = payload.get("physicsContract")
    if not isinstance(old, dict) or old.get("schema") != PUBLICATION_SCHEMA:
        old = {}
    assessment_id = old.get("assessmentId")
    publication: Json = {
        "schema": PUBLICATION_SCHEMA,
        "assessmentId": assessment_id if _id(assessment_id) else None,
        "problemRef": _problem_ref(payload.get("problemRef")) or _problem_ref(old.get("problemRef")),
        "status": "stale",
        "stale": True,
        "claims": [],
    }
    return _event(publication, "这条回复对应的题目版本或条件已变更，已隐藏旧结论。")
