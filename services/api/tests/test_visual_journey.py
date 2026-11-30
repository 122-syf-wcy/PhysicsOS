"""Classroom journey through native HTTP admission, both workers and a cold API reload.

The default negative case needs only the temporary SQLite database. Publication requires
PHYSICSOS_TEST_PHYSICS_URL=http://physics-compute:8098 and /run/configs/compute-token in the
isolated verify network. No Python substitute for the physics service is used.

Without a test browser the publication case is explicitly a *receipt contract*, not pixel
acceptance. Set PHYSICSOS_TEST_VISUAL_VALIDATOR_URL=http://visual-validator:8099 and mount
/run/configs/visual-validator-token to exercise the real /validate/visual-lesson instead.
A configured but broken service fails the test; it never falls back to a synthetic receipt.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import math
import os
import secrets
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack, asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from langchain_core.messages import AIMessage, BaseMessage
from PIL import Image, ImageChops, ImageDraw, ImageStat
from pydantic import SecretStr
from sqlalchemy import select

from physicsos_api.agent.visual_worker import VisualWorker
from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import WorkflowBundle, build_tutor_graph
from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.crypto import hash_password
from physicsos_api.core.db import Database
from physicsos_api.experiments.models import QuestionCodeJob, QuestionCodeValidationHistory
from physicsos_api.generation import visual_author, visual_jobs, visual_lesson
from physicsos_api.generation.visual_contract_validation import canonical, digest
from physicsos_api.identity.models import AuthSchool, AuthUser
from physicsos_api.physics.client import PhysicsRuntimeClient
from physicsos_api.schemas import ModelCatalogResponse
from test_p2_platform import FakeStreamingBoundModel, FakeStreamingGateway
from test_p2_platform import db as db  # File-backed SQLite fixture; every worker gets its own connection.
from test_visual_author import BASE, CHANNEL, _response
from test_visual_lesson import fake_browser, raw

API = "/physicsos/v1"
VIZ = f"{API}/visualizations"
SCHOOL = "classroom-journey"
MODEL = "deepseek-chat"  # Explicitly select the vision-capable, non-default classroom model.
REQUEST = "请根据我上传的题图制作一个斜面实验，可改变倾角，比较滑块的位移。"
DURING = "演示还在准备时，先讲讲为什么要沿斜面分解重力？"
AFTER = "回到我刚才问的重力分解，垂直斜面的分量和哪个力平衡？"
REPLY_DURING = "沿斜面分解重力，就可以把改变速度的分量和垂直接触面的分量区分开。"
NOTICE = "演示已就绪。请在同一时刻暂停，观察改变倾角后滑块的位移。"
REPLY_AFTER = "垂直斜面的重力分量与支持力平衡。"
PRIVATE_FILENAME = "teacher-only-original-problem.png"
CONTRACT_ONLY = "real-compute-browser-receipt-contract-only"
REAL_BROWSER = "real-compute-isolated-browser"
NO_VALIDATOR = "unconfigured-validator-no-publication"
CHAT_OBSERVATION_SECONDS = 60
CONFIRMED = (
    "滑块质量为 2 kg。初速度为 0 m/s。斜面倾角为 30°。动摩擦因数为 0.1。重力加速度为 10 m/s²。求位移。"
)


class _ClassroomBound(FakeStreamingBoundModel):
    async def ainvoke(self, messages: list[BaseMessage]) -> AIMessage:
        return AIMessage(content="".join([str(c.content) async for c in self.astream(messages)]))


class ClassroomGateway(FakeStreamingGateway):
    """Only the external chat replies are scripted; the coordinator and tutor graph are real."""

    def __init__(self) -> None:
        super().__init__([REPLY_DURING])
        self.bound = _ClassroomBound([REPLY_DURING])
        self.presentations: list[dict[str, Any]] = []
        self.selected: str | None = None

    def list_models(self) -> ModelCatalogResponse:
        return super().list_models().model_copy(update={"default_model": "deepseek-reasoner"})

    def get_chat_model(self, model_id: str | None = None) -> Any:
        self.selected = model_id
        return super().get_chat_model(model_id)

    async def ainvoke(self, messages: list[BaseMessage]) -> AIMessage:
        # Ordinary tutor calls use the streaming, tool-bound model. The notification does not.
        assert self.selected == MODEL
        self.presentations.append(json.loads(str(messages[-1].content)))
        return AIMessage(content=NOTICE)


def _problem_png() -> bytes:
    image = Image.new("RGB", (360, 100), "white")
    ImageDraw.Draw(image).multiline_text(
        (10, 8),
        "Block sliding from rest on an inclined plane\n"
        "m = 2 kg, mu = 0.10, g = 10 m/s^2\n"
        "Baseline: 30 deg. Compare displacement for 20 and 40 deg.",
        fill="black",
        spacing=4,
    )
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()


class PausedAuthorProvider:
    """Park just the upstream Responses API call so a second real chat turn can finish."""

    def __init__(self, png: bytes) -> None:
        self.png = png
        self.received, self.release = asyncio.Event(), asyncio.Event()
        self.calls = 0
        self.expected_lock: dict[str, Any] = {}

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls += 1
        assert request.method == "POST" and str(request.url) == CHANNEL["baseURL"] + "/v1/responses"
        payload = json.loads(request.content)
        assert payload["model"] == CHANNEL["selectedModel"] and not payload["store"]
        assert PRIVATE_FILENAME.encode() not in request.content
        parts = payload["input"][0]["content"]
        assert json.loads(parts[0]["text"])["brief"] == REQUEST
        assert self.expected_lock and json.loads(parts[1]["text"])["readOnlyProblem"] == self.expected_lock
        (data_url,) = (part["image_url"] for part in parts if part["type"] == "input_image")
        prefix, data = data_url.split(",", 1)
        assert prefix == "data:image/jpeg;base64"
        with Image.open(io.BytesIO(base64.b64decode(data, validate=True))) as sent:
            with Image.open(io.BytesIO(self.png)) as original:
                assert sent.format == "JPEG" and sent.size == original.size
                assert max(ImageStat.Stat(ImageChops.difference(sent, original)).mean) < 5
        self.received.set()
        await asyncio.wait_for(self.release.wait(), timeout=2 * CHAT_OBSERVATION_SECONDS)
        return _response(raw("incline"))


async def _browser_receipt_contract_only(url: str, _token: str, payload: dict[str, Any]) -> dict[str, Any]:
    # Only replace the transport boundary to the independent browser, never the validator,
    # compute, compiler or ledger. These are test vectors, NOT observed GPU framebuffer hashes.
    assert url == "http://receipt-contract.invalid"
    binding = payload["expected"]
    for name in ("scene", "definition", "projections"):
        frozen = base64.b64decode(payload[name + "Base64"], validate=True)
        assert hashlib.sha256(frozen).hexdigest() == binding[name + "Sha256"]
    definition = base64.b64decode(payload["definitionBase64"], validate=True)
    offset = payload["engineOffset"]
    engine = definition[offset : offset + payload["engineLength"]]
    assert hashlib.sha256(engine).hexdigest() == binding["framesSha256"]
    reply = fake_browser(payload)
    # Preserve the explicit synthetic pixel counts, but bind the edit to this actual scenario,
    # not the fixed 30 -> 20 degree contract vector from test_visual_lesson.
    proof = json.loads(base64.b64decode(reply["evidenceBase64"]))
    variants = json.loads(definition)["engine"]["variants"]
    default = variants[0]["values"]
    for edit in proof["observation"]["parameters"]:
        key = edit["id"]
        other = next(v for v in variants if v["values"][key] != default[key])
        edit.update({"from": default[key], "to": other["values"][key], "variantId": other["id"]})
    sealed = canonical(proof)
    sha = hashlib.sha256(sealed).hexdigest()
    reply.update(evidenceSha256=sha, evidenceBase64=base64.b64encode(sealed).decode())
    for check in reply["checks"]:
        check["evidenceSha256"] = sha
    return reply


def _settings(verification: str, tmp: Path, database: Database, patch: pytest.MonkeyPatch) -> Settings:
    compute = os.environ.get("PHYSICSOS_TEST_PHYSICS_URL")
    validator = os.environ.get("PHYSICSOS_TEST_VISUAL_VALIDATOR_URL")
    # Never inherit production routes, credentials or secret mounts in any branch.
    for name in tuple(os.environ):
        if name.startswith("PHYSICSOS_BACKEND_"):
            patch.delenv(name)
    options: dict[str, Any] = {}
    if compute:
        assert compute == "http://physics-compute:8098", "use only the isolated verify compute container"
        options.update(
            physics_runtime_url=compute,
            physics_runtime_token_file=Path("/run/configs/compute-token"),
            require_physics_runtime=True,
        )
    if verification != NO_VALIDATOR:
        if not compute and not validator:
            pytest.skip("publication needs the private compose.verify-physics.yml compute fixture")
        assert compute, "browser acceptance also requires the isolated physics service"
        if verification == REAL_BROWSER:
            assert validator in {"http://visual-validator:8099", "http://validation-worker:8099"}
            options.update(
                validation_worker_url=validator,
                validation_worker_token_file=Path("/run/configs/visual-validator-token"),
            )
        else:
            assert not validator and verification == CONTRACT_ONLY
            options.update(
                validation_worker_url="http://receipt-contract.invalid",
                validation_worker_token=SecretStr(secrets.token_urlsafe(32)),
            )
            patch.setattr(visual_lesson, "_call_worker", _browser_receipt_contract_only)
    return Settings(
        environment="test",
        database_url=str(database.engine.url),
        blob_storage_dir=tmp / "blobs",
        model_pool_secret=SecretStr(secrets.token_urlsafe(32)),
        in_process_chat_streaming=True,
        **options,
    )


async def _seed_accounts(database: Database) -> str:
    password = secrets.token_urlsafe(24)
    password_hash = hash_password(password)
    async with database.sessions.begin() as session:
        session.add(AuthSchool(id=SCHOOL, name="课堂集成测试学校"))
        for name, role in (("teacher", "TEACHER"), ("student", "STUDENT"), ("admin", "SUPER_ADMIN")):
            session.add(
                AuthUser(
                    id=f"journey-{name}",
                    school_id=SCHOOL,
                    owner_key=f"{SCHOOL}:{name}",
                    username=name,
                    display_name=name,
                    role=role,
                    password_hash=password_hash,
                )
            )
    return password


def _client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
        headers={"origin": "http://testserver", "sec-fetch-site": "same-origin"},
    )


async def _login(client: httpx.AsyncClient, name: str, password: str, role: str) -> None:
    response = await client.post(
        "/physicsos/auth/login", json={"schoolId": SCHOOL, "username": name, "password": password}
    )
    assert response.status_code == 200 and response.json()["user"]["role"] == role
    assert (await client.get(f"{API}/me")).raise_for_status().json()["actor"]["role"] == role


@asynccontextmanager
async def _application(
    settings: Settings,
    database: Database,
    physics: PhysicsRuntimeClient,
    gateway: ClassroomGateway,
    password: str,
) -> AsyncIterator[tuple[FastAPI, httpx.AsyncClient]]:
    app = create_app(settings, database=database, physics_runtime=physics, model_gateway=gateway)
    async with app.router.lifespan_context(app), _client(app) as teacher:
        await _login(teacher, "teacher", password, "TEACHER")
        yield app, teacher


async def _submit(
    client: httpx.AsyncClient,
    session: str,
    key: str,
    content: str,
    *attachments: str,
    **options: Any,
) -> str:
    receipt = await client.post(
        f"{API}/sessions/{session}/runs",
        json={
            "requestId": key,
            "sessionId": session,
            "mode": "tutor",
            "content": content,
            "attachments": list(attachments),
            **options,
        },
    )
    assert receipt.status_code == 202, receipt.text
    return receipt.json()["runId"]


async def _completed(client: httpx.AsyncClient, run_id: str, *, observation_seconds: int = 15) -> None:
    status = "no receipt observed"
    try:
        async with asyncio.timeout(observation_seconds):
            while True:
                status = (await client.get(f"{API}/runs/{run_id}")).raise_for_status().json()["status"]
                if status not in {"running", "queued", "waiting"}:
                    assert status == "completed", (run_id, status)
                    return
                await asyncio.sleep(0.15)
    except TimeoutError:
        pytest.fail(f"run {run_id} did not finish within {observation_seconds}s; last status: {status}")


async def _events(client: httpx.AsyncClient, session: str) -> list[dict[str, Any]]:
    return (await client.get(f"{API}/sessions/{session}/history")).raise_for_status().json()


def _answer(history: list[dict[str, Any]], run_id: str) -> dict[str, Any]:
    (event,) = (e for e in history if e["runId"] == run_id and e["eventType"] == "assistant.message")
    return event["data"]


def _locked_input(problem: dict[str, Any]) -> dict[str, Any]:
    bundle = problem["factBundle"]
    assert bundle["status"] == "locked" and bundle["factLock"] and not bundle["pending"]
    return {
        **{key: problem[key] for key in ("problemId", "revision", "digest")},
        "factLock": bundle["factLock"],
        **{
            group: [{k: row[k] for k in ("kind", "key", "value", "unit")} for row in bundle[group]]
            for group in ("facts", "targets")
        },
    }


async def _configure_author(app: FastAPI, password: str) -> None:
    async with _client(app) as admin:
        await _login(admin, "admin", password, "SUPER_ADMIN")
        hold_ms = 2 * CHAT_OBSERVATION_SECONDS * 1000
        (
            await admin.patch(
                f"{BASE}/settings/visualization",
                json={
                    "headersTimeoutMs": hold_ms,
                    "attemptTimeoutMs": hold_ms,
                    "requestBudgetMs": hold_ms + 10_000,
                },
            )
        ).raise_for_status()
        channel = (await admin.post(f"{BASE}/channels", json=CHANNEL)).raise_for_status().json()["channel"]
        (
            await admin.post(f"{BASE}/channels/{channel['id']}/keys", json={"key": secrets.token_urlsafe(24)})
        ).raise_for_status()


async def _verify_grant(
    app: FastAPI,
    teacher: httpx.AsyncClient,
    password: str,
    session: str,
    job_url: str,
    work_url: str,
    work: dict[str, Any],
    attachment: dict[str, Any],
) -> None:
    async with _client(app) as student:
        await _login(student, "student", password, "STUDENT")
        assert (await student.get(work_url)).status_code == 404
        grants = work_url + "/grants"
        grant = (
            await teacher.post(
                grants,
                json={
                    "accountId": "journey-student",
                    "expiresAt": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
                },
            )
        ).raise_for_status()
        shared = (await student.get(work_url)).raise_for_status()
        classroom_work = {k: v for k, v in work.items() if k not in ("problemRef", "originalFacts")}
        assert shared.json()["work"] == {**classroom_work, "canShare": False}
        assert "no-store" in shared.headers["cache-control"]
        for private in (attachment["id"], attachment["sha256"], PRIVATE_FILENAME, REQUEST, "data:image/"):
            assert private not in shared.text
        assert (await student.get(attachment["url"])).status_code == 404
        assert (await student.get(f"{API}/sessions/{session}/history")).status_code == 404
        assert (await student.get(job_url)).status_code in (403, 404)
        assert (await student.get(grants)).status_code in (403, 404)
        own = (await student.post(f"{API}/sessions", json={})).raise_for_status().json()["id"]
        denied = await student.post(
            f"{API}/sessions/{own}/runs",
            json={
                "requestId": "source",
                "sessionId": own,
                "content": "请阅读这张图",
                "attachments": [attachment["id"]],
            },
        )
        assert denied.status_code == 404 and await _events(student, own) == []
        assert (await teacher.delete(grants + "/" + grant.json()["grant"]["id"])).status_code == 204
        assert (await student.get(work_url)).status_code == 404


@pytest.mark.parametrize(
    "verification",
    [NO_VALIDATOR, REAL_BROWSER if os.getenv("PHYSICSOS_TEST_VISUAL_VALIDATOR_URL") else CONTRACT_ONLY],
)
async def test_teacher_classroom_visual_journey(
    db: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    verification: str,
) -> None:
    settings = _settings(verification, tmp_path, db, monkeypatch)
    password = await _seed_accounts(db)
    png = _problem_png()
    upstream = PausedAuthorProvider(png)
    monkeypatch.setattr(
        visual_author, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    )
    physics, gateway = PhysicsRuntimeClient(settings), ClassroomGateway()
    async with AsyncExitStack() as stack:
        stack.push_async_callback(physics.close)
        async with _application(settings, db, physics, gateway, password) as (app, teacher):
            await _configure_author(app, password)
            session = (
                (await teacher.post(f"{API}/sessions", json={"title": "斜面课堂", "modelId": MODEL}))
                .raise_for_status()
                .json()["id"]
            )
            upload = await teacher.post(
                f"{API}/attachments",
                params={"sessionId": session},
                files={"file": (PRIVATE_FILENAME, png, "image/png")},
            )
            assert upload.status_code == 201, upload.text
            attachment = upload.json()
            assert (await teacher.get(attachment["url"])).raise_for_status().content == png

            pending = await _submit(
                teacher, session, "unconfirmed", REQUEST, attachment["id"], problemRef={"new": True}
            )
            await _completed(teacher, pending)
            withheld = _answer(await _events(teacher, session), pending)
            assert withheld["evidenceStatus"] == "needs_input" and upstream.calls == gateway.bound.calls == 0
            pending_url = f"{VIZ}/jobs/{withheld['jobId']}"
            blocked = (await teacher.get(pending_url)).raise_for_status().json()["job"]
            assert (blocked["status"], blocked["code"]) == ("needs_input", "VISUAL_PROBLEM_NEEDS_INPUT")
            pid = withheld["problemRef"]["problemId"]
            confirmed = (
                (
                    await teacher.patch(
                        f"{API}/sessions/{session}/problems/{pid}",
                        json={
                            "expectedRevision": 1,
                            "requestId": "confirm-image",
                            "transcription": {"attachmentId": attachment["id"], "text": CONFIRMED},
                        },
                    )
                )
                .raise_for_status()
                .json()
            )
            upstream.expected_lock = _locked_input(confirmed)
            ref = {k: confirmed[k] for k in ("problemId", "revision", "digest")}
            parent = await _submit(
                teacher,
                session,
                "prepare",
                REQUEST,
                problemRef={"problemId": pid, "revision": confirmed["revision"]},
            )
            await _completed(teacher, parent)
            ack = _answer(await _events(teacher, session), parent)
            assert ack["evidenceStatus"] == "delegated" and "versionId" not in ack
            assert ack["problemRef"] == ref and ack["jobId"] != withheld["jobId"]
            assert upstream.calls == gateway.bound.calls == 0
            job_id = ack["jobId"]
            job_url = f"{VIZ}/jobs/{job_id}"
            queued = (await teacher.get(job_url)).raise_for_status().json()["job"]
            assert queued["problemRef"] == ref
            assert (queued["status"], queued["sessionId"], queued["parentRunId"]) == (
                "queued",
                session,
                parent,
            )
            assert await visual_jobs.claim_visual_delivery(db, job_id=job_id) is None

            worker = VisualWorker(settings, db, app.state.auth_provider, physics)
            async with asyncio.TaskGroup() as group:
                task = group.create_task(worker.run_once())
                try:
                    await asyncio.wait_for(upstream.received.wait(), timeout=CHAT_OBSERVATION_SECONDS)
                    active = (await teacher.get(job_url)).raise_for_status().json()["job"]
                    assert active["stage"] == "authoring" and "versionId" not in active
                    second = await _submit(teacher, session, "while-authoring", DURING)
                    await _completed(teacher, second, observation_seconds=CHAT_OBSERVATION_SECONDS)
                    history = await _events(teacher, session)
                    assert _answer(history, second)["content"] == REPLY_DURING
                    assert gateway.bound.calls == 1 and not task.done()
                finally:
                    upstream.release.set()
            assert task.result() and upstream.calls == 1

        # Tear down the first API/coordinator before claiming delivery. No task, response cache
        # or cookie jar from the submission can explain the history or version in this new app.
        gateway = ClassroomGateway()
        async with _application(settings, db, physics, gateway, password) as (app, teacher):
            job = (await teacher.get(job_url)).raise_for_status().json()["job"]
            if verification == NO_VALIDATOR:
                assert (job["status"], job.get("code")) == ("failed", "VISUAL_VALIDATOR_UNAVAILABLE"), job
                assert "versionId" not in job
                assert await visual_jobs.claim_visual_delivery(db, job_id=job_id) is None
                assert not any(e["data"].get("action") for e in await _events(teacher, session))
                return

            assert job["status"] == "ready", job
            version = job["versionId"]
            async with db.sessions() as sql:
                ledger = await sql.get(QuestionCodeJob, job_id)
                (report,) = (
                    await sql.scalars(
                        select(QuestionCodeValidationHistory.validation_json).where(
                            QuestionCodeValidationHistory.job_id == job_id
                        )
                    )
                ).all()
                assert ledger and ledger.result_ref == version and ledger.validation_json == report
                assert (
                    report["passed"]
                    and report["jobId"] == job_id
                    and report["leaseEpoch"] == ledger.lease_epoch
                )
                assert report["computeSha256"] == digest(report["physics"])
                assert report["problemAlignment"]["factLock"] == upstream.expected_lock["factLock"]
                assert report["problemAlignment"]["problemDigest"] == ref["digest"]
                baseline = next(p for p in report["physics"] if p["variantId"] == "default")
                normal = baseline["measurements"]["normal_force"]
                assert normal["unit"] == "N" and normal["measured"] == pytest.approx(
                    20 * math.cos(math.radians(30))
                )

            delivery = await visual_jobs.claim_visual_delivery(db, job_id=job_id)
            assert delivery and delivery not in (parent, second)
            chat_worker = AgentWorker(
                settings,
                db,
                app.state.auth_provider,
                app.state.knowledge_retriever,
                physics,
                WorkflowBundle(build_tutor_graph(settings, gateway), None, gateway),
            )
            assert await chat_worker.run_once()
            await _completed(teacher, delivery)
            assert await visual_jobs.claim_visual_delivery(db, job_id=job_id) is None
            assert not await chat_worker.run_once()
            notice = _answer(await _events(teacher, session), delivery)
            assert notice["parentRunId"] == parent and notice["visualizationJobId"] == job_id
            assert notice["evidenceStatus"] == "validated" and notice["presentationSource"] == "main_agent"
            assert notice["content"] == NOTICE
            assert notice["action"] == {"type": "present_visualization", "versionId": version}
            work_url = f"{VIZ}/works/{notice['action']['versionId']}"
            work = (await teacher.get(work_url)).raise_for_status().json()["work"]
            assert (work["versionId"], work["jobId"], work["canShare"]) == (version, job_id, True)
            assert report["definitionSha256"] == digest(work["lesson"])
            assert gateway.presentations == [
                {
                    "title": work["title"],
                    "steps": [{"title": s["title"], "text": s["text"]} for s in work["lesson"]["steps"]],
                }
            ]

            gateway.bound.chunks = [REPLY_AFTER]
            last = await _submit(teacher, session, "after-delivery", AFTER)
            await _completed(teacher, last, observation_seconds=CHAT_OBSERVATION_SECONDS)
            history = await _events(teacher, session)
            assert _answer(history, last)["content"] == REPLY_AFTER and gateway.bound.calls == 1
            assert _answer(history, last)["problemRef"] == ref
            assert REPLY_DURING not in str([m.content for m in gateway.bound.last_messages])
            teachers = [
                (e["runId"], e["data"]["content"]) for e in history if e["eventType"] == "user.message"
            ]
            assert teachers == [(pending, REQUEST), (parent, REQUEST), (second, DURING), (last, AFTER)]
            assistants = [e["runId"] for e in history if e["eventType"] == "assistant.message"]
            assert assistants == [pending, parent, second, delivery, last]
            ready = [
                e
                for e in history
                if e["eventType"] == "visualization.job" and e["data"]["job"]["stage"] == "ready"
            ]
            assert len(ready) == 1 and ready[0]["data"]["job"]["versionId"] == version
            assert ready[0]["seq"] < next(e["seq"] for e in history if e["runId"] == delivery)
            await _verify_grant(app, teacher, password, session, job_url, work_url, work, attachment)

        async with _application(settings, db, physics, ClassroomGateway(), password) as (_, teacher):
            assert (await teacher.get(work_url)).raise_for_status().json()["work"] == work
            assert _answer(await _events(teacher, session), delivery)["action"] == notice["action"]
