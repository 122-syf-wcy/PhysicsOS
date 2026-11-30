"""Target-specific original-problem checks for two bounded mechanics models.

The caller supplies a private, authorized ledger snapshot and owns replay,
reauthorization and publication. A chat question can select a goal, not add givens.
"""

from __future__ import annotations

import math
import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from fractions import Fraction
from typing import Any

from physicsos_api.agent import collision_verification as collision
from physicsos_api.conversations import problem_facts as facts
from physicsos_api.db.repository import canonical_digest
from physicsos_api.physics.client import PhysicsRejected, PhysicsRuntimeClient, PhysicsUnavailable

Json = dict[str, Any]
ASSESSMENT_SCHEMA = "physics.condition-assessment/1"
RECEIPT_SCHEMA = "physics.verification-receipt/1"
_INCLINE = "fixed_smooth_incline"
_COLLISION = "sticky_collision_1d"
_UNSUPPORTED = "unsupported"
_VERIFIER = "physics-goal-verifier/1"

FORMULAS = {
    "a_parallel_expr": "a_parallel = g sin(theta)",
    "normal_force_expr": "N = m g cos(theta)",
    "common_vx_expr": "v = (m_A v_A + m_B v_B)/(m_A + m_B)",
}
_INCLINE_CHECKS = ("incline_engine_agreement", "incline_scene_conditions", "incline_independent_calculation")
EVIDENCE_CHECK_IDS = {
    "a_parallel": _INCLINE_CHECKS,
    "normal_force": _INCLINE_CHECKS,
    "common_vx": ("both_final_velocities", "momentum_balance", "impact_of_A_and_B"),
}
_INCLINE_BASE = ("surface_geometry", "frictionless_surface", "contact")
_COLLISION_BASE = ("surface", "stick", "order")
_COLLISION_VALUES = ("massAKg", "massBKg", "velocityAMps", "velocityBMps")
_SPECS = {
    "a_parallel": (
        "沿斜面加速度",
        "incline_down_positive",
        "while_on_incline",
        "m/s²",
        _INCLINE_BASE,
        (("incline_angle", "theta"), ("gravity", "g")),
    ),
    "normal_force": (
        "支持力",
        "incline_normal_outward_positive",
        "while_on_incline",
        "N",
        _INCLINE_BASE,
        (("incline_angle", "theta"), ("gravity", "g"), ("mass", "m")),
    ),
    "common_vx": (
        "碰后共同速度",
        "ground_right_positive",
        "after_first_impact",
        "m/s",
        _COLLISION_BASE,
        tuple(zip(_COLLISION_VALUES, ("m_A", "m_B", "v_A", "v_B"), strict=True)),
    ),
}
_LABELS = {
    "problem_ref": ("system", "当前原题版本"),
    "source_confirmation": ("system", "题面或图示的已确认条件"),
    "model_conditions": ("system", "原题中的物理条件"),
    "surface_geometry": ("block", "斜面几何"),
    "frictionless_surface": ("block", "斜面光滑条件"),
    "contact": ("block", "物块在固定斜面上接触运动的条件"),
    "incline_angle": ("block", "斜面倾角"),
    "gravity": ("block", "重力加速度"),
    "mass": ("block", "物块质量"),
    "surface": ("system", "光滑水平面条件"),
    "stick": ("system", "碰后粘连条件"),
    "order": ("system", "碰前 A、B 的左右位置"),
    "axis": ("system", "初速度分量的正方向"),
    "impact": ("system", "A、B 相碰条件"),
    "massAKg": ("A", "A 的质量"),
    "massBKg": ("B", "B 的质量"),
    "velocityAMps": ("A", "A 的碰前速度"),
    "velocityBMps": ("B", "B 的碰前速度"),
    "directionA": ("A", "A 的碰前运动方向"),
    "directionB": ("B", "B 的碰前运动方向"),
}

_ASK = re.compile(
    r"(?:试)?(?:求出|求解|求|计算|算出|验算|核验|复核|确定|(?<!未)(?<!没有)给出|写出)|"
    r"\b(?:find|compute|calculate|verify|determine)\b",
    re.I,
)
_ASK_END = re.compile(r"多少|多大|是多少|是什么|等于几|\bhow (?:much|fast)\b", re.I)
_CONCEPT = re.compile(r"为什么|为何|原理|概念|定义|怎么理解|如何理解|\b(?:why|concept|definition)\b", re.I)
_AUTHOR = re.compile(
    r"^/(?:visualize|work)\b|(?:生成|制作|创建|设计|做个|做一|画出|画个|画一|绘制)"
    r"[^。！？\n]{0,30}(?:演示|实验|可视化|仿真|动画|作品|课件|示意图)|(?:演示|模拟)一下|"
    r"\b(?:make|create|render|animate|simulate)\b[^.?!\n]{0,32}\b(?:animation|demo|visualization)\b",
    re.I,
)
_VERIFY_COMMAND = re.compile(r"^/verify(?:\s|$)", re.I)
_RECHECK = re.compile(
    r"(?=.*(?:算|核验|复核|求解))"
    r"(?>请|帮我|把|重算|再算|验算|核验|复核|计算|求解|再|重新|独立|原题|本题|这道题|一下|一遍|算|\s|[。?.!！])+"
)
_COURTESY = re.compile(r"(?:请|请你|请问|帮我|再|重新|试|能否|能不能|能|可以|问题[:：]|本轮所求[:：]|\s)*")
_HYPOTHETICAL = re.compile(
    r"如果|假如|假设|假定|假若|倘若|若将|若改|若把|改为|改成|变为|换成|\bwhat if\b", re.I
)
_FORMULA = re.compile(r"公式|表达式|符号解|\b(?:formula|expression)\b", re.I)
_EITHER_FORM = re.compile(
    r"能给公式|可给公式|可以给.{0,6}公式|能.{0,6}用公式|保留.{0,8}符号|给(?:出)?数值和公式"
)
_NUMERIC_ASK = re.compile(r"数值|多少|多大|数字|\bnumeric(?:al)?\b", re.I)
_GOAL_WORDS = {
    "a_parallel": re.compile(r"(?<!重力)(?<!竖直)(?<!水平)加速度|\ba_parallel\b", re.I),
    "normal_force": re.compile(r"支持力|法向力|\bnormal force\b|(?<![A-Za-z0-9_])N(?![A-Za-z0-9_])"),
    "common_vx": re.compile(r"共同速度|共同运动的速度|一起运动的速度|碰后速度|碰撞后速度|\bcommon_vx\b"),
}
_GOAL_SPLIT = re.compile(
    r"[、/]|以及|(?:和|及|与)(?=(?:物块的?|滑块的?)?(?:支持力|法向力|沿斜面|加速度|共同速度|动能|能量))"
)
_QUERY_CONTEXT = re.compile(
    r"斜面(?:顶|底|末端)|离开|脱离|落地|相对(?:斜面|地面|小车|另一)|水平(?:方向|分量|加速度)|"
    r"竖直(?:方向|分量|加速度)|碰撞过程中|再次碰撞|碰后\s*\d|(?:向上|向左)为正|"
    r"\d\s*(?:s\b|秒)(?:后|时|内)|(?:当|若)\s*(?:倾角|重力加速度|质量|θ|g|m|v)"
)
_BODY = r"物块|滑块|木块|物体|质点"
_INCLINE_WORD = re.compile(r"斜面|斜坡")
_STICK_WORD = re.compile(r"(?:粘|黏)(?:连|结|在一起|为一体|到一起)|完全非弹性")
_COLLISION_WORD = re.compile(r"碰撞|碰后|相撞|相碰|正碰")


def _pieces(text: str) -> list[tuple[str, str]]:
    parts = collision._SEP.split(text)
    return [(part.strip(), punct) for part, punct in zip(parts[::2], [*parts[1::2], ""], strict=True)]


def _asking(clause: str, punct: str) -> tuple[str, str]:
    """Return the given prefix and request suffix without reading a requested value as a fact."""
    if match := _ASK.search(clause):
        prefix = clause[: match.start()].strip()
        return "" if _COURTESY.fullmatch(prefix) else prefix, clause[match.start() :]
    if _ASK_END.search(clause) or (punct == "?" and any(p.search(clause) for p in _GOAL_WORDS.values())):
        return "", clause
    return clause, ""


def _requests(text: str) -> list[str]:
    requests = []
    continuing = False
    for clause, punct in _pieces(text):
        _, ask = _asking(clause, punct)
        if ask:
            requests.append(ask)
        elif continuing and (_FORMULA.search(clause) or any(p.search(clause) for p in _GOAL_WORDS.values())):
            requests.append(clause)
        continuing = bool(ask or continuing) and punct == ","
    return requests


def _kind(text: str) -> str:
    if _INCLINE_WORD.search(text) and not _COLLISION_WORD.search(text):
        if re.search(_BODY, text) or re.search(r"光滑|粗糙|固定|倾角|\d\s*°", text):
            return _INCLINE
    if _COLLISION_WORD.search(text) and (
        _STICK_WORD.search(text) or (collision._LINE.search(text) and re.search(r"质量|速率|初速度", text))
    ):
        return _COLLISION
    return _UNSUPPORTED


def _fallback(stem: str, question: str) -> bool:
    return question == stem or not question or bool(_RECHECK.fullmatch(question))


def _current_text(question: str) -> str:
    return collision._stem_text(_VERIFY_COMMAND.sub("", question.strip(), count=1))


def _goal_ids(kind: str, requests: list[str]) -> list[str]:
    ids: list[str] = []
    either = any(_EITHER_FORM.search(clause) for clause in requests)
    options = ("a_parallel", "normal_force") if kind == _INCLINE else ("common_vx",)
    for request in requests:
        for part in _GOAL_SPLIT.split(request):
            for target_id in options:
                if not _GOAL_WORDS[target_id].search(part):
                    continue
                expression = _FORMULA.search(part) is not None
                if either or not expression or _NUMERIC_ASK.search(part):
                    ids.append(target_id)
                if either or expression:
                    ids.append(target_id + "_expr")
    return list(dict.fromkeys(ids))


def recognizes(stem: str, question: str) -> bool:
    """An intent hint only; even an admitted turn may lack any provable target."""
    if not stem.strip() or not question.strip() or _AUTHOR.search(question):
        return False
    normalized, current = collision._stem_text(stem), _current_text(question)
    kind = _kind(normalized)
    if kind == _UNSUPPORTED or _HYPOTHETICAL.search(current):
        return False
    # A topic and a formula keyword are not enough to treat a conceptual question as a problem.
    if not re.search(r"\d|如图|见图|从静止|(?:一个|两(?:个|辆|球))|[AB]\s*(?:在|位于)", normalized):
        return False
    requests = _requests(current)
    if _CONCEPT.search(current) and not any(_NUMERIC_ASK.search(ask) for ask in requests):
        return False
    if _fallback(normalized, current) and (
        _RECHECK.fullmatch(current) or _VERIFY_COMMAND.match(question.strip())
    ):
        return True
    return bool(_goal_ids(kind, requests)) or bool(
        requests
        and any(re.search(r"动能|能量|动量|速度|位移|时间|功率|加速度|支持力", ask) for ask in requests)
    )


@dataclass
class _Conditions:
    known: dict[str, Json] = field(default_factory=dict)
    conflicts: dict[str, list[Json]] = field(default_factory=dict)
    missing: set[str] = field(default_factory=set)
    direction_for: dict[str, str] = field(default_factory=dict)
    unsupported: bool = False
    collision_values: dict[str, Fraction] = field(default_factory=dict)


def _bound_ref(problem: Json) -> Json | None:
    ident, revision, digest = (problem.get(key) for key in ("problemId", "revision", "digest"))
    if (
        isinstance(ident, str)
        and 0 < len(ident) <= 256
        and type(revision) is int
        and revision >= 1
        and isinstance(digest, str)
        and re.fullmatch(r"[0-9a-f]{64}", digest)
    ):
        return {"problemId": ident, "revision": revision, "digest": digest}
    return None


def _corrections(problem: Json) -> list[Json]:
    changes = problem.get("corrections", [])
    provenance = problem.get("provenance")
    if not isinstance(changes, list) or (
        changes
        and not (
            isinstance(provenance, dict)
            and provenance.get("kind") == "teacher.revision"
            and provenance.get("role") in ("TEACHER", "SCHOOL_ADMIN", "SUPER_ADMIN")
        )
    ):
        raise collision.CollisionInputError()
    previous = 1
    for change in changes:
        n = change.get("revision") if isinstance(change, dict) else None
        if (
            type(n) is not int
            or not previous < n <= problem["revision"]
            or change.get("source") not in (None, "teacher", "teacher_correction")
            or not facts._str_field(change, "text").strip()
            or facts._EXPLORE.search(change["text"])
            or collision._answer_block(change["text"])
        ):
            raise collision.CollisionInputError()
        previous = n
    return changes


# The generic fact reader binds values and teacher revisions, but does not prove
# that a clause describes this single-block setup. Recognize only closed givens.
_INCLINE_OTHER_MODEL = re.compile(
    r"弹簧|滑轮|绳|拉力|推力|外力|压(?:力|住)|电场|磁场|吹|气流|脱离|跳|抛|碰撞|"
    r"(?<!沿)(?<!沿着)斜面(?:本身|正在|开始|也|一起|以|向[左右])?(?:移动|加速|滑动|运动|转动|振动)|"
    r"(?:可动|运动的|加速的)斜面|"
    r"(?:两|二|三|四|多|[2-9])\s*(?:个|块)?\s*(?:物块|滑块|木块|物体|质点)|"
    r"(?:不|非|未)固定|不(?:光滑|接触)|摩擦(?:系数|因数)不为零"
)
_INCLINE_CONTACT = re.compile(
    rf"(?:{_BODY})[^。\n]{{0,64}}(?:静止释放|放置|置于|位于|下滑|滑下|滑动|斜面上|沿斜面)|"
    rf"(?:斜面上|沿斜面)[^。\n]{{0,18}}(?:{_BODY})"
)
_NUMBER_UNIT = r"[+-]?(?:\d{1,12}(?:\.\d{1,12})?|\.\d{1,12})\s*(?:m/s\^2|m/s|kg|千克|公斤|g|克|°|度|deg|rad)"
_INCLINE_TOKENS = re.compile(
    rf"{_NUMBER_UNIT}|{_BODY}|斜面倾角|斜面的倾角|斜面|斜坡|重力加速度|倾角|角度|夹角|"
    r"光滑|粗糙|固定不动|固定|处于静止|从静止释放|由静止释放|静止释放|初始静止|初速度|"
    r"(?:只|仅)受(?:到)?重力[和与及](?:斜面(?:的)?)?支持力|不计空气阻力|忽略空气阻力|"
    r"无摩擦|忽略摩擦|不计摩擦|摩擦系数\s*[=:为]?\s*0(?![\d.])|"
    r"水平面|向下为正(?:方向)?|沿面向下为正(?:方向)?|沿斜面向下为正(?:方向)?|"
    r"向下滑动|下滑|滑下|滑动|运动|放置|释放|置于|位于|顶端|质量|未知|待确认|未给出|没有给出|未注明|"
    r"重力|(?<![A-Za-z0-9_])(?:v_?0|theta|g|m|θ)(?![A-Za-z0-9_])|(?:初始|最初)|"
    r"(?:有|在|取|按|设|的|为|是|等于|与|且|和|由|从|沿|着|上|了|一|个|块|已知|给定|题中)|[\s=:()]+"
)
_ANGLE_WITH_ADJECTIVES = re.compile(r"(\d+(?:\.\d+)?\s*(?:°|度))\s*(?:的)?\s*((?:固定)?(?:光滑|粗糙)斜面)")
_INCLINE_FRICTION = re.compile(r"光滑|粗糙|无摩擦|忽略摩擦|不计摩擦")
_CORRECTION_WORDS = re.compile(
    r"更正原题|更正|修正|原题|题干|条件|老师|原来|原先|由|从|改为|改成|而是|现在|现为|原为|不是|[,。；;]"
)
_MASS_UNCONFIRMED = re.compile(
    rf"(?:(?:{_BODY})(?:的)?)?(?:质量|m)\s*(?:为|是|=|:)?\s*(?:未知|未给出|没有给出|未注明|待确认|m)"
)


def _givens(text: str) -> list[tuple[str, str]]:
    given: list[tuple[str, str]] = []
    continuing = False
    for clause, punct in _pieces(text):
        prefix, ask = _asking(clause, punct)
        if continuing and not ask and not re.search(r"[=\d]|为|等于", prefix):
            if _FORMULA.search(prefix) or any(p.search(prefix) for p in _GOAL_WORDS.values()):
                prefix = ""
        if prefix:
            given.append((prefix, punct if not ask else ""))
        continuing = bool(ask or continuing) and punct == ","
    return given


def _incline_conditions(problem: Json, materials: list[tuple[str, facts._Evidence]]) -> _Conditions:
    result = _Conditions()
    rows: list[Json] = []
    for text, source in materials:
        clauses = _givens(text)
        # Commas in a single description do not sever the block from the inclined plane.
        placement = ",".join(clause for clause, punct in clauses if punct != "?")
        if _INCLINE_CONTACT.search(placement):
            rows.append(source.row("assumption", "contact", True, "", placement))
        for clause, punct in clauses:
            if _INCLINE_OTHER_MODEL.search(clause) or _HYPOTHETICAL.search(clause):
                result.unsupported = True
                continue
            if re.fullmatch(r"(?:如图|如图所示|见图|已知|条件):?", clause):
                continue
            if _MASS_UNCONFIRMED.fullmatch(clause):
                rows.append(source.pending("mass", "ambiguous_statement", clause))
                continue
            if punct == "?" or _INCLINE_TOKENS.sub("", clause):
                result.missing.add("model_conditions")
                continue
            clause = _ANGLE_WITH_ADJECTIVES.sub(r"倾角为\1的\2", clause)
            clause = re.sub(r"^(?:(?:取|设)\s*)?(?:倾角\s*)?(?:θ|theta)\s*(?=[=:])", "倾角", clause)
            additions = facts._extract(clause, source, [])
            if _INCLINE_FRICTION.search(clause) and not any(
                r["key"] == "frictionless_surface" for r in additions
            ):
                if re.fullmatch(r"斜面(?:是|为)?固定(?:不动)?且(?:为)?光滑", clause):
                    additions.append(source.row("assumption", "frictionless_surface", True, "", clause))
                else:
                    result.missing.add("model_conditions")
            rows.extend(additions)
            if re.fullmatch(r"(?:只|仅)受(?:到)?重力[和与及](?:斜面(?:的)?)?支持力", clause):
                rows.append(source.row("assumption", "frictionless_surface", True, "", clause))
    bundle = facts._finish(rows, canonical_digest([canonical_digest(text) for text, _ in materials]))
    for change in _corrections(problem):
        revised = collision._stem_text(change["text"])
        if _INCLINE_OTHER_MODEL.search(revised):
            result.unsupported = True
        elif _INCLINE_TOKENS.sub("", _CORRECTION_WORDS.sub("", revised)):
            result.missing.add("model_conditions")
        bundle = facts.apply_problem_correction(bundle, change["text"], revision=change["revision"])
    for row in bundle["facts"]:
        key, value = row["key"], row["value"]
        if key in (*_INCLINE_BASE, "incline_angle", "gravity", "mass"):
            result.known[key] = row
        elif key == "friction_coefficient":
            if value != 0:
                result.unsupported = True
        elif key not in {"initial_velocity", "at_rest", "no_air_resistance"} or (
            key == "initial_velocity" and value != 0
        ):
            result.unsupported = True
    for row in bundle["pending"]:
        key, reason = row["key"], row["reason"]
        if key in {"frictionless_surface", "surface_geometry", "incline_angle", "gravity", "mass"}:
            if reason in {"conflicting_values", "inconsistent_conditions", "invalid_magnitude"}:
                critical = "frictionless_surface" if reason == "inconsistent_conditions" else key
                result.conflicts.setdefault(critical, []).append(row)
            else:
                result.missing.add(key)
        elif key == "friction_coefficient" and reason == "inconsistent_conditions":
            result.conflicts.setdefault("frictionless_surface", []).append(row)
        elif key != "conditions":
            result.missing.add("model_conditions")
    for key, ceiling in (("incline_angle", 90), ("gravity", 100), ("mass", 1_000_000)):
        candidates = [*result.conflicts.get(key, []), *([result.known[key]] if key in result.known else [])]
        for row in candidates:
            value = row["value"]
            if type(value) in (int, float) and (
                not (0 < value <= ceiling) or (key == "incline_angle" and value == ceiling)
            ):
                result.unsupported = True
    if result.known.get("frictionless_surface", {}).get("value") is False or (
        result.known.get("surface_geometry", {}).get("value") == "horizontal"
    ):
        result.unsupported = True
    # A nonpositive stated mass is not the benign, unspecified positive mass case.
    if any(r["reason"] == "invalid_magnitude" for r in result.conflicts.get("mass", [])):
        result.unsupported = True
    return result


_DIRECTION_ONLY = re.compile(
    rf"{collision._LABEL}\s*(?:初始时?\s*)?(?:向|朝)([左右])(?:方)?(?:运动|滑行|行驶)"
)
_COLLISION_OTHER_MODEL = re.compile(
    r"外力|外部冲量|拉力|推力|磁场|电场|弹簧|绳|可动|反弹|粗糙|斜面|斜碰|二维|三维"
)


def _collision_rows(text: str, source: facts._Evidence, rows: collision.Facts, result: _Conditions) -> None:
    text = re.sub(
        rf"({collision._AFTER}\s*,?\s*(?:{collision._PAIR}\s*)?)(?:粘|黏)(?:连|结|到一起)(?:在一起)?",
        r"\1粘在一起",
        text,
    )
    givens = _givens(text)
    after = not any(collision._EVENT.fullmatch(clause) for clause, _ in givens)
    for clause, punct in givens:
        if (
            _COLLISION_OTHER_MODEL.search(clause)
            or _HYPOTHETICAL.search(clause)
            or collision._OUTSIDE.search(clause)
        ):
            result.unsupported = True
            continue
        if match := _DIRECTION_ONLY.fullmatch(clause):
            if after or punct == "?":
                result.missing.add("model_conditions")
            else:
                rows.setdefault(f"direction{match['label']}", []).append(
                    (1 if match[2] == "右" else -1, source)
                )
            continue
        try:
            # The established parser handles body names, SI conversion and time qualifiers.
            if punct == "?":
                raise collision.CollisionInputError()
            for key, value in collision._clause(clause, after_collision=after):
                rows.setdefault(key, []).append((value, source))
        except collision.CollisionInputError:
            # A malformed/unrecognized given could change whether the canonical scene applies.
            result.missing.add("model_conditions")
        after |= bool(collision._EVENT.fullmatch(clause))


def _row(key: str, value: object, source: facts._Evidence, *, unit: str = "") -> Json:
    return {
        "key": key,
        "value": value,
        "unit": unit,
        "source": source.source,
        **({"sourceRef": source.ref} if source.ref is not None else {}),
    }


def _collision_conditions(problem: Json, materials: list[tuple[str, facts._Evidence]]) -> _Conditions:
    result = _Conditions()
    rows: collision.Facts = {}
    for text, source in materials:
        _collision_rows(text, source, rows, result)
    _corrections(problem)
    collision._corrections(problem, problem["revision"], rows)
    for key in (*_COLLISION_BASE, "axis", "relation", "directionA", "directionB", "massAKg", "massBKg"):
        entered = [(v, s) for v, s in rows.get(key, []) if v != collision._MISSING]
        values = {v for v, _ in entered}
        if len(values) > 1:
            result.conflicts[key] = [_row(key, str(v), s) for v, s in entered]
        elif len(values) == 1 and len(entered) == len(rows[key]):
            value, source = entered[0]
            result.known[key] = _row(key, str(value), source, unit="kg" if key.startswith("mass") else "")
            if isinstance(value, Fraction):
                result.collision_values[key] = value
    axis = result.known.get("axis", {}).get("value")
    order = result.known.get("order", {}).get("value")
    if order == "b_left":
        result.unsupported = True  # The existing two-body verifier binds A on the left.
    head_on = result.known.get("relation", {}).get("value") == "head_on"
    for label in ("A", "B"):
        key, direction_key = f"velocity{label}Mps", f"direction{label}"
        explicit_direction = result.known.get(direction_key)
        contextual_direction = int(explicit_direction["value"]) if explicit_direction else None
        if head_on and order == "a_left":
            from_relation = 1 if label == "A" else -1
            if contextual_direction is not None and contextual_direction != from_relation:
                result.conflicts["impact"] = [result.known["relation"], result.known[direction_key]]
            contextual_direction = from_relation
        valid: list[tuple[Fraction, Json]] = []
        unsigned: list[tuple[Fraction, Json]] = []
        # An unsigned speed is not a direction even if "right is positive" was declared.
        for source_speed, source in rows.get(key, []):
            if not isinstance(source_speed, collision._Speed):
                result.missing.add(key)
                continue
            speed = source_speed.value
            stated: list[int] = []
            if source_speed.direction is not None:
                stated.append(source_speed.direction)
            if source_speed.sign_written and not source_speed.magnitude and speed and axis is not None:
                stated.append((1 if speed > 0 else -1) * int(axis))
            if contextual_direction is not None:
                stated.append(contextual_direction)
            provenance = _row(key, str(speed), source, unit="m/s")
            if (source_speed.magnitude and speed < 0) or (speed and len(set(stated)) > 1):
                result.conflicts.setdefault(key, []).append(provenance)
            elif speed and not stated:
                unsigned.append((abs(speed), provenance))
                if axis is None and source_speed.sign_written and not source_speed.magnitude:
                    result.direction_for.setdefault(key, "axis")
                else:
                    result.direction_for[key] = direction_key
            else:
                value = abs(speed) * stated[0] if speed else Fraction(0)
                valid.append(
                    (value, provenance | {"value": str(value), "declaredSign": source_speed.sign_written})
                )
        if len({v for v, _ in valid}) > 1:
            result.conflicts[key] = [row for _, row in valid]
        if unsigned:
            if len({abs(v) for v, _ in valid + unsigned}) > 1:
                result.conflicts[key] = [row for _, row in valid + unsigned]
            elif valid:
                # A matching magnitude and signed reading describe the same initial velocity.
                result.direction_for.pop(key, None)
        if (
            valid
            and key not in result.missing
            and key not in result.direction_for
            and key not in result.conflicts
        ):
            result.collision_values[key], result.known[key] = valid[0]
    va, vb = (result.collision_values.get(key) for key in _COLLISION_VALUES[2:])
    if (va is not None and vb is not None and va <= vb) or (
        head_on and ((va is not None and va <= 0) or (vb is not None and vb >= 0))
    ):
        result.conflicts["impact"] = [
            result.known[k] for k in ("relation", *_COLLISION_VALUES[2:]) if k in result.known
        ]
    if any(abs(value) > 1_000_000 for value in result.collision_values.values()):
        result.unsupported = True
    return result


def _missing(key: str) -> Json:
    subject, label = _LABELS[key]
    return {"key": key, "subject": subject, "label": label}


def _fact_id(row: Json) -> str:
    return "fact_" + canonical_digest(row)[:32]


def _target(target_id: str, kind: str, conditions: _Conditions, binding: Json) -> Json:
    numeric_id = target_id.removesuffix("_expr")
    expression = target_id in FORMULAS
    label, frame, event, _, base, parameters = _SPECS[numeric_id]
    parameter_keys = tuple(key for key, _ in parameters)
    known = conditions.known
    used = [known[key] for key in (*base, *parameter_keys) if key in known]
    if kind == _COLLISION:
        used.extend(known[key] for key in ("axis", "relation", "directionA", "directionB") if key in known)
    physical_conflicts = (*base, "axis", "relation", "directionA", "directionB", "impact")
    required = (*base, *(() if expression else parameter_keys))
    conflicts = [
        {"key": key, "factIds": list(dict.fromkeys(_fact_id(row) for row in conditions.conflicts[key]))}
        for key in dict.fromkeys((*physical_conflicts, *required))
        if key in conditions.conflicts
    ]
    missing_keys = [
        key for key in ("problem_ref", "source_confirmation", "model_conditions") if key in conditions.missing
    ]
    for key in required:
        if key not in known and key not in conditions.conflicts:
            missing_keys.append(conditions.direction_for.get(key, key))
    status = (
        "unsupported"
        if conditions.unsupported
        else "conflict"
        if conflicts
        else "needs_input"
        if missing_keys
        else "sufficient"
    )
    row = {
        "targetId": target_id,
        "form": "expression" if expression else "numeric",
        "status": status,
        "subject": ["A", "B"] if kind == _COLLISION else "block",
        "quantityOrPredicate": target_id,
        "label": label,
        "frame": frame,
        "event": event,
        "usedFacts": list(dict.fromkeys(_fact_id(row) for row in used)),
        "missing": [_missing(key) for key in dict.fromkeys(missing_keys)]
        if not conditions.unsupported
        else [],
        "conflicts": conflicts,
        "freeSymbols": [symbol for key, symbol in parameters if key not in known]
        if expression and status == "sufficient"
        else [],
    }
    if expression and status == "sufficient":
        row["formula"] = FORMULAS[target_id]
    return {**row, "basisDigest": canonical_digest([binding, row])}


def _assessment(problem: Json, question: str, run_id: str) -> tuple[Json, _Conditions]:
    stem = collision._stem_text(facts._str_field(problem, "stem"))
    current = _current_text(question)
    kind, problem_ref = _kind(stem), _bound_ref(problem)
    requests = _requests(current)
    conditions = _Conditions()
    materials = [(stem, facts._Evidence("stem"))]
    if problem_ref is None or problem.get("stale", False) is not False:
        conditions.missing.add("problem_ref")
    elif kind != _UNSUPPORTED:
        try:
            materials = [(collision._stem_text(text), src) for text, src in collision._materials(problem)]
            conditions = (
                _incline_conditions(problem, materials)
                if kind == _INCLINE
                else _collision_conditions(problem, materials)
            )
        except collision.CollisionInputError:
            conditions.missing.add("source_confirmation")
    if _fallback(stem, current) and not _goal_ids(kind, requests):
        requests = [ask for material, _ in materials for ask in _requests(material)]
    # An original-goal operation cannot answer a what-if, a different instant or a new frame.
    if _HYPOTHETICAL.search(current) or any(_QUERY_CONTEXT.search(ask) for ask in requests):
        conditions.unsupported = True
    if current != stem and not _fallback(stem, current) and _givens(current):
        conditions.unsupported = True
    if _AUTHOR.search(question) or (
        _CONCEPT.search(current) and not any(_NUMERIC_ASK.search(x) for x in requests)
    ):
        requests = []
    binding = {
        "schema": ASSESSMENT_SCHEMA,
        "runId": run_id,
        "problemRef": problem_ref,
        "scope": {"kind": "original"},
        "modelRule": {"id": kind, "version": 1},
    }
    targets = (
        [_target(ident, kind, conditions, binding) for ident in _goal_ids(kind, requests)]
        if kind != _UNSUPPORTED
        else []
    )
    target_ids = {target["targetId"] for target in targets}
    for target in tuple(targets):
        expression_id = target["targetId"] + "_expr"
        if target["status"] == "needs_input" and expression_id in FORMULAS and expression_id not in target_ids:
            expression = _target(expression_id, kind, conditions, binding)
            if expression["status"] == "sufficient":
                targets.append(expression)
    assessment_id = "assessment_" + canonical_digest([binding, canonical_digest(question), targets])[:32]
    return {**binding, "assessmentId": assessment_id, "targets": targets}, conditions


def assess(problem: Json, question: str, *, run_id: str) -> Json:
    """Assess each asked form of each goal without engine I/O or accepting any model inputs."""
    return _assessment(problem, question, run_id)[0]


class _EngineRefusal(ValueError):
    def __init__(self, code: str = "ENGINE_EVIDENCE_INCOMPLETE") -> None:
        self.code = code
        super().__init__(code)


_DISAGREEMENT = "EVIDENCE_DISAGREEMENT"
_ENGINE_VERSION = re.compile(r"[0-9][0-9A-Za-z.+-]{0,79}")
_ENGINE_PROOF = {
    "a_parallel": ("gravity_parallel", "incline_mg_sin"),
    "normal_force": ("normal_force", "incline_normal_force"),
}
_INCLINE_ENGINE = "engine-mechanics"


def _obj(value: object) -> Json:
    if not isinstance(value, dict):
        raise _EngineRefusal()
    return value


def _items(value: object) -> list[Json]:
    if not isinstance(value, list):
        raise _EngineRefusal()
    return [_obj(row) for row in value]


def _finite(value: object, *, answer: bool = False) -> Decimal:
    if type(value) in (int, float) or (
        answer and isinstance(value, str) and re.fullmatch(r"-?\d{1,16}(?:\.\d{1,2})?", value)
    ):
        number = Decimal(str(value))
        if number.is_finite():
            return number
    raise _EngineRefusal()


def _decimal(value: Decimal | float) -> str:
    if not value:
        return "0"
    text = format(value if isinstance(value, Decimal) else Decimal(str(value)), "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def _vector(value: object, expected: tuple[float, float, float]) -> None:
    obj = _obj(value)
    if any(_finite(obj.get(axis)) != _finite(n) for axis, n in zip("xyz", expected, strict=True)):
        raise _EngineRefusal(_DISAGREEMENT)


def _incline_scene(result: Json, angle: float, gravity: float, mass: float) -> tuple[Json, Json]:
    snapshot = _obj(result.get("sceneSnapshot"))
    description = _obj(result.get("scene"))
    scene_id, revision = snapshot.get("id"), snapshot.get("revision")
    if not isinstance(scene_id, str) or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", scene_id):
        raise _EngineRefusal()
    if (
        type(revision) is not int
        or revision != 0
        or snapshot.get("schemaVersion") != "physics-scene/1.0"
        or snapshot.get("dimension") != "2d"
        or result.get("sceneId") != scene_id
        or type(result.get("revision")) is not int
        or result["revision"] != revision
        or description.get("sceneId") != scene_id
        or type(description.get("revision")) is not int
        or description["revision"] != revision
        or description.get("engineId") != _INCLINE_ENGINE
    ):
        raise _EngineRefusal(_DISAGREEMENT)
    coordinate = _obj(snapshot.get("coordinateSystem"))
    axes = _obj(coordinate.get("axes"))
    if coordinate.get("type") != "cartesian" or coordinate.get("lengthUnit") != "m":
        raise _EngineRefusal(_DISAGREEMENT)
    _vector(axes.get("x"), (1, 0, 0))
    _vector(axes.get("y"), (0, 1, 0))
    _vector(axes.get("z"), (0, 0, 1))
    bodies, fields, forces = (_items(snapshot.get(key)) for key in ("bodies", "fields", "forces"))
    if (
        len(bodies) != 1
        or len(fields) != 1
        or len(forces) != 1
        or any(
            snapshot.get(key) != []
            for key in (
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
            )
        )
    ):
        raise _EngineRefusal(_DISAGREEMENT)
    body, field, force = bodies[0], fields[0], forces[0]
    body_id = body.get("id")
    mass_row, material = _obj(body.get("mass")), _obj(body.get("material"))
    velocity, field_acc = _obj(body.get("velocity")), _obj(field.get("acceleration"))
    if (
        not isinstance(body_id, str)
        or not body_id
        or body.get("type") != "rigid_body"
        or "acceleration" in body
        or mass_row.get("unit") != "kg"
        or mass_row.get("dimension") != "mass"
        or _finite(mass_row.get("value")) != _finite(mass)
        or not {"frictionCoefficient"}
        <= material.keys()
        <= {"frictionCoefficient", "staticFrictionCoefficient"}
        or any(_finite(value) != 0 for value in material.values())
        or velocity.get("unit") != "m/s"
        or velocity.get("dimension") != "velocity"
        or field.get("type") != "uniform_gravity"
        or field_acc.get("unit") not in ("m/s^2", "m/s²")
        or field_acc.get("dimension") != "acceleration"
        or force.get("type") != "normal"
        or force.get("targetId") != body_id
        or force.get("model") != "surface_normal"
        or "vector" in force
    ):
        raise _EngineRefusal(_DISAGREEMENT)
    _vector(velocity.get("vector"), (0, 0, 0))
    _vector(field_acc.get("vector"), (0, -gravity, 0))
    inclines = [
        params
        for row in _items(snapshot.get("observableDefinitions"))
        if isinstance(params := row.get("parameters"), dict) and params.get("kind") == "incline"
    ]
    if len(inclines) != 1 or _finite(inclines[0].get("angle")) != _finite(angle):
        raise _EngineRefusal(_DISAGREEMENT)
    # The live solve envelope does not echo operationId. The awaited private
    # HTTP response is bound to this request and the answer must cite its scene.
    try:
        scene_digest = canonical_digest(snapshot)
    except (TypeError, ValueError, RecursionError) as exc:
        raise _EngineRefusal() from exc
    return {
        "sceneId": scene_id,
        "sceneRevision": revision,
        "sceneDigest": scene_digest,
        "engineId": _INCLINE_ENGINE,
    }, {"angleDeg": _decimal(angle), "gravityMps2": _decimal(gravity), "sceneMassKg": _decimal(mass)}


def _passed_checks(value: object, check_ids: tuple[str, ...], *, provenance: bool = False) -> tuple[str, ...]:
    rows = [row for row in _items(value) if row.get("id") in check_ids]
    if any(row.get("passed") is False for row in rows):
        raise _EngineRefusal(_DISAGREEMENT)
    checks = tuple(
        key
        for key in check_ids
        if any(
            row.get("id") == key
            and row.get("passed") is True
            and (not provenance or row.get("type") == "numerical")
            for row in rows
        )
    )
    if not checks:
        raise _EngineRefusal()
    return checks


def _incline_quantity(result: Json, target_id: str, scene: Json, expected: float) -> tuple[str, Json]:
    keys = ("acceleration", "incline_acceleration") if target_id == "a_parallel" else ("normal_force",)
    raw_answers = result.get("answers")
    if not isinstance(raw_answers, list):
        raise _EngineRefusal()
    answers = [row for row in raw_answers if isinstance(row, dict) and row.get("key") in keys]
    if len(answers) != 1:
        raise _EngineRefusal()
    answer = answers[0]
    accepted_units = ("m/s²", "m/s^2") if target_id == "a_parallel" else ("N",)
    if answer.get("unit") not in accepted_units:
        raise _EngineRefusal(_DISAGREEMENT)
    observed = _finite(answer.get("value"), answer=True)
    # The live Compute display is toFixed(2). Allow half a display step plus
    # floating-point last-bit noise across runtimes, but do not certify extra digits.
    exponent = observed.as_tuple().exponent
    if not isinstance(exponent, int) or exponent < -2:
        raise _EngineRefusal()
    if abs(float(observed) - expected) > 0.005 + 4 * math.ulp(expected):
        raise _EngineRefusal(_DISAGREEMENT)
    if not observed and expected:
        raise _EngineRefusal("ENGINE_PRECISION_INSUFFICIENT")
    provenance = _obj(answer.get("provenance"))
    version = provenance.get("engineVersion")
    if not isinstance(version, str) or not _ENGINE_VERSION.fullmatch(version):
        raise _EngineRefusal()
    if (
        provenance.get("engineId") != scene["engineId"]
        or provenance.get("sceneId") != scene["sceneId"]
        or type(provenance.get("sceneRevision")) is not int
        or provenance["sceneRevision"] != scene["sceneRevision"]
        or provenance.get("verifierId") not in ("engine-mechanics:verifier", "physics-verifier")
    ):
        raise _EngineRefusal(_DISAGREEMENT)
    verification = _obj(result.get("verification"))
    if verification.get("status") == "failed":
        raise _EngineRefusal(_DISAGREEMENT)
    if (
        verification.get("status") not in ("passed", "passed_with_warnings")
        or verification.get("errors") != []
    ):
        raise _EngineRefusal()
    checks = _passed_checks(verification.get("checks"), _ENGINE_PROOF[target_id])
    proved = _passed_checks(provenance.get("evidence"), checks, provenance=True)
    return _decimal(observed), {
        **scene,
        "engineVersion": version,
        "verifierId": provenance["verifierId"],
        "engineCheckIds": list(proved),
    }


def _receipt(
    assessment: Json,
    target: Json,
    operation_id: str,
    *,
    code: str,
    value: str | None = None,
    evidence: Sequence[Json] = (),
) -> Json:
    target_id = target["targetId"]
    verified = code == "OK" and value is not None
    if code == "OK" and not verified:
        raise ValueError("only an evidenced value can be verified")
    claim = (
        {
            "kind": "quantity",
            "subject": target["subject"],
            "quantity": target_id,
            "frame": target["frame"],
            "event": target["event"],
            "scope": assessment["scope"],
            "value": value,
            "unit": _SPECS[target_id][3],
        }
        if verified
        else None
    )
    row = {
        "schema": RECEIPT_SCHEMA,
        "runId": assessment["runId"],
        "operationId": operation_id,
        "assessmentId": assessment["assessmentId"],
        "targetId": target_id,
        "basisDigest": target["basisDigest"],
        "problemRef": assessment["problemRef"],
        "scope": assessment["scope"],
        "modelRule": assessment["modelRule"],
        "verifierVersion": _VERIFIER,
        "claim": claim,
        "claimDigest": canonical_digest(claim) if verified else None,
        "coverage": [target_id] if verified else [],
        "status": "verified" if verified else "conflict" if code == _DISAGREEMENT else "unverified",
        "code": code,
        "evidence": list(evidence),
    }
    return {**row, "receiptId": "verify_" + canonical_digest(row)[:32]}


async def _verify_incline(
    assessment: Json,
    targets: list[Json],
    conditions: _Conditions,
    physics: PhysicsRuntimeClient,
    operation_id: str,
) -> list[Json]:
    angle, gravity = (float(conditions.known[key]["value"]) for key in ("incline_angle", "gravity"))
    # a_parallel is mass-invariant in this model. A reference block of 1 kg
    # is solely a private Compute input; its support force is never covered.
    reference_mass = not any(target["targetId"] == "normal_force" for target in targets)
    mass = 1.0 if reference_mass else float(conditions.known["mass"]["value"])
    question = (
        f"质量为 {_decimal(mass)} kg 的物体在倾角 {_decimal(angle)}° 的固定光滑斜面上从静止释放，"
        f"g = {_decimal(gravity)} m/s^2，摩擦系数 = 0。求沿斜面加速度和支持力。"
    )
    try:
        result = _obj(await physics.solve_question(question, operation_id))
        if "operationId" in result and result["operationId"] != operation_id:
            raise _EngineRefusal(_DISAGREEMENT)
        if result.get("status") != "solved" or result.get("workflowState") != "READY":
            raise _EngineRefusal()
        if result.get("model") != "inclined_plane" or result.get("domain") != "mechanics":
            raise _EngineRefusal(_DISAGREEMENT)
        scene, inputs = _incline_scene(result, angle, gravity, mass)
    except (PhysicsUnavailable, TimeoutError):
        return [_receipt(assessment, target, operation_id, code="ENGINE_UNAVAILABLE") for target in targets]
    except PhysicsRejected as exc:
        code = _DISAGREEMENT if exc.code == "SCENE_REVISION_CONFLICT" else "ENGINE_REJECTED"
        return [_receipt(assessment, target, operation_id, code=code) for target in targets]
    except _EngineRefusal as exc:
        return [_receipt(assessment, target, operation_id, code=exc.code) for target in targets]

    receipts = []
    for target in targets:
        target_id = target["targetId"]
        radians = math.radians(angle)
        expected = (
            gravity * math.sin(radians) if target_id == "a_parallel" else mass * gravity * math.cos(radians)
        )
        try:
            value, engine = _incline_quantity(result, target_id, scene, expected)
        except _EngineRefusal as exc:
            receipts.append(_receipt(assessment, target, operation_id, code=exc.code))
            continue
        agreement, scene_conditions, independent = EVIDENCE_CHECK_IDS[target_id]
        receipts.append(
            _receipt(
                assessment,
                target,
                operation_id,
                code="OK",
                value=value,
                evidence=[
                    {
                        "checkId": agreement,
                        "method": "rounded_compute_answer",
                        **engine,
                        "observed": value,
                        "unit": _SPECS[target_id][3],
                        "displayDecimalPlaces": 2,
                        "maxDisplayRoundingError": "0.005",
                    },
                    {
                        "checkId": scene_conditions,
                        "method": "scene_input_match",
                        **inputs,
                        **({"referenceMassKg": "1"} if reference_mass else {}),
                    },
                    {"checkId": independent, "method": "force_projection", "expected": _decimal(expected)},
                ],
            )
        )
    return receipts


def _exact_collision_input(value: Fraction, *, mass: bool) -> str:
    units = collision._MASS_UNITS if mass else collision._SPEED_UNITS
    for unit, factor in units.items():
        if not unit.isascii():
            continue
        amount = value / factor
        # Retain exact SI ratios even for a non-terminating conversion (e.g.
        # 1 km/h) by using the original unit scale when necessary.
        text = collision._decimal(amount)
        if Fraction(text) == amount and re.fullmatch(r"-?\d{1,18}(?:\.\d{1,18})?", text):
            return f"{'+' if not mass and amount > 0 else ''}{text} {unit}"
    raise _EngineRefusal("ENGINE_PRECISION_INSUFFICIENT")


async def _verify_sticky_collision(
    assessment: Json,
    target: Json,
    conditions: _Conditions,
    physics: PhysicsRuntimeClient,
    operation_id: str,
) -> Json:
    ma, mb, va, vb = (conditions.collision_values[key] for key in _COLLISION_VALUES)
    try:
        mass_a, mass_b = (_exact_collision_input(value, mass=True) for value in (ma, mb))
        velocity_a, velocity_b = (_exact_collision_input(value, mass=False) for value in (va, vb))
        # The existing checker consumes the legacy strict stem grammar. Supply
        # only independently assessed inputs in that grammar, including any
        # direction derived from explicitly stated head-on motion plus order.
        stem = (
            "在光滑水平面上，A 在 B 左侧，取向右为正，"
            f"A 的质量为 {mass_a}，B 的质量为 {mass_b}，"
            f"A 的初速度为 {velocity_a}，B 的初速度为 {velocity_b}，"
            "碰后两球粘在一起，求碰后两球的共同速度。"
        )
        result = await collision.verify_collision(
            {**assessment["problemRef"], "stem": stem},
            physics,
            operation_id=operation_id,
        )
    except TimeoutError:
        return _receipt(assessment, target, operation_id, code="ENGINE_UNAVAILABLE")
    except _EngineRefusal as exc:
        return _receipt(assessment, target, operation_id, code=exc.code)
    old_evidence = result["evidence"]
    if result["status"] != "verified" or result["code"] != "OK" or old_evidence is None:
        return _receipt(
            assessment,
            target,
            operation_id,
            code={
                "ENGINE_RESULT_MISMATCH": _DISAGREEMENT,
                "ENGINE_UNAVAILABLE": "ENGINE_UNAVAILABLE",
            }.get(result["code"], "ENGINE_EVIDENCE_INCOMPLETE"),
        )
    value = collision._decimal((ma * va + mb * vb) / (ma + mb))
    if (
        old_evidence["problemRef"] != assessment["problemRef"]
        or old_evidence["operationId"] != operation_id
        or old_evidence["expected"] != value
        or old_evidence["unit"] != "m/s"
        or result["receiptId"] != "verify_" + canonical_digest(old_evidence)[:32]
    ):
        return _receipt(assessment, target, operation_id, code=_DISAGREEMENT)
    velocities, momentum, impact = EVIDENCE_CHECK_IDS["common_vx"]
    engine = {
        "sceneId": old_evidence["sceneId"],
        "sceneRevision": old_evidence["sceneRevision"],
        "sceneDigest": old_evidence["sceneDigest"],
        "engineId": old_evidence["engineId"],
        "engineVersion": old_evidence["engineVersion"],
    }
    return _receipt(
        assessment,
        target,
        operation_id,
        code="OK",
        value=value,
        evidence=[
            {
                "checkId": velocities,
                "method": "independent_collision_engine",
                **engine,
                "verifierId": old_evidence["verifierVersion"],
                "observed": old_evidence["observed"],
                "unit": "m/s",
                "absoluteToleranceFloor": "0.00000001",
                "relativeTolerance": "0.000001",
            },
            {"checkId": momentum, "method": "momentum_conservation", "expected": value, "unit": "m/s"},
            {
                "checkId": impact,
                "method": "first_collision_event",
                "testBenchImpactTimeSeconds": old_evidence["impactTimeSeconds"],
            },
        ],
    )


async def verify_targets(
    problem: Json,
    question: str,
    assessment: Json,
    target_ids: Sequence[str],
    physics: PhysicsRuntimeClient,
    *,
    run_id: str,
    operation_id: str,
) -> list[Json]:
    """Re-assess against the bound original; prove only sufficient requested numbers."""
    if (
        not isinstance(run_id, str)
        or not run_id.strip()
        or not isinstance(operation_id, str)
        or not 0 < len(operation_id.strip()) <= 256
        or not isinstance(target_ids, (list, tuple))
        or any(not isinstance(ident, str) for ident in target_ids)
    ):
        return []
    fresh, conditions = _assessment(problem, question, run_id)
    try:
        if fresh["problemRef"] is None or canonical_digest(assessment) != canonical_digest(fresh):
            return []
    except (TypeError, ValueError, RecursionError):
        return []
    by_id = {
        row["targetId"]: row
        for row in fresh["targets"]
        if row["form"] == "numeric" and row["status"] == "sufficient"
    }
    targets = [by_id[ident] for ident in dict.fromkeys(target_ids) if ident in by_id]
    if not targets:
        return []
    if fresh["modelRule"]["id"] == _INCLINE:
        return await _verify_incline(fresh, targets, conditions, physics, operation_id)
    return [await _verify_sticky_collision(fresh, targets[0], conditions, physics, operation_id)]
