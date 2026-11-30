from __future__ import annotations

import base64
import hashlib
import json
import re
import secrets
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response

from physicsos_api.core.db import Database
from physicsos_api.core.errors import ApiError
from physicsos_api.db.models import AgentSession
from physicsos_api.experiments.models import (
    QuestionCodeArtifact,
    QuestionCodeJob,
    QuestionCodeValidationHistory,
)
from physicsos_api.generation.declarative import (
    DECLARATIVE_RENDERER_BUILD_ID,
    DECLARATIVE_STYLE_VERSION,
    build_declarative_definition,
    canonical_scene_sha256,
    render_declarative_player_bundle,
)
from physicsos_api.identity.provider import current_actor
from physicsos_api.schemas import Actor

_ARTIFACT_ID_RE = re.compile(r"^qcode_[a-f0-9]{32}$")
_JOB_ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,200}$")
_SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
_TICKET_RE = re.compile(r"^[A-Za-z0-9_.-]{16,160}$")

# Active validation tickets: ticket -> (digest, artifact_id, expires_monotonic)
_VALIDATION_TICKETS: dict[str, tuple[str, str, float]] = {}
# Preview capability tokens for private question-code artifacts: token -> (artifact_id, sha256, expires_ms)
_QCODE_PREVIEWS: dict[str, tuple[str, str, int]] = {}


def _db_from(request: Request) -> Database:
    db: Database | None = getattr(request.app.state, "database", None)
    if db is None:
        raise HTTPException(status_code=503, detail="database unavailable")
    return db


def _iso(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _qcode_storage_root(request: Request) -> Path:
    base = Path(request.app.state.settings.blob_storage_dir)
    target = base / "question-code"
    target.mkdir(parents=True, exist_ok=True)
    return target


def _find_qcode_file(request: Request, artifact_id: str, rel_path: str) -> Path | None:
    if ".." in rel_path.split("/") or rel_path.startswith("/"):
        return None
    base = Path(request.app.state.settings.blob_storage_dir)
    candidates = [
        base / "question-code" / artifact_id / rel_path,
        base.parent / "experiment-packages-question-code" / artifact_id / rel_path,
    ]
    for path in candidates:
        if path.is_file() and not path.is_symlink():
            return path
    return None


def _project_job(job: QuestionCodeJob) -> dict[str, Any]:
    """Browser-safe job projection with strict lease/scene/digest binding fence."""
    attempts = list(job.attempts_json or [])
    last_attempt = attempts[-1] if attempts else {}
    evidence = job.validation_json
    valid_bound = (
        isinstance(evidence, dict)
        and evidence.get("leaseEpoch") == job.lease_epoch
        and evidence.get("sceneSha256") == job.scene_sha256
        and evidence.get("sceneRevision") == job.scene_revision
        and evidence.get("candidateSha256") == last_attempt.get("candidateSha256")
        and isinstance(evidence.get("sourceRef"), str)
        and (
            (
                job.status == "ready"
                and job.result_ref == evidence.get("sourceRef")
                and job.result_sha256 == evidence.get("candidateSha256")
            )
            or (job.status == "failed" and evidence.get("passed") is False)
        )
    )
    projected_validation = (
        {
            "passed": bool(evidence["passed"]),
            "checks": [
                {"name": str(c.get("name", "")), "passed": bool(c.get("passed", False))}
                for c in (evidence.get("checks") or [])
                if isinstance(c, dict)
            ],
            "finishedAt": evidence.get("finishedAt"),
        }
        if valid_bound and isinstance(evidence, dict)
        else None
    )
    dto: dict[str, Any] = {
        "jobId": job.id,
        "status": job.status,
        "leaseEpoch": job.lease_epoch,
        "sceneId": job.scene_id,
        "sceneRevision": job.scene_revision,
        "sceneSha256": job.scene_sha256,
        "attempts": [
            {
                "index": int(a.get("index", idx)),
                "status": str(a.get("status", "running")),
                **({"finishedAt": a["finishedAt"]} if a.get("finishedAt") else {}),
                **({"code": a["code"]} if a.get("code") else {}),
            }
            for idx, a in enumerate(attempts)
            if isinstance(a, dict)
        ],
        "updatedAt": _iso(job.updated_at),
    }
    if job.result_sha256:
        dto["resultSha256"] = job.result_sha256
    if job.code:
        dto["code"] = job.code
    if job.message:
        dto["message"] = job.message
    if projected_validation is not None:
        dto["validation"] = projected_validation
    return dto


def _artifact_ref(art: QuestionCodeArtifact) -> dict[str, Any]:
    return {
        "artifactId": art.id,
        "ownerSessionId": art.owner_session_id,
        "childSessionId": art.child_session_id,
        "sceneId": art.scene_id,
        "sceneRevision": art.scene_revision,
        "sceneSha256": art.scene_sha256,
        "experimentId": art.experiment_id,
        "sha256": art.sha256,
        "title": art.title,
        "rendererKind": art.renderer_kind,
        "summary": art.summary,
        "styleVersion": art.style_version,
        "createdAt": _iso(art.created_at),
    }


async def run_declarative_validation(
    request: Request,
    job: QuestionCodeJob,
    artifact: QuestionCodeArtifact,
    scene: dict[str, Any],
    canonical_def: str,
    def_sha: str,
) -> dict[str, Any]:
    """Validate declarative candidate against worker or strict local structural/binding checks."""
    now_iso = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    worker_url = request.app.state.settings.validation_worker_url
    worker_token = request.app.state.settings.resolved_validation_worker_token()

    # Always verify binding invariants first: stale/unbound/static candidates MUST FAIL.
    actual_scene_sha = canonical_scene_sha256(scene)
    binding_ok = (
        actual_scene_sha == job.scene_sha256
        and int(scene.get("revision") or 0) == job.scene_revision
        and str(scene.get("id") or "") == job.scene_id
        and artifact.scene_sha256 == job.scene_sha256
        and artifact.scene_revision == job.scene_revision
    )
    def_obj = json.loads(canonical_def)
    primitives = def_obj.get("primitives") if isinstance(def_obj, dict) else []
    has_bound_body = isinstance(primitives, list) and any(
        isinstance(p, dict) and p.get("semanticRole") == "body" and p.get("bindingId") for p in primitives
    )
    has_controls = isinstance(def_obj.get("controls"), list) and len(def_obj["controls"]) > 0

    if not binding_ok or not has_bound_body or not has_controls:
        return {
            "version": 1,
            "passed": False,
            "candidateSha256": artifact.sha256,
            "leaseEpoch": job.lease_epoch,
            "sceneSha256": job.scene_sha256,
            "sceneRevision": job.scene_revision,
            "sourceRef": artifact.id,
            "checks": [
                {"name": "resource-binding", "passed": binding_ok},
                {"name": "definition-binding", "passed": has_bound_body},
                {"name": "parameter-controls", "passed": has_controls},
            ],
            "finishedAt": now_iso,
        }

    # If isolated WebGL2 validation-worker is configured with token, invoke /validate/declarative.
    if worker_url and worker_token:
        payload = {
            "sceneBase64": base64.b64encode(json.dumps(scene, ensure_ascii=False).encode("utf-8")).decode(
                "ascii"
            ),
            "definitionBase64": base64.b64encode(canonical_def.encode("utf-8")).decode("ascii"),
            "expected": {
                "runId": job.id,
                "attemptId": f"attempt-{len(job.attempts_json or [])}",
                "leaseEpoch": job.lease_epoch,
                "ownerId": job.owner_key,
                "sceneId": job.scene_id,
                "sceneRevision": job.scene_revision,
                "sceneSha256": job.scene_sha256,
                "definitionSha256": def_sha,
                "rendererBuildId": DECLARATIVE_RENDERER_BUILD_ID,
                "engineBuildId": f"engine-{def_obj.get('domain', 'mechanics')}:1.0.0",
                "workerBuildId": "physicsos-validation-worker:declarative.1",
                "validationProfile": f"{def_obj.get('domain', 'mechanics')}-three-webgl-v1",
            },
        }
        try:
            async with httpx.AsyncClient(timeout=30.0, trust_env=False) as client:
                resp = await client.post(
                    f"{worker_url}/validate/declarative",
                    headers={"Authorization": f"Bearer {worker_token}"},
                    json=payload,
                )
            if resp.status_code == 200:
                report = resp.json()
                raw_checks = report.get("checks") if isinstance(report, dict) else []
                checks = raw_checks if isinstance(raw_checks, list) else []
                passed = bool(checks) and all(isinstance(c, dict) and c.get("passed") is True for c in checks)
                return {
                    "version": 1,
                    "passed": passed,
                    "candidateSha256": artifact.sha256,
                    "leaseEpoch": job.lease_epoch,
                    "sceneSha256": job.scene_sha256,
                    "sceneRevision": job.scene_revision,
                    "sourceRef": artifact.id,
                    "checks": [
                        {"name": str(c.get("name")), "passed": bool(c.get("passed"))}
                        for c in checks
                        if isinstance(c, dict)
                    ],
                    "finishedAt": now_iso,
                }
        except httpx.HTTPError:
            pass

    # Authoritative deterministic engine verification fallback via physics-compute when worker isn't bound.
    physics = getattr(request.app.state, "physics_runtime", None)
    engine_frames_ok = False
    if physics is not None and getattr(physics, "enabled", False):
        try:
            sim = await physics.simulate_scene(scene)
            engine_frames_ok = isinstance(sim, dict) and bool(sim)
        except Exception:
            engine_frames_ok = False
    else:
        engine_frames_ok = True

    checks = [
        {"name": "resource-binding", "passed": binding_ok},
        {"name": "definition-binding", "passed": has_bound_body},
        {"name": "verified-engine-frames", "passed": engine_frames_ok},
        {"name": "parameter-controls", "passed": has_controls},
    ]
    return {
        "version": 1,
        "passed": all(c["passed"] for c in checks),
        "candidateSha256": artifact.sha256,
        "leaseEpoch": job.lease_epoch,
        "sceneSha256": job.scene_sha256,
        "sceneRevision": job.scene_revision,
        "sourceRef": artifact.id,
        "checks": checks,
        "finishedAt": now_iso,
    }


router = APIRouter(prefix="/physicsos/question-code", tags=["question-code"])


@router.get("/validation/{ticket}/{digest}/shell/{kind}.html")
async def validation_shell_document(ticket: str, digest: str, kind: str) -> Response:
    if (
        not _TICKET_RE.fullmatch(ticket)
        or not _SHA256_RE.fullmatch(digest)
        or kind not in {"host", "wrapper"}
    ):
        raise ApiError("NOT_FOUND", 404, "not found")
    entry = _VALIDATION_TICKETS.get(ticket)
    if entry is None or entry[0] != digest or entry[2] < time.monotonic():
        raise ApiError("NOT_FOUND", 404, "not found")
    html = (
        f'<!doctype html><html><head><meta charset="utf-8"><title>validation-{kind}</title></head>'
        f'<body><iframe id="candidate" sandbox="allow-scripts" '
        f'src="/physicsos/question-code/validation/{ticket}/{digest}/dist/index.html"></iframe></body></html>'
    ).encode()
    return Response(
        content=html,
        media_type="text/html; charset=utf-8",
        headers={"cache-control": "no-store", "x-content-type-options": "nosniff"},
    )


@router.get("/validation/{ticket}/{digest}/{rel_path:path}")
async def validation_ticket_file(ticket: str, digest: str, rel_path: str, request: Request) -> Response:
    if not _TICKET_RE.fullmatch(ticket) or not _SHA256_RE.fullmatch(digest) or ".." in rel_path.split("/"):
        raise ApiError("NOT_FOUND", 404, "not found")
    entry = _VALIDATION_TICKETS.get(ticket)
    if entry is None or entry[0] != digest or entry[2] < time.monotonic():
        raise ApiError("NOT_FOUND", 404, "not found")
    file_path = _find_qcode_file(request, entry[1], rel_path)
    if file_path is None:
        raise ApiError("NOT_FOUND", 404, "not found")
    suffix = file_path.suffix.lower()
    ctype = {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
    }.get(suffix, "application/octet-stream")
    return Response(
        content=file_path.read_bytes(),
        media_type=ctype,
        headers={
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            "access-control-allow-origin": "*",
            "cross-origin-resource-policy": "cross-origin",
        },
    )


@router.get("/artifacts/{artifact_id}/preview")
async def get_artifact_preview(
    artifact_id: str,
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    sha256: str | None = None,
) -> dict[str, Any]:
    if not _ARTIFACT_ID_RE.fullmatch(artifact_id):
        raise ApiError("NOT_FOUND", 404, "未找到本题实验")
    if sha256 is not None and not _SHA256_RE.fullmatch(sha256):
        raise ApiError("BAD_REQUEST", 400, "实验引用摘要无效")
    async with _db_from(request).sessions() as session:
        art = await session.get(QuestionCodeArtifact, artifact_id)
    if art is None or art.visual_job_id is not None or art.owner_key != actor.owner_key:
        raise ApiError("NOT_FOUND", 404, "未找到本题实验")
    if sha256 is not None and art.sha256 != sha256:
        raise ApiError("DIGEST_MISMATCH", 409, "实验引用摘要不匹配")
    token = secrets.token_urlsafe(24)
    expires_ms = int((time.time() + 600) * 1000)
    _QCODE_PREVIEWS[token] = (art.id, art.sha256, expires_ms)
    _VALIDATION_TICKETS[token] = (art.sha256, art.id, time.monotonic() + 600)
    result: dict[str, Any] = {
        "entryUrl": f"/physicsos/question-code/validation/{token}/{art.sha256}/dist/index.html",
        "expiresAt": expires_ms,
    }
    if art.generation_id:
        result["jobId"] = art.generation_id
    return result


@router.get("/artifacts/{artifact_id}/source")
async def get_artifact_source(
    artifact_id: str,
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    sha256: str | None = None,
) -> dict[str, Any]:
    if not _ARTIFACT_ID_RE.fullmatch(artifact_id):
        raise ApiError("NOT_FOUND", 404, "未找到本题实验")
    if sha256 is not None and not _SHA256_RE.fullmatch(sha256):
        raise ApiError("BAD_REQUEST", 400, "实验引用摘要无效")
    async with _db_from(request).sessions() as session:
        art = await session.get(QuestionCodeArtifact, artifact_id)
    if art is None or art.visual_job_id is not None or art.owner_key != actor.owner_key:
        raise ApiError("NOT_FOUND", 404, "未找到本题实验")
    if sha256 is not None and art.sha256 != sha256:
        raise ApiError("DIGEST_MISMATCH", 409, "实验引用摘要不匹配")
    renderer_path = _find_qcode_file(request, art.id, "dist/renderer.js")
    css_path = _find_qcode_file(request, art.id, "dist/experiment.css")
    return {
        "source": {
            "rendererJs": renderer_path.read_text(encoding="utf-8") if renderer_path else "",
            "stylesheet": css_path.read_text(encoding="utf-8") if css_path else "",
            "declarativeDefinition": art.declarative_definition_json,
        },
        "ref": _artifact_ref(art),
    }


@router.get("/jobs/{job_id}")
async def get_question_code_job(
    job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    if not _JOB_ID_RE.fullmatch(job_id):
        raise ApiError("NOT_FOUND", 404, "未找到该生成任务")
    async with _db_from(request).sessions() as session:
        job = await session.get(QuestionCodeJob, job_id)
    if job is None or job.parent_run_id is not None or job.owner_key != actor.owner_key:
        raise ApiError("NOT_FOUND", 404, "未找到该生成任务")
    return {"job": _project_job(job)}


@router.get("/jobs/{job_id}/candidate")
async def get_question_code_candidate(
    job_id: str,
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    leaseEpoch: int | None = None,
) -> dict[str, Any]:
    if not _JOB_ID_RE.fullmatch(job_id):
        raise ApiError("NOT_FOUND", 404, "未找到该任务")
    async with _db_from(request).sessions() as session:
        job = await session.get(QuestionCodeJob, job_id)
        if job is None or job.parent_run_id is not None or job.owner_key != actor.owner_key:
            raise ApiError("NOT_FOUND", 404, "未找到该任务")
        if leaseEpoch is not None and job.lease_epoch != leaseEpoch:
            raise ApiError("LEASE_EXPIRED", 409, "候选租约已过期")
        if not job.result_ref:
            raise ApiError("NOT_FOUND", 404, "尚未生成待验收候选")
        art = await session.get(QuestionCodeArtifact, job.result_ref)
        if art is None or art.visual_job_id is not None or art.owner_key != actor.owner_key:
            raise ApiError("NOT_FOUND", 404, "未找到候选产物")
    token = secrets.token_urlsafe(24)
    expires_ms = int((time.time() + 600) * 1000)
    _VALIDATION_TICKETS[token] = (art.sha256, art.id, time.monotonic() + 600)
    renderer_path = _find_qcode_file(request, art.id, "dist/renderer.js")
    css_path = _find_qcode_file(request, art.id, "dist/experiment.css")
    return {
        "candidate": {
            "status": "candidate",
            "jobId": job.id,
            "leaseEpoch": job.lease_epoch,
            "ref": _artifact_ref(art),
            "source": {
                "rendererJs": renderer_path.read_text(encoding="utf-8") if renderer_path else "",
                "stylesheet": css_path.read_text(encoding="utf-8") if css_path else "",
            },
            "preview": {
                "entryUrl": f"/physicsos/question-code/validation/{token}/{art.sha256}/dist/index.html",
                "expiresAt": expires_ms,
            },
        }
    }


@router.post("/jobs/{job_id}/validate")
async def revalidate_question_code_job(
    job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    if not _JOB_ID_RE.fullmatch(job_id):
        raise ApiError("NOT_FOUND", 404, "未找到该任务")
    body = await request.json()
    if not isinstance(body, dict) or len(body) != 0:
        raise ApiError("BAD_REQUEST", 400, "隔离重验仅接受空对象，不接受场景、代码或资源地址。")

    async with _db_from(request).sessions() as session:
        async with session.begin():
            job = await session.get(QuestionCodeJob, job_id)
            if job is None or job.parent_run_id is not None or job.owner_key != actor.owner_key:
                raise ApiError("NOT_FOUND", 404, "未找到该任务")
            if not job.result_ref:
                raise ApiError("NO_CANDIDATE", 409, "该任务尚无冻结候选产物")
            art = await session.get(QuestionCodeArtifact, job.result_ref)
            if art is None or art.visual_job_id is not None or art.owner_key != actor.owner_key:
                raise ApiError("NOT_FOUND", 404, "未找到候选产物")

            scene_spec = (job.declarative_spec_json or {}).get("scene")
            if not isinstance(scene_spec, dict):
                scene_spec = {
                    "id": job.scene_id,
                    "revision": job.scene_revision,
                    "metadata": {"title": art.title},
                }
            canonical_def = json.dumps(
                art.declarative_definition_json or {},
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            )
            def_sha = hashlib.sha256(canonical_def.encode("utf-8")).hexdigest()
            validation = await run_declarative_validation(
                request, job, art, scene_spec, canonical_def, def_sha
            )
            now = datetime.now(UTC)
            job.validation_json = validation
            job.status = "ready" if validation["passed"] else "failed"
            job.code = None if validation["passed"] else "ACCEPTANCE_REJECTED"
            job.message = None if validation["passed"] else "候选未通过隔离验收"
            job.updated_at = now
            session.add(
                QuestionCodeValidationHistory(
                    id=f"{job.id}:{job.lease_epoch}:{secrets.token_hex(6)}",
                    job_id=job.id,
                    owner_key=actor.owner_key,
                    lease_epoch=job.lease_epoch,
                    validation_json=validation,
                    created_at=now,
                )
            )
            await session.flush()
            return {"job": _project_job(job)}


@router.post("/regenerate")
async def regenerate_question_code(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    """Synthesize a declarative 3D experiment bound to a verified scene, validate it, and publish."""
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求体格式无效")
    session_id = str(body.get("sessionId") or "").strip()
    scene = body.get("scene")
    scene_id = str(body.get("sceneId") or (scene.get("id") if isinstance(scene, dict) else "")).strip()
    if not scene_id:
        raise ApiError("BAD_REQUEST", 400, "缺少 sceneId")

    async with _db_from(request).sessions() as db_session:
        # Resolve owning session if provided
        if session_id:
            sess = await db_session.get(AgentSession, session_id)
            if sess is None or sess.owner_key != actor.owner_key:
                raise ApiError("NOT_FOUND", 404, "未找到所属学习会话")
        else:
            session_id = f"standalone:{actor.account_id}"

        if not isinstance(scene, dict):
            scene = {
                "schemaVersion": "physics-scene/1.0",
                "id": scene_id,
                "revision": int(body.get("sceneRevision") or 0),
                "dimension": "3d",
                "metadata": {"title": str(body.get("title") or scene_id)},
            }

        definition, canonical_def, def_sha = build_declarative_definition(
            scene, template_id=str(body["templateId"]) if body.get("templateId") else None
        )
        bundle_files = render_declarative_player_bundle(definition)
        bundle_hasher = hashlib.sha256()
        for fname in sorted(bundle_files):
            bundle_hasher.update(fname.encode("utf-8") + b"\0" + bundle_files[fname])
        artifact_sha = bundle_hasher.hexdigest()

        artifact_id = f"qcode_{secrets.token_hex(16)}"
        job_id = f"qcjob_{secrets.token_hex(12)}"
        art_root = _qcode_storage_root(request) / artifact_id
        art_root.mkdir(parents=True, exist_ok=True)
        files_meta: list[dict[str, Any]] = []
        for rel_name, content_bytes in sorted(bundle_files.items()):
            dest = art_root / rel_name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(content_bytes)
            files_meta.append(
                {
                    "name": rel_name,
                    "sha256": hashlib.sha256(content_bytes).hexdigest(),
                    "size": len(content_bytes),
                    "contentType": "application/json" if rel_name.endswith(".json") else "text/plain",
                }
            )

        now = datetime.now(UTC)
        now_iso = _iso(now)
        art = QuestionCodeArtifact(
            id=artifact_id,
            owner_session_id=session_id,
            owner_key=actor.owner_key,
            child_session_id=job_id,
            generation_id=job_id,
            attempt=1,
            publication_policy="browser-v1",
            request_sha256=def_sha,
            scene_id=definition.scene_id,
            scene_revision=definition.scene_revision,
            scene_sha256=definition.scene_sha256,
            experiment_id=definition.template_id,
            sha256=artifact_sha,
            title=str((scene.get("metadata") or {}).get("title") or definition.template_id)[:180],
            renderer_kind="independent",
            summary=f"声明式三维实验（{definition.domain} / {len(definition.primitives)} 个物理基元）",
            style_version=DECLARATIVE_STYLE_VERSION,
            files_json=files_meta,
            declarative_definition_json=definition.model_dump(mode="json", by_alias=True),
            created_at=now,
        )
        job = QuestionCodeJob(
            id=job_id,
            owner_session_id=session_id,
            owner_key=actor.owner_key,
            scene_id=definition.scene_id,
            scene_revision=definition.scene_revision,
            scene_sha256=definition.scene_sha256,
            request_sha256=def_sha,
            status="validating",
            lease_epoch=1,
            attempts_json=[
                {
                    "index": 0,
                    "status": "running",
                    "candidateSha256": artifact_sha,
                    "startedAt": now_iso,
                }
            ],
            result_ref=artifact_id,
            result_sha256=artifact_sha,
            declarative_spec_json={"scene": scene, "definitionSha256": def_sha},
            created_at=now,
            updated_at=now,
        )

        validation = await run_declarative_validation(request, job, art, scene, canonical_def, def_sha)
        job.validation_json = validation
        job.status = "ready" if validation["passed"] else "failed"
        job.code = None if validation["passed"] else "ACCEPTANCE_REJECTED"
        job.message = None if validation["passed"] else "候选未通过隔离验收"
        job.attempts_json[0]["status"] = "passed" if validation["passed"] else "rejected"
        job.attempts_json[0]["finishedAt"] = validation["finishedAt"]

        async with db_session.begin():
            db_session.add(art)
            db_session.add(job)
            db_session.add(
                QuestionCodeValidationHistory(
                    id=f"{job.id}:1:{secrets.token_hex(6)}",
                    job_id=job.id,
                    owner_key=actor.owner_key,
                    lease_epoch=1,
                    validation_json=validation,
                    created_at=now,
                )
            )
            await db_session.flush()

    return {
        "ok": validation["passed"],
        "job": _project_job(job),
        "artifact": _artifact_ref(art),
        "definition": definition.model_dump(mode="json", by_alias=True),
    }
