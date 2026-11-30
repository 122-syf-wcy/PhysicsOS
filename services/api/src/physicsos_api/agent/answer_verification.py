"""Bind scalar claims in a tutor answer to an authenticated physics solve receipt.

Only the server-owned tool artifact (or the direct compute client) is an input.
Model messages, citations and specialist verdicts are never evidence here.
"""

from __future__ import annotations

import hashlib
import math
import re
from dataclasses import dataclass
from typing import Any

from physicsos_api.agent_os.physics_sandbox import UNIT_DIMENSIONS

Json = dict[str, Any]


def question_text(text: str) -> str:
    return re.sub(r"^/verify(?=\s|$)", "", text.strip(), count=1, flags=re.I).strip()


def question_digest(text: str) -> str:
    return hashlib.sha256(question_text(text).encode()).hexdigest()


# Mirror physics-core/deriveVerificationLevel; the transport projects top-level
# checks down to id/passed while each quantity retains the actual check types.
_FAMILY = dict.fromkeys(
    ("schema", "dimension", "constraint", "boundary", "trajectory", "continuity", "semantic", "rule"),
    "RULE_VERIFIED",
) | {
    "numerical": "NUMERIC_VERIFIED",
    "symbolic": "SYMBOLIC_VERIFIED",
    "conservation": "CONSERVATION_VERIFIED",
}


def _proof(row: Json, receipt: Json, checks: set[str]) -> Json | None:
    p = row.get("provenance")
    if not isinstance(p, dict):
        return None
    engine = p.get("engineId")
    scene = receipt.get("scene") or {}
    if (
        not isinstance(engine, str)
        or not re.fullmatch(r"engine-[\w.-]+", engine, re.ASCII)
        or p.get("verifierId") not in ("physics-verifier", f"{engine}:verifier")
        or not isinstance(p.get("engineVersion"), str)
        or not p["engineVersion"].strip()
        or scene.get("engineId", engine) != engine
        or type(p.get("sceneRevision")) is not int
        or (p.get("sceneId"), p["sceneRevision"]) != (receipt["sceneId"], receipt["revision"])
    ):
        return None
    evidence = p.get("evidence")
    if not isinstance(evidence, list) or not evidence:
        return None
    families, ids = set(), set()
    for check in evidence:
        if not isinstance(check, dict) or check.get("passed") is not True:
            return None
        kind = check.get("type", check.get("kind"))
        check_id = check.get("id")
        if (
            not isinstance(kind, str)
            or kind not in _FAMILY
            or not isinstance(check_id, str)
            or check_id not in checks
        ):
            return None
        families.add(_FAMILY[kind])
        ids.add(check_id)
    strong = families - {"RULE_VERIFIED"}
    level = "STRONGLY_VERIFIED" if len(strong) > 1 else next(iter(strong), "RULE_VERIFIED")
    if p.get("verificationLevel") != level or receipt["verification"].get("level", level) != level:
        return None
    return dict(
        source="physics_solve_question",
        sceneId=p["sceneId"],
        sceneRevision=p["sceneRevision"],
        engineId=engine,
        engineVersion=p["engineVersion"],
        verifierId=p["verifierId"],
        verificationLevel=level,
        checkIds=sorted(ids),
    )


def _scene_matches(scene: object, scene_id: str, revision: int) -> bool:
    return (
        isinstance(scene, dict)
        and scene.get("id", scene.get("sceneId")) == scene_id
        and type(scene.get("revision")) is int
        and scene["revision"] == revision
    )


def _rows(receipt: object, current_scene: object) -> tuple[list[Json], list[Json]]:
    if not isinstance(receipt, dict) or receipt.get("status") != "solved":
        return [], []
    scene_id, rev = receipt.get("sceneId"), receipt.get("revision")
    if not isinstance(scene_id, str) or not scene_id.strip() or type(rev) is not int or rev < 0:
        return [], []
    for scene in (current_scene, receipt.get("scene"), receipt.get("sceneSnapshot")):
        if scene is not None and not _scene_matches(scene, scene_id, rev):
            return [], []
    verdict = receipt.get("verification")
    if (
        not isinstance(verdict, dict)
        or verdict.get("status") not in ("passed", "passed_with_warnings")
        or verdict.get("errors") != []
        or not isinstance(verdict.get("checks"), list)
    ):
        return [], []
    checks = set()
    for check in verdict["checks"]:
        if (
            not isinstance(check, dict)
            or check.get("passed") is not True
            or not isinstance(check.get("id"), str)
            or not check["id"].strip()
        ):
            return [], []
        checks.add(check["id"])
    raw = receipt.get("answers")
    if not checks or not isinstance(raw, list) or not 0 < len(raw) <= 128:
        return [], []
    targets: list[Json] = []
    seen: set[str] = set()
    for row in raw:
        if (
            not isinstance(row, dict)
            or not all(isinstance(row.get(k), str) for k in ("key", "label", "symbol", "unit"))
            or not isinstance(row.get("value"), str | int | float)
            or isinstance(row["value"], bool)
            or not row["key"]
            or row["key"] in seen
        ):
            return [], []
        seen.add(row["key"])
        targets.append({**row, "proof": _proof(row, receipt, checks)})
    knowns = receipt.get("knowns", [])
    return targets, [
        k for k in knowns if isinstance(k, dict) and isinstance(k.get("unit"), str)
    ] if isinstance(knowns, list) else []


_SUP = str.maketrans("⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻", "0123456789+-")
_SUB = str.maketrans("₀₁₂₃₄₅₆₇₈₉", "0123456789")
_LATEX = {
    "approx": "≈",
    "simeq": "≈",
    "times": "×",
    "cdot": "·",
    "circ": "°",
    "mu": "μ",
    "Omega": "Ω",
    "theta": "θ",
    "alpha": "α",
    "beta": "β",
    "lambda": "λ",
    "Delta": "Δ",
    "omega": "ω",
    "pi": "π",
    "leq": "≤",
    "geq": "≥",
    "neq": "≠",
}


def _plain(text: str) -> str:
    text = text.translate(_SUB).replace("−", "-").replace("－", "-").replace("＋", "+").replace("＝", "=")
    text = re.sub(r"[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+", lambda m: "^" + m[0].translate(_SUP), text)
    text = re.sub(r"\\([A-Za-z]+)", lambda m: _LATEX.get(m[1], m[0]), text)
    text = re.sub(r"\\(?:[()[\]]|[,;! ])|\$|\*\*|`", " ", text)
    text = re.sub(r"([_^])\s*\{([^{}\n]{1,16})\}", r"\1\2", text)
    for _ in range(2):  # common wrappers such as \boxed{\mathrm{...}}
        text = re.sub(r"\\(?:mathrm|text|operatorname|boxed)\s*\{([^{}\n]*)\}", r" \1 ", text)
    text = re.sub(r"\\(?:d?frac)\{([^{}\n]+)\}\{([^{}\n]+)\}", r"\1/\2", text)
    return re.sub(r"\^\s*°", "°", text)


_NUMBER = r"[+-]?\s*(?:\d+(?:\.\d+)?|\.\d+)(?:(?:[eE]\s*[+-]?\d+)|(?:\s*[×x]\s*10\s*\^\s*[+-]?\d+))?"
_NUM_RE = re.compile(r"(?<![A-Za-z_0-9.^+\-])(?P<value>" + _NUMBER + r")")
_CN_UNIT = {
    "千米": "km",
    "公里": "km",
    "厘米": "cm",
    "毫米": "mm",
    "米": "m",
    "千克": "kg",
    "公斤": "kg",
    "克": "g",
    "毫秒": "ms",
    "秒": "s",
    "小时": "h",
    "分钟": "min",
    "牛顿": "N",
    "牛": "N",
    "焦耳": "J",
    "焦": "J",
    "伏特": "V",
    "伏": "V",
    "安培": "A",
    "欧姆": "Ω",
    "赫兹": "Hz",
    "度": "deg",
    "个": "个",
}
_WORD = r"(?:[A-Za-zμµΩ°%]+|" + "|".join(_CN_UNIT) + r")"
_FACTOR = _WORD + r"(?:\s*\^\s*[+-]?\d+)?"
_UNIT_RE = re.compile(
    r"[ \t]*(?P<unit>"
    + _FACTOR
    + r"(?:(?:[ \t]*[/·⋅*每][ \t]*"
    + _FACTOR
    + r")|(?:[ \t]+"
    + _WORD
    + r"\s*\^\s*[+-]?\d+))*)"
)
_PREFIX = {
    "k": 1e3,
    "M": 1e6,
    "G": 1e9,
    "d": 0.1,
    "c": 0.01,
    "m": 0.001,
    "μ": 1e-6,
    "u": 1e-6,
    "n": 1e-9,
    "p": 1e-12,
}


def _unit(raw: str) -> tuple[tuple[int, ...], float] | None:
    u = raw.replace("µ", "μ").replace("Ω", "Ohm").replace("·", "*").replace("⋅", "*").replace("每", "/")
    for word, symbol in _CN_UNIT.items():
        u = u.replace(word, symbol)
    u = re.sub(r"\s*([*/^])\s*", r"\1", u.strip())
    u = re.sub(r"\s+", "*", u)
    # Keep angles and counts distinct from pure ratios. Degrees and radians have different scales.
    if u in ("", "1", "%", "°", "deg", "rad", "个"):
        return (0, 0, 0, 0, int(u in ("°", "deg", "rad")), int(u == "个")), {
            "%": 0.01,
            "°": math.pi / 180,
            "deg": math.pi / 180,
        }.get(u, 1.0)
    dims = [0, 0, 0, 0, 0, 0]
    scale, direction = 1.0, 1
    for token in re.split(r"([*/])", u):
        if token in ("*", "/"):
            direction = -1 if token == "/" else 1
            continue
        term = re.fullmatch(r"([a-zA-Zμ]+)(?:\^([+-]?\d{1,2}))?", token)
        if not term:
            return None
        name, power = term[1], direction * int(term[2] or 1)
        if abs(power) > 6:
            return None
        factor = 1.0
        if name not in UNIT_DIMENSIONS and name not in ("g", "h", "min") and name[0] in _PREFIX:
            factor, name = _PREFIX[name[0]], name[1:]
            if name == "kg":
                return None
        if name == "g":
            factor, name = factor / 1000, "kg"
        elif name in ("h", "min"):
            factor, name = factor * (3600 if name == "h" else 60), "s"
        dim = UNIT_DIMENSIONS.get(name)
        if dim is None or name in ("1", "rad", "deg"):
            return None
        for i, exponent in enumerate(dim):
            dims[i] += exponent * power
        scale *= factor**power
    return tuple(dims), scale


def _numeric(text: object) -> float | None:
    if not isinstance(text, str | int | float) or isinstance(text, bool):
        return None
    token = _plain(str(text)).strip()
    if not re.fullmatch(_NUMBER, token):
        return None
    token = re.sub(r"[×x]10\^", "e", re.sub(r"\s+", "", token))
    number = float(token)
    return number if math.isfinite(number) else None


@dataclass(frozen=True)
class Scalar:
    value: str
    unit: str
    prefix: str
    expression: bool


_DELIM = re.compile(r"[。；;，,！!?？\n]")
_LINK = re.compile(r"(?:\s|大小|的值|数值|大约|约为|等于|为|约|是|取|[=≈:：()（）])+$")
_CONCLUSION = re.compile(r"(?:答|答案|结果|结论|所以|因此|故|最终|为|是|约|得|等于|[\s:：=≈()（）])*\Z")
_AFTER_COLLISION = r"(?:碰撞|相撞|相碰|正碰|碰)(?:之)?后"
_TWO_BODIES = r"两(?:个)?(?:球|小球|车|小车|物体|物块)"
_COMMON_VELOCITY_LHS = re.compile(
    rf"(?:(?:{_AFTER_COLLISION}(?:的?{_TWO_BODIES})?|{_TWO_BODIES}(?:{_AFTER_COLLISION})?)的?)?共同速度"
)
_COMMON_VELOCITY_QUESTION = re.compile(
    r"共同速度|一起运动的速度|\bcommon (?:velocity|speed)\b", re.I
)
_COLLISION = re.compile(r"碰撞|相撞|相碰|正碰|碰后|[粘黏]在一起|\bcollision\b", re.I)
_STICKS_TOGETHER = re.compile(r"完全非弹性|[粘黏]在一起|\bperfectly inelastic\b", re.I)
_POST_COLLISION_VELOCITY = re.compile(
    rf"{_AFTER_COLLISION}[^。；！？\n]{{0,24}}(?:速度|速率)|\b(?:velocity|speed) after (?:the )?collision\b",
    re.I,
)


def is_collision_velocity_question(question: str) -> bool:
    """Publication scope only; this does not parse conditions or confer evidence."""
    return bool(
        _COLLISION.search(question)
        and (
            _COMMON_VELOCITY_QUESTION.search(question)
            or (_STICKS_TOGETHER.search(question) and _POST_COLLISION_VELOCITY.search(question))
        )
    )


def _scalars(text: str) -> list[Scalar]:
    text = _plain(text)
    scalars = []
    end = 0
    for m in _NUM_RE.finditer(text):
        if m.start() < end:
            continue
        raw = m["value"].strip()
        unit = _UNIT_RE.match(text, m.end())
        end = unit.end() if unit else m.end()
        before = _DELIM.split(text[max(0, m.start() - 128) : m.start()])[-1].strip()
        after = text[end:].lstrip()
        if not unit and not before and re.match(r"[.)）、]", after):  # numbered list, not a result
            continue
        relation = re.search(r"(?:[<>≤≥≠~～]|或者?|至|到)\s*$", before)
        if not unit and not (_CONCLUSION.fullmatch(before) or _LINK.search(before) or relation):
            continue
        expr = bool(relation) or after.startswith(("/", "*", "×", "·", "^", "+", "±", "~", "～", "至", "或"))
        if unit:
            # Never verify just a prefix of an unparsed unit, e.g. m/s2 or m/s kg.
            next_unit = _UNIT_RE.match(text, end)
            if text[end : end + 1].isdigit() or (
                next_unit is not None and _unit(next_unit["unit"]) is not None
            ):
                expr = True
        scalars.append(Scalar(raw, unit["unit"].strip() if unit else "", before, expr))
    return scalars


def _matches_common_velocity(lhs: str, row: Json) -> bool:
    # Match the full quantity phrase, not a Chinese label suffix or a bare symbol after
    # a different named quantity (e.g. “两球的速度差 v”).
    lhs = re.sub(r"^(?:(?:因此|所以|故|可得|得到|可知|则|求得|此时|最终|最后)\s*)+", "", lhs)
    lhs = re.sub(r"\s+", "", lhs)
    if _COMMON_VELOCITY_LHS.fullmatch(lhs):
        return True
    for alias in (row["key"], _plain(row["symbol"]).strip()):
        if alias and lhs.endswith(alias):
            subject = lhs[:-len(alias)].removesuffix("(").removesuffix("（")
            if not subject or _COMMON_VELOCITY_LHS.fullmatch(subject):
                return True
    return False


def _matches(lhs: str, row: Json) -> bool:
    if row.get("key") == "common_velocity" and isinstance(row.get("symbol"), str):
        return _matches_common_velocity(lhs, row)
    for key in ("label", "symbol", "key"):
        name = row.get(key)
        if not isinstance(name, str) or not name.strip():
            continue
        alias = _plain(name).strip()
        # Explicit subscript and the conventional printed ASCII form v1 denote the same identifier.
        match = re.search(re.escape(re.sub(r"_(?=\d)", "", alias)) + r"$", re.sub(r"_(?=\d)", "", lhs))
        if match is None:
            continue
        prefix = lhs[: match.start()]
        if alias[0].isascii() and prefix and re.match(r"[A-Za-z0-9_]", prefix[-1]):
            continue
        if not alias[0].isascii() and prefix and re.match(r"[\u3400-\u9fff]", prefix[-1]):
            if not re.search(r"(?:因此|所以|故|可得|得到|可知|则|求得|此时|最终|最后)$", prefix):
                continue  # e.g. a speed label must not match the suffix of acceleration
        return True
    return False


def _bind(s: Scalar, targets: list[Json], knowns: list[Json]) -> tuple[Json | None, bool]:
    lhs = _LINK.sub("", s.prefix).rstrip()
    if _CONCLUSION.fullmatch(s.prefix) and len(targets) == 1:
        return targets[0], False
    # A short symbolic equality chain (a = F/m = ...) can keep its original LHS.
    parts = re.split(r"[=≈]", lhs)
    if len(parts) > 1 and all(re.fullmatch(r"[A-Za-zα-ωΑ-Ω_0-9*/·^() +\-]+", p) for p in parts[1:]):
        lhs = parts[0].strip()
    hits = [(r, False) for r in targets if _matches(lhs, r)] + [(k, True) for k in knowns if _matches(lhs, k)]
    return hits[0] if len(hits) == 1 else (None, False)


def _compare(s: Scalar, row: Json) -> str:
    actual, expected = _numeric(s.value), _numeric(row.get("value"))
    stated, standard = _unit(s.unit), _unit(_plain(row["unit"]))
    if s.expression or None in (actual, expected, stated, standard):
        return "unverified"
    assert actual is not None and expected is not None and stated is not None and standard is not None
    if not s.unit and any(standard[0]):
        return "unverified"
    if stated[0] != standard[0]:
        return "conflict"
    # No fixed absolute tolerance: opposite elementary charges must never compare equal.
    a, b = actual * stated[1], expected * standard[1]
    if not math.isfinite(a) or not math.isfinite(b):
        return "unverified"
    return "verified" if math.isclose(a, b, rel_tol=5e-6, abs_tol=0.0) else "conflict"


def assess_answer(
    draft: str, receipt: object, current_scene: object = None, *, question: str = ""
) -> tuple[Json, bool]:
    targets, knowns = _rows(receipt, current_scene)
    missing_given = False
    if targets and isinstance(receipt, dict) and isinstance(receipt.get("knowns"), list):
        # A solver may have verified a default scene after parsing only part of a stem.
        for s in _scalars(question):
            if not s.unit or _unit(s.unit) is None:
                continue
            named_given, _ = _bind(s, [], knowns)
            candidates = [named_given] if named_given else knowns
            if not any(_compare(s, k) == "verified" for k in candidates):
                targets, knowns, missing_given = [], [], True
                break
    claims: list[Json] = []
    seen = set()
    complete = bool(targets) and all(row["proof"] for row in targets)
    for s in _scalars(draft):
        row, given = _bind(s, targets, knowns)
        claim: Json = dict(status="unverified", claimedValue=s.value, claimedUnit=s.unit)
        if row is not None:
            status = _compare(s, row)
            if given and status == "verified":
                continue  # restating a known input earns no verification credit
            if not given:
                seen.add(row["key"])
                claim.update(key=row["key"], label=row["label"], symbol=row["symbol"])
                if row["proof"]:
                    claim.update(
                        row["proof"], expectedValue=str(row["value"]), expectedUnit=row["unit"], status=status
                    )
        claims.append(claim)
    if seen:
        for row in targets:
            if row["key"] not in seen and _numeric(row.get("value")) is not None:
                claims.append(
                    dict(status="unverified", key=row["key"], label=row["label"], symbol=row["symbol"])
                )
    statuses = {c["status"] for c in claims}
    if "conflict" in statuses:
        status, note = "conflict", "回答中的数值或单位与本题物理引擎回执冲突。"
    elif complete and statuses == {"verified"}:
        status, note = "verified", f"已按本题物理引擎回执逐项核对 {len(claims)} 项数值及单位。"
    else:
        status = "unverified"
        note = "缺少足以逐项核对回答数值及单位的本题物理回执。" if claims else "没有可独立核验的定量结论。"
        if missing_given:
            note = "物理场景的已知量未覆盖题目中的数值，不能用该场景核验结论。"
    return dict(
        status=status,
        passed=status == "verified",
        note=note,
        warnings=[] if status == "verified" or not claims else [note],
        claims=claims,
    ), complete


_PUBLIC_VERIFICATION_FIELDS = (
    "id", "role", "label", "status", "passed", "note", "warnings",
    "engineCallStatus", "durationMs", "modelReview",
)
_PUBLIC_CLAIM_FIELDS = ("status", "key", "label", "symbol")
_PUBLIC_PROOF_FIELDS = (
    "expectedValue", "expectedUnit", "source", "sceneId", "sceneRevision", "engineId", "engineVersion",
    "verifierId", "verificationLevel", "checkIds",
)


def public_verification(verification: Json) -> Json:
    """Publish status and engine evidence, never the draft's value or unit."""
    claims = []
    for claim in verification["claims"]:
        fields: tuple[str, ...] = _PUBLIC_CLAIM_FIELDS
        if claim["status"] in {"verified", "conflict"}:
            fields += _PUBLIC_PROOF_FIELDS
        claims.append({key: claim[key] for key in fields if key in claim})
    return {**{key: verification[key] for key in _PUBLIC_VERIFICATION_FIELDS if key in verification},
            "claims": claims}


def final_after_check(draft: str, verification: Json, *, strict: bool = False) -> str:
    if verification["status"] == "conflict":
        lines = dict.fromkeys(
            "- {} = {} {}".format(
                c["label"] or c["symbol"] or c["key"], c["expectedValue"], c["expectedUnit"]
            ).rstrip()
            for c in verification["claims"]
            if c["status"] in ("verified", "conflict")
        )
        return "物理核验发现冲突，不能采用草稿的结论。本题对应场景版本的引擎结果为：\n" + "\n".join(lines)
    if verification["status"] == "unverified":
        notice = "独立物理核验：未核验。" + verification["note"]
        if strict:
            return notice + "暂不发布数值结论，请核对或补充原题条件后重试。"
        dimensioned = any(c.get("claimedUnit") for c in verification["claims"])
        self_report = re.search(r"\bPASS\b|(?:核验|验证|审校)通过", draft, re.I) is not None
        if dimensioned or self_report:
            return draft + "\n\n" + notice
    return draft
