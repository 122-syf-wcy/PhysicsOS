from __future__ import annotations

import hashlib
import io
import json
import zipfile
from functools import lru_cache
from pathlib import Path
from typing import Any

_DATA_DIR = Path(__file__).resolve().parent / "data"
_REGISTRY_PATH = _DATA_DIR / "experiment-registry.json"


@lru_cache(maxsize=1)
def load_experiment_catalog() -> tuple[dict[str, Any], ...]:
    raw = json.loads(_REGISTRY_PATH.read_text(encoding="utf-8"))
    if not isinstance(raw, list):
        raise RuntimeError("experiment-registry.json must be a JSON array")
    return tuple(item for item in raw if isinstance(item, dict) and isinstance(item.get("id"), str))


def get_experiment_profile(experiment_id: str) -> dict[str, Any] | None:
    for item in load_experiment_catalog():
        if item.get("id") == experiment_id:
            return item
    return None


def build_experiment_template_zip(experiment_id: str) -> tuple[bytes, str, str]:
    """Generate a deterministic v3 browser-static experiment starter ZIP for any registered profile."""
    profile = get_experiment_profile(experiment_id)
    if profile is None:
        raise KeyError(experiment_id)

    domain = str(profile.get("domain") or "mechanics")
    label = str(profile.get("label") or experiment_id)
    manifest = {
        "schemaVersion": 3,
        "protocolVersion": 3,
        "packageType": "browser-static",
        "experimentId": experiment_id,
        "version": "1.0.0",
        "entry": "dist/index.html",
        "renderer": "three",
        "theme": "physicsos-warm-lab-v1",
        "engine": {"id": domain, "contractVersion": 1},
        "parameters": "parameters.json",
        "teaching": "teaching.json",
        "referenceCases": "cases.json",
        "assetLicenses": "ASSET-LICENSES.json",
        "cover": "dist/cover.svg",
        "license": "MIT",
    }
    parameters = {
        "schemaVersion": 3,
        "experimentId": experiment_id,
        "parameters": profile.get("parameters", []),
        "choices": profile.get("choices", []),
        "readOnlySnapshot": ["domain", "title", "view", "inspector", "clock"],
    }
    teaching = {
        "title": label,
        "summary": f"{label}（{experiment_id}）独立浏览器实验渲染包。",
        "steps": ["阅读初始实验条件与参数范围。", "调整参数观察平台物理引擎实时快照变化。"],
        "limitations": ["物理求解由平台确定性引擎提供，渲染包仅负责可视化呈现。"],
    }
    cases = {
        "schemaVersion": 3,
        "experimentId": experiment_id,
        "cases": [
            {
                "id": "default",
                "label": "默认条件",
                "parameters": {
                    p["id"]: p["value"]
                    for p in profile.get("parameters", [])
                    if isinstance(p, dict) and "id" in p and "value" in p
                },
                "choices": {
                    c["id"]: c["value"]
                    for c in profile.get("choices", [])
                    if isinstance(c, dict) and "id" in c and "value" in c
                },
            }
        ],
    }
    licenses = {"schemaVersion": 2, "assets": []}
    index_html = (
        '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"/>'
        f'<title>{label}</title><link rel="stylesheet" href="./experiment.css"/></head>'
        '<body><main id="app" data-physicsos-v3="1"></main>'
        '<script type="module" src="./runtime/renderer.js"></script></body></html>\n'
    )
    renderer_js = (
        "export function renderSnapshot(root, snapshot) {\n"
        "  root.textContent = JSON.stringify({ title: snapshot?.title, domain: snapshot?.domain });\n"
        "}\n"
        "window.addEventListener('message', (event) => {\n"
        "  if (event.data?.type === 'experiment/snapshot') {\n"
        "    const root = document.getElementById('app');\n"
        "    if (root) renderSnapshot(root, event.data.snapshot);\n"
        "    event.ports[0]?.postMessage({ type: 'experiment/rendered', frameId: event.data.frameId });\n"
        "  }\n"
        "});\n"
    )
    experiment_css = (
        "html,body,#app{margin:0;width:100%;height:100%;"
        "background:#f5f4ed;color:#1e293b;font-family:system-ui,sans-serif;}\n"
    )
    cover_svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">'
        '<rect width="640" height="360" fill="#f5f4ed"/>'
        f'<text x="32" y="180" font-size="24" fill="#1e293b">{experiment_id}</text></svg>\n'
    )
    readme = f"# {label} ({experiment_id})\n\nPhysicsOS Protocol v3 browser-static experiment template.\n"

    files: dict[str, bytes] = {
        "ASSET-LICENSES.json": (json.dumps(licenses, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
        "README.md": readme.encode("utf-8"),
        "cases.json": (json.dumps(cases, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
        "dist/cover.svg": cover_svg.encode("utf-8"),
        "dist/experiment.css": experiment_css.encode("utf-8"),
        "dist/index.html": index_html.encode("utf-8"),
        "dist/runtime/renderer.js": renderer_js.encode("utf-8"),
        "experiment.json": (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
        "parameters.json": (json.dumps(parameters, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
        "src/renderer.js": renderer_js.encode("utf-8"),
        "teaching.json": (json.dumps(teaching, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
    }

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        for path in sorted(files):
            info = zipfile.ZipInfo(path, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_STORED
            zf.writestr(info, files[path])
    archive_bytes = buf.getvalue()
    digest = hashlib.sha256(archive_bytes).hexdigest()
    filename = f"physicsos-{experiment_id}-template-v3.zip"
    return archive_bytes, filename, digest


def render_experiment_developer_prompt(experiment_id: str) -> str:
    profile = get_experiment_profile(experiment_id)
    if profile is None:
        raise KeyError(experiment_id)
    _, filename, digest = build_experiment_template_zip(experiment_id)
    return (
        f"# PhysicsOS 实验开发任务：{profile['label']}\n\n"
        f"请为平台已注册实验 {profile['id']} 开发一个可上传、可审核的独立浏览器实验包。"
        f"领域：{profile['domain']}。使用协议 3，并以对应下载模板为起点。\n\n"
        f"模板下载：https://physics.dongsiwei.com/physicsos/experiments/{profile['id']}/template\n"
        f"文件名：{filename}\n"
        f"SHA-256：{digest}\n\n"
        "## 开发边界\n\n"
        f"- experimentId 固定为 {profile['id']}；engine.id 固定为 {profile['domain']}，"
        "contractVersion 为 1。schemaVersion 与 protocolVersion 都为 3；入口 dist/index.html。\n"
        "- 参数与选择项必须保持下面的真实平台 ID、标签、单位、范围、步长与初始值。"
        "物理结果由平台确定性引擎计算，不得自行实现第二套 solver。\n"
        "- 所有模块、图片、字体、材质与模型随包放置，禁止外链 CDN 与远程请求。\n\n"
        "## 当前平台配置\n\n"
        f"```json\n{json.dumps(profile, ensure_ascii=False, indent=2)}\n```\n"
    )
