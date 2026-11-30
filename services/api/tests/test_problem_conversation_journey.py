"""P1.1: follow one private problem through native HTTP chat, a cold worker and teacher revision.

The Main LLM is scripted. The assertions inspect its actual messages, not the quality of its
scripted replies. The images, selected PDF page, cookies, ledger, history and workers are real.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage
from PIL import Image, ImageChops, ImageDraw, ImageStat

from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import WorkflowBundle, build_tutor_graph
from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.identity.models import AuthSchool, AuthUser
from test_p2_platform import FakeStreamingBoundModel, FakeStreamingGateway
from test_p2_platform import db as db  # File-backed SQLite; no shared in-memory connection.
from test_visual_journey import API, SCHOOL, _answer, _client, _completed, _events, _login, _seed_accounts

STEM = "请阅读上传的小车原题，说明题中给了哪些条件。"
FOLLOW_1 = "这道题中，为什么要区分合外力与单个力？"
FOLLOW_2 = "回到刚才的小车原题，加速度的方向由什么决定？"
OTHER = "换一道独立的光学概念题：什么是光的折射？"
HALLUCINATIONS = ("7319", "8427")  # Never in a source, teacher message or confirmed condition.
WRONG_1 = f"小车质量为 {HALLUCINATIONS[0]} kg。"
WRONG_2 = f"图中的合外力为 {HALLUCINATIONS[1]} N。"
TRANSCRIPT = "小车质量为 3 kg。合外力为 12 N。求加速度。"
CORRECTION = "小车质量改为 6 kg。"
SECOND_SCHOOL = "other-journey-school"
# This journey checks source fidelity, not wall-clock speed on the verification host.
RUN_BUDGET_SECONDS = 90
RUN_OBSERVATION_SECONDS = RUN_BUDGET_SECONDS + 15


class _MainSpy(FakeStreamingBoundModel):
    """Cold workers use ainvoke; feed it through the same existing calls/last_messages spy."""

    async def ainvoke(self, messages: list[BaseMessage]) -> AIMessage:
        parts = [str(chunk.content) async for chunk in self.astream(messages)]
        return AIMessage(content="".join(parts))


def _sheet(*, decoy: bool = False) -> Image.Image:
    image = Image.new("RGB", (384, 144), "white")
    pen = ImageDraw.Draw(image)
    pen.rectangle((0, 0, 383, 44), fill="maroon" if decoy else "navy")
    pen.text((10, 10), "Unselected: optics" if decoy else "Cart on a level rail", fill="white", font_size=19)
    pen.multiline_text(
        (10, 52),
        "Lens: f = 17 cm\nWhere is the focus?"
        if decoy
        else "mass = 3 kg\nnet force = 12 N to the right\nFind the acceleration.",
        fill="black",
        font_size=18,
        spacing=2,
    )
    return image


async def _upload(teacher: httpx.AsyncClient, sid: str, fmt: str) -> tuple[dict, dict, Image.Image]:
    original, buffer = _sheet(), io.BytesIO()
    if fmt == "png":
        original.save(buffer, "PNG")
        mime = "image/png"
    else:
        # Raster-only PDF. Page 1 has a different subject, color and wording; only page 2 is selected.
        _sheet(decoy=True).save(buffer, "PDF", resolution=144, save_all=True, append_images=[original])
        mime = "application/pdf"
    raw = buffer.getvalue()
    response = await teacher.post(
        f"{API}/attachments", params={"sessionId": sid}, files={"file": (f"worksheet.{fmt}", raw, mime)}
    )
    assert response.status_code == 201, response.text
    source = response.json()
    assert source["sha256"] == hashlib.sha256(raw).hexdigest()
    assert (await teacher.get(source["url"])).raise_for_status().content == raw
    pages = {"pages": {source["id"]: [2]}} if fmt == "pdf" else {}
    return source, {"new": True, **pages}, original


def _text_and_images(messages: list[BaseMessage]) -> tuple[str, list[Image.Image]]:
    text, images = [], []
    for message in messages:
        if isinstance(message.content, str):
            text.append(message.content)
            continue
        for block in message.content:
            if isinstance(block, dict) and block.get("type") == "image_url":
                assert isinstance(message, HumanMessage) and message is messages[-1]
                url = block["image_url"]["url"]
                prefix, data = url.split(",", 1)
                assert prefix.startswith("data:image/") and prefix.endswith(";base64")
                with Image.open(io.BytesIO(base64.b64decode(data, validate=True))) as image:
                    images.append(image.convert("RGB"))
            else:
                text.append(json.dumps(block, ensure_ascii=False))
    return "\n".join(text), images


def _original_in_call(messages: list[BaseMessage], question: str, original: Image.Image) -> None:
    text, images = _text_and_images(messages)
    assert isinstance(messages[-1], HumanMessage) and question in str(messages[-1].content)
    assert STEM in text
    assert all(value not in text for value in HALLUCINATIONS)
    (image,) = images  # No second PDF page, filename-only substitute or previous turn's image.
    assert image.width * original.height == image.height * original.width
    normalized = image.resize(original.size, Image.Resampling.LANCZOS)
    # Compare the printed conditions as well as the header; a blank body or decoy is not evidence.
    for box in ((0, 0, 384, 45), (8, 52, 255, 122)):
        diff = ImageChops.difference(normalized.crop(box), original.crop(box))
        assert max(ImageStat.Stat(diff).mean) < 7, "model did not receive the selected sheet's pixels"


@asynccontextmanager
async def _classroom(
    settings: Settings,
    db: Database,
    password: str,
    *,
    cold: bool,
) -> AsyncIterator[tuple[FastAPI, httpx.AsyncClient, _MainSpy, AgentWorker | None]]:
    settings = settings.model_copy(update={"in_process_chat_streaming": not cold})
    gateway = FakeStreamingGateway()
    gateway.bound = _MainSpy([])
    app = create_app(settings, database=db, model_gateway=gateway)
    async with app.router.lifespan_context(app), _client(app) as teacher:
        await _login(teacher, "teacher", password, "TEACHER")
        worker = None
        if cold:
            worker = AgentWorker(
                settings,
                db,
                app.state.auth_provider,
                app.state.knowledge_retriever,
                app.state.physics_runtime,
                WorkflowBundle(build_tutor_graph(settings, gateway), None, gateway),
            )
        yield app, teacher, gateway.bound, worker


async def _session(client: httpx.AsyncClient) -> str:
    return (
        (await client.post(f"{API}/sessions", json={"modelId": "deepseek-chat"}))
        .raise_for_status()
        .json()["id"]
    )


async def _run(
    client: httpx.AsyncClient, sid: str, key: str, question: str, **options: Any
) -> httpx.Response:
    return await client.post(
        f"{API}/sessions/{sid}/runs",
        json={
            "sessionId": sid,
            "requestId": key,
            "content": question,
            "mode": "tutor",
            **options,
        },
    )


async def _turn(
    client: httpx.AsyncClient,
    sid: str,
    spy: _MainSpy,
    worker: AgentWorker | None,
    key: str,
    question: str,
    reply: str,
    *,
    expected_content: str | None = None,
    **options: Any,
) -> tuple[str, dict, list[BaseMessage]]:
    before, spy.chunks = spy.calls, [reply]
    async with asyncio.timeout(RUN_OBSERVATION_SECONDS + 15):
        receipt = await _run(client, sid, key, question, **options)
        assert receipt.status_code == 202, receipt.text
        run_id = receipt.json()["runId"]
        if worker is not None:
            # One model step and one answer step. No concurrent polling/transaction or forever-worker.
            for _ in range(4):
                if not await worker.run_once():
                    break
        await _completed(client, run_id, observation_seconds=RUN_OBSERVATION_SECONDS)
        answer = _answer(await _events(client, sid), run_id)
    assert spy.calls == before + 1, f"{key}: expected exactly one actual Main LLM call"
    assert (reply if expected_content is None else expected_content) in answer["content"]
    if expected_content is not None:
        assert reply not in answer["content"]
    return run_id, answer, spy.last_messages


def _unverified_receipt(answer: dict[str, Any]) -> dict[str, Any]:
    receipt = answer["verification"]
    assert (receipt["status"], receipt["passed"]) == ("unverified", False)
    assert receipt["claims"]
    for claim in receipt["claims"]:
        assert claim["status"] == "unverified"
        assert not {"claimedValue", "claimedUnit", "expectedValue", "expectedUnit"}.intersection(claim)
    return receipt


def _choice(ref: dict) -> dict:
    return {key: ref[key] for key in ("problemId", "revision")}


def _settings(db: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Settings:
    for key in tuple(os.environ):
        if key.startswith("PHYSICSOS_BACKEND_"):
            monkeypatch.delenv(key)
    return Settings(
        environment="test",
        database_url=str(db.engine.url),
        blob_storage_dir=tmp_path / "blobs",
        agent_max_run_seconds=RUN_BUDGET_SECONDS,
    )


@pytest.mark.parametrize("fmt", ["png", "pdf"])
async def test_teacher_revisits_and_corrects_selected_problem(
    db: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    fmt: str,
) -> None:
    settings = _settings(db, tmp_path, monkeypatch)
    async with asyncio.timeout(600):
        password = await _seed_accounts(db)
        async with _classroom(settings, db, password, cold=False) as (_, teacher, spy, worker):
            sid = await _session(teacher)
            source, new, original = await _upload(teacher, sid, fmt)
            first, answer, messages = await _turn(
                teacher,
                sid,
                spy,
                worker,
                "original",
                STEM,
                WRONG_1,
                attachments=[source["id"]],
                problemRef=new,
            )
            _original_in_call(messages, STEM, original)
            assert answer["requiresTeacherConfirmation"] is True and not answer["verification"]["passed"]
            ref = answer["problemRef"]
            base = f"{API}/sessions/{sid}/problems/{ref['problemId']}"
            head = (await teacher.get(base)).raise_for_status().json()
            assert head["digest"] == ref["digest"] and head["revision"] == ref["revision"] == 1
            (bound,) = head["sourceRefs"]
            assert (bound["attachmentId"], bound["sha256"]) == (source["id"], source["sha256"])
            if fmt == "pdf":
                assert bound["pages"] == [2]
            second, answer, messages = await _turn(teacher, sid, spy, worker, "implicit", FOLLOW_1, WRONG_2)
            assert answer["problemRef"] == ref
            _original_in_call(messages, FOLLOW_1, original)

        # New API, new cookie jar and new model spy. Follow-up carries no source bytes or conditions.
        async with _classroom(settings, db, password, cold=True) as (_, teacher, spy, worker):
            third, answer, messages = await _turn(
                teacher,
                sid,
                spy,
                worker,
                "explicit",
                FOLLOW_2,
                "加速度沿合外力的方向。",
                problemRef=_choice(ref),
            )
            assert answer["problemRef"] == ref
            _original_in_call(messages, FOLLOW_2, original)

            _, other, messages = await _turn(
                teacher,
                sid,
                spy,
                worker,
                "switch",
                OTHER,
                "折射发生在光穿过不同介质的界面时。",
                contextScope="single",
            )
            text, images = _text_and_images(messages)
            assert OTHER in text and not images
            assert not any(
                token in text
                for token in (
                    STEM,
                    FOLLOW_1,
                    FOLLOW_2,
                    *HALLUCINATIONS,
                    source["id"],
                    source["name"],
                    "data:image/",
                    "%PDF-",
                )
            )
            assert (other.get("problemRef") or {}).get("problemId") != ref["problemId"]

            transcription = {
                "attachmentId": source["id"],
                "text": TRANSCRIPT,
                **({"page": 2} if fmt == "pdf" else {}),
            }
            confirmed = (
                (
                    await teacher.patch(
                        base,
                        json={"requestId": "confirm", "expectedRevision": 1, "transcription": transcription},
                    )
                )
                .raise_for_status()
                .json()
            )
            assert confirmed["revision"] == 2 and confirmed["factBundle"]["status"] == "locked"
            assert any(
                t["text"] == TRANSCRIPT and t["confirmedBy"] == "teacher" for t in confirmed["transcriptions"]
            )
            old_question = "按已确认的条件求加速度。"
            old_run, old_answer, messages = await _turn(
                teacher,
                sid,
                spy,
                worker,
                "old-result",
                old_question,
                "小车加速度为 4 m/s²。",
                problemRef=_choice(confirmed),
            )
            text, _ = _text_and_images(messages)
            assert old_question in text and TRANSCRIPT in text
            assert all(value not in text for value in HALLUCINATIONS)
            assert old_answer["problemRef"]["digest"] == confirmed["digest"] and not old_answer.get(
                "superseded"
            )
            old_verification = _unverified_receipt(old_answer)
            corrected = (
                (
                    await teacher.patch(
                        base, json={"requestId": "correct", "expectedRevision": 2, "correction": CORRECTION}
                    )
                )
                .raise_for_status()
                .json()
            )
            assert corrected["revision"] == 3 and corrected["digest"] not in (
                ref["digest"],
                confirmed["digest"],
            )
            bundle = corrected["factBundle"]
            assert bundle["status"] == "locked" and not bundle["pending"]
            assert [(f["value"], f["unit"]) for f in bundle["facts"] if f["key"] == "mass"] == [(6, "kg")]
            question = "按本次更正重新计算小车的加速度并核验。"
            current, latest, messages = await _turn(
                teacher,
                sid,
                spy,
                worker,
                "recheck",
                question,
                "小车加速度为 2 m/s²。",
                expected_content="暂不发布数值结论",
                slashCommand="/verify",
                problemRef=_choice(corrected),
            )
            text, _ = _text_and_images(messages)
            assert CORRECTION in text and question in text and "12 N" in text
            assert latest["requiresTeacherConfirmation"] is False
            assert latest["problemRef"] == {k: corrected[k] for k in ("problemId", "revision", "digest")}
            assert all(v not in text for v in (*HALLUCINATIONS, old_answer["content"].splitlines()[0]))
            history = await _events(teacher, sid)
            for run, version in ((first, 1), (second, 1), (third, 1), (old_run, 2)):
                stale = _answer(history, run)
                assert stale["problemRef"]["revision"] == version and stale["superseded"] is True
            assert not _answer(history, current).get("superseded")
            # No physics service in this fixture; /verify must not publish an unverified draft.
            assert _unverified_receipt(latest)["id"] != old_verification["id"]
            assert "2 m/s²" not in latest["content"]


async def _deny_reuse(client: httpx.AsyncClient, sid: str, ref: dict, aid: str) -> None:
    collection = f"{API}/sessions/{sid}"
    problem = f"{collection}/problems/{ref['problemId']}"
    assert (await client.get(problem)).status_code == 404
    assert (await client.get(f"{problem}/revisions/{ref['revision']}")).status_code == 404
    assert (
        await client.patch(problem, json={"expectedRevision": ref["revision"], "correction": CORRECTION})
    ).status_code == 404
    for key, options in (
        ("picked", {"problemRef": _choice(ref)}),
        ("attached", {"attachments": [aid], "problemRef": {"new": True}}),
    ):
        assert (await _run(client, sid, key, FOLLOW_2, **options)).status_code == 404
        assert (await client.get(f"{collection}/receipts/{key}")).status_code == 404
    assert await _events(client, sid) == []


async def test_session_school_and_withdrawn_source_deny_access(
    db: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _settings(db, tmp_path, monkeypatch)
    async with asyncio.timeout(90):
        password = await _seed_accounts(db)
        async with db.sessions.begin() as txn:
            owner = await txn.get(AuthUser, f"{SCHOOL}:teacher")
            assert owner
            txn.add(AuthSchool(id=SECOND_SCHOOL, name="隔离测试学校"))
            txn.add(
                AuthUser(
                    id="second-teacher",
                    school_id=SECOND_SCHOOL,
                    owner_key=f"{SECOND_SCHOOL}:teacher",
                    username="teacher",
                    display_name="teacher",
                    role="TEACHER",
                    password_hash=owner.password_hash,
                )
            )

        async with _classroom(settings, db, password, cold=True) as (app, teacher, spy, worker):
            sid = await _session(teacher)
            source, new, original = await _upload(teacher, sid, "png")
            first, answer, messages = await _turn(
                teacher, sid, spy, worker, "seen", STEM, WRONG_1, attachments=[source["id"]], problemRef=new
            )
            _original_in_call(messages, STEM, original)
            ref = answer["problemRef"]
            collection = f"{API}/sessions/{sid}/problems"
            problem = f"{collection}/{ref['problemId']}"
            confirmed = (
                (
                    await teacher.patch(
                        problem,
                        json={
                            "expectedRevision": 1,
                            "transcription": {"attachmentId": source["id"], "text": TRANSCRIPT},
                        },
                    )
                )
                .raise_for_status()
                .json()
            )
            assert confirmed["factBundle"]["status"] == "locked"
            (visible,) = (await teacher.get(collection)).raise_for_status().json()["problems"]
            assert _choice(visible) == _choice(confirmed)

            await _deny_reuse(teacher, await _session(teacher), confirmed, source["id"])
            async with _client(app) as peer:
                login = await peer.post(
                    "/physicsos/auth/login",
                    json={"schoolId": SECOND_SCHOOL, "username": "teacher", "password": password},
                )
                login.raise_for_status()
                actor = (await peer.get(f"{API}/me")).raise_for_status().json()["actor"]
                assert (actor["role"], actor["schoolId"]) == ("TEACHER", SECOND_SCHOOL)
                for path in (collection, problem, source["url"], f"{API}/sessions/{sid}/history"):
                    assert (await peer.get(path)).status_code == 404
                await _deny_reuse(peer, await _session(peer), confirmed, source["id"])

            # Admit while authorized, then withdraw BEFORE the worker claims it. No model call is parked
            # while an HTTP request holds a DB transaction. A cached teacher transcription is not a grant.
            queued = await _run(teacher, sid, "before-revocation", FOLLOW_2, problemRef=_choice(confirmed))
            assert queued.status_code == 202, queued.text
            rid = queued.json()["runId"]
            assert (await teacher.delete(source["url"])).status_code == 204
            for path in (source["url"], problem, f"{problem}/revisions/1", f"{problem}/revisions/2"):
                assert (await teacher.get(path)).status_code == 404
            assert (await teacher.get(collection)).raise_for_status().json()["problems"] == []
            denied = await _run(teacher, sid, "after-revocation", FOLLOW_1, problemRef=_choice(confirmed))
            assert denied.status_code == 404
            assert (await teacher.get(f"{API}/sessions/{sid}/receipts/after-revocation")).status_code == 404
            assert worker is not None
            await worker.run_once()
            status = (await teacher.get(f"{API}/runs/{rid}")).raise_for_status().json()["status"]
            assert status in {"failed", "cancelled", "interrupted"} and spy.calls == 1
            history = await _events(teacher, sid)
            original_events = [e for e in history if e["runId"] == first]
            assert original_events and all(
                e["data"] == {"code": "PROBLEM_SOURCE_CHANGED"} for e in original_events
            )
            assert not any(e["runId"] == rid and e["eventType"] == "assistant.message" for e in history)
            public = json.dumps(history, ensure_ascii=False)
            assert not any(
                s in public
                for s in (source["id"], source["sha256"], TRANSCRIPT, STEM, WRONG_1, "data:image/")
            )
