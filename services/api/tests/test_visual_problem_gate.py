"""Source/role/default binding tests. No models, databases, renderers or network."""

import json
import math
from copy import deepcopy
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

from physicsos_api.conversations.problem_facts import build_problem_facts
from physicsos_api.core.errors import ApiError
from physicsos_api.generation import visual_lesson
from physicsos_api.generation import visual_problem_gate as gate
from physicsos_api.generation.visual_contract_validation import digest, parse_author
from physicsos_api.generation.visual_physics_validation import compile_lesson
from test_visual_lesson import BINDING, InclineCompute, configured, fake_browser

STEM = "质量2 kg的滑块从静止释放，光滑斜面，斜面倾角30°，g=9.8 m/s²。求加速度。"
MAGNET = (
    "带负电粒子在匀强磁场中，电荷量q=-1 C，质量1 kg，B=2 T，磁场方向垂直纸面向里，"
    "初速度5 m/s，初速度方向水平向右，速度方向与磁场方向垂直。不计重力。求轨迹。"
)
NEEDS = "VISUAL_PROBLEM_NEEDS_INPUT"
UNSUPPORTED = "VISUAL_PROBLEM_UNSUPPORTED"
MISMATCH = "VISUAL_PROBLEM_MISMATCH"


def context(stem=STEM, *, revision=1, **kwargs):
    return {
        "problemId": "prob_example",
        "revision": revision,
        "digest": digest([stem, revision, kwargs]),
        "factBundle": build_problem_facts(stem, **kwargs),
        "stale": False,
        "stem": stem,
    }


def ramp():
    r = json.loads((Path(__file__).parent / "fixtures" / "visual-lessons.json").read_text())["incline"]
    r["interactions"][0]["g"] = 9.8
    r["interactions"][1]["friction"] = 0
    r["parameters"][0]["values"] = [20, 30, 45]
    return r


def single(*laws, mass=2, charge=0, velocity=None):
    r = ramp()
    r["parameters"] = [
        {"id": "m", "label": "质量", "unit": "kg", "default": mass, "values": [mass, 2 * mass]}
    ]
    r["bodies"][0].update(mass={"param": "m"}, charge=charge, velocity=velocity or [0, 0, 0])
    r["interactions"] = [{"id": "law" + str(i), "body": "cart", **law} for i, law in enumerate(laws)]
    return r


def field():
    return single({"kind": "magnetic", "field": [0, 0, -2]}, mass=1, charge=-1, velocity=[5, 0, 0])


def reject(ctx, raw, code):
    with pytest.raises(gate.VisualProblemGateError) as caught:
        gate.verify_problem_lesson(ctx, raw)
    exc = caught.value
    assert isinstance(exc, ApiError) and (exc.code, exc.status) == (code, 422)
    assert exc.repairable is (code == MISMATCH) and exc.details["repairable"] is exc.repairable
    assert (
        exc.details["status"]
        == {NEEDS: "needs_input", UNSUPPORTED: "unsupported", MISMATCH: "mismatch"}[code]
    )
    return exc


def test_locked_receipt_binds_exact_validator_inputs_and_only_confirmed_givens():
    ctx, raw = context(), ramp()
    before = deepcopy((ctx, raw))
    proof = gate.verify_problem_lesson(ctx, raw)
    assert (ctx, raw) == before and proof == gate.verify_problem_lesson(ctx, raw)
    author = parse_author(raw)
    compiled, _ = compile_lesson(author, "visual-real-job-name", 89)
    assert proof == {
        "status": "matched",
        "problemId": ctx["problemId"],
        "revision": 1,
        "problemDigest": ctx["digest"],
        "factLock": ctx["factBundle"]["factLock"],
        "sceneSha256": digest(author.model_dump(mode="json")),
        "sceneDefaultsSha256": digest(compiled["engine"]["variants"][0]),
        "matched": [{k: r[k] for k in ("kind", "key", "value", "unit")} for r in ctx["factBundle"]["facts"]],
    }
    assert {r["key"] for r in proof["matched"]} == {
        "mass",
        "initial_velocity",
        "frictionless_surface",
        "surface_geometry",
        "incline_angle",
        "gravity",
    }
    assert "acceleration" not in str(proof) and "friction_coefficient" not in str(proof)


def test_exploration_can_change_angle_and_mu_but_not_the_credited_default():
    ctx, raw = context(), ramp()
    base = gate.verify_problem_lesson(ctx, raw)
    raw["parameters"][0]["values"] = [10, 30, 65]
    other = gate.verify_problem_lesson(ctx, raw)
    assert (
        base["sceneDefaultsSha256"] == other["sceneDefaultsSha256"]
        and base["sceneSha256"] != other["sceneSha256"]
    )
    raw["parameters"].append({"id": "mu", "label": "摩擦系数", "unit": "1", "default": 0, "values": [0, 0.2]})
    raw["interactions"][1]["friction"] = {"param": "mu"}
    assert gate.verify_problem_lesson(ctx, raw)["factLock"] == base["factLock"]
    raw["parameters"][1]["default"] = 0.2
    assert reject(ctx, raw, MISMATCH).details["key"] == "frictionless_surface"


@pytest.mark.parametrize(
    ("field_name", "expected"),
    [
        ("friction", "frictionless_surface"),
        ("default", "incline_angle"),
        ("g", "gravity"),
        ("speed", "initial_velocity"),
        ("mass", "mass"),
    ],
)
def test_unrelated_numbers_text_and_exploration_are_not_evidence(field_name, expected):
    raw = ramp()
    raw["steps"][0]["text"] = "光滑斜面30°，质量2 kg，从静止释放，g=9.8 m/s²。"
    raw["bodies"][0]["position"] = [30, 9.8, 2]
    if field_name in ("friction", "speed"):
        raw["interactions"][1][field_name] = 0.2
    elif field_name == "default":
        raw["parameters"][0]["default"] = 45
    elif field_name == "g":
        raw["interactions"][0]["g"] = 10
    else:
        raw["bodies"][0]["mass"] = 30
    assert reject(context(), raw, MISMATCH).details["key"] == expected


@pytest.mark.parametrize("broken", ["selection", "values", "parameter", "plane", "material"])
def test_actual_default_variant_checked_even_when_author_defaults_look_correct(monkeypatch, broken):
    def wrong_default(*args):
        lesson, native = compile_lesson(*args)
        variants = lesson["engine"]["variants"]
        if broken == "selection":
            variants[0] = next(v for v in variants if v["values"]["theta"] == 45)
        elif broken == "values":
            variants[0]["values"]["theta"] = 45
        elif broken == "parameter":
            lesson["parameters"][0]["default"] = 45
        elif broken == "plane":
            variants[0]["apparatus"]["ramp:surface"]["rotation"] = [0, 0, -0.7853981633974483]
        else:
            native["programs"][0]["parts"][0]["scene"]["bodies"][0]["material"]["frictionCoefficient"] = 0.2
        return lesson, native

    monkeypatch.setattr(gate, "compile_lesson", wrong_default)
    reject(context(), ramp(), MISMATCH)


def test_revisions_not_what_ifs_change_expected_values_and_lock():
    raw, original = ramp(), context()
    old = gate.verify_problem_lesson(original, raw)
    change = {"revision": 2, "text": "倾角由30°改为45°。质量由2 kg改为3 kg。"}
    updated = context(revision=2, corrections=[change])
    assert updated["factBundle"]["status"] == "locked"
    reject(updated, raw, MISMATCH)
    raw["parameters"][0]["default"], raw["bodies"][0]["mass"] = 45, 3
    new = gate.verify_problem_lesson(updated, raw)
    assert new["revision"] == 2 and new["problemId"] == old["problemId"]
    for key in ("problemDigest", "factLock", "sceneDefaultsSha256", "sceneSha256"):
        assert new[key] != old[key]
    reject(original, raw, MISMATCH)
    explore = context(corrections=[{"text": "如果倾角改为45°会怎样？", "revision": 2}])
    assert gate.verify_problem_lesson(explore, ramp())["factLock"] == old["factLock"]


def test_same_digit_with_wrong_unit_on_either_side_is_not_a_match():
    ctx, raw = context("质量2 kg，倾角30 N。"), ramp()
    assert ctx["factBundle"]["status"] == "pending"
    reject(ctx, raw, NEEDS)
    raw["parameters"][0]["unit"] = "N"
    reject(context(), raw, MISMATCH)
    ctx = context(STEM.replace("质量2 kg", "质量2000 g"))
    assert gate.verify_problem_lesson(ctx, ramp())["status"] == "matched"


@pytest.mark.parametrize(
    "damaged", ["stale", "id", "revision", "digest", "factLock", "pending", "fact", "target"]
)
def test_integrity_of_the_actual_context_and_entire_bundle(damaged):
    ctx = context()
    if damaged in ("stale", "id", "revision", "digest"):
        field_name, bad = {
            "stale": ("stale", True),
            "id": ("problemId", ""),
            "revision": ("revision", True),
            "digest": ("digest", "invalid"),
        }[damaged]
        ctx[field_name] = bad
    elif damaged in ("factLock", "pending"):
        ctx["factBundle"][damaged] = "0" * 64 if damaged == "factLock" else [{"status": "pending"}]
    elif damaged == "fact":
        ctx["factBundle"]["facts"][0]["status"] = "pending"
    else:
        ctx["factBundle"]["targets"].clear()
    reject(ctx, ramp(), NEEDS)


def test_private_attachment_evidence_is_bound_but_not_echoed_on_success_or_failure():
    ref = {"attachmentId": "att_private_name", "sha256": "e" * 64, "page": 7}
    ctx = context("如图，求加速度。", image_refs=[ref])
    pending_error = reject(ctx, ramp(), NEEDS)
    source = "教师私有笔记抬头。" + STEM
    ctx = context(
        "如图，求加速度。",
        image_refs=[ref],
        transcriptions=[{**ref, "text": source, "confirmedBy": "teacher"}],
    )
    proof = gate.verify_problem_lesson(ctx, ramp())
    raw = ramp()
    raw["parameters"][0]["default"] = 45
    mismatch = reject(ctx, raw, MISMATCH)
    public = json.dumps(
        [proof, pending_error.details, str(pending_error), mismatch.details, str(mismatch)],
        ensure_ascii=False,
    )
    for private in (
        "att_private_name",
        "e" * 64,
        "excerpt",
        "sourceRef",
        "attachmentId",
        "page",
        "教师私有",
        STEM,
    ):
        assert private not in public


@pytest.mark.parametrize(
    "raw_update",
    [
        {"problemRef": None},
        {"problemRef": {"mode": "free"}},
        {"factLock": "a" * 64},
        {"engine": {"variants": [{"id": "default"}]}},
    ],
)
def test_author_cannot_choose_free_creation_or_set_the_problem_receipt(raw_update):
    raw = ramp() | raw_update
    reject(context(), raw, MISMATCH)
    reject({}, raw, NEEDS)  # Absent authority is never a positive or skipped problem receipt.
    reject({"problemRef": None}, raw, NEEDS)
    assert parse_author(single()).interactions == []  # Existing unbound author contract remains untouched.


async def test_receipt_matches_real_validation_path_with_offline_service_doubles(monkeypatch):
    raw = ramp()
    raw["interactions"][0]["g"], raw["interactions"][1]["friction"] = 10, 0.1
    ctx = context("质量2 kg的滑块从静止释放，斜面倾角30°，动摩擦因数0.1，g=10 m/s²。求加速度。")
    receipt = gate.verify_problem_lesson(ctx, raw)
    monkeypatch.setattr(
        visual_lesson, "_call_worker", AsyncMock(side_effect=lambda url, token, body: fake_browser(body))
    )
    verified = await visual_lesson.validate_lesson(
        raw, settings=configured(), physics=InclineCompute(), **BINDING
    )
    assert verified["report"]["passed"] is True
    assert receipt["sceneSha256"] == verified["report"]["sceneSha256"]
    assert receipt["sceneDefaultsSha256"] == digest(verified["lesson"]["engine"]["variants"][0])


def test_magnetic_field_charge_speed_magnitude_and_direction_are_independent():
    ctx = context(MAGNET.replace("B=2 T", "B=2000 mT").replace("初速度5 m/s", "初速度18 km/h"))
    receipt = gate.verify_problem_lesson(ctx, field())
    assert {row["key"]: row["value"] for row in receipt["matched"]} == {
        "mass": 1,
        "charge": -1,
        "charge_sign": "negative",
        "ignore_gravity": True,
        "uniform_magnetic_field": True,
        "magnetic_field_strength": 2,
        "magnetic_field_direction": "into_page",
        "initial_velocity": 5,
        "initial_velocity_direction": "right",
        "velocity_perpendicular_B": True,
    }


@pytest.mark.parametrize(
    ("part", "change"),
    [
        ("body", {"charge": 1}),
        ("body", {"charge": -0.5}),
        ("body", {"velocity": [-5, 0, 0]}),
        ("body", {"velocity": [3, 4, 0]}),
        ("body", {"velocity": [5, 0.1, 0]}),
        ("law", {"field": [0, 0, 2]}),
        ("law", {"field": [0, 0, -1]}),
        ("law", {"field": [0, 1, -2]}),
    ],
)
def test_one_component_or_magnitude_alone_cannot_verify_a_vector(part, change):
    raw = field()
    (raw["bodies"] if part == "body" else raw["interactions"])[0].update(change)
    reject(context(MAGNET), raw, MISMATCH)


@pytest.mark.parametrize(
    ("phrase", "vector"),
    [
        ("水平向右", [2, 0, 0]),
        ("水平向左", [-2, 0, 0]),
        ("竖直向上", [0, 2, 0]),
        ("竖直向下", [0, -2, 0]),
        ("垂直纸面向里", [0, 0, -2]),
        ("垂直纸面向外", [0, 0, 2]),
    ],
)
def test_each_world_axis_and_its_reverse(phrase, vector):
    ctx = context("匀强磁场，磁场方向" + phrase + "，B=2 T，q=-1 C。")
    raw = field()
    raw["interactions"][0]["field"] = vector
    assert gate.verify_problem_lesson(ctx, raw)["status"] == "matched"
    raw["interactions"][0]["field"] = [-x for x in vector]
    reject(ctx, raw, MISMATCH)


@pytest.mark.parametrize(
    ("relation", "valid", "wrong"),
    [
        ("平行", [0, 0, 5], [3, 0, 4]),
        ("垂直", [3, 4, 0], [3, 0, 4]),
    ],
)
def test_parallel_and_perpendicular_require_a_nonzero_full_velocity(relation, valid, wrong):
    ctx = context("质量1 kg，B=2 T，q=-1 C。速度与磁场方向" + relation + "。")
    raw = field()
    raw["bodies"][0]["velocity"] = valid
    assert gate.verify_problem_lesson(ctx, raw)["status"] == "matched"
    for vector in (wrong, [0, 0, 0]):
        raw["bodies"][0]["velocity"] = vector
        reject(ctx, raw, MISMATCH)


def test_electric_field_in_volts_per_meter_not_electric_force_or_particle_direction():
    ctx = context("带负电粒子在匀强电场中，质量2 kg，q=-1 C，E=2 V/m，电场方向向左。忽略重力。求轨迹。")
    raw = single({"kind": "electric", "field": [-2, 0, 0]}, charge=-1, velocity=[3, 0, 0])
    assert gate.verify_problem_lesson(ctx, raw)["status"] == "matched"
    raw["interactions"][0]["field"] = [2, 0, 0]  # qE points left now, but E does not.
    reject(ctx, raw, MISMATCH)
    raw["interactions"][0]["field"] = [-2, 2, 0]
    reject(ctx, raw, MISMATCH)


def test_tiny_signed_charge_and_ambiguous_signed_speed():
    ctx = context("带负电粒子，电荷量−1.6×10⁻¹⁹ C，质量1 kg。")
    raw = single(mass=1, charge=-1.6e-19)
    assert gate.verify_problem_lesson(ctx, raw)["status"] == "matched"
    for wrong in (0, -1e-20, 1.6e-19):
        raw["bodies"][0]["charge"] = wrong
        reject(ctx, raw, MISMATCH)
    reject(context("初速度为−36 km/h，质量1 kg。"), single(mass=1, velocity=[10, 0, 0]), NEEDS)


def test_force_and_resultant_have_separate_roles_units_and_directions():
    stem = "质量2 kg，g=6 m/s²，拉力为5 N，拉力方向水平向右，合力为13 N。求加速度。"
    raw = single({"kind": "gravity", "g": 6}, {"kind": "force", "vector": [5, 0, 0]})
    assert gate.verify_problem_lesson(context(stem), raw)["status"] == "matched"
    assert (
        reject(context(stem.replace("合力为13 N", "合力为5 N")), raw, MISMATCH).details["key"] == "net_force"
    )
    raw["interactions"][1]["vector"] = [-5, 0, 0]
    assert reject(context(stem), raw, MISMATCH).details["key"] == "applied_force_direction"
    net_only = context("质量2 kg，合力为5 N。求加速度。")
    applied = single({"kind": "force", "vector": [3, 4, 0]})
    assert gate.verify_problem_lesson(net_only, applied)["status"] == "matched"
    applied["interactions"][0]["vector"] = [5, 4, 0]  # A 5 N component is not a 5 N magnitude.
    reject(net_only, applied, MISMATCH)


def test_coefficients_contact_forces_and_static_friction_are_not_interchangeable():
    stem = "物块在粗糙水平面上，μ=0.2，g=9.8 m/s²，质量2 kg，支持力19.6 N，摩擦力3.92 N，初速度3 m/s。"
    raw = ramp()
    raw["durationSeconds"], raw["steps"][1]["at"] = 1, 0.5  # Only the kinetic regime during this lesson.
    raw["parameters"][0].update(default=0, values=[0, 15])
    raw["interactions"][1].update(friction=0.2, speed=3)
    assert gate.verify_problem_lesson(context(stem), raw)["status"] == "matched"
    for old, new, key in (("3.92 N", "0.2 N", "friction_force"), ("19.6 N", "9.8 N", "normal_force")):
        assert reject(context(stem.replace(old, new)), raw, MISMATCH).details["key"] == key
    raw["interactions"][1]["speed"] = 0
    smooth = context("光滑水平面，物块从静止释放，g=9.8 m/s²。")
    assert reject(smooth, raw, MISMATCH).details["key"] == "frictionless_surface"
    # The contact exerts zero static friction, but its coefficient is still positive.
    assert (
        gate.verify_problem_lesson(context("粗糙水平面，摩擦力0 N，μ=0.2，g=9.8 m/s²。"), raw)["status"]
        == "matched"
    )


def test_resultant_direction_is_not_the_direction_of_an_applied_force_when_gravity_dominates():
    stem = "物体质量2 kg，g=5 m/s²。拉力为2 N，拉力向上。合外力为8 N，合外力向下。"
    ctx = context(stem)
    raw = single({"kind": "gravity", "g": 5}, {"kind": "force", "vector": [0, 2, 0]})
    proof = {r["key"]: r["value"] for r in gate.verify_problem_lesson(ctx, raw)["matched"]}
    assert proof["applied_force_direction"] == "up" and proof["net_force_direction"] == "down"
    mismatched = context(stem.replace("合外力向下", "合外力向上"))
    assert reject(mismatched, raw, MISMATCH).details["key"] == "net_force_direction"
    reject(context(stem.replace("合外力向下", "合外力斜向右上方")), raw, NEEDS)


def test_horizontal_contact_is_not_proved_by_an_arbitrary_smooth_ramp():
    ctx = context("光滑水平面，物块质量2 kg，g=9.8 m/s²。")
    assert reject(ctx, ramp(), MISMATCH).details["key"] == "surface_geometry"
    raw = ramp()
    raw["parameters"][0].update(default=0, values=[0, 30])
    assert {r["key"] for r in gate.verify_problem_lesson(ctx, raw)["matched"]} == {
        "frictionless_surface",
        "surface_geometry",
        "mass",
        "gravity",
    }


def test_multiple_bodies_and_multiple_forces_cannot_be_bound_by_value_or_label():
    raw = ramp()
    decoy = deepcopy(raw["bodies"][0])
    decoy["id"], decoy["label"] = "ref", "原题滑块"
    raw["bodies"][0]["mass"] = 30
    raw["bodies"].append(decoy)  # Correct mass on wrong body; correct incline on wrong mass.
    reject(context(), raw, UNSUPPORTED)
    two = context("小球A质量2 kg，小球B质量2 kg。求加速度。")
    assert two["factBundle"]["status"] == "pending"
    reject(two, single(mass=2), NEEDS)
    two_forces = single({"kind": "force", "vector": [5, 0, 0]}, {"kind": "force", "vector": [-5, 0, 0]})
    reject(context("外力5 N。"), two_forces, UNSUPPORTED)


def test_ungrounded_dynamics_and_visual_props_are_not_allowed_to_smuggle_in_subjects():
    raw = field()
    raw["interactions"].append({"id": "extra", "kind": "gravity", "body": "cart", "g": 9.8})
    reject(context(MAGNET), raw, MISMATCH)
    raw = single({"kind": "force", "vector": [9.8, 0, 0]})
    reject(context("质量2 kg，g=9.8 m/s²。"), raw, MISMATCH)
    raw = single()
    raw["apparatus"] = [
        {"id": "prop", "kind": "plane", "label": "光滑斜面30度", "position": [0, 0, 0], "size": [1, 1, 1]}
    ]
    reject(context(), raw, UNSUPPORTED)


@pytest.mark.parametrize(
    ("stem", "expected"),
    [
        ("质量2 kg，拉力大约5 N。", NEEDS),
        ("质量2 kg，物体通过定滑轮连接。", NEEDS),
        ("倾角尚未说明，质量2 kg。", NEEDS),
        ("光滑斜面，g=9.8 m/s²。", NEEDS),
        ("物体质量2 kg，发射角30°。", UNSUPPORTED),
        ("质量2 kg，电压为2 V。", UNSUPPORTED),
        ("物体质量2 kg，求电流。", UNSUPPORTED),
        ("经过2 s，质量2 kg。", UNSUPPORTED),
    ],
)
def test_unknowns_unmapped_devices_and_targets_are_not_partial_success(stem, expected):
    reject(context(stem), ramp(), expected)


def test_initial_speed_is_norm_and_initial_rest_does_not_prove_persistent_rest():
    raw = single(velocity=[3, 4, 0])
    assert gate.verify_problem_lesson(context("初速度为5 m/s。"), raw)["status"] == "matched"
    reject(context("初速度为3 m/s。"), raw, MISMATCH)
    raw = single({"kind": "gravity", "g": 9.8})
    assert gate.verify_problem_lesson(context("物块从静止释放，g=9.8 m/s²。"), raw)["status"] == "matched"
    reject(context("物块静止，g=9.8 m/s²。"), raw, MISMATCH)
    assert gate.verify_problem_lesson(context("物块静止，质量2 kg。"), single())["status"] == "matched"
    raw["bodies"][0]["velocity"] = [3, 4, 0]
    reject(context("速度5 m/s，g=9.8 m/s²。"), raw, NEEDS)  # v0 alone doesn't locate an unqualified speed.


def test_unknown_assumption_and_untrusted_evidence_are_not_echoed_even_with_valid_checksum():
    # Most tests use actual extractor output. Here simulate a future row or malformed
    # in-process data with a recomputed checksum; the hash is not itself authority.
    for change, code in (
        ({"key": "secret_future_apparatus"}, UNSUPPORTED),
        ({"source": "scene_author"}, NEEDS),
        ({"status": "estimated"}, NEEDS),
        ({"unit": "s"}, NEEDS),
        ({"bodyId": "private_source_body"}, UNSUPPORTED),
    ):
        ctx = context("质量2 kg。")
        bundle = ctx["factBundle"]
        bundle["facts"][0].update(change)
        bundle["factLock"] = digest(
            {k: bundle[k] for k in ("schemaVersion", "sourceDigest", "facts", "targets")}
        )
        err = reject(ctx, single(), code)
        assert "secret_future" not in str(err.details) and "private_source" not in err.message


def test_nonfinite_candidate_or_provider_self_report_is_never_a_receipt():
    raw = ramp()
    raw["bodies"][0]["mass"] = math.nan
    reject(context(), raw, MISMATCH)
    for status, code in (("needs_material", NEEDS), ("unsupported", UNSUPPORTED)):
        err = reject(context(), {"status": status, "reason": "private raw output"}, code)
        assert "private" not in err.message
