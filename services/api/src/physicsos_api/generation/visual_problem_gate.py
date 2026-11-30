"""Match a bound problem's confirmed givens to the author's actual default simulation.

Only the caller can establish from the authorized ledger that a job is unbound and needs
no problem receipt. This local check neither replaces native/browser validation nor proves
an answer to a target. Author content is never a source of problem identity or evidence.
"""

from __future__ import annotations

import math
import re
from collections.abc import Sequence
from typing import Any

from physicsos_api.core.errors import ApiError

from .visual_contract_validation import (
    Applied,
    AuthorLesson,
    Electric,
    Gravity,
    Incline,
    Magnetic,
    VisualLessonError,
    digest,
    parse_author,
)
from .visual_physics_validation import Inputs, compile_lesson

Json = dict[str, Any]
Vector = Sequence[float]
_NEEDS = "VISUAL_PROBLEM_NEEDS_INPUT"
_UNSUPPORTED = "VISUAL_PROBLEM_UNSUPPORTED"
_MISMATCH = "VISUAL_PROBLEM_MISMATCH"
_SHA = re.compile(r"[0-9a-f]{64}")
_SOURCES = {"stem", "teacher_correction", "teacher_transcription", "pdf_page", "attachment_text"}
_AXES = {
    "right": (1, 0, 0),
    "left": (-1, 0, 0),
    "up": (0, 1, 0),
    "down": (0, -1, 0),
    "out_of_page": (0, 0, 1),
    "into_page": (0, 0, -1),
}
_UNITS = {
    "mass": "kg",
    "charge": "C",
    "gravity": "m/s^2",
    "acceleration": "m/s^2",
    "incline_angle": "deg",
    "friction_coefficient": "1",
    "initial_velocity": "m/s",
    "velocity": "m/s",
    "horizontal_speed": "m/s",
    "applied_force": "N",
    "net_force": "N",
    "normal_force": "N",
    "friction_force": "N",
    "electric_field_strength": "V/m",
    "magnetic_field_strength": "T",
}
_ASSUMPTIONS: dict[str, tuple[object, ...]] = {
    "frictionless_surface": (True, False),
    "surface_geometry": ("horizontal", "inclined"),
    "no_air_resistance": (True,),
    "ignore_gravity": (True,),
    "at_rest": (True,),
    "constant_velocity": (True,),
    "constant_acceleration": (True,),
    "charge_sign": ("negative", "positive"),
    "uniform_magnetic_field": (True,),
    "uniform_electric_field": (True,),
    "velocity_perpendicular_B": (True,),
    "velocity_parallel_B": (True,),
    **{
        key: tuple(_AXES)
        for key in (
            "initial_velocity_direction",
            "velocity_direction",
            "magnetic_field_direction",
            "electric_field_direction",
            "applied_force_direction",
            "net_force_direction",
        )
    },
}
_CONTACT = {
    "surface_geometry",
    "incline_angle",
    "frictionless_surface",
    "friction_coefficient",
    "friction_force",
    "normal_force",
}
_MAGNETIC = {
    "uniform_magnetic_field",
    "magnetic_field_strength",
    "magnetic_field_direction",
    "velocity_perpendicular_B",
    "velocity_parallel_B",
}
_ELECTRIC = {"uniform_electric_field", "electric_field_strength", "electric_field_direction"}
_APPLIED = {"applied_force", "applied_force_direction"}
_TARGETS = (
    set(_UNITS)
    | set(_ASSUMPTIONS)
    | {
        "trajectory",
        "displacement",
        "distance",
        "final_velocity",
        "force",
        "kinetic_energy",
        "magnetic_force",
        "electric_force",
        "period",
        "rotation_direction",
        "radius",
    }
)


class VisualProblemGateError(ApiError):
    """Public, bounded feedback. Only a candidate mismatch permits an author repair."""

    def __init__(self, code: str, message: str, *, key: str | None = None) -> None:
        self.repairable = code == _MISMATCH
        status = {_NEEDS: "needs_input", _UNSUPPORTED: "unsupported", _MISMATCH: "mismatch"}[code]
        details: Json = {"status": status, "repairable": self.repairable}
        # Never reflect an unknown key, teacher excerpt, author label or attachment reference.
        if key in _UNITS or key in _ASSUMPTIONS:
            details["key"] = key
            message += f" ({key})"
        super().__init__(code, 422, message, details)


def _locked(context: Json) -> Json:
    invalid = VisualProblemGateError(_NEEDS, "需要重新载入已授权的原题版本及完整条件锁。")
    if not isinstance(context, dict):
        raise invalid
    pid, rev, sha, bundle = (context.get(k) for k in ("problemId", "revision", "digest", "factBundle"))
    if not (
        isinstance(pid, str)
        and re.fullmatch(r"[A-Za-z0-9_-]{1,200}", pid)
        and type(rev) is int
        and 0 < rev < 2**53
        and isinstance(sha, str)
        and _SHA.fullmatch(sha)
        and context.get("stale", False) is False
        and isinstance(bundle, dict)
    ):
        raise invalid
    if bundle.get("status") != "locked" or bundle.get("pending") != []:
        raise VisualProblemGateError(_NEEDS, "原题仍有未确认条件或装置归属，请先确认题面。")
    if not (
        bundle.get("schemaVersion") == "problem-facts/1"
        and all(
            isinstance(bundle.get(k), str) and _SHA.fullmatch(bundle[k]) for k in ("sourceDigest", "factLock")
        )
        and isinstance(bundle.get("facts"), list)
        and bundle["facts"]
        and isinstance(bundle.get("targets"), list)
    ):
        raise invalid
    try:
        payload = {k: bundle[k] for k in ("schemaVersion", "sourceDigest", "facts", "targets")}
        if digest(payload) != bundle["factLock"]:
            raise invalid
    except (TypeError, ValueError, OverflowError, RecursionError):
        raise invalid from None
    return bundle


def _finite(value: object) -> bool:
    try:
        return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)
    except OverflowError:
        return False


def _confirmed(bundle: Json) -> tuple[dict[str, Json], set[str]]:
    facts: dict[str, Json] = {}
    targets: set[str] = set()
    for group in ("facts", "targets"):
        for row in bundle[group]:
            if not isinstance(row, dict) or not (
                row.get("status") == "confirmed"
                and isinstance(row.get("source"), str)
                and row["source"] in _SOURCES
                and isinstance(row.get("key"), str)
                and isinstance(row.get("unit"), str)
                and "value" in row
            ):
                raise VisualProblemGateError(_NEEDS, "条件或所求未得到题面来源的确认。")
            if row.keys() - {"key", "kind", "unit", "value", "status", "source", "excerpt", "sourceRef"}:
                raise VisualProblemGateError(_UNSUPPORTED, "不能忽略未识别的条件限定或物体归属。")
            key, value, unit = row["key"], row["value"], row["unit"]
            if group == "targets":
                if row.get("kind") != "target" or value != key or unit != "" or key in targets:
                    raise VisualProblemGateError(_NEEDS, "原题所求的角色不明确。")
                if key not in _TARGETS:
                    raise VisualProblemGateError(_UNSUPPORTED, "当前场景基元不能表达该原题所求。")
                targets.add(key)
                continue
            if key in facts:
                raise VisualProblemGateError(_NEEDS, "不能确定同名条件属于哪个物体或相互作用。")
            if key in _UNITS:
                if not (row.get("kind") == "quantity" and unit == _UNITS[key] and _finite(value)):
                    raise VisualProblemGateError(_NEEDS, "原题量不是已确认的有限、同量纲数值。", key=key)
                if key != "charge" and value < 0:
                    raise VisualProblemGateError(
                        _NEEDS, "有符号的原题量需要明确参考轴，不能只比较绝对值。", key=key
                    )
            elif key in _ASSUMPTIONS:
                if not (
                    row.get("kind") == "assumption"
                    and unit == ""
                    and any(type(value) is type(v) and value == v for v in _ASSUMPTIONS[key])
                ):
                    raise VisualProblemGateError(
                        _UNSUPPORTED, "当前基元不能映射这一条件的取值或方向。", key=key
                    )
            else:
                raise VisualProblemGateError(_UNSUPPORTED, "原题含有当前场景不能安全映射的条件。")
            facts[key] = {k: row[k] for k in ("kind", "key", "value", "unit")}
    return facts, targets


def _topology(author: AuthorLesson, facts: dict[str, Json], targets: set[str]) -> None:
    # v1 has no per-entity or per-force owner. An author's labels/IDs are not bindings
    # to the source. Never search across candidate bodies or laws for the right number.
    if len(author.bodies) != 1 or author.apparatus:
        raise VisualProblemGateError(_UNSUPPORTED, "当前条件锁无法证明多个物体或附加装置的归属。")
    kinds = [law.kind for law in author.interactions]
    if len(kinds) != len(set(kinds)):
        raise VisualProblemGateError(_UNSUPPORTED, "不能确定多个同类力或场与原题的逐一对应关系。")
    keys = set(facts)
    contact = bool(keys & _CONTACT)
    if (
        contact
        and "incline_angle" not in keys
        and facts.get("surface_geometry", {}).get("value") != "horizontal"
    ):
        raise VisualProblemGateError(_NEEDS, "请先确定接触面的倾角，不能用任意斜面或装饰平面代替。")
    # A sole F_net can be represented by one resultant. It does not license inventing
    # a second component to cancel gravity, an electric field, or another applied force.
    allowed = {
        "gravity": "gravity" in keys or contact,
        "incline": contact,
        "electric": bool(keys & _ELECTRIC),
        "magnetic": bool(keys & _MAGNETIC),
        "force": bool(keys & _APPLIED)
        or (bool(keys & {"net_force", "net_force_direction"}) and kinds == ["force"]),
    }
    if any(not allowed[k] for k in kinds):
        raise VisualProblemGateError(_MISMATCH, "默认场景含原题未支持的物理相互作用。")
    for target_keys, law in (
        (_CONTACT, "incline"),
        (_MAGNETIC | {"magnetic_force", "period", "rotation_direction", "radius"}, "magnetic"),
        (_ELECTRIC | {"electric_force"}, "electric"),
        (_APPLIED, "force"),
    ):
        if targets & target_keys and law not in kinds:
            raise VisualProblemGateError(_UNSUPPORTED, "当前场景没有原题所求对应的物理装置或作用力。")


def _close(a: float, b: float) -> bool:
    # No absolute epsilon: 0 C and the elementary charge are not interchangeable.
    return math.isclose(a, b, rel_tol=1e-12, abs_tol=0.0)


def _direction(v: Vector) -> str | None:
    n = math.hypot(*v)
    if not n:
        return None
    unit = [c / n for c in v]
    return next((k for k, axis in _AXES.items() if math.dist(unit, axis) <= 1e-10), None)


def _relation(a: Vector, b: Vector, *, parallel: bool) -> bool:
    na, nb = math.hypot(*a), math.hypot(*b)
    if not na or not nb:
        return False  # A zero vector has no direction.
    x, y = [v / na for v in a], [v / nb for v in b]
    if parallel:
        return min(math.dist(x, y), math.dist(x, [-v for v in y])) <= 1e-10
    return abs(math.sumprod(x, y)) <= 1e-10


def _constant(vectors: list[Vector]) -> bool:
    first = vectors[0]
    return all(all(_close(a, b) for a, b in zip(v, first, strict=True)) for v in vectors)


def _observations(
    author: AuthorLesson, default: Json, programs: Json, keys: set[str]
) -> dict[str, list[Any]]:
    body = author.bodies[0]
    inputs = Inputs(author, default["values"])
    states = [frame["bodies"][body.id] for frame in default["frames"]]
    velocities = [state["velocity"] for state in states]
    resultant = [state["netForce"] for state in states]
    mass = default["bodyFacts"][body.id]["mass"]
    charge = default["bodyFacts"][body.id]["charge"]
    initial = [velocities[0]]
    obs: dict[str, list[Any]] = {
        "mass": [mass, inputs.scalar(body.mass, "kg")],
        "charge": [charge, inputs.scalar(body.charge, "C")],
        "charge_sign": ["positive" if charge > 0 else "negative" if charge < 0 else None],
        "ignore_gravity": [not any(isinstance(law, Gravity) for law in author.interactions)],
        "no_air_resistance": [True],  # No drag primitive; extra dynamics were rejected in _topology.
        "velocity": [math.hypot(*v) for v in velocities],
        "velocity_direction": [_direction(v) for v in velocities],
        "at_rest": [all(not any(v) for v in velocities)],
        "constant_velocity": [all(not any(v) for v in resultant) and _constant(velocities)],
        "net_force": [math.hypot(*v) for v in resultant],
        "net_force_direction": [_direction(v) for v in resultant],
        "acceleration": [math.hypot(*v) / mass for v in resultant],
    }
    # An unqualified horizontal component is only unambiguous in the problem's XY plane.
    if all(v[2] == 0 for v in velocities):
        obs["horizontal_speed"] = [v[0] for v in velocities]
    if "constant_acceleration" in keys:
        straight = (
            not any(velocities[0])
            or not any(resultant[0])
            or _relation(velocities[0], resultant[0], parallel=True)
        )
        obs["constant_acceleration"] = [any(resultant[0]) and _constant(resultant) and straight]

    for law in author.interactions:
        if isinstance(law, Gravity):
            obs["gravity"] = [inputs.scalar(law.g, "m/s^2"), -states[0]["forces"][law.id][1] / mass]
        elif isinstance(law, Applied):
            force = inputs.vec(law.vector, "N")
            actual = states[0]["forces"][law.id]
            obs["applied_force"] = [math.hypot(*v) for v in (force, actual)]
            obs["applied_force_direction"] = [_direction(v) for v in (force, actual)]
        elif isinstance(law, Electric | Magnetic):
            prefix = law.kind
            field = inputs.vec(law.field, "T" if isinstance(law, Magnetic) else "N/C")
            rendered = default["apparatus"][law.id + ":field"]["direction"]
            obs[f"uniform_{prefix}_field"] = [any(field)]
            # V/m in the fact vocabulary and N/C in the electric primitive are identical SI units.
            obs[prefix + "_field_strength"] = [math.hypot(*field)]
            obs[prefix + "_field_direction"] = [_direction(v) for v in (field, rendered)]
            if isinstance(law, Magnetic):
                for key, parallel in (("velocity_parallel_B", True), ("velocity_perpendicular_B", False)):
                    if key in keys:
                        obs[key] = [_relation(v, field, parallel=parallel) for v in velocities]
        elif isinstance(law, Incline):
            # A zero friction arrow does not imply mu=0. Check the native contact
            # material, and compare the physical angle with the rendered default plane.
            (program,) = (
                p for p in programs["programs"] if p["variantId"] == "default" and p["bodyId"] == body.id
            )
            (part,) = program["parts"]
            native = part["scene"]
            angle = inputs.scalar(law.angle, "deg")
            surface = default["apparatus"][law.id + ":surface"]
            angles = [
                angle,
                native["observableDefinitions"][0]["parameters"]["angle"],
                -math.degrees(surface["rotation"][2]),
            ]
            mu = [inputs.scalar(law.friction, "1"), native["bodies"][0]["material"]["frictionCoefficient"]]
            if any(mu) and not keys & {"frictionless_surface", "friction_coefficient", "friction_force"}:
                raise VisualProblemGateError(_MISMATCH, "默认场景增加了原题未支持的接触摩擦。")
            obs["incline_angle"] = angles
            obs["surface_geometry"] = ["horizontal" if x == 0 else "inclined" for x in angles]
            obs["friction_coefficient"] = mu
            obs["frictionless_surface"] = [x == 0 for x in mu]
            for kind in ("normal", "friction"):
                obs[kind + "_force"] = [math.hypot(*s["forces"][law.id + ":" + kind]) for s in states]
            vel = native["bodies"][0]["velocity"]["vector"]
            initial.append([vel[k] for k in "xyz"])

    if not any(isinstance(law, Incline) for law in author.interactions):
        initial.append(inputs.vec(body.velocity, "m/s"))
    obs["initial_velocity"] = [math.hypot(*v) for v in initial]
    obs["initial_velocity_direction"] = [_direction(v) for v in initial]
    return obs


def verify_problem_lesson(context: dict[str, Any], raw_author_lesson: dict[str, Any]) -> dict[str, Any]:
    """Return a private-data-free conditions receipt, or raise VisualProblemGateError.

    sceneSha256 is the existing validator's normalized author hash. sceneDefaultsSha256
    hashes its exact engine.variants[0], independent of the task/lease, never a slider
    label, another variant, or an author-provided engine. Targets are not matched givens.
    """
    bundle = _locked(context)
    facts, targets = _confirmed(bundle)
    keys = set(facts)
    try:
        author = parse_author(raw_author_lesson)
        _topology(author, facts, targets)
        lesson, programs = compile_lesson(author, "visual-problem-gate", 1)
        default = lesson["engine"]["variants"][0]
        declared = {p.id: p.default for p in author.parameters}
        if (
            default["id"] != "default"
            or default["values"] != declared
            or {p["id"]: p["default"] for p in lesson["parameters"]} != declared
        ):
            raise VisualProblemGateError(_MISMATCH, "实际默认变体与参数默认档不一致。")
        observed = _observations(author, default, programs, keys)
        for key, fact in facts.items():
            if key == "horizontal_speed" and key not in observed:
                raise VisualProblemGateError(_UNSUPPORTED, "三维场景不能唯一映射题面的水平分量。", key=key)
            values = observed.get(key)
            wanted = fact["value"]
            if (
                values
                and key
                in {
                    "velocity",
                    "velocity_direction",
                    "horizontal_speed",
                    "net_force",
                    "net_force_direction",
                    "friction_force",
                    "acceleration",
                }
                and not all(_close(x, values[0]) if key in _UNITS else x == values[0] for x in values)
            ):
                raise VisualProblemGateError(_NEEDS, "此量随时间变化，原题条件需明确对应的时刻。", key=key)
            if not values or not all(
                _close(x, wanted) if key in _UNITS else type(x) is type(wanted) and x == wanted
                for x in values
            ):
                raise VisualProblemGateError(
                    _MISMATCH, "默认场景缺少对应基元，或其物理值与锁定条件不符。", key=key
                )
        return {
            "status": "matched",
            "problemId": context["problemId"],
            "revision": context["revision"],
            "problemDigest": context["digest"],
            "factLock": bundle["factLock"],
            "sceneDefaultsSha256": digest(default),
            "sceneSha256": digest(author.model_dump(mode="json")),
            "matched": list(facts.values()),
        }
    except VisualLessonError as exc:
        if exc.code == "VISUAL_NEEDS_MATERIAL":
            raise VisualProblemGateError(_NEEDS, "缺少构建对应场景所需的条件。") from None
        if not exc.repairable:
            raise VisualProblemGateError(_UNSUPPORTED, "当前物理基元不能核验该场景。") from None
        raise VisualProblemGateError(_MISMATCH, "作者场景的物理结构、单位或参数绑定不正确。") from None
    except (ArithmeticError, ValueError, TypeError, KeyError, IndexError):
        raise VisualProblemGateError(_UNSUPPORTED, "无法从实际默认变体取得有限、同源的核验量。") from None
