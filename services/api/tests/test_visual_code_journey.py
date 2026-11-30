"""Run the studio path against private Docker services and a scripted model response."""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from urllib.parse import urlsplit

import httpx
import pytest

from physicsos_api.agent.visual_worker import VisualWorker
from physicsos_api.core.errors import ApiError
from physicsos_api.generation import visual_author, visual_code, visual_jobs
from physicsos_api.physics.client import PhysicsRuntimeClient
from test_visual_author import _response
from test_visual_journey import (
    API,
    CONFIRMED,
    MODEL,
    REAL_BROWSER,
    VIZ,
    ClassroomGateway,
    _answer,
    _application,
    _completed,
    _configure_author,
    _events,
    _seed_accounts,
    _settings,
    _submit,
)
from test_visual_journey import db as db
from test_visual_lesson import raw

pytestmark = pytest.mark.asyncio


async def test_threejs_compiler_browser_and_private_delivery(db, tmp_path: Path, monkeypatch):
    fixture = os.environ.get("PHYSICSOS_TEST_VISUAL_CODE_SOURCE")
    if not fixture:
        pytest.skip("requires the candidate studio compiler and browser network")
    source = await asyncio.to_thread(Path(fixture).read_text, encoding="utf-8")
    socket = Path(os.environ["PHYSICSOS_TEST_VISUAL_CODE_SOCKET"])
    assert await asyncio.to_thread(socket.is_socket)
    cfg = _settings(REAL_BROWSER, tmp_path, db, monkeypatch)
    key = tmp_path / "synthetic-playback.key"
    await asyncio.to_thread(key.write_text, "a" * 64, encoding="ascii")
    await asyncio.to_thread(key.chmod, 0o400)
    cfg = cfg.model_copy(
        update={
            "visual_code_enabled": True,
            "visual_code_builder_socket": socket,
            "visual_code_playback_key_file": key,
            "visual_code_host_suffix": "run.studio.invalid",
        }
    )
    assert visual_code.enabled(cfg)
    calls = []

    def scripted(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        parts = payload["input"][0]["content"]
        if "Three.js 渲染工程" in payload["instructions"]:
            assert len(parts) == 1 and parts[0]["type"] == "input_text"
            task = json.loads(parts[0]["text"])
            assert set(task) == {"mode", "objects", "duration", "panelControls"}
            assert CONFIRMED not in request.content.decode()
            calls.append("code")
            return _response({"files": {"src/scene.ts": source}})
        calls.append("physics")
        return _response(raw("incline"))

    monkeypatch.setattr(
        visual_author, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(scripted))
    )
    proof = visual_code.verify_code
    attempts = 0

    async def interrupted(*args, **kwargs):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise ApiError(
                "VISUAL_CODE_VALIDATION_UNAVAILABLE",
                503,
                "fault injected before validating the compiled artifact",
            )
        return await proof(*args, **kwargs)

    monkeypatch.setattr(visual_code, "verify_code", interrupted)
    password = await _seed_accounts(db)
    physics = PhysicsRuntimeClient(cfg)
    try:
        async with _application(cfg, db, physics, ClassroomGateway(), password) as (app, teacher):
            await _configure_author(app, password)
            assert (await teacher.get(f"{VIZ}/code/capability")).json() == {"enabled": True}
            session = (
                (await teacher.post(f"{API}/sessions", json={"title": "同题对照", "modelId": MODEL}))
                .raise_for_status()
                .json()["id"]
            )
            parent = await _submit(
                teacher,
                session,
                "studio-compare",
                CONFIRMED,
                slashCommand="visualize-code",
                problemRef={"new": True},
            )
            await _completed(teacher, parent, observation_seconds=45)
            ack = _answer(await _events(teacher, session), parent)
            assert ack["evidenceStatus"] == "delegated", ack
            job_id = ack["jobId"]
            job_url = f"{VIZ}/jobs/{job_id}"
            worker = VisualWorker(cfg, db, app.state.auth_provider, physics)
            assert await worker.run_once()
            error = (await teacher.get(job_url)).raise_for_status().json()["job"]
            assert error["canResume"] and error["code"] == "VISUAL_CODE_VALIDATION_UNAVAILABLE", error
            assert error["renderer"] == "threejs" and not error.get("versionId")
            assert calls == ["physics", "code"]
            resumed = (await teacher.post(job_url + "/resume")).raise_for_status().json()["job"]
            assert resumed["status"] == "queued"
            takeover = VisualWorker(cfg, db, app.state.auth_provider, physics)
            assert await takeover.run_once()
            ready = (await teacher.get(job_url)).raise_for_status().json()["job"]
            assert ready["status"] == "ready", ready
            assert calls == ["physics", "code"] and attempts == 2
            version = ready["versionId"]
            raw_url = f"{VIZ}/works/{version}"
            work = (await teacher.get(raw_url)).raise_for_status().json()["work"]
            assert work["code"]["canReadSource"] and "bundleBase64" not in work
            source_view = (await teacher.get(raw_url + "/source")).raise_for_status().json()
            assert source_view["files"] == {"src/scene.ts": source}
            ticket = urlsplit(
                (await teacher.post(raw_url + "/playback")).raise_for_status().json()["launchUrl"]
            )
            bundle_url = f"{VIZ}/runtime/{ticket.path.split('/')[2]}"
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://testserver"
            ) as runner:
                assert (await runner.get(bundle_url)).status_code == 404
                response = await runner.get(bundle_url, headers={"x-visual-playback-host": ticket.hostname})
                assert response.status_code == 200
                assert response.headers["cache-control"] == "private, no-store"
                assert set(response.json()) == {"bundleBase64", "bundleSha256"}
            assert await visual_jobs.claim_visual_delivery(db, job_id=job_id)
            assert await visual_jobs.claim_visual_delivery(db, job_id=job_id) is None
    finally:
        await physics.close()
