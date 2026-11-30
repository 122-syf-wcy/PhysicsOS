"""P1.2: the work the teacher opens is the one generated from the corrected problem.

Stage 1 (isolated candidate compute, no paid author): set PHYSICSOS_TEST_PLAYER_WORK to a NEW
absolute .json file in a private test directory, then run pytest -q tests/test_problem_visual_journey.py.
Stage 2: VISUAL_PLAYER_WORK=<same file> node apps/web/tests/visualization-player.browser.mjs.
The handoff includes the raw GET response and the validator's canonical lesson bytes and hash. No
cookies, original attachments, unconfirmed OCR, or internal validation reports are exported.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import math
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from langchain_core.messages import AIMessage, BaseMessage, ToolMessage
from PIL import Image, ImageChops, ImageDraw, ImageStat
from sqlalchemy import select

from physicsos_api.agent.visual_worker import VisualWorker
from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import WorkflowBundle, build_tutor_graph
from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.experiments.models import QuestionCodeJob, QuestionCodeValidationHistory
from physicsos_api.generation import visual_author, visual_jobs
from physicsos_api.generation.visual_contract_validation import canonical, digest
from physicsos_api.physics.client import PhysicsRuntimeClient
from test_p2_platform import db as db
from test_pi_candidate import _listen
from test_problem_conversation_journey import _text_and_images
from test_visual_author import CHANNEL, _response
from test_visual_journey import (
    API,
    CONTRACT_ONLY,
    MODEL,
    REAL_BROWSER,
    VIZ,
    ClassroomGateway,
    _answer,
    _application,
    _client,
    _completed,
    _configure_author,
    _events,
    _locked_input,
    _login,
    _seed_accounts,
    _settings,
    _submit,
    _verify_grant,
)
from test_visual_lesson import raw

STEM = "请读这张斜面题图，解释滑块为什么有沿斜面向下的加速度。"
QUESTIONS = ("这道题中支持力与哪个分量平衡？", "回到刚才的斜面，为什么质量不影响沿斜面的加速度？")
WRONG = "图上滑块质量为 7319 kg。"
TRANSCRIPT = "滑块质量为 2 kg。从静止释放。斜面光滑。斜面倾角为 30°。重力加速度为 9.8 m/s²。求加速度。"
CORRECTION = "斜面倾角由 30° 改为 60°。质量由 2 kg 改为 3 kg。"
BRIEF = "按这道题最新确认的条件制作斜面动画，可改变倾角，观察加速度。"
RECALCULATE = "/verify 按这道题已确认的条件核验沿斜面加速度。"
UNRELATED = "另一道透镜题的私有标记 LENS-9614。"
REF_FIELDS = ("problemId", "revision", "digest")


def _image() -> tuple[bytes, Image.Image]:
    sheet = Image.new("RGB", (420, 150), "white")
    draw = ImageDraw.Draw(sheet)
    draw.rectangle((0, 0, 419, 37), fill="navy")
    draw.text((10, 7), "A cart on a smooth inclined plane", fill="white", font_size=19)
    draw.multiline_text(
        (10, 45),
        "Released from rest.\nm = 2 kg; angle = 30 deg; g = 9.8 m/s^2.\n"
        "Find the acceleration down the incline.",
        fill="black",
        font_size=17,
        spacing=4,
    )
    out = io.BytesIO()
    sheet.save(out, format="PNG")
    return out.getvalue(), sheet


def _same_pixels(received: Image.Image, original: Image.Image) -> None:
    assert received.width * original.height == received.height * original.width
    pixels = received.convert("RGB").resize(original.size, Image.Resampling.LANCZOS)
    assert max(ImageStat.Stat(ImageChops.difference(pixels, original)).mean) < 6


class _TeachingGateway(ClassroomGateway):
    def bind_tools(self, definitions: list[dict[str, Any]], **kwargs: Any) -> Any:
        if [tool["function"]["name"] for tool in definitions] in (["viz_submit"], ["physics_verify_problem"]):
            return self
        return super().bind_tools(definitions, **kwargs)

    async def ainvoke(self, messages: list[BaseMessage]) -> AIMessage:
        if BRIEF in str(messages[-1].content):
            self.bound.calls += 1
            return AIMessage(content="", tool_calls=[{"id": "propose-work", "name": "viz_submit", "args": {}}])
        if isinstance(messages[-1], ToolMessage):
            self.bound.calls += 1
            return AIMessage(content="已形成演示提案。")
        if RECALCULATE in str(messages[-1].content):
            self.bound.calls += 1
            return AIMessage(content="沿斜面加速度 a = 73.19 m/s²。")
        if isinstance(messages[-1].content, list) or str(messages[-1].content) == UNRELATED:
            return await self.bound.ainvoke(messages)
        return await super().ainvoke(messages)


@asynccontextmanager
async def _classroom(
    settings: Settings, database: Database, physics: PhysicsRuntimeClient, gateway: ClassroomGateway,
    password: str, *, pi: bool,
) -> AsyncIterator[tuple[FastAPI, httpx.AsyncClient]]:
    if not pi:
        async with _application(settings, database, physics, gateway, password) as result:
            yield result
        return
    app = create_app(settings, database=database, physics_runtime=physics, model_gateway=gateway)
    async with _listen(app), _client(app) as teacher:
        await _login(teacher, "teacher", password, "TEACHER")
        yield app, teacher


class _Author:
    """Only substitute the external Responses transport. Don't manufacture bindings or work results."""

    def __init__(self, original: Image.Image) -> None:
        self.image = original
        self.expected: dict[str, Any] = {}
        self.calls = 0

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls += 1
        assert str(request.url) == CHANNEL["baseURL"] + "/v1/responses" and request.method == "POST"
        message = json.loads(request.content)
        assert message["model"] == CHANNEL["selectedModel"] and message["store"] is False
        (user,) = message["input"]
        parts = user["content"]
        assert user["role"] == "user" and json.loads(parts[0]["text"])["brief"] == BRIEF
        assert self.expected and json.loads(parts[1]["text"]) == {"readOnlyProblem": self.expected}
        for part in parts:
            if "text" in part:
                assert all(
                    s not in part["text"]
                    for s in (UNRELATED, WRONG, TRANSCRIPT, CORRECTION, "private-ramp.png")
                )
        (url,) = (part["image_url"] for part in parts if part["type"] == "input_image")
        prefix, pixels = url.split(",", 1)
        assert prefix == "data:image/jpeg;base64"
        with Image.open(io.BytesIO(base64.b64decode(pixels, validate=True))) as sent:
            _same_pixels(sent, self.image)
        return _response(_candidate())


def _candidate() -> dict[str, Any]:
    example = raw("incline")
    example["mode"] = "animation"
    example["parameters"][0].update(default=60, values=[30, 45, 60])
    example["bodies"][0]["mass"] = 3
    example["interactions"][0]["g"] = 9.8
    example["interactions"][1]["friction"] = 0
    example["steps"][1]["text"] = "比较同一时刻的加速度。"
    return example


def _handoff(path: Path, work: httpx.Response, definition_sha: str) -> None:
    assert path.is_absolute() and path.suffix == ".json" and path.parent.is_dir()
    lesson = canonical(work.json()["work"]["lesson"])
    assert hashlib.sha256(lesson).hexdigest() == definition_sha
    wire_sha = hashlib.sha256(work.content).hexdigest()
    files = {
        path: work.content,
        Path(str(path) + ".sha256"): (wire_sha + "\n").encode(),
        path.with_suffix(".lesson.json"): lesson,
        path.with_suffix(".lesson.sha256"): (definition_sha + "\n").encode(),
    }
    for item, content in files.items():
        with os.fdopen(os.open(item, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as stream:
            stream.write(content)


@pytest.mark.parametrize("pi", [False, True], ids=["python-png", "pi-v4-pdf"])
async def test_corrected_problem_publishes_the_work_played_in_class(
    db: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    pi: bool,
) -> None:
    if pi and os.getenv("PHYSICSOS_TEST_PI_URL") != "http://pi-agent:8100":
        pytest.skip("requires the isolated Pi verification sidecar")
    verification = REAL_BROWSER if os.getenv("PHYSICSOS_TEST_VISUAL_VALIDATOR_URL") else CONTRACT_ONLY
    settings = _settings(verification, tmp_path, db, monkeypatch)
    png, original = _image()
    if pi:
        pdf = io.BytesIO()
        decoy = Image.new("RGB", original.size, "red")
        decoy.save(pdf, "PDF", resolution=72, save_all=True, append_images=[original])
        png = pdf.getvalue()
        settings = settings.model_copy(update={
            "trusted_hosts": ("testserver", "pi-tests"), "agent_max_run_seconds": 120,
            "pi_tutor_enabled": True, "pi_tutor_problem_enabled": True, "pi_tutor_work_enabled": True,
            "pi_agent_url": "http://pi-agent:8100", "pi_agent_token_file": Path("/run/configs/pi-service"),
            "pi_ticket_key_file": Path("/run/configs/pi-ticket"),
        })
    author = _Author(original)
    monkeypatch.setattr(
        visual_author, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(author))
    )
    password, gateway = await _seed_accounts(db), _TeachingGateway() if pi else ClassroomGateway()
    physics = PhysicsRuntimeClient(settings)
    try:
        async with (
            asyncio.timeout(240),
            _classroom(settings, db, physics, gateway, password, pi=pi) as (app, teacher),
        ):
            await _configure_author(app, password)
            sid = (
                (await teacher.post(f"{API}/sessions", json={"modelId": MODEL}))
                .raise_for_status()
                .json()["id"]
            )
            source = (
                (
                    await teacher.post(
                        f"{API}/attachments",
                        params={"sessionId": sid},
                        files={"file": ("private-ramp.pdf" if pi else "private-ramp.png", png,
                                        "application/pdf" if pi else "image/png")},
                    )
                )
                .raise_for_status()
                .json()
            )
            assert (await teacher.get(source["url"])).raise_for_status().content == png
            # This text is authorized to the same teacher but is NOT part of the selected problem.
            decoy = await _submit(
                teacher, sid, "other", UNRELATED, problemRef={"new": True}, contextScope="single"
            )
            await _completed(teacher, decoy, observation_seconds=45)
            gateway.bound.chunks = [WRONG]
            selection = {"new": True, **({"pages": {source["id"]: [2]}} if pi else {})}
            opening = await _submit(teacher, sid, "diagram", STEM, source["id"], problemRef=selection)
            await _completed(teacher, opening, observation_seconds=45)
            answer = _answer(await _events(teacher, sid), opening)
            assert answer["requiresTeacherConfirmation"]
            assert (WRONG in answer["content"]) is not pi
            ref = answer["problemRef"]
            selected = {"problemId": ref["problemId"], "revision": 1}
            text, images = _text_and_images(gateway.bound.last_messages)
            assert UNRELATED not in text and STEM in text
            (sheet,) = images
            _same_pixels(sheet, original)
            for n, question in enumerate(QUESTIONS):
                gateway.bound.chunks = ["沿斜面分解重力，区分平行分量和法向分量。"]
                follow = await _submit(teacher, sid, f"follow-{n}", question, problemRef=selected)
                await _completed(teacher, follow, observation_seconds=45)
                assert _answer(await _events(teacher, sid), follow)["problemRef"] == ref
                text, images = _text_and_images(gateway.bound.last_messages)
                assert question in text and all(value not in text for value in ("7319", UNRELATED))
                (sheet,) = images
                _same_pixels(sheet, original)

            problem_url = f"{API}/sessions/{sid}/problems/{ref['problemId']}"
            confirmed = (
                (
                    await teacher.patch(
                        problem_url,
                        json={
                            "expectedRevision": 1,
                            "requestId": "transcribe",
                            "transcription": {"attachmentId": source["id"], "text": TRANSCRIPT,
                                              **({"page": 2} if pi else {})},
                        },
                    )
                )
                .raise_for_status()
                .json()
            )
            assert _locked_input(confirmed)["revision"] == 2
            amended = (
                (
                    await teacher.patch(
                        problem_url,
                        json={"expectedRevision": 2, "requestId": "correct", "correction": CORRECTION},
                    )
                )
                .raise_for_status()
                .json()
            )
            ref = {k: amended[k] for k in REF_FIELDS}
            author.expected = _locked_input(amended)
            values = {r["key"]: r["value"] for r in author.expected["facts"]}
            assert {k: values[k] for k in ("mass", "incline_angle", "gravity", "frictionless_surface")} == {
                "mass": 3,
                "incline_angle": 60,
                "gravity": 9.8,
                "frictionless_surface": True,
            }
            assert values["initial_velocity"] == 0 and ref["revision"] == 3 and author.calls == 0
            if pi:
                verified_run = await _submit(
                    teacher, sid, "verify-corrected", RECALCULATE,
                    slashCommand="/verify", problemRef={"problemId": ref["problemId"], "revision": 3},
                )
                await _completed(teacher, verified_run, observation_seconds=120)
                verified = _answer(await _events(teacher, sid), verified_run)
                assert verified["problemRef"] == ref and verified["verification"]["status"] == "conflict", verified
                assert "8.49 m/s²" in verified["content"] and "73.19" not in str(verified)
            calls = gateway.bound.calls
            parent = await _submit(
                teacher,
                sid,
                "animate",
                BRIEF,
                problemRef={"problemId": ref["problemId"], "revision": ref["revision"]},
            )
            await _completed(teacher, parent, observation_seconds=45)
            ack = _answer(await _events(teacher, sid), parent)
            assert ack["evidenceStatus"] == "delegated" and ack["problemRef"] == ref
            assert gateway.bound.calls == calls + (2 if pi else 0) and author.calls == 0
            job_id = ack["jobId"]
            job_url = f"{VIZ}/jobs/{job_id}"
            assert await VisualWorker(settings, db, app.state.auth_provider, physics).run_once()
            job = (await teacher.get(job_url)).raise_for_status().json()["job"]
            assert job["status"] == "ready", job
            assert author.calls == 1 and job["problemRef"] == ref and job["parentRunId"] == parent
            version = job["versionId"]
            delivery = await visual_jobs.claim_visual_delivery(db, job_id=job_id)
            assert delivery
            worker = AgentWorker(
                settings,
                db,
                app.state.auth_provider,
                app.state.knowledge_retriever,
                physics,
                WorkflowBundle(build_tutor_graph(settings, gateway), None, gateway),
            )
            assert await worker.run_once()
            await _completed(teacher, delivery, observation_seconds=45)
            notice = _answer(await _events(teacher, sid), delivery)
            assert notice["parentRunId"] == parent and notice["visualizationJobId"] == job_id
            assert notice["action"] == {"type": "present_visualization", "versionId": version}
            work_url = f"{VIZ}/works/{version}"
            response = (await teacher.get(work_url)).raise_for_status()
            work = response.json()["work"]
            assert work["problemRef"] == ref and work["isOriginal"] and not work["superseded"]
            assert work["jobId"] == job_id and work["versionId"] == version
            assert work["originalFacts"] == author.expected["facts"]
            assert not any(
                s in response.text
                for s in (
                    UNRELATED,
                    TRANSCRIPT,
                    CORRECTION,
                    source["id"],
                    source["sha256"],
                    "private-ramp.png",
                    WRONG,
                )
            )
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
            definition_sha = digest(work["lesson"])
            alignment = report["problemAlignment"]
            assert report["passed"] and report["definitionSha256"] == definition_sha
            assert alignment["status"] == "matched" and alignment["problemDigest"] == ref["digest"]
            assert (
                alignment["revision"] == ref["revision"]
                and alignment["factLock"] == author.expected["factLock"]
            )
            assert alignment["sceneSha256"] == report["sceneSha256"]
            variants = work["lesson"]["engine"]["variants"]
            assert alignment["sceneDefaultsSha256"] == digest(variants[0])
            assert variants[0]["id"] == "default" and variants[0]["values"] == {"theta": 60}
            assert report["computeSha256"] == digest(report["physics"])
            rows = {row["variantId"]: row["measurements"] for row in report["physics"]}
            assert {v["values"]["theta"] for v in variants} == {30, 45, 60}
            for v in variants:
                angle = math.radians(v["values"]["theta"])
                a, normal = rows[v["id"]]["incline_acceleration"], rows[v["id"]]["normal_force"]
                assert a["unit"] == "m/s^2" and a["measured"] == pytest.approx(9.8 * math.sin(angle))
                assert normal["unit"] == "N" and normal["measured"] == pytest.approx(
                    3 * 9.8 * math.cos(angle)
                )
            await _verify_grant(app, teacher, password, sid, job_url, work_url, work, source)
        # Reopen without the old coordinator or login. The exported bytes must represent the same
        # authorized GET and the same teacher correction, not a regenerated fixture.
        async with (
            asyncio.timeout(45),
            _application(settings, db, physics, ClassroomGateway(), password) as (_, teacher),
        ):
            reread = (await teacher.get(work_url)).raise_for_status()
            assert reread.content == response.content
            assert (await teacher.get(problem_url)).raise_for_status().json() == amended
            if dest := os.getenv("PHYSICSOS_TEST_PLAYER_WORK"):
                _handoff(Path(dest), reread, definition_sha)
    finally:
        await physics.close()
