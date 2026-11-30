from __future__ import annotations

import base64
import hashlib
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit

import httpx
import pytest
from pydantic import SecretStr

from physicsos_api.agent.visual_dispatch import author_requested, code_requested
from physicsos_api.core.config import Settings
from physicsos_api.core.errors import ApiError
from physicsos_api.generation import visual_code as code
from physicsos_api.generation import visual_jobs as jobs
from test_visual_jobs import OTHER, STUDENT, TEACHER, candidate, claimed, parent, scene, submit, validated
from test_visual_jobs import db as db

pytestmark = pytest.mark.asyncio
FILES = {
    "src/scene.ts": "export function createScene() { return { render() {}, dispose() {} } }\n",
}


def _bundle(files=FILES):
    artifact = b"synthetic bounded compiler output"
    return {
        "schemaVersion": 1,
        "sourceSha256": code.source_hash(files),
        "bundleSha256": hashlib.sha256(artifact).hexdigest(),
        "bundleBase64": base64.b64encode(artifact).decode(),
        "toolchain": code.TOOLCHAIN,
    }


@pytest.fixture
def studio_settings(tmp_path: Path):
    key = tmp_path / "studio.key"
    key.write_text("a" * 64)
    key.chmod(0o400)
    return Settings(
        environment="test",
        visual_code_enabled=True,
        visual_code_host_suffix="run.studio.test",
        visual_code_builder_socket=tmp_path / "compiler.sock",
        visual_code_playback_key_file=key,
        validation_worker_url="http://verifier.invalid",
        validation_worker_token=SecretStr("test-only-token-for-code-verifier"),
    )


@pytest.fixture
def proof():
    def attest(report, bundle):
        return {
            "binding": {
                "schemaVersion": 1,
                "nonce": "c" * 32,
                **{
                    k: report[k]
                    for k in ("jobId", "attemptId", "leaseEpoch", "definitionSha256", "framesSha256")
                },
                **{k: bundle[k] for k in ("sourceSha256", "bundleSha256")},
            },
            "passed": True,
            "checks": {
                "motionPixels": 100,
                "parameterPixels": 100,
                "wideInkPixels": 400,
                "compactInkPixels": 400,
            },
        }

    return attest


async def test_source_hash_and_builder_accept_only_admitted_bytes():
    hashes = [f"{name}:{hashlib.sha256(text.encode()).hexdigest()}\n" for name, text in sorted(FILES.items())]
    assert code.source_hash(FILES) == hashlib.sha256("".join(hashes).encode()).hexdigest()
    for files in (
        {},
        {"src/../scene.ts": "invalid"},
        {**FILES, "package.json": "{}"},
        {**FILES, "src/helper.ts": "x" * 65_536},
    ):
        with pytest.raises(ApiError, match="目录或大小"):
            code.source_hash(files)
    built = _bundle()
    assert code.checked_bundle(built, built["sourceSha256"]) == built
    with pytest.raises(ApiError):
        code.checked_bundle({**built, "bundleSha256": "0" * 64}, built["sourceSha256"])


async def test_compiler_feedback_only_contains_admitted_locations():
    diagnostics = [
        {"file": "src/scene.ts", "line": 4, "column": 8, "message": "internal diagnostic text"},
        {"file": "src/not-in-snapshot.ts", "line": 1, "column": 1},
        {"file": "src/scene.ts", "line": True, "column": 7},
    ]
    transport = httpx.MockTransport(
        lambda _: httpx.Response(422, json={"schemaVersion": 1, "diagnostics": diagnostics})
    )
    async with httpx.AsyncClient(transport=transport) as client:
        with pytest.raises(code.VisualCodeError) as error:
            await code._post(client, "http://compiler.invalid/build", {"files": FILES}, 1_250_000, "BUILD")
    assert error.value.code == "VISUAL_CODE_BUILD_REJECTED" and error.value.repairable
    assert error.value.author_feedback == "请检查以下编译位置（文件:行:列）：src/scene.ts:4:8"
    assert error.value.details is None


async def test_opaque_leases_require_separate_https_origin(studio_settings, monkeypatch):
    assert code.enabled(studio_settings)
    assert not code.enabled(
        studio_settings.model_copy(update={"visual_code_host_suffix": "runner.dongsiwei.com"})
    )
    assert not code.enabled(studio_settings.model_copy(update={"visual_code_enabled": False}))
    assert code_requested("/visualize-code") and author_requested("比较两个倾角", "visualize-code")
    assert not code_requested("visualize")
    now = datetime.now(UTC).timestamp()
    monkeypatch.setattr(code.time, "time", lambda: now)
    launch = urlsplit(code.issue_playback(studio_settings, TEACHER, "vwork_code", "b" * 64)["launchUrl"])
    token = launch.path.split("/")[2]
    assert TEACHER.account_id.encode() not in base64.urlsafe_b64decode(token + "=" * (-len(token) % 4))
    claim = code.decode_playback(studio_settings, launch.hostname, token)
    assert claim["v"] == "vwork_code" and claim["scope"] == code.account_scope(TEACHER)
    for host, value in [
        (f"{'0' * 32}.run.studio.test", token),
        (launch.hostname, token[:-1] + ("A" if token[-1] != "A" else "B")),
    ]:
        with pytest.raises(ApiError) as wrong:
            code.decode_playback(studio_settings, host, value)
        assert wrong.value.status == 404
    monkeypatch.setattr(code.time, "time", lambda: now + code.LEASE_SECONDS + 1)
    with pytest.raises(ApiError):
        code.decode_playback(studio_settings, launch.hostname, token)


async def _candidate(db, claim, raw):
    await candidate(db, claim, raw)
    await jobs.transition_visual_job(db, claim, stage="authoring", code_handoff=True)
    attempt = await jobs.begin_visual_attempt(db, claim, step="code-author")
    await jobs.finish_visual_attempt(db, claim, attempt, checkpoint={"files": FILES})
    await jobs.transition_visual_job(db, claim, stage="building")
    built = _bundle()
    await jobs.save_code_build(db, claim, built)
    await jobs.transition_visual_job(db, claim, stage="validating")
    return built


async def test_resume_reuses_source_and_build_and_rejects_old_receipt(db, proof):
    job = await submit(db, await parent(db), renderer="threejs")
    claim = await claimed(db)
    raw = scene("同步斜面")
    built = await _candidate(db, claim, raw)
    _, old = validated(claim, raw)
    failed = await jobs.transition_visual_job(
        db, claim, stage="failed", code="VISUAL_CODE_VALIDATION_UNAVAILABLE"
    )
    assert failed["canResume"]
    with pytest.raises(ApiError):
        await jobs.resume_visual_job(db, OTHER, job["id"])
    queued = await jobs.resume_visual_job(db, TEACHER, job["id"])
    assert queued["status"] == "queued"
    assert (await jobs.resume_visual_job(db, TEACHER, job["id"])) == queued
    resumed = await claimed(db)
    assert resumed.lease_epoch > claim.lease_epoch
    assert resumed.built_code == built and resumed.checkpoints["code-author"]["files"] == FILES
    await jobs.transition_visual_job(db, resumed, stage="validating")
    lesson, report = validated(resumed, raw)
    with pytest.raises(ApiError):
        await jobs.complete_visual_job(
            db, resumed, lesson=lesson, validation={**report, "codeArtifact": proof(old, built)}
        )
    ready = await jobs.complete_visual_job(
        db, resumed, lesson=lesson, validation={**report, "codeArtifact": proof(report, built)}
    )
    assert ready["status"] == "ready" and not ready["canResume"]


async def test_source_and_runtime_use_existing_grants_and_exact_version(db, studio_settings, proof):
    await submit(db, await parent(db), renderer="threejs")
    claim = await claimed(db)
    raw = scene("作品源文件隔离")
    built = await _candidate(db, claim, raw)
    lesson, report = validated(claim, raw)
    accepted = {**report, "codeArtifact": proof(report, built)}
    work = await jobs.complete_visual_job(db, claim, lesson=lesson, validation=accepted)
    assert (await jobs.complete_visual_job(db, claim, lesson=lesson, validation=accepted))[
        "versionId"
    ] == work["versionId"]
    version = work["versionId"]
    owner = await jobs.get_visual_work(db, TEACHER, version)
    assert owner["code"]["canReadSource"] and "bundleBase64" not in str(owner)
    assert (await jobs.get_visual_source(db, TEACHER, version))["files"] == FILES
    with pytest.raises(ApiError):
        await jobs.authorize_code_playback(db, STUDENT, version)
    grant = await jobs.grant_visual_work(
        db, TEACHER, version, account_id=STUDENT.account_id, expires_at=datetime.now(UTC) + timedelta(hours=1)
    )
    view = await jobs.get_visual_work(db, STUDENT, version)
    assert not view["code"]["canReadSource"]
    with pytest.raises(ApiError):
        await jobs.get_visual_source(db, STUDENT, version)
    sha = await jobs.authorize_code_playback(db, STUDENT, version)
    launch = urlsplit(code.issue_playback(studio_settings, STUDENT, version, sha)["launchUrl"])
    permit = code.decode_playback(studio_settings, launch.hostname, launch.path.split("/")[2])
    assert (await jobs.read_code_playback(db, permit))["bundleSha256"] == sha
    with pytest.raises(ApiError):
        await jobs.read_code_playback(db, {**permit, "b": "f" * 64})
    await jobs.revoke_visual_grant(db, TEACHER, version, grant["id"])
    with pytest.raises(ApiError):
        await jobs.read_code_playback(db, permit)
