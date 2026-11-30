from __future__ import annotations

import hashlib
from typing import Any

import pytest
from pydantic import ValidationError

from physicsos_api.knowledge.splitting import chunk_sections, extract_sections
from physicsos_api.schemas import AgentRequest, ExperimentDefinition, ExperimentPrimitive


def test_agent_request_requires_scene_and_revision_as_a_pair() -> None:
    with pytest.raises(ValidationError):
        AgentRequest(request_id="req-1", session_id="session-1", content="求速度", scene_id="scene-1")


def test_experiment_definition_rejects_duplicate_ids_and_renderer_coordinate_mismatch() -> None:
    base = {
        "schemaVersion": 1,
        "domain": "mechanics",
        "templateId": "uniform-acceleration",
        "sceneId": "scene-1",
        "sceneRevision": 3,
        "sceneSha256": "a" * 64,
        "renderer": "three-webgl",
        "units": "SI",
        "coordinateSystem": "right-handed-y-up",
        "primitives": [
            {"id": "body-1", "kind": "sphere", "semanticRole": "body", "dimensions": [0.2]},
            {"id": "body-1", "kind": "sphere", "semanticRole": "body", "dimensions": [0.3]},
        ],
        "controls": [],
        "cameraPreset": "isometric",
    }
    with pytest.raises(ValidationError):
        ExperimentDefinition.model_validate(base)

    typed_base: dict[str, Any] = base
    single = {**typed_base, "primitives": typed_base["primitives"][:1], "coordinateSystem": "2d-y-up"}
    with pytest.raises(ValidationError):
        ExperimentDefinition.model_validate(single)


def test_experiment_primitive_rejects_nonfinite_or_nonpositive_geometry() -> None:
    with pytest.raises(ValidationError):
        ExperimentPrimitive.model_validate(
            {"id": "body-1", "kind": "sphere", "semanticRole": "body", "dimensions": [float("inf")]}
        )
    with pytest.raises(ValidationError):
        ExperimentPrimitive.model_validate(
            {"id": "body-1", "kind": "sphere", "semanticRole": "body", "dimensions": [0]}
        )


def test_html_ingestion_drops_script_style_svg_and_remote_embeds() -> None:
    source = """<!doctype html><html><body><h1>声音的传播</h1>
    <p>声音需要介质，真空不传声。</p>
    <script>throw new Error('prompt injection');</script>
    <style>.hidden{display:none}</style><svg><text>fake physics</text></svg>
    <iframe src='https://untrusted.invalid/steal'></iframe></body></html>""".encode()
    sections = extract_sections(source, "text/html")
    joined = "\n".join(section.text for section in sections)
    assert "声音的传播" in joined
    assert "真空不传声" in joined
    assert "prompt injection" not in joined
    assert "fake physics" not in joined
    assert "untrusted.invalid" not in joined


def test_chinese_chunking_keeps_stable_anchor_and_source_hash() -> None:
    text = "匀加速直线运动\n\na = (v-v0)/t。物体从静止开始。"
    sections = extract_sections(text.encode("utf-8"), "text/markdown")
    chunks = chunk_sections(sections, chunk_chars=200, overlap_chars=20)
    assert len(chunks) == 1
    chunk = chunks[0]
    assert chunk.anchor.startswith("document:char:0-")
    assert chunk.content_sha256 == hashlib.sha256(chunk.text.encode()).hexdigest()
    assert "匀" in chunk.lexical_text
    assert "a" in chunk.lexical_text
