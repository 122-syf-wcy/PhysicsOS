"""Independent M1 check of the common velocity in a perfectly inelastic collision.

The input is a private snapshot from the problem ledger, not a tool argument or
a generic (single-body) fact bundle. The rules here do not authorize animation.
"""

from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass
from decimal import Decimal, localcontext
from fractions import Fraction
from typing import Any, Literal, TypedDict

from physicsos_api.conversations.attachments import MAX_EXTRACTED_TEXT_CHARS
from physicsos_api.conversations.problem_facts import (
    _EXPLORE,
    _IMAGE_CUE,
    _NON_STEM,
    _digest,
    _Evidence,
    _needs_transcription,
    _normalized,
    _source_ref,
    _str_field,
)
from physicsos_api.physics.client import PhysicsRejected, PhysicsRuntimeClient, PhysicsUnavailable

Json = dict[str, Any]
FailureCode = Literal[
    "CONDITIONS_UNCONFIRMED",
    "UNSUPPORTED_PROBLEM",
    "ENGINE_UNAVAILABLE",
    "ENGINE_EVIDENCE_INCOMPLETE",
    "ENGINE_RESULT_MISMATCH",
]
_VERIFIER = "collision-verifier/1"
_ENGINE_ID = "engine-collision"
_BODY_IDS = ("body_a", "body_b")


class CollisionQuantity(TypedDict):
    quantity: Literal["common_velocity"]
    value: str
    unit: Literal["m/s"]


class CollisionEvidence(TypedDict):
    schemaVersion: Literal["collision-evidence/1"]
    problemRef: Json
    factsDigest: str
    facts: Json
    factSources: dict[str, list[Json]]
    operationId: str
    sceneId: str
    sceneRevision: int
    sceneDigest: str
    engineId: str
    engineVersion: str
    impactTimeSeconds: float
    verifierVersion: str
    quantity: Literal["common_velocity"]
    expected: str
    observed: dict[str, str]
    unit: Literal["m/s"]
    status: Literal["verified"]


class CollisionVerificationResult(TypedDict):
    status: Literal["verified", "needs_input", "conflict", "unverified"]
    code: Literal["OK"] | FailureCode
    receiptId: str | None
    quantities: list[CollisionQuantity]
    evidence: CollisionEvidence | None


class CollisionInputError(ValueError):
    def __init__(self, code: FailureCode = "CONDITIONS_UNCONFIRMED") -> None:
        self.code = code
        super().__init__(code)


def _decimal(value: Fraction) -> str:
    # SI conversions use exact ratios. Only the wire/display representation needs rounding.
    with localcontext() as ctx:
        ctx.prec = 34
        text = format(Decimal(value.numerator) / Decimal(value.denominator), "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


@dataclass(frozen=True)
class CollisionFacts:
    problem_ref: Json
    mass_a: Fraction
    mass_b: Fraction
    velocity_a: Fraction
    velocity_b: Fraction
    sources: dict[str, list[Json]]

    def conditions(self) -> Json:
        return {
            "kind": "collision_1d_inelastic",
            "axis": "right_positive",
            "massAKg": _decimal(self.mass_a),
            "massBKg": _decimal(self.mass_b),
            "velocityAMps": _decimal(self.velocity_a),
            "velocityBMps": _decimal(self.velocity_b),
        }


_NAME = r"(?:小球|小车|物块|滑块|物体|木块|球|车|块)"


def _body(label: str) -> str:
    return rf"(?:{_NAME}\s*)?{label}(?:\s*{_NAME})?(?![A-Za-z0-9_])"


_A, _B = _body("A"), _body("B")
_LABEL = _body(r"(?P<label>[AB])")
_GROUP = r"两(?:个|辆|块|颗)?(?:小?球|小?车|物体|物块|滑块|木块)"
_NAMED_PAIR = rf"{_A}\s*(?:与|和|及|、)\s*{_B}"
_PAIR = rf"(?:{_GROUP}\s*{_NAMED_PAIR}|{_NAMED_PAIR}(?:\s*{_GROUP})?|{_GROUP}|二者|两者|它们)"
_HORIZONTAL = r"水平(?:面|地面|桌面|轨道|冰面)"
_SMOOTH = rf"(?:光滑|无摩擦)(?:的)?\s*{_HORIZONTAL}"
_PERFECT = r"完全非弹性(?:的)?(?:碰撞|正碰)"
_STUCK = r"(?:粘|黏)在一起(?:共同运动)?|(?:粘|黏)为一体(?:共同运动)?"
_AFTER = r"(?:(?:发生)?碰撞后|碰后|相碰后|相撞后)"
_STICK = rf"(?:(?:{_PAIR}\s*)?{_AFTER}\s*(?:{_PAIR}\s*)?(?:{_STUCK}))"
_TARGET = (
    rf"(?:请)?(?:(?:试求|求出|求|问|计算|确定)\s*)?(?:{_PAIR}\s*)?(?:{_AFTER}\s*)?"
    rf"(?:{_PAIR}\s*)?(?:的)?\s*(?:共同速度|共同运动的速度|一起运动的速度|碰后速度)"
    r"(?:是多少|为多少|多少)?"
)
_TOPIC = re.compile(rf"{_PERFECT}|{_STICK}")
_COLLISION = re.compile(r"碰撞|碰后|相撞|相碰|正碰")
_LINE = re.compile(rf"{_HORIZONTAL}|一维|同一直线|正碰")
_OUTSIDE = re.compile(
    r"斜碰|斜向|非一维|二维|三维|非同一直线|粗糙|斜面|动画|仿真|演示|弹簧|滑轮|爆炸|反弹|"
    r"不(?:再)?(?:粘|黏)在一起|(?<!完全非)(?<!完全非的)弹性(?:的)?(?:碰撞|正碰)|"
    r"三(?:个|辆|块|颗)?(?:小?球|小?车|物体|物块)|(?:求|计算).{0,20}(?:动能|能量损失)"
)
_HYPOTHETICAL = re.compile(r"如果|假如|假设|假定|假若|倘若|是否|会不会|能否|并非|不是|不一定|可能")
_SEP = re.compile(r"([,。;!?\n]|\.(?![0-9]))")


def _answer_block(text: str) -> re.Match[str] | None:
    # Unlike the generic extractor, a leading A、B can be a bound pair declaration.
    return next((m for m in _NON_STEM.finditer(text) if m[0].endswith((":", "："))), None)


def _stem_text(text: str) -> str:
    if end := _answer_block(text):
        cut = end.start()
        # The separator belongs to the stem; dropping a question mark could create a given.
        text = text[: cut + (text[cut] in "\n。；;？?")]
    text = unicodedata.normalize("NFKC", _normalized(text))
    text = re.sub(r"^\s*(?:/verify\s+|(?:原题|题目|题干|新题)\s*:\s*)", "", text, count=1)
    # A comma here belongs to the sticking assertion, not a new time context.
    return re.sub(rf"({_AFTER})\s*,\s*(?=(?:{_PAIR}\s*)?(?:{_STUCK}))", r"\1", text)


def is_collision_candidate(stem: str) -> bool:
    """Admission hint for a typed stem, not a fact lock or an authorization check."""
    text = _stem_text(stem)
    return bool(
        _TOPIC.search(text)
        and _LINE.search(text)
        and not _OUTSIDE.search(text)
        and not _HYPOTHETICAL.search(text)
    )


_NUMBER = r"[+-]?\s*(?:[0-9]{1,18}(?:\.[0-9]{1,18})?|\.[0-9]{1,18})"
_MASS_UNITS: dict[str, int | Fraction] = {
    "kg": 1,
    "千克": 1,
    "公斤": 1,
    "g": Fraction(1, 1000),
    "克": Fraction(1, 1000),
}
_SPEED_UNITS: dict[str, int | Fraction] = {
    "m/s": 1,
    "米/秒": 1,
    "米每秒": 1,
    "km/h": Fraction(5, 18),
    "千米每小时": Fraction(5, 18),
    "公里/小时": Fraction(5, 18),
}
_MASS_VALUE = rf"(?P<number>{_NUMBER})\s*(?P<unit>{'|'.join(_MASS_UNITS)})"
_DIRECTION = r"(?:水平)?(?:朝|向)(?P<direction>[左右])(?:方)?"
_SPEED_VALUE = rf"(?P<number>{_NUMBER})\s*(?P<unit>{'|'.join(_SPEED_UNITS)})"
_SPEED_FORMS = (
    re.compile(rf"(?:以\s*)?{_SPEED_VALUE}\s*(?:的速度\s*)?(?:{_DIRECTION}\s*(?:运动|行驶|滑行)?)?"),
    re.compile(rf"{_DIRECTION}\s*(?:以\s*)?{_SPEED_VALUE}(?:\s*(?:运动|行驶|滑行))?"),
)
_VELOCITY_FIELD = r"(?:(?:初速度|初始速度|速度|初速率|速率)(?:的?大小)?)"
_FIELD = re.compile(
    rf"(?P<stage>碰前|碰撞前|初始时)?\s*{_LABEL}\s*(?:的\s*)?"
    rf"(?P<field>质量|{_VELOCITY_FIELD})\s*(?P<rhs>.+)"
)
_SYMBOL = re.compile(r"(?P<field>[muv])_?(?P<label>[AB])\s*[=:]\s*(?P<rhs>.+)")
_PAIRED_FIELD = re.compile(
    rf"(?:{_GROUP}\s*)?{_NAMED_PAIR}\s*(?:{_GROUP}\s*)?(?:的\s*)?"
    rf"(?P<field>质量|{_VELOCITY_FIELD})\s*分别(?:为|是|等于)\s*(?P<a>.+?)\s*(?:、|和|与)\s*(?P<b>.+)"
)
_MOTION = re.compile(
    rf"(?P<stage>碰前|碰撞前)?\s*{_LABEL}\s*(?P<rhs>以.+|(?:水平)?(?:向|朝).+|"
    r"(?:(?:初始|开始)时?\s*)?(?:处于|为)?\s*静止(?:状态)?)"
)
_AXIS = re.compile(r"(?:规定|取|设|以)?\s*(?:水平)?(?:向|朝)?\s*([左右])(?:方)?\s*(?:为|是)\s*正(?:方向)?")
_STICK_ASSERTION = rf"{_STICK}|(?:{_PAIR}\s*)?(?:发生)?\s*{_PERFECT}"
_CONTACT = rf"(?:{_PAIR}\s*)?(?:(?:发生)?(?:一维)?(?:碰撞|正碰)|相碰|相撞)"
_EVENT = re.compile(rf"{_STICK_ASSERTION}|{_CONTACT}")
_SETUP = (
    ("surface", "horizontal_frictionless", rf"(?:在)?\s*{_SMOOTH}\s*(?:上)?(?:\s*(?:有|放着)\s*{_PAIR})?"),
    ("order", "a_left", rf"{_A}\s*(?:位于|在|处于)\s*{_B}\s*(?:的)?\s*左(?:侧|边|方)"),
    ("order", "a_left", rf"{_B}\s*(?:位于|在|处于)\s*{_A}\s*(?:的)?\s*右(?:侧|边|方)"),
    ("order", "b_left", rf"{_A}\s*(?:位于|在|处于)\s*{_B}\s*(?:的)?\s*右(?:侧|边|方)"),
    ("order", "b_left", rf"{_B}\s*(?:位于|在|处于)\s*{_A}\s*(?:的)?\s*左(?:侧|边|方)"),
    ("stick", "stuck", _STICK_ASSERTION),
    ("relation", "head_on", rf"(?:{_PAIR}\s*)?相向(?:而行|运动)"),
)
_CONTEXT = (
    rf"(?:有)?\s*{_PAIR}|"
    rf"(?:{_PAIR}\s*)?(?:在|沿(?:着)?)同一直线上运动|"
    rf"{_CONTACT}|"
    r"(?:已知|条件|如图|见图|如图所示|如图中所示)\s*:?|(?:忽略|不计)空气阻力"
)
_CHANGE = re.compile(r"(?:改为|改成|更正为|修正为|应为|应是|而是|现在为)")
_CORRECTION_FIELD = re.compile(
    rf"(?P<descriptor>{_LABEL}\s*(?:的\s*)?(?:质量|初速度|初始速度))"
    r"\s*(?:(?:由|从|原来(?:为)?|原为|不是|[=:])\s*(?P<old>.+))?"
)
_TEACHER_TRANSCRIPTION_SOURCES = (
    None,
    "teacher",
    "main_assistant",
    "private_transcription",
    "teacher_transcription",
)
_MISSING = "unconfirmed"


@dataclass(frozen=True)
class _Speed:
    value: Fraction
    sign_written: bool = False
    direction: int | None = None
    magnitude: bool = False

    def rightward(self, axis: int | None) -> Fraction:
        if self.magnitude and self.value < 0:
            raise CollisionInputError()
        if self.direction is not None:
            if (
                not self.magnitude
                and self.sign_written
                and self.value
                and (self.value > 0) != (self.direction == (axis or 1))
            ):
                raise CollisionInputError()
            return abs(self.value) * self.direction
        if self.value and (axis is None or self.magnitude):
            raise CollisionInputError()
        return self.value * (axis or 1)


Value = str | int | Fraction | _Speed
Clause = tuple[str, Value]
Facts = dict[str, list[tuple[Value, _Evidence]]]


def _quantity(field: str, rhs: str) -> Value:
    rhs = rhs.strip()
    if rhs in {"未知", "待确认", "未给出", "未注明"}:
        return _MISSING
    if field == "质量" or field == "m":
        if match := re.fullmatch(_MASS_VALUE, rhs):
            value = Fraction(re.sub(r"\s+", "", match["number"])) * _MASS_UNITS[match["unit"]]
            if value > 0:
                return value
        raise CollisionInputError()
    if re.fullmatch(r"零|0|(?:(?:初始|开始)时?\s*)?(?:处于|为)?\s*静止(?:状态)?", rhs):
        return _Speed(Fraction(0))
    for form in _SPEED_FORMS:
        if match := form.fullmatch(rhs):
            number = re.sub(r"\s+", "", match["number"])
            return _Speed(
                Fraction(number) * _SPEED_UNITS[match["unit"]],
                number.startswith(("+", "-")),
                {"左": -1, "右": 1}.get(match["direction"]),
                "速率" in field or "大小" in field,
            )
    raise CollisionInputError()


def _clause(text: str, *, after_collision: bool) -> list[Clause]:
    if axis := _AXIS.fullmatch(text):
        return [("axis", 1 if axis[1] == "右" else -1)]
    for key, value, pattern in _SETUP:
        if re.fullmatch(pattern, text):
            return [(key, value)]
    if pair := _PAIRED_FIELD.fullmatch(text):
        field = pair["field"]
        if after_collision and field != "质量" and not field.startswith("初"):
            raise CollisionInputError()
        kind = "mass{}Kg" if field == "质量" else "velocity{}Mps"
        return [(kind.format(label), _quantity(field, pair[label.lower()])) for label in ("A", "B")]
    if m := _FIELD.fullmatch(text) or _SYMBOL.fullmatch(text):
        field, label, rhs = m["field"], m["label"], m["rhs"]
        rhs = re.sub(r"^(?:为|是|等于|[=:])\s*", "", rhs)
        if field in {"质量", "m"}:
            # The second quantity is local to the named body in this single declaration.
            mass, *extra = re.split(rf"\s*(?:且|、)\s*(?={_VELOCITY_FIELD})", rhs, maxsplit=1)
            rows: list[Clause] = [(f"mass{label}Kg", _quantity(field, mass))]
            if extra:
                velocity = re.fullmatch(rf"({_VELOCITY_FIELD})\s*(?:为|是|[=:])?\s*(.+)", extra[0])
                if velocity is None or (after_collision and not velocity[1].startswith("初")):
                    raise CollisionInputError()
                rows.append((f"velocity{label}Mps", _quantity(velocity[1], velocity[2])))
            return rows
        if after_collision and not (field.startswith("初") or field == "u" or m.groupdict().get("stage")):
            raise CollisionInputError()
        return [(f"velocity{label}Mps", _quantity(field, rhs))]
    if m := _MOTION.fullmatch(text):
        if after_collision and not (m["stage"] or m["rhs"].startswith(("初始", "开始"))):
            raise CollisionInputError()
        speed = _quantity("速度", m["rhs"])
        if isinstance(speed, _Speed) and speed.value and speed.direction is None:
            raise CollisionInputError()
        return [(f"velocity{m['label']}Mps", speed)]
    if re.fullmatch(_CONTEXT, text) or re.fullmatch(_TARGET, text):
        return []
    raise CollisionInputError()


def _parse(text: str, evidence: _Evidence, facts: Facts) -> None:
    # An unqualified motion/rest statement is initial only before impact in the same source.
    pieces = _SEP.split(text)
    declarations = [re.sub(r"^已知\s*:\s*", "", piece.strip()) for piece in pieces[::2]]
    punctuations = [*pieces[1::2], ""]
    after = not any(_EVENT.fullmatch(clause) for clause in declarations)
    for clause, punctuation in zip(declarations, punctuations, strict=True):
        if not clause:
            continue
        if punctuation == "?" and not re.fullmatch(_TARGET, clause):
            raise CollisionInputError()
        for key, value in _clause(clause, after_collision=after):
            facts.setdefault(key, []).append((value, evidence))
        # Givens written after an outcome/impact must explicitly identify an initial velocity.
        after |= bool(_EVENT.fullmatch(clause))


def _one(facts: Facts, key: str, axis: int | None = None, *, optional: bool = False) -> Value | None:
    values = {v.rightward(axis) if isinstance(v, _Speed) else v for v, _ in facts.get(key, [])}
    if len(values) == 1 and _MISSING not in values:
        return next(iter(values))
    if not values and optional:
        return None
    raise CollisionInputError()


def _axis_of(facts: Facts) -> int | None:
    axis = _one(facts, "axis", optional=True)
    return axis if type(axis) is int else None


def _corrections(problem: Json, revision: int, facts: Facts) -> None:
    changes = problem.get("corrections", [])
    provenance = problem.get("provenance")
    if not isinstance(changes, list) or (
        changes
        and (
            not isinstance(provenance, dict)
            or provenance.get("kind") != "teacher.revision"
            or provenance.get("role") not in ("TEACHER", "SCHOOL_ADMIN", "SUPER_ADMIN")
        )
    ):
        raise CollisionInputError()
    prior_revision = 1
    for change in changes:
        n = change.get("revision") if isinstance(change, dict) else None
        if (
            type(n) is not int
            or not prior_revision < n <= revision
            or change.get("source") not in (None, "teacher", "teacher_correction")
        ):
            raise CollisionInputError()
        prior_revision = n
        raw = _str_field(change, "text")
        if not raw.strip() or _EXPLORE.search(raw) or _answer_block(raw):
            raise CollisionInputError()
        text = _stem_text(raw).rstrip("。.!; ")
        text = re.sub(r"^(?:老师\s*:\s*)?(?:更正|修正)(?:原题|题目|题干|条件)?\s*[:,]?\s*", "", text)
        ev = _Evidence("teacher_correction", {"revision": n})
        marker = _CHANGE.search(text)
        if marker:
            lhs, rhs = text[: marker.start()].rstrip(", "), text[marker.end() :].strip()
            bind = _CORRECTION_FIELD.fullmatch(lhs)
            if bind is None:
                raise CollisionInputError()
            descriptor, old = bind["descriptor"], bind["old"]
            rows = _clause(f"{descriptor}={rhs}", after_collision=True)
            if old:
                old_rows = _clause(f"{descriptor}={old}", after_collision=True)
                axis = _axis_of(facts)
                if len(old_rows) != 1 or len(rows) != 1:
                    raise CollisionInputError()
                key, value = old_rows[0]
                if _one(facts, key, axis) != (value.rightward(axis) if isinstance(value, _Speed) else value):
                    raise CollisionInputError()
        else:
            rows = _clause(text, after_collision=True)
        if not rows or any(value == _MISSING for _, value in rows):
            raise CollisionInputError()
        for key, value in rows:
            if key.startswith(("mass", "velocity")):
                facts[key] = [(value, ev)]
            else:
                # Changing frame or geometry alone could reinterpret unchanged velocities.
                facts.setdefault(key, []).append((value, ev))


def _materials(problem: Json) -> list[tuple[str, _Evidence]]:
    stem = _str_field(problem, "stem")
    result = [(stem, _Evidence("stem"))]
    refs, pages, transcripts = (
        problem.get(k, []) for k in ("sourceRefs", "sourceTextPages", "transcriptions")
    )
    if not all(isinstance(items, list) for items in (refs, pages, transcripts)):
        raise CollisionInputError()
    confirmed_picture = False

    def confirm(ref: Json) -> None:
        nonlocal confirmed_picture
        texts = {
            _str_field(t, "text")
            for t in transcripts
            if isinstance(t, dict)
            and _source_ref(t) == ref
            and t.get("confirmedBy") == "teacher"
            and t.get("source") in _TEACHER_TRANSCRIPTION_SOURCES
            and _str_field(t, "text").strip()
        }
        if len(texts) != 1:
            raise CollisionInputError()
        result.append((texts.pop(), _Evidence("teacher_transcription", ref)))
        confirmed_picture = True

    for entry in refs:
        ref = _source_ref(entry) if isinstance(entry, dict) else None
        if not ref or "page" in ref:
            raise CollisionInputError()
        media = _str_field(entry, "mediaType")
        if media.startswith("image/"):
            confirm(ref)
            continue
        selected = entry.get("pages")
        if selected is not None and (
            not isinstance(selected, list)
            or not selected
            or any(type(n) is not int or n < 1 for n in selected)
        ):
            raise CollisionInputError()
        is_pdf = media == "application/pdf"
        if not is_pdf and (media not in {"text/plain", "text/markdown", "text/csv"} or selected is not None):
            raise CollisionInputError()
        material = [
            p
            for p in pages
            if isinstance(p, dict)
            and (r := _source_ref(p)) is not None
            and {k: r[k] for k in ref} == ref
            and (("page" in r) == is_pdf)
            and (selected is None or r.get("page") in selected)
        ]
        if (
            not material
            or (not is_pdf and len(material) != 1)
            or (selected is not None and {p.get("page") for p in material} != set(selected))
        ):
            raise CollisionInputError()
        for page in material:
            page_ref = _source_ref(page)
            assert page_ref is not None
            text = _str_field(page, "text")
            if is_pdf and _needs_transcription(page, text):
                confirm(page_ref)
                if not text.strip():
                    continue
            if not text.strip() or (not is_pdf and len(text) >= MAX_EXTRACTED_TEXT_CHARS):
                raise CollisionInputError()
            result.append((text, _Evidence("pdf_page" if is_pdf else "attachment_text", page_ref)))
    if not confirmed_picture and any(_IMAGE_CUE.search(text) for text, _ in result):
        raise CollisionInputError()
    return result


def extract_collision_facts(problem: Json) -> CollisionFacts:
    """Read only ledger-bound materials, or raise a stable refusal without contacting TS."""
    ident, revision, digest = (problem.get(k) for k in ("problemId", "revision", "digest"))
    if (
        not isinstance(ident, str)
        or not ident
        or type(revision) is not int
        or revision < 1
        or not isinstance(digest, str)
        or not re.fullmatch(r"[0-9a-f]{64}", digest)
        or problem.get("stale") is True
    ):
        raise CollisionInputError()
    materials = [(_stem_text(text), ev) for text, ev in _materials(problem)]
    if any(_OUTSIDE.search(text) for text, _ in materials) or not any(
        _COLLISION.search(text) for text, _ in materials
    ):
        raise CollisionInputError("UNSUPPORTED_PROBLEM")
    facts: Facts = {}
    for text, ev in materials:
        _parse(text, ev, facts)
    _corrections(problem, revision, facts)
    if _one(facts, "order") != "a_left":
        raise CollisionInputError("UNSUPPORTED_PROBLEM")
    _one(facts, "surface")
    _one(facts, "stick")
    axis = _axis_of(facts)
    ma, mb, ua, ub = (
        _one(facts, key, axis) for key in ("massAKg", "massBKg", "velocityAMps", "velocityBMps")
    )
    assert isinstance(ma, Fraction) and isinstance(mb, Fraction)
    assert isinstance(ua, Fraction) and isinstance(ub, Fraction)
    if ua <= ub or (_one(facts, "relation", optional=True) == "head_on" and not ua > 0 > ub):
        raise CollisionInputError()
    sources = {
        key: [
            {"source": ev.source, **({"sourceRef": ev.ref} if ev.ref is not None else {})} for _, ev in rows
        ]
        for key, rows in facts.items()
    }
    return CollisionFacts(
        {"problemId": ident, "revision": revision, "digest": digest}, ma, mb, ua, ub, sources
    )


def _scene_for(facts: CollisionFacts, facts_digest: str, operation_id: str) -> Json:
    def vector(x: float = 0, y: float = 0, z: float = 0) -> Json:
        return {"x": x, "y": y, "z": z}

    def quantity(value: float, unit: str, dimension: str) -> Json:
        return {"value": value, "unit": unit, "dimension": dimension}

    speed_a, speed_b = float(facts.velocity_a), float(facts.velocity_b)
    closing = speed_a - speed_b
    # No distance is inferred about the real problem. Give the synthetic test bench
    # one second of free approach, with radii large enough to avoid stepping past contact.
    radius = max(0.5, closing / 100)
    center = radius + closing / 2
    if center <= radius:
        raise CollisionInputError("UNSUPPORTED_PROBLEM")
    time_zero = "2000-01-01T00:00:00.000Z"
    return {
        "schemaVersion": "physics-scene/1.0",
        "id": "collision-" + _digest([facts.problem_ref, facts_digest, operation_id])[:32],
        "revision": 0,
        "dimension": "2d",
        "coordinateSystem": {
            "type": "cartesian",
            "lengthUnit": "m",
            "origin": vector(),
            "axes": {"x": vector(x=1), "y": vector(y=1), "z": vector(z=1)},
        },
        "timeline": {
            "currentTime": quantity(0, "s", "time"),
            "startTime": quantity(0, "s", "time"),
            "state": "idle",
            "playbackRate": 1,
        },
        "bodies": [
            {
                "id": identifier,
                "type": "rigid_body",
                "mass": quantity(float(mass), "kg", "mass"),
                "position": {"vector": vector(x=x), "unit": "m", "dimension": "length"},
                "velocity": {"vector": vector(x=speed), "unit": "m/s", "dimension": "velocity"},
                "material": {"restitution": 0},
                "shape": {"type": "circle", "radius": quantity(radius, "m", "length")},
            }
            for identifier, mass, x, speed in zip(
                _BODY_IDS,
                (facts.mass_a, facts.mass_b),
                (-center, center),
                (speed_a, speed_b),
                strict=True,
            )
        ],
        **{
            key: []
            for key in (
                "particles",
                "fields",
                "forces",
                "regions",
                "boundaries",
                "constraints",
                "circuits",
                "opticalBenches",
                "acousticBenches",
                "fluidTanks",
                "thermalBenches",
                "leverBenches",
                "measurementDefinitions",
                "observableDefinitions",
                "annotations",
            )
        },
        "metadata": {
            "title": "M1 collision verification",
            "createdAt": time_zero,
            "updatedAt": time_zero,
            "sourceQuestionId": facts.problem_ref["problemId"],
        },
    }


def _wire_number(value: object) -> int | float:
    if not isinstance(value, int | float) or isinstance(value, bool):
        raise CollisionInputError("ENGINE_EVIDENCE_INCOMPLETE")
    try:
        if math.isfinite(value):
            return value
    except OverflowError:
        pass
    raise CollisionInputError("ENGINE_EVIDENCE_INCOMPLETE")


def _check_receipt(
    result: Json, scene: Json, operation_id: str, expected: float
) -> tuple[str, float, dict[str, str]]:
    incomplete: FailureCode = "ENGINE_EVIDENCE_INCOMPLETE"
    mismatch: FailureCode = "ENGINE_RESULT_MISMATCH"
    if not isinstance(result, dict) or not all(
        key in result
        for key in (
            "operationId",
            "sceneId",
            "revision",
            "engineId",
            "engineVersion",
            "verificationStatus",
            "impact",
            "bodies",
        )
    ):
        raise CollisionInputError(incomplete)
    if (
        result["operationId"] != operation_id
        or result["sceneId"] != scene["id"]
        or type(result["revision"]) is not int
        or result["revision"] != scene["revision"]
        or result["engineId"] != _ENGINE_ID
    ):
        raise CollisionInputError(mismatch)
    version = result["engineVersion"]
    if not isinstance(version, str) or not re.fullmatch(r"[0-9][0-9A-Za-z.+-]{0,79}", version):
        raise CollisionInputError(incomplete)
    if result["verificationStatus"] == "failed":
        raise CollisionInputError(mismatch)
    if result["verificationStatus"] not in ("passed", "passed_with_warnings"):
        raise CollisionInputError(incomplete)
    impact, bodies = result["impact"], result["bodies"]
    if not isinstance(impact, dict) or not isinstance(bodies, list) or len(bodies) < 2:
        raise CollisionInputError(incomplete)
    impact_a, impact_b = impact.get("bodyA"), impact.get("bodyB")
    if not isinstance(impact_a, str) or not isinstance(impact_b, str):
        raise CollisionInputError(incomplete)
    if {impact_a, impact_b} != set(_BODY_IDS) or len(bodies) != 2:
        raise CollisionInputError(mismatch)
    impact_time = _wire_number(impact.get("timeSeconds"))
    # The restored collision scene uses the TS default 0–10 s simulation window.
    if not 0 < impact_time <= 10:
        raise CollisionInputError(mismatch)

    by_id = {}
    for row in bodies:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str):
            raise CollisionInputError(incomplete)
        by_id[row["id"]] = row
    if set(by_id) != set(_BODY_IDS):
        raise CollisionInputError(mismatch)
    tolerance = max(1e-8, 1e-6 * abs(expected))
    observed = {}
    for label, body in zip(("A", "B"), scene["bodies"], strict=True):
        row = by_id[body["id"]]
        mass = _wire_number(row.get("massKg"))
        initial = _wire_number(row.get("initialVxMps"))
        final = _wire_number(row.get("finalVxMps"))
        if (
            mass != body["mass"]["value"]
            or initial != body["velocity"]["vector"]["x"]
            or abs(final - expected) > tolerance
        ):
            raise CollisionInputError(mismatch)
        observed[label] = format(Decimal(str(final)), "f") if final else "0"
    return version, float(impact_time), observed


def _failure(code: FailureCode) -> CollisionVerificationResult:
    status: Literal["needs_input", "conflict", "unverified"] = "unverified"
    if code == "CONDITIONS_UNCONFIRMED":
        status = "needs_input"
    elif code == "ENGINE_RESULT_MISMATCH":
        status = "conflict"
    return {"status": status, "code": code, "receiptId": None, "quantities": [], "evidence": None}


async def verify_collision(
    problem: Json,
    physics: PhysicsRuntimeClient,
    *,
    operation_id: str,
) -> CollisionVerificationResult:
    """Check one authorized problem snapshot. The caller binds the run and rechecks it on commit.

    Only status, code, receiptId and quantities are tool output. Evidence is private.
    """
    try:
        facts = extract_collision_facts(problem)
        conditions = facts.conditions()
        facts_digest = _digest(conditions)
        scene = _scene_for(facts, facts_digest, operation_id)
        scene_digest = _digest(scene)
        expected = (facts.mass_a * facts.velocity_a + facts.mass_b * facts.velocity_b) / (
            facts.mass_a + facts.mass_b
        )
        response = await physics.collision_evidence(scene, scene["revision"], operation_id)
        version, impact_time, observed = _check_receipt(response, scene, operation_id, float(expected))
    except CollisionInputError as exc:
        return _failure(exc.code)
    except PhysicsUnavailable:
        return _failure("ENGINE_UNAVAILABLE")
    except PhysicsRejected as exc:
        return _failure(
            "ENGINE_RESULT_MISMATCH"
            if exc.code == "SCENE_REVISION_CONFLICT"
            else "ENGINE_EVIDENCE_INCOMPLETE"
        )

    expected_text = _decimal(expected)
    evidence: CollisionEvidence = {
        "schemaVersion": "collision-evidence/1",
        "problemRef": facts.problem_ref,
        "factsDigest": facts_digest,
        "facts": conditions,
        "factSources": facts.sources,
        "operationId": operation_id,
        "sceneId": scene["id"],
        "sceneRevision": scene["revision"],
        "sceneDigest": scene_digest,
        "engineId": _ENGINE_ID,
        "engineVersion": version,
        "impactTimeSeconds": impact_time,
        "verifierVersion": _VERIFIER,
        "quantity": "common_velocity",
        "expected": expected_text,
        "observed": observed,
        "unit": "m/s",
        "status": "verified",
    }
    return {
        "status": "verified",
        "code": "OK",
        "receiptId": "verify_" + _digest(evidence)[:32],
        "quantities": [{"quantity": "common_velocity", "value": expected_text, "unit": "m/s"}],
        "evidence": evidence,
    }
