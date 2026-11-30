"""Compile dimensioned primitives into exact frames and independent PhysicsScene projections.

The private compute service verifies each native projection. The worker replays those same
scenes in the native engines, lifts their state vectors back to world axes, and compares
them with the published frames. Neither frames nor physical conclusions are author inputs.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Sequence
from typing import Any

from .visual_contract_validation import (
    Applied,
    Atom,
    AuthorLesson,
    Body,
    Electric,
    Gravity,
    Incline,
    Magnetic,
    ParamRef,
    VisualLessonError,
    parameter_grid,
    unsupported,
)

Json = dict[str, Any]
Vec = tuple[float, float, float]
ZERO: Vec = (0, 0, 0)
X: Vec = (1, 0, 0)
Y: Vec = (0, 1, 0)
Z: Vec = (0, 0, 1)
ENGINE_BUILD = "physicsos-visual-composition:1"


def add(a: Vec, b: Vec) -> Vec:
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def mul(a: Vec, k: float) -> Vec:
    return (a[0] * k, a[1] * k, a[2] * k)


def total(vectors: Iterable[Vec]) -> Vec:
    result = ZERO
    for v in vectors:
        result = add(result, v)
    return result


def dot(a: Vec, b: Vec) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def cross(a: Vec, b: Vec) -> Vec:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def norm(v: Vec) -> float:
    return math.hypot(*v)


def unit(v: Vec) -> Vec:
    return mul(v, 1 / norm(v))


def xyz(v: Vec) -> Json:
    return dict(zip("xyz", v, strict=True))


def q(value: float, symbol: str, dimension: str) -> Json:
    return {"value": value, "unit": symbol, "dimension": dimension}


def qv(v: Vec, symbol: str, dimension: str) -> Json:
    return {"vector": xyz(v), "unit": symbol, "dimension": dimension}


class Inputs:
    def __init__(self, lesson: AuthorLesson, values: dict[str, float]) -> None:
        self.units = {p.id: p.unit for p in lesson.parameters}
        self.values = values
        self.used: set[str] = set()

    def scalar(self, value: Atom, symbol: str) -> float:
        if isinstance(value, ParamRef):
            if self.units.get(value.param) != symbol:
                raise VisualLessonError("VISUAL_UNIT_MISMATCH", f"参数 {value.param} 必须声明单位 {symbol}。")
            self.used.add(value.param)
            return self.values[value.param]
        return value

    def vec(self, values: Sequence[Atom], symbol: str) -> Vec:
        a, b, c = (self.scalar(x, symbol) for x in values)
        return a, b, c


def _scene(sid: str, revision: int, duration: float) -> Json:
    result: Json = {
        key: []
        for key in (
            "bodies",
            "particles",
            "fields",
            "forces",
            "constraints",
            "regions",
            "boundaries",
            "circuits",
            "opticalBenches",
            "acousticBenches",
            "fluidTanks",
            "thermalBenches",
            "leverBenches",
            "observableDefinitions",
            "measurementDefinitions",
            "annotations",
        )
    }
    result.update(
        {
            "schemaVersion": "physics-scene/1.0",
            "id": sid,
            "revision": revision,
            "dimension": "2d",
            "coordinateSystem": {
                "type": "cartesian",
                "origin": xyz(ZERO),
                "axes": {"x": xyz(X), "y": xyz(Y), "z": xyz(Z)},
                "lengthUnit": "m",
            },
            "timeline": {
                "currentTime": q(0, "s", "time"),
                "startTime": q(0, "s", "time"),
                "endTime": q(duration, "s", "time"),
                "state": "idle",
                "playbackRate": 1,
            },
            "metadata": {"createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": "2026-01-01T00:00:00.000Z"},
        }
    )
    return result


def _native_body(body_id: str, mass: float, velocity: Vec) -> Json:
    return {
        "id": body_id,
        "type": "rigid_body",
        "mass": q(mass, "kg", "mass"),
        "position": qv(ZERO, "m", "length"),
        "velocity": qv(velocity, "m/s", "velocity"),
        "shape": {"type": "circle", "radius": q(0.5, "m", "length")},
    }


def _linear(
    sid: str, revision: int, duration: float, body: str, mass: float, velocity: Vec, accel: Vec
) -> Json:
    # The span of v0 and a is at most two dimensional, in any world orientation.
    e1 = unit(velocity) if norm(velocity) else unit(accel) if norm(accel) else X
    axis = cross(e1, accel)
    if norm(axis) > 1e-12 * norm(accel):
        e2 = unit(cross(axis, e1))
    else:
        e2 = unit(cross(e1, X if abs(e1[0]) < 0.8 else Y))
    v = (dot(velocity, e1), dot(velocity, e2), 0.0)
    a = (dot(accel, e1), dot(accel, e2), 0.0)
    scene = _scene(sid + "-linear", revision, duration)
    obj = _native_body(body, mass, v)
    obj["acceleration"] = qv(a, "m/s^2", "acceleration")
    scene["bodies"].append(obj)
    end_speed = norm(add(v, mul(a, duration)))
    return {
        "engineId": "engine-mechanics",
        "axes": [e1, e2],
        "scene": scene,
        "observables": {"final_velocity": {"unit": "m/s", "value": end_speed}},
    }


def _circulation(
    sid: str,
    revision: int,
    duration: float,
    body: str,
    mass: float,
    charge: float,
    field: float,
    speed: float,
    axes: list[Vec],
) -> Json:
    scene = _scene(sid + "-orbit", revision, duration)
    scene["particles"] = [
        {
            "id": body,
            "type": "particle",
            "mass": q(mass, "kg", "mass"),
            "charge": q(charge, "C", "electric_charge"),
            "position": qv(ZERO, "m", "length"),
            "velocity": qv((speed, 0, 0), "m/s", "velocity"),
        }
    ]
    scene["fields"] = [
        {
            "id": "_magnetic",
            "type": "uniform_magnetic",
            "magneticFluxDensity": qv((0, 0, field), "T", "magnetic_flux_density"),
        }
    ]
    omega = abs(charge) * field / mass
    return {
        "engineId": "engine-magnetic",
        "axes": axes,
        "scene": scene,
        "observables": {
            "cyclotron_radius": {"value": speed / omega, "unit": "m"},
            "cyclotron_period": {"value": math.tau / omega, "unit": "s"},
            "lorentz_force_magnitude": {"value": abs(charge) * speed * field, "unit": "N"},
        },
    }


def _incline_state(t: float, speed: float, downslope: float, limit: float) -> tuple[float, float, float]:
    # Equal static/kinetic Coulomb coefficients. Re-evaluate static contact at a stop;
    # extending kinetic friction through zero would accelerate a block uphill at rest.
    rest_a = max(0.0, downslope - limit)
    a = downslope - math.copysign(limit, speed) if abs(speed) > 1e-10 else rest_a
    stop = -speed / a if speed * a < 0 else math.inf
    if t < stop:
        return speed * t + 0.5 * a * t * t, speed + a * t, a
    h = t - stop
    return 0.5 * speed * stop + 0.5 * rest_a * h * h, rest_a * h, rest_a


def _on_ramp(
    sid: str,
    revision: int,
    duration: float,
    inputs: Inputs,
    body: Body,
    mass: float,
    origin: Vec,
    v0: Vec,
    law: Incline,
    gravity: Gravity,
    times: list[float],
) -> tuple[list[Json], Json, Json]:
    angle, mu = inputs.scalar(law.angle, "deg"), inputs.scalar(law.friction, "1")
    speed, g = inputs.scalar(law.speed, "m/s"), inputs.scalar(gravity.g, "m/s^2")
    if not 0 <= angle < 90 or not 0 <= mu <= 10 or not g > 0 or v0 != ZERO:
        raise unsupported("斜面需要 0≤倾角<90°、非负摩擦系数、向下重力；初速仅用沿坡 speed 声明。")
    rad = math.radians(angle)
    along, normal = (math.cos(rad), -math.sin(rad), 0.0), (math.sin(rad), math.cos(rad), 0.0)
    n_force, down = mass * g * normal[1], g * -along[1]
    scene = _scene(sid + "-contact", revision, duration)
    obj = _native_body(body.id, mass, mul(along, speed))
    obj["material"] = {"frictionCoefficient": mu}
    scene["bodies"] = [obj]
    scene["fields"] = [
        {"id": "_gravity", "type": "uniform_gravity", "acceleration": qv((0, -g, 0), "m/s^2", "acceleration")}
    ]
    scene["observableDefinitions"] = [
        {
            "id": "_incline",
            "type": "geometry",
            "visible": True,
            "parameters": {"kind": "incline", "angle": angle},
        }
    ]
    scene["forces"] = [{"id": "_normal", "type": "normal", "targetId": body.id, "model": "surface_normal"}]
    if mu:
        scene["forces"].append(
            {"id": "_friction", "type": "friction", "targetId": body.id, "model": "kinetic_friction"}
        )
    frames = []
    positions = []
    for t in times:
        s, v, a = _incline_state(t, speed, down, mu * n_force / mass)
        positions.append(s)
        forces = {
            gravity.id: (0.0, -mass * g, 0.0),
            law.id + ":normal": mul(normal, n_force),
            law.id + ":friction": mul(along, mass * (a - down)),
        }
        frames.append(
            {
                "position": add(origin, mul(along, s)),
                "velocity": mul(along, v),
                "forces": forces,
                "netForce": total(forces.values()),
            }
        )
    observables = {
        "normal_force": {"value": n_force, "unit": "N"},
        "friction_force": {"value": abs(mass * (a - down)), "unit": "N"},
        "incline_acceleration": {"value": a, "unit": "m/s^2"},
    }
    # Position is the contact body's centre. Put the top face, not the centre of the slab, below it.
    length = max(positions) - min(positions) + body.size[0] * 3
    thickness = body.size[1] * 0.20
    center = add(
        add(origin, mul(along, (max(positions) + min(positions)) / 2)),
        mul(normal, -(body.size[1] + thickness) / 2),
    )
    surface = {
        "position": center,
        "size": [length, thickness, body.size[2] * 3],
        "rotation": [0.0, 0.0, -rad],
    }
    return (
        frames,
        {"engineId": "engine-mechanics", "scene": scene, "axes": [X, Y], "observables": observables},
        surface,
    )


def _free(
    sid: str,
    revision: int,
    duration: float,
    body: Body,
    mass: float,
    charge: float,
    origin: Vec,
    v0: Vec,
    forces: dict[str, Vec],
    magnetic: tuple[str, Vec] | None,
    times: list[float],
) -> tuple[list[Json], list[Json]]:
    accel = mul(total(forces.values()), 1 / mass)
    linear_v, linear_a = v0, accel
    parts: list[Json] = []
    e1, e2, omega, speed = X, Y, 0.0, 0.0
    if magnetic is not None:
        field = magnetic[1]
        n = unit(field)
        omega = charge * norm(field) / mass
        if not math.isfinite(omega) or omega == 0 or abs(omega) * duration > 3.001 * math.tau:
            raise unsupported("采样窗口不能数值分辨当前回旋周期，请提供至多三圈的物理时间窗口。")
        # In the force-drift frame only a parallel acceleration and a transverse circle remain.
        drift = mul(cross(accel, n), 1 / omega)
        linear_v, linear_a = add(drift, mul(n, dot(v0, n))), mul(n, dot(accel, n))
        transverse = add(v0, mul(linear_v, -1))
        speed = norm(transverse)
        if speed > 1e-13 * max(norm(v0), norm(drift)):
            e1, e2 = unit(transverse), unit(cross(n, transverse))
            parts.append(
                _circulation(sid, revision, duration, body.id, mass, charge, norm(field), speed, [e1, e2])
            )
        else:
            speed = 0.0
    if not parts or linear_v != ZERO or linear_a != ZERO:
        parts.append(_linear(sid, revision, duration, body.id, mass, linear_v, linear_a))
    frames = []
    for t in times:
        v = add(linear_v, mul(linear_a, t))
        p = add(origin, add(mul(linear_v, t), mul(linear_a, 0.5 * t * t)))
        if speed:
            phase = omega * t
            v = add(v, add(mul(e1, speed * math.cos(phase)), mul(e2, -speed * math.sin(phase))))
            p = add(
                p,
                add(
                    mul(e1, speed * math.sin(phase) / omega),
                    mul(e2, -speed * 2 * math.sin(phase / 2) ** 2 / omega),
                ),
            )
        forces_t = dict(forces)
        if magnetic is not None:
            forces_t[magnetic[0]] = mul(cross(v, magnetic[1]), charge)
        frames.append(
            {"position": p, "velocity": v, "forces": forces_t, "netForce": total(forces_t.values())}
        )
    return frames, parts


def _body(
    lesson: AuthorLesson,
    sid: str,
    revision: int,
    variant: str,
    inputs: Inputs,
    body: Body,
    times: list[float],
) -> tuple[list[Json], Json, Json, Json]:
    mass, charge = inputs.scalar(body.mass, "kg"), inputs.scalar(body.charge, "C")
    if not 1e-36 <= mass <= 1e12:
        raise unsupported("质量必须为正且在可验证的数值范围内。")
    origin = inputs.vec(body.position, "m")
    v0 = inputs.vec(body.velocity, "m/s")
    laws = [law for law in lesson.interactions if law.body == body.id]
    ramps = [law for law in laws if isinstance(law, Incline)]
    gravities = [law for law in laws if isinstance(law, Gravity)]
    magnets = [law for law in laws if isinstance(law, Magnetic)]
    if (
        len(gravities) > 1
        or len(magnets) > 1
        or (ramps and (len(ramps) != 1 or len(gravities) != 1 or len(laws) != 2))
    ):
        raise unsupported("同一物体只允许一个重力或磁场；受约束斜面仅支持重力、支持力和摩擦。")
    apparatus: Json = {}
    subid = f"{sid}-{variant}-{body.id}"
    if ramps:
        frames, part, surface = _on_ramp(
            subid, revision, times[-1], inputs, body, mass, origin, v0, ramps[0], gravities[0], times
        )
        parts = [part]
        apparatus[ramps[0].id + ":surface"] = surface
        apparatus[body.id] = {"position": origin, "rotation": surface["rotation"], "size": list(body.size)}
    else:
        forces: dict[str, Vec] = {}
        fields: list[tuple[str, Vec]] = []
        magnetic: tuple[str, Vec] | None = None
        for law in laws:
            if isinstance(law, Gravity):
                g = inputs.scalar(law.g, "m/s^2")
                if g <= 0:
                    raise unsupported("重力 g 必须为正。")
                forces[law.id] = (0.0, -mass * g, 0.0)
            elif isinstance(law, Applied):
                forces[law.id] = inputs.vec(law.vector, "N")
            elif isinstance(law, (Electric, Magnetic)):
                field = inputs.vec(law.field, "T" if isinstance(law, Magnetic) else "N/C")
                if charge == 0 or not norm(field):
                    raise unsupported("电磁基元需要非零粒子电荷和场矢量。")
                fields.append((law.id, field))
                if isinstance(law, Magnetic):
                    magnetic = (law.id, field)
                else:
                    forces[law.id] = mul(field, charge)
        frames, parts = _free(
            subid, revision, times[-1], body, mass, charge, origin, v0, forces, magnetic, times
        )
        for key, field in fields:
            bounds = [
                (min(f["position"][i] for f in frames), max(f["position"][i] for f in frames))
                for i in range(3)
            ]
            side = max(max(hi - lo for lo, hi in bounds), max(body.size) * 3)
            apparatus[key + ":field"] = {
                "position": [(lo + hi) / 2 for lo, hi in bounds],
                "rotation": ZERO,
                "size": [max(hi - lo, side * 0.35) + max(body.size) * 2 for lo, hi in bounds],
                "direction": unit(field),
            }
    program = {"bodyId": body.id, "variantId": variant, "origin": origin, "mass": mass, "parts": parts}
    return frames, program, apparatus, {"mass": mass, "charge": charge}


def _objects(lesson: AuthorLesson, default: Json) -> tuple[list[Json], list[Json]]:
    objects: list[Json] = []
    bindings: list[Json] = []

    def obj(oid: str, label: str, kind: str, role: str, color: str, geom: Json) -> None:
        objects.append(
            {
                "id": oid,
                "label": label,
                "kind": kind,
                "role": role,
                "color": color,
                "position": geom.get("position", ZERO),
                "size": geom.get("size", (1, 1, 1)),
                "rotation": geom.get("rotation", ZERO),
            }
        )

    for body in lesson.bodies:
        first = default["frames"][0]["bodies"][body.id]
        geom = default["apparatus"].get(body.id, {"position": first["position"], "size": body.size})
        obj(body.id, body.label, body.shape, "body", body.color, geom)
        bindings.append({"objectId": body.id, "bodyId": body.id, "quantity": "position"})
        for quantity, kind, role, label, color in (
            ("trajectory", "trajectory", "trajectory", "轨迹", body.color),
            ("velocity", "arrow", "velocity", "速度", "#20836c"),
            ("netForce", "arrow", "force", "合力", "#a13657"),
        ):
            oid = f"{body.id}:{quantity}"
            obj(oid, body.label + " · " + label, kind, role, color, {})
            bindings.append({"objectId": oid, "bodyId": body.id, "quantity": quantity})
        kinds = {law.id: law.kind for law in lesson.interactions if law.body == body.id}
        styles = {
            "gravity": ("重力", "#eb6834"),
            "force": ("外力", "#975725"),
            "magnetic": ("洛伦兹力", "#396bab"),
            "electric": ("电场力", "#956123"),
            "normal": ("支持力", "#2a78d6"),
            "friction": ("摩擦力", "#935bb2"),
        }
        for force_id in first["forces"]:
            kind = force_id.split(":")[1] if ":" in force_id else kinds[force_id]
            label, color = styles[kind]
            if kind == "force" and list(kinds.values()).count("force") > 1:
                label += " " + force_id
            oid = body.id + ":force:" + force_id
            obj(oid, body.label + " · " + label, "arrow", "force", color, {})
            bindings.append({"objectId": oid, "bodyId": body.id, "quantity": "force", "forceId": force_id})
    for key, geom in default["apparatus"].items():
        if key.endswith(":surface"):
            obj(key, "斜面", "plane", "apparatus", "#e0d7c5", geom)
        elif key.endswith(":field"):
            law = next(law for law in lesson.interactions if law.id == key.split(":")[0])
            obj(
                key,
                "匀强磁场" if isinstance(law, Magnetic) else "匀强电场",
                "field",
                "field",
                "#608f87",
                geom,
            )
    for prop in lesson.apparatus:
        obj(prop.id, prop.label, prop.kind, "apparatus", prop.color, prop.model_dump())
    return objects, bindings


def compile_lesson(author: AuthorLesson, scene_id: str, revision: int) -> tuple[Json, Json]:
    variants: list[Json] = []
    programs: list[Json] = []
    # A common grid makes an A/B comparison a real same-time measurement. Never infer frames in the UI.
    segments = max(64, min(192, math.ceil(author.durationSeconds * 30)))
    segments = (segments + 3) // 4 * 4
    times = [author.durationSeconds * (i / segments) for i in range(segments + 1)]
    for vid, values in parameter_grid(author):
        inputs = Inputs(author, values)
        batches, apparatus, facts = {}, {}, {}
        for body in author.bodies:
            states, program, geometry, body_facts = _body(
                author, scene_id, revision, vid, inputs, body, times
            )
            programs.append(program)
            batches[body.id] = states
            apparatus.update(geometry)
            facts[body.id] = body_facts
        if inputs.used != set(values):
            raise VisualLessonError("VISUAL_PARAMETER_UNBOUND", "每个可调参数都必须绑定有单位的物理输入。")
        frames = [
            {"t": t, "bodies": {bid: states[i] for bid, states in batches.items()}}
            for i, t in enumerate(times)
        ]
        variants.append(
            {"id": vid, "values": values, "apparatus": apparatus, "bodyFacts": facts, "frames": frames}
        )
    objects, bindings = _objects(author, variants[0])
    return {
        "schemaVersion": 1,
        "sceneId": scene_id,
        "revision": revision,
        "title": author.title,
        "mode": author.mode,
        "durationSeconds": author.durationSeconds,
        "steps": [s.model_dump() for s in author.steps],
        "parameters": [p.model_dump() for p in author.parameters],
        "objects": objects,
        "frameBindings": bindings,
        "units": {"position": "m", "velocity": "m/s", "force": "N", "time": "s", "mass": "kg", "charge": "C"},
        "engine": {"buildId": ENGINE_BUILD, "variants": variants},
    }, {"programs": programs}
