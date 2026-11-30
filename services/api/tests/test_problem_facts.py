import json

import pytest

from physicsos_api.conversations.problem_facts import apply_problem_correction, build_problem_facts

FIG = {"attachmentId": "figure-a", "sha256": "1" * 64}
PAGE = {"attachmentId": "paper-a", "sha256": "2" * 64, "page": 3}


def facts(bundle):
    return {r["key"]: r["value"] for r in bundle["facts"]}


def reasons(bundle):
    assert bundle["status"] == "pending" and bundle["factLock"] is None
    return {r["reason"] for r in bundle["pending"]}


def locked(bundle):
    assert not bundle["pending"] and bundle["status"] == "locked"
    assert len(bytes.fromhex(bundle["factLock"])) == 32
    return bundle["factLock"]


def test_grounded_conditions_units_and_ir_targets_without_invented_defaults():
    text = "质量为500 g的滑块从静止释放，斜面倾角30°，受拉力 F=2 N，求加速度和末速度。"
    bundle = build_problem_facts(text)
    assert facts(bundle) == {
        "mass": 0.5,
        "initial_velocity": 0,
        "incline_angle": 30,
        "applied_force": 2,
        "surface_geometry": "inclined",
    }
    assert {r["key"] for r in bundle["targets"]} == {"acceleration", "final_velocity"}
    assert all(
        r["source"] == "stem" and r["excerpt"] in text and r["status"] == "confirmed"
        for r in bundle["facts"] + bundle["targets"]
    )
    assert locked(bundle) == locked(build_problem_facts(text))
    assert json.loads(json.dumps(bundle, allow_nan=False)) == bundle


def test_conditions_do_not_derive_solutions_or_supply_friction_or_gravity():
    b = build_problem_facts("一物块在斜面上运动，初速度 36 km/h，求摩擦力。")
    assert facts(b) == {"initial_velocity": pytest.approx(10), "surface_geometry": "inclined"}
    assert [r["key"] for r in b["targets"]] == ["friction_force"]
    locked(b)
    smooth = build_problem_facts("光滑斜面，物块从静止开始运动，不计空气阻力。")
    assert facts(smooth) == {
        "frictionless_surface": True,
        "initial_velocity": 0,
        "no_air_resistance": True,
        "surface_geometry": "inclined",
    }
    assert "friction_coefficient" not in facts(smooth)
    stopped = build_problem_facts("小球在最高点瞬时静止，质量1 kg。")
    assert "initial_velocity" not in facts(stopped)


def test_signed_scientific_quantities_and_independent_field_assumptions():
    text = (
        "带负电粒子处在匀强电场和匀强磁场中，电荷量q=−1.6×10⁻¹⁹ C，初速度v₀=负72 km/h，"
        "B=250 mT，E=2 kN/C，磁场方向垂直纸面向里，电场方向水平向左。求轨迹。"
    )
    b = build_problem_facts(text)
    assert facts(b) == {
        "charge": pytest.approx(-1.6e-19, abs=0),
        "charge_sign": "negative",
        "uniform_magnetic_field": True,
        "uniform_electric_field": True,
        "initial_velocity": -20,
        "magnetic_field_strength": 0.25,
        "electric_field_strength": 2000,
        "magnetic_field_direction": "into_page",
        "electric_field_direction": "left",
    }
    assert [r["key"] for r in b["targets"]] == ["trajectory"]
    locked(b)


@pytest.mark.parametrize(
    ("quantity", "key"),
    [
        ("质量=30 N", "mass"),
        ("初速度=30 m/s²", "initial_velocity"),
        ("倾角=30", "incline_angle"),
        ("质量=-2 kg", "mass"),
        ("摩擦系数=-0.2", "friction_coefficient"),
        ("v0=2 m/s kg", "initial_velocity"),
        ("初速度=1/2 m/s", "initial_velocity"),
        ("q=1e999 C", "charge"),
        ("q=-1e-999 C", "charge"),
        ("质量约为2 kg", "mass"),
        ("倾角为30°或60°", "incline_angle"),
        ("倾角为30°到60°", "incline_angle"),
    ],
)
def test_ambiguous_and_wrong_dimensions_never_become_exact_facts(quantity, key):
    b = build_problem_facts(f"加速度2 m/s²，{quantity}。")
    reasons(b)
    assert key not in facts(b)


def test_equivalent_units_merge_but_identical_numbers_in_different_units_do_not():
    b = build_problem_facts("质量500 g，质量0.5 kg，拉力500 N。")
    assert facts(b) == {"mass": 0.5, "applied_force": 500}
    locked(b)
    wrong = build_problem_facts("A的质量为2 g，B的质量为2 kg。")
    assert reasons(wrong) == {"conflicting_values"}
    assert "mass" not in facts(wrong)
    assert {r["excerpt"] for r in wrong["pending"]} == {"A的质量为2 g", "B的质量为2 kg"}


def test_knowns_are_hints_without_authority_to_introduce_computed_or_default_rows():
    knowns = [
        {"key": "spring_stiffness", "label": "劲度系数", "symbol": "k", "value": 2000, "unit": "N/m"},
        {"key": "friction_coefficient", "label": "摩擦系数", "symbol": "μ", "value": 0, "unit": ""},
        {"key": "mass", "label": "质量", "symbol": "m", "value": 999, "unit": "kg"},
    ]
    text = "质量500 g，劲度系数 k=2 kN/m。"
    b = build_problem_facts(text, solve_knowns=knowns)
    assert facts(b) == {"mass": 0.5, "spring_stiffness": 2000}
    assert all(r["source"] == "stem" and r["excerpt"] in text for r in b["facts"])
    locked(b)
    # Another engine scene with the wrong dimension cannot bind the same number/label.
    bad = build_problem_facts(text, solve_knowns=[knowns[0] | {"unit": "N"}])
    assert "spring_stiffness" not in facts(bad) and "unbound_quantity" in reasons(bad)


def test_pdf_text_only_uses_supplied_page_with_exact_ref_and_source_digest():
    b = build_problem_facts("求加速度。", pdf_pages=[PAGE | {"text": "质量为200 g，拉力为3 N。"}])
    assert facts(b) == {"mass": 0.2, "applied_force": 3}
    assert all(r["source"] == "pdf_page" and r["sourceRef"] == PAGE for r in b["facts"])
    changed = build_problem_facts(
        "求加速度。", pdf_pages=[PAGE | {"page": 4, "text": "质量为200 g，拉力为3 N。"}]
    )
    assert locked(b) != locked(changed)
    assert "invalid_source_ref" in reasons(build_problem_facts("", pdf_pages=[{"text": "质量200 g"}]))


@pytest.mark.parametrize(
    "foreign", [FIG | {"attachmentId": "another"}, FIG | {"sha256": "f" * 64}, FIG | {"page": 1}]
)
def test_wrong_image_or_author_self_report_cannot_unlock_or_leak(foreign):
    b = build_problem_facts(
        "如图，物块质量为1 kg。",
        image_refs=[FIG],
        transcriptions=[
            foreign | {"confirmedBy": "teacher", "text": "错图倾角80°"},
            FIG | {"source": "scene_author", "confirmedBy": "teacher", "text": "作者自述倾角80°"},
        ],
    )
    assert reasons(b) == {"image_transcription_required"} and facts(b) == {"mass": 1}
    assert not any(x in json.dumps(b, ensure_ascii=False) for x in ("错图", "自述", "80°"))


def test_independent_private_transcription_and_positive_teacher_confirmation_are_separate():
    inputs = {"image_refs": [FIG]}
    candidate = FIG | {"source": "main_assistant", "text": "斜面倾角为30°"}
    b = build_problem_facts("如图，求加速度。", **inputs, transcriptions=[candidate])
    assert facts(b) == {} and reasons(b) == {"transcription_unconfirmed"}
    pending = b["pending"][0]
    assert (pending["source"], pending["excerpt"], pending["sourceRef"]) == (
        "private_transcription",
        candidate["text"],
        FIG,
    )
    assert "transcription_unconfirmed" in reasons(apply_problem_correction(b, "质量为1 kg", revision=2))
    confirmed = build_problem_facts(
        "如图，求加速度。", **inputs, transcriptions=[candidate | {"confirmedBy": "teacher"}]
    )
    locked(confirmed)
    row = next(f for f in confirmed["facts"] if f["key"] == "incline_angle")
    assert (row["key"], row["value"], row["source"], row["sourceRef"]) == (
        "incline_angle",
        30,
        "teacher_transcription",
        FIG,
    )


@pytest.mark.parametrize(
    "page",
    [
        PAGE | {"text": ""},
        PAGE | {"text": "见图中标注。"},
        PAGE | {"text": "质量1 kg。", "requiresTranscription": True},
    ],
)
def test_pdf_image_region_is_not_cleared_by_other_pages_text(page):
    b = build_problem_facts(
        "求加速度。",
        pdf_pages=[page],
        transcriptions=[
            PAGE | {"page": 2, "text": "拉力5 N", "confirmedBy": "teacher"},
        ],
    )
    assert facts(b).get("applied_force") is None and "image_transcription_required" in reasons(b)
    assert b["pending"][0]["sourceRef"] == PAGE
    confirmed = build_problem_facts(
        "求加速度。",
        pdf_pages=[page],
        transcriptions=[
            PAGE | {"text": "拉力5 N", "confirmedBy": "teacher"},
        ],
    )
    assert facts(confirmed)["applied_force"] == 5
    locked(confirmed)


@pytest.mark.parametrize(
    "change", ["原来30°，现在60°", "斜面倾角由30°改为60°", "倾角不是30°，而是60°", "更正：倾角为60°"]
)
def test_old_to_new_revisions_bind_one_key_keep_sources_and_change_lock(change):
    stem = "斜面倾角30°，拉力30 N，质量200 g。求加速度。"
    initial = build_problem_facts(stem)
    updated = apply_problem_correction(initial, change, revision=2)
    assert facts(initial)["incline_angle"] == 30 and locked(initial) != locked(updated)
    assert facts(updated) == {
        "incline_angle": 60,
        "applied_force": 30,
        "mass": 0.2,
        "surface_geometry": "inclined",
    }
    row = next(r for r in updated["facts"] if r["key"] == "incline_angle")
    assert (row["source"], row["excerpt"], row["sourceRef"]) == (
        "teacher_correction",
        change,
        {"revision": 2},
    )
    assert updated == build_problem_facts(stem, corrections=[{"revision": 2, "text": change}])


def test_signed_replacement_uses_explicit_unit_and_old_value_not_old_unit_symbol():
    b = build_problem_facts("初速度为−36 km/h，质量1 kg。")
    updated = apply_problem_correction(b, "初速度原来−10 m/s，现在为−72 km/h", revision=4)
    assert facts(updated) == {"initial_velocity": -20, "mass": 1}
    locked(updated)


@pytest.mark.parametrize(
    "change",
    [
        "如果倾角由30°改为60°会怎样？",
        "试试60°吧",
        "能否把原题的30°改为60°",
        "假设斜面是无摩擦的",
        "改成60°看看",
    ],
)
def test_explorations_are_not_teacher_corrections(change):
    original = build_problem_facts("斜面倾角30°，求加速度。")
    assert apply_problem_correction(original, change, revision=2) == original


def test_stale_wrong_unit_or_ambiguous_revisions_do_not_mix_or_arbitrarily_pick_values():
    b = build_problem_facts("斜面倾角30°，发射角30°，质量1 kg。")
    assert "ambiguous_correction" in reasons(apply_problem_correction(b, "原来30°，现在60°"))
    for text in ("倾角原来10°，现在60°", "倾角原来30°，现在60 N", "倾角改为60"):
        updated = apply_problem_correction(b, text)
        reasons(updated)
        assert facts(updated).get("incline_angle") != 60
    assert facts(b)["incline_angle"] == 30


def test_missing_inputs_and_implicit_defaults_cannot_yield_lock():
    assert reasons(build_problem_facts("求加速度。")) == {"no_confirmed_conditions"}
    assert reasons(build_problem_facts("如图所示。")) == {"image_transcription_required"}
    b = build_problem_facts("质量2 kg，不能忽略摩擦。")
    assert facts(b).get("frictionless_surface") is not True
    assert "friction_coefficient" not in facts(b)


def test_plain_text_attachment_is_neither_a_pdf_nor_part_of_the_typed_stem():
    ref = {"attachmentId": "notes", "sha256": "a" * 64}
    b = build_problem_facts("求a。", text_sources=[ref | {"text": "物块质量为500 g，外力3 N。"}])
    assert facts(b) == {"mass": 0.5, "applied_force": 3}
    assert [r["key"] for r in b["targets"]] == ["acceleration"]
    assert all(r["sourceRef"] == ref and r["source"] == "attachment_text" for r in b["facts"])
    locked(b)
    assert "text_unavailable" in reasons(build_problem_facts("质量1 kg。", text_sources=[ref]))


@pytest.mark.parametrize(
    "ending",
    ["答案：初速度为50 m/s。", "A. 初速度为50 m/s。", "解析：初速度为50 m/s。", "场景描述：初速度为50 m/s。"],
)
def test_options_worked_answers_and_scene_metadata_are_not_givens(ending):
    b = build_problem_facts("质量为1 kg，求加速度。" + ending)
    assert facts(b) == {"mass": 1}
    locked(b)


def test_candidate_values_inside_a_question_are_not_given_but_a_target_time_can_be():
    b = build_problem_facts("质量为2 kg，速度是否为3 m/s？")
    assert facts(b) == {"mass": 2}
    b = build_problem_facts("初速度为5 m/s，求2 s后的位移。")
    assert facts(b) == {"initial_velocity": 5, "time": 2}
    assert [r["key"] for r in b["targets"]] == ["displacement"]
    locked(b)


def test_same_generic_angle_and_change_of_goal_refer_to_the_effective_original():
    b = build_problem_facts("斜面倾角30°，物块质量1 kg。求末速度。")
    b = apply_problem_correction(b, "把角度从30°改为60°")
    assert facts(b) == {"incline_angle": 60, "mass": 1, "surface_geometry": "inclined"}
    b = apply_problem_correction(b, "所求目标改为加速度")
    assert [t["key"] for t in b["targets"]] == ["acceleration"]
    locked(b)


def test_what_if_without_question_punctuation_or_author_revision_is_not_a_change():
    text = "斜面倾角30°，求加速度。"
    original = build_problem_facts(text)
    assert apply_problem_correction(original, "把倾角改成60°观察加速度如何变化") == original
    assert original == build_problem_facts(
        text, corrections=[{"source": "scene_author", "text": "倾角改成60°"}]
    )


def test_selected_pages_order_is_not_an_input_to_the_canonical_lock():
    first = PAGE | {"text": "质量1 kg。"}
    second = PAGE | {"page": 4, "text": "质量1000 g。拉力为5 N。"}
    assert locked(build_problem_facts("求加速度。", pdf_pages=[first, second])) == locked(
        build_problem_facts("求加速度。", pdf_pages=[second, first])
    )


def test_inconsistent_signed_charge_or_friction_keeps_evidence_in_pending():
    for text in ("带正电粒子，电荷量−2 C。", "光滑斜面，摩擦系数μ=0.3。"):
        b = build_problem_facts(text)
        assert reasons(b) == {"inconsistent_conditions"}
        assert set(facts(b)) <= {"surface_geometry"} and all(p["excerpt"] in text for p in b["pending"])


def test_mentioning_an_omitted_assumption_does_not_assert_it():
    b = build_problem_facts("质量2 kg。题干没说无摩擦。")
    assert facts(b) == {"mass": 2}
    assert "ambiguous_statement" in reasons(b)


def test_same_mass_and_unit_on_different_bodies_is_not_one_unscoped_quantity():
    b = build_problem_facts("小球A的质量500 g，小球B的质量0.5 kg。求速度。")
    assert facts(b) == {} and reasons(b) == {"ambiguous_subject", "unresolved_structure"}


@pytest.mark.parametrize(
    "description", ["一端连接弹簧", "经过定滑轮", "即将发生碰撞", "两个小球接触", "两个物体叠放"]
)
def test_an_unrepresented_apparatus_cannot_be_locked_as_a_single_free_body(description):
    text = f"质量为2 kg。{description}，求速度。"
    b = build_problem_facts(text)
    assert facts(b)["mass"] == 2 and "unresolved_structure" in reasons(b)
    structure = next(p for p in b["pending"] if p["key"] == "structure")
    assert structure["source"] == "stem" and structure["excerpt"] in text
    assert "unresolved_structure" in reasons(apply_problem_correction(b, "质量改为3 kg"))


def test_different_subjects_in_selected_sources_block_even_without_duplicate_quantities():
    b = build_problem_facts("小球A。质量1 kg。", pdf_pages=[PAGE | {"text": "小球B的初速度为3 m/s。"}])
    assert "unresolved_structure" in reasons(b)
    assert any(r["sourceRef"] == PAGE and "小球B" in r["excerpt"] for r in b["pending"] if "sourceRef" in r)
    assert not any(r["kind"] == "_body_reference" for r in b["facts"] + b["pending"])


def test_surface_geometry_is_explicit_not_an_invented_numeric_angle():
    b = build_problem_facts("物块在光滑水平面上运动，质量2 kg。")
    assert facts(b) == {"frictionless_surface": True, "surface_geometry": "horizontal", "mass": 2}
    locked(b)
    incline = build_problem_facts("质量2 kg，斜面与水平面成30°。")
    assert facts(incline) == {"surface_geometry": "inclined", "mass": 2, "incline_angle": 30}
    locked(incline)
    unknown = build_problem_facts("质量2 kg，不计摩擦。")
    assert "surface_geometry" not in facts(unknown) and "incline_angle" not in facts(unknown)
    horizontal = build_problem_facts("水平面上的物块，斜面倾角为30°。")
    assert "surface_geometry" not in facts(horizontal) and horizontal["factLock"] is None


def test_generic_motion_or_a_force_angle_is_not_a_contact_geometry():
    b = build_problem_facts("物块质量1 kg，水平向右的速度为2 m/s。")
    assert "surface_geometry" not in facts(b) and "initial_velocity" not in facts(b)
    assert "surface_geometry" not in facts(build_problem_facts("拉力与水平面成30°。"))


@pytest.mark.parametrize("word", ["合力", "合外力"])
def test_net_force_and_applied_force_do_not_share_direction_or_magnitude(word):
    b = build_problem_facts(f"小车质量1 kg，{word}为3 N水平向右，向左的拉力为2 N，求合外力的方向。")
    assert facts(b) == {
        "mass": 1,
        "net_force": 3,
        "net_force_direction": "right",
        "applied_force": 2,
        "applied_force_direction": "left",
    }
    assert [r["key"] for r in b["targets"]] == ["net_force_direction"]
    locked(b)


@pytest.mark.parametrize(
    "word,key",
    [
        ("合外力向东南", "net_force_direction"),
        ("合力斜向右上方", "net_force_direction"),
        ("拉力向右上方", "applied_force_direction"),
        ("沿斜面向下的拉力", "applied_force_direction"),
        ("合力向右偏上30°", "net_force_direction"),
        ("力的方向如图", "direction"),
        ("磁场向外", "magnetic_field_direction"),
        ("电场强度为2 V/m且方向西北", "electric_field_direction"),
        ("与水平方向成30°的拉力", "applied_force_direction"),
        ("方向水平向右", "direction"),
        ("加速度向右", "direction"),
    ],
)
def test_unrepresentable_or_unbound_direction_blocks_lock_without_a_partial_axis(word, key):
    b = build_problem_facts(f"质量1 kg，{word}。")
    assert any(
        p["key"] == key and p["reason"] == "unresolved_direction" and p["excerpt"] == word
        for p in b["pending"]
    )
    assert b["factLock"] is None and not any(k.endswith("_direction") for k in facts(b))


def test_crossed_role_and_negative_page_cases_do_not_create_absolute_directions():
    b = build_problem_facts("质量1 kg，初速度为3 m/s，速度方向与磁场方向垂直。")
    assert facts(b) == {"mass": 1, "initial_velocity": 3, "velocity_perpendicular_B": True}
    locked(b)
    absolute = build_problem_facts("磁感应强度向纸外，初始速度方向水平向左。")
    assert facts(absolute) == {
        "magnetic_field_direction": "out_of_page",
        "initial_velocity_direction": "left",
    }
    locked(absolute)


def test_a_direction_correction_replaces_only_its_named_vector():
    original = build_problem_facts("合外力向右，拉力向下。")
    updated = apply_problem_correction(original, "合外力方向原来向右，现在向左", revision=3)
    assert facts(updated) == {"net_force_direction": "left", "applied_force_direction": "down"}
    locked(updated)
    stale = apply_problem_correction(original, "合外力方向原来向上，现在向左")
    assert "stale_or_ambiguous_correction" in reasons(stale)
    ambiguous = apply_problem_correction(original, "合外力方向改为东南")
    assert "unresolved_direction" in reasons(ambiguous)
