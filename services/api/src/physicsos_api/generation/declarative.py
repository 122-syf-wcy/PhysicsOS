from __future__ import annotations

import hashlib
import json
from typing import Any

from physicsos_api.schemas import ExperimentDefinition, ExperimentPrimitive

DECLARATIVE_RENDERER_BUILD_ID = "physicsos-three-webgl:0.180.0-declarative.1"
DECLARATIVE_STYLE_VERSION = "declarative-3d-v1"


def canonical_scene_json(scene: dict[str, Any]) -> str:
    """Compute canonical JSON matching packages/product-ui/src/client/experiments/question-code-api.ts."""
    copied = dict(scene)
    meta = copied.get("metadata")
    if isinstance(meta, dict):
        clean_meta = {k: v for k, v in meta.items() if k != "questionCodeVisualization"}
        copied["metadata"] = clean_meta
    return json.dumps(copied, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def canonical_scene_sha256(scene: dict[str, Any]) -> str:
    return hashlib.sha256(canonical_scene_json(scene).encode()).hexdigest()


def _detect_domain(scene: dict[str, Any]) -> str:
    raw_meta = scene.get("metadata")
    metadata: dict[str, Any] = raw_meta if isinstance(raw_meta, dict) else {}
    raw_tags = metadata.get("tags")
    tags: list[Any] = raw_tags if isinstance(raw_tags, list) else []
    title = str(metadata.get("title") or "").lower()
    if (
        any(t in {"magnetic", "lorentz", "electromagnetism"} for t in tags)
        or "磁" in title
        or "magnetic" in title
    ):
        return "magnetic"
    fields = scene.get("fields")
    if isinstance(fields, list) and any(
        isinstance(f, dict) and str(f.get("kind") or "").lower() == "magnetic" for f in fields
    ):
        return "magnetic"
    if (
        scene.get("optics")
        or any(t in {"optics", "lens", "refraction"} for t in tags)
        or "透镜" in title
        or "光" in title
    ):
        return "optics"
    return "mechanics"


def _extract_controls(scene: dict[str, Any], domain: str) -> tuple[str, ...]:
    params = scene.get("parameters")
    if isinstance(params, list):
        ids = [
            str(p["id"]) for p in params if isinstance(p, dict) and isinstance(p.get("id"), str) and p["id"]
        ]
        if ids:
            return tuple(ids[:12])
    if domain == "magnetic":
        return ("v0", "B", "q", "m")
    if domain == "optics":
        return ("objectDistance", "focalLength", "objectHeight")
    return ("mass", "speed", "angle", "friction")


def build_declarative_definition(
    scene: dict[str, Any],
    *,
    template_id: str | None = None,
) -> tuple[ExperimentDefinition, str, str]:
    """Synthesize a strictly validated composable Three.js declarative definition bound to scene facts."""
    scene_id = str(scene.get("id") or "scene-1")
    scene_rev = int(scene.get("revision") or 0)
    scene_sha = canonical_scene_sha256(scene)
    domain = _detect_domain(scene)
    resolved_template = template_id or (
        "magnetic-circular-motion"
        if domain == "magnetic"
        else "convex-lens"
        if domain == "optics"
        else "mechanics-lab"
    )

    primitives: list[ExperimentPrimitive] = []
    raw_bodies = scene.get("bodies")
    bodies: list[Any] = raw_bodies if isinstance(raw_bodies, list) else []

    if domain == "magnetic":
        first_body: dict[str, Any] = bodies[0] if bodies and isinstance(bodies[0], dict) else {}
        body_id = str(first_body.get("id") or "particle-1")
        raw_geom = first_body.get("geometry")
        geom: dict[str, Any] = raw_geom if isinstance(raw_geom, dict) else {}
        radius = float(geom.get("radius") or 0.25)
        if radius <= 0 or radius > 50:
            radius = 0.25
        primitives.extend(
            [
                ExperimentPrimitive(
                    id="magnetic-field-region",
                    kind="plane",
                    semantic_role="field",
                    binding_id="magnetic-field-region",
                    dimensions=(12.0, 8.0),
                ),
                ExperimentPrimitive(
                    id=body_id,
                    kind="sphere",
                    semantic_role="body",
                    binding_id=body_id,
                    dimensions=(radius,),
                ),
                ExperimentPrimitive(
                    id="orbit-trajectory",
                    kind="line",
                    semantic_role="trajectory",
                    binding_id=f"{body_id}:trajectory",
                    dimensions=(1.0,),
                ),
                ExperimentPrimitive(
                    id="lorentz-force-vector",
                    kind="arrow",
                    semantic_role="force",
                    binding_id=f"{body_id}:lorentz",
                    dimensions=(1.5,),
                ),
            ]
        )
    elif domain == "optics":
        primitives.extend(
            [
                ExperimentPrimitive(
                    id="optical-bench",
                    kind="box",
                    semantic_role="apparatus",
                    binding_id="optical-bench",
                    dimensions=(20.0, 0.4, 1.2),
                ),
                ExperimentPrimitive(
                    id="convex-lens",
                    kind="cylinder",
                    semantic_role="apparatus",
                    binding_id="convex-lens",
                    dimensions=(2.0, 0.3),
                ),
                ExperimentPrimitive(
                    id="optical-object",
                    kind="cylinder",
                    semantic_role="body",
                    binding_id="optical-object",
                    dimensions=(0.15, 2.0),
                ),
                ExperimentPrimitive(
                    id="optical-image",
                    kind="cylinder",
                    semantic_role="measurement",
                    binding_id="optical-image",
                    dimensions=(0.15, 2.0),
                ),
                ExperimentPrimitive(
                    id="principal-rays",
                    kind="line",
                    semantic_role="trajectory",
                    binding_id="principal-rays",
                    dimensions=(12.0,),
                ),
            ]
        )
    else:
        primitives.append(
            ExperimentPrimitive(
                id="lab-track",
                kind="box",
                semantic_role="apparatus",
                binding_id="lab-track",
                dimensions=(16.0, 0.3, 2.0),
            )
        )
        if bodies:
            for idx, body in enumerate(bodies[:16]):
                if not isinstance(body, dict):
                    continue
                bid = str(body.get("id") or f"body-{idx + 1}")
                primitives.append(
                    ExperimentPrimitive(
                        id=bid,
                        kind="box",
                        semantic_role="body",
                        binding_id=bid,
                        dimensions=(0.8, 0.6, 0.8),
                    )
                )
        else:
            primitives.append(
                ExperimentPrimitive(
                    id="body-1",
                    kind="box",
                    semantic_role="body",
                    binding_id="body-1",
                    dimensions=(0.8, 0.6, 0.8),
                )
            )
        primitives.append(
            ExperimentPrimitive(
                id="net-force-vector",
                kind="arrow",
                semantic_role="force",
                binding_id="body-1:force",
                dimensions=(1.5,),
            )
        )

    definition = ExperimentDefinition(
        schema_version=1,
        domain=domain,
        template_id=resolved_template,
        scene_id=scene_id,
        scene_revision=scene_rev,
        scene_sha256=scene_sha,
        renderer="three-webgl",
        units="SI",
        coordinate_system="right-handed-y-up",
        primitives=tuple(primitives),
        controls=_extract_controls(scene, domain),
        camera_preset="isometric" if domain == "mechanics" else "front",
    )
    canonical_def = json.dumps(
        definition.model_dump(mode="json", by_alias=True),
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    def_sha = hashlib.sha256(canonical_def.encode()).hexdigest()
    return definition, canonical_def, def_sha


def render_declarative_player_bundle(
    definition: ExperimentDefinition,
) -> dict[str, bytes]:
    """Emit browser-safe Three.js declarative player assets driven strictly by platform frames."""
    def_json = json.dumps(
        definition.model_dump(mode="json", by_alias=True),
        ensure_ascii=False,
        separators=(",", ":"),
    )
    renderer_js = (
        f"export const DECLARATIVE_DEFINITION = {def_json};\n"
        "export function applyEngineFrame(meshes, frame) {\n"
        "  if (!frame || typeof frame !== 'object') return false;\n"
        "  const bodies = Array.isArray(frame.bodies) ? frame.bodies : [];\n"
        "  for (const body of bodies) {\n"
        "    const mesh = meshes.get(body.id);\n"
        "    if (mesh && Number.isFinite(body.x) && Number.isFinite(body.y)) {\n"
        "      mesh.position.set(body.x, body.y, Number.isFinite(body.z) ? body.z : 0);\n"
        "    }\n"
        "  }\n"
        "  return true;\n"
        "}\n"
    ).encode()
    stylesheet = b"html,body,#stage{margin:0;width:100%;height:100%;overflow:hidden;background:#edf0ea;}\n"
    index_html = (
        b'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/>'
        b'<link rel="stylesheet" href="./experiment.css"/></head>'
        b'<body><canvas id="stage"></canvas>'
        b'<script type="module" src="./renderer.js"></script></body></html>\n'
    )
    return {
        "dist/index.html": index_html,
        "dist/renderer.js": renderer_js,
        "dist/experiment.css": stylesheet,
        "definition.json": def_json.encode(),
    }
