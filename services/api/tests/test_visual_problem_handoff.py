"""P1.2 handoff boundaries: real ledger, uploaded files and durable jobs; no paid endpoints."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.agent import visual_worker
from physicsos_api.conversations import problems
from physicsos_api.conversations.attachments import store_attachment_bytes
from physicsos_api.conversations.problem_models import RunProblemBinding
from physicsos_api.core.db import Database
from physicsos_api.core.errors import ApiError
from physicsos_api.db.models import AgentAttachment, AgentRun
from physicsos_api.db.repository import RunRepository
from physicsos_api.experiments.models import QuestionCodeArtifact, QuestionCodeJob
from physicsos_api.generation import visual_author, visual_inputs, visual_lesson
from physicsos_api.generation import visual_jobs as jobs
from physicsos_api.generation.visual_contract_validation import canonical, digest
from physicsos_api.generation.visual_problem_gate import verify_problem_lesson
from physicsos_api.schemas import AgentRequest
from test_problem_ledger import Ledger, _pdf
from test_problem_ledger import ledger as ledger
from test_visual_author import _png
from test_visual_jobs import OTHER, STUDENT, TEACHER, candidate, claimed, expire, submit
from test_visual_jobs import db as db
from test_visual_lesson import InclineCompute, configured, fake_browser, raw

pytestmark = pytest.mark.asyncio
TRANSCRIPTION = "质量为 2 kg，斜面倾角为 30°，动摩擦因数为 0.1，重力加速度为 10 m/s²，从静止释放。求位移。"
BRIEF = "按此题制作实验演示。"


async def turn(db: Database, content: str, *, sid: str | None = None, **kwargs: Any) -> tuple[str, str]:
    if sid is None:
        async with db.sessions() as s:
            sid = await RunRepository(s).create_session(TEACHER)
    async with db.sessions() as s:
        request = AgentRequest(session_id=sid, request_id=uuid4().hex, content=content, **kwargs)
        rid = (await RunRepository(s).enqueue(TEACHER, request, "physics.tutor.v1")).run_id
    return sid, rid


async def upload(db: Database, root: Path, data: bytes, media: str, filename: str) -> str:
    stored = store_attachment_bytes(root, filename=filename, data=data, declared_media_type=media)
    aid = "att_" + uuid4().hex
    async with db.sessions.begin() as s:
        s.add(
            AgentAttachment(
                id=aid,
                account_id=TEACHER.account_id,
                owner_key=TEACHER.owner_key,
                school_id=TEACHER.school_id,
                filename=filename,
                media_type=media,
                sha256=stored.sha256,
                byte_size=stored.byte_size,
                storage_path=stored.storage_path,
                extracted_text=stored.extracted_text,
            )
        )
    return aid


async def patch(db: Database, p: tuple[str, str], ref: dict[str, Any], **kw: Any) -> dict[str, Any]:
    async with db.sessions() as s:
        return await problems.patch_problem(
            s, TEACHER, p[0], ref["problemId"], problems.ProblemPatch(expected_revision=ref["revision"], **kw)
        )


async def admit_png(db: Database, root: Path) -> tuple[tuple[str, str], str, dict[str, Any]]:
    aid = await upload(db, root, _png(), "image/png", "teacher-only-name.png")
    first = await turn(db, "根据题图制作动画。", attachments=[aid])
    stopped = await submit(db, first, brief="自由创作", attachment_ids=[])
    assert stopped["status"] == "needs_input" and stopped["code"] == "VISUAL_PROBLEM_NEEDS_INPUT"
    assert await jobs.claim_visual_job(db, "never-send") is None
    with pytest.raises(ApiError):
        await jobs.supplement_visual_job(db, TEACHER, stopped["id"], text="我已确认，请自由制作")
    revised = await patch(
        db, first, stopped["problemRef"], transcription={"attachmentId": aid, "text": TRANSCRIPTION}
    )
    ref = {k: revised[k] for k in ("problemId", "revision")}
    later = await turn(db, BRIEF, sid=first[0], problem_ref=ref)
    job = await submit(db, later, brief=BRIEF)
    assert job["status"] == "queued" and job["id"] != stopped["id"] and job["problemRef"]["revision"] == 2
    assert (await jobs.get_visual_job(db, TEACHER, stopped["id"]))["superseded"]
    with pytest.raises(ApiError):
        await submit(db, first, brief="自由创作", attachment_ids=[])
    return later, aid, job


async def report_for(
    db: Database, claim: jobs.VisualJobClaim, monkeypatch: pytest.MonkeyPatch
) -> dict[str, Any]:
    source = visual_lesson.parse_lesson(raw("incline"))
    await candidate(db, claim, source)
    context = await jobs.load_author_context(db, claim)
    assert context and context["factBundle"]["status"] == "locked"
    alignment = verify_problem_lesson(context, source)

    async def browser(_url: str, _token: str, data: dict[str, Any]) -> dict[str, Any]:
        return fake_browser(data)  # Boundary receipt only; the deployed browser is not claimed by this suite.

    monkeypatch.setattr(visual_lesson, "_call_worker", browser)
    out = await visual_lesson.validate_lesson(
        source,
        settings=configured(),
        physics=InclineCompute(),
        job_id=claim.job_id,
        attempt_id=f"{claim.job_id}:{claim.lease_epoch}:author",
        lease_epoch=claim.lease_epoch,
        owner_key=claim.actor.owner_key,
    )
    return {"lesson": out["lesson"], "validation": {**out["report"], "problemAlignment": alignment}}


async def test_png_inheritance_idempotency_selection_and_immutable_author_block(
    db: Database, tmp_path: Path
) -> None:
    p, aid, job = await admit_png(db, tmp_path)
    assert await submit(db, p, brief=BRIEF, attachment_ids=[aid]) == job
    with pytest.raises(ApiError):
        await submit(db, p, brief=BRIEF, attachment_ids=["att_other"])
    claim = await claimed(db)
    context = await jobs.load_author_context(db, claim)
    assert context and claim.attachment_ids == [aid] and claim.pages is None
    authority = jobs.read_only_problem(context)
    assert authority["factLock"] == context["factBundle"]["factLock"]
    assert {row["key"] for row in authority["facts"]} >= {
        "mass",
        "incline_angle",
        "initial_velocity",
        "gravity",
    }
    assert [row["key"] for row in authority["targets"]] == ["displacement"]
    for row in authority["facts"] + authority["targets"]:
        assert set(row) == {"kind", "key", "value", "unit"}
    evidence = await visual_inputs.read_evidence(
        db,
        tmp_path,
        TEACHER,
        [aid],
        None,
        session_id=p[0],
        selection=tuple(visual_inputs.SelectedSource.from_ref(r) for r in context["sourceRefs"]),
    )
    plan = visual_author.Plan(
        "c", "v", "https://fixture.invalid", "openai-responses", "fixture", 64000, 4600, {}, ()
    )
    _, body, _ = visual_author._payload(plan, {"brief": BRIEF, "mode": "experiment"}, evidence, authority)
    blocks = body["input"][0]["content"]
    assert json.loads(blocks[0]["text"]) == {"brief": BRIEF, "mode": "experiment"}
    assert json.loads(blocks[1]["text"]) == {"readOnlyProblem": authority}
    assert blocks[-1]["type"] == "input_image"
    for secret in (aid, TRANSCRIPTION, "teacher-only-name", "excerpt", "sourceRef"):
        assert secret not in json.dumps(body, ensure_ascii=False)
    with pytest.raises(jobs.VisualLeaseLost):
        await jobs.load_author_context(db, replace(claim, attachment_ids=[]))


async def test_each_pdf_uses_only_its_own_selected_pages_even_on_followup(
    db: Database, tmp_path: Path
) -> None:
    a = await upload(db, tmp_path, _pdf(["m = 2 kg", "PRIVATE_NOT_SELECTED_A"]), "application/pdf", "aa.pdf")
    b = await upload(
        db, tmp_path, _pdf(["PRIVATE_NOT_SELECTED_B", "v0 = 1 m/s"]), "application/pdf", "bb.pdf"
    )
    original = await turn(
        db, "请读本题", attachments=[a, b], problem_ref={"new": True, "pages": {a: [1], b: [2]}}
    )
    ctx = await problems.load_problem_context(db, TEACHER, session_id=original[0], run_id=original[1])
    assert ctx and "PRIVATE_NOT_SELECTED" not in str(ctx)
    p = await turn(db, BRIEF, sid=original[0], problem_ref={"problemId": ctx["problemId"]})
    job = await submit(db, p, brief=BRIEF)
    assert job["status"] == "queued"
    claim = await claimed(db)
    assert claim.attachment_ids == [a, b] and claim.pages is None
    selections = tuple(visual_inputs.SelectedSource.from_ref(r) for r in ctx["sourceRefs"])
    ev = await visual_inputs.read_evidence(
        db, tmp_path, TEACHER, [a, b], None, session_id=p[0], selection=selections
    )
    assert [(f.source, f.page) for f in ev.frames] == [(1, 1), (2, 2)]
    await visual_inputs.recheck_evidence(db, TEACHER, ev)
    with pytest.raises(visual_inputs.VisualInputError):
        await visual_inputs.read_evidence(
            db, tmp_path, TEACHER, [a, b], [1], session_id=p[0], selection=selections
        )
    with pytest.raises(visual_inputs.VisualInputError):
        await visual_inputs.read_evidence(db, tmp_path, TEACHER, [a], [1])  # Already session-bound.
    with pytest.raises(visual_inputs.VisualInputError):
        await visual_inputs.recheck_evidence(db, TEACHER, replace(ev, session_id="other-session"))
    with pytest.raises(ApiError):
        await submit(db, p, brief=BRIEF, pages=[1, 2])
    async with db.sessions.begin() as s:
        await s.execute(
            update(AgentAttachment).where(AgentAttachment.id == b).values(revoked_at=datetime.now(UTC))
        )
    with pytest.raises(visual_inputs.VisualInputError):
        await visual_inputs.recheck_evidence(db, TEACHER, ev)
    with pytest.raises(visual_inputs.VisualInputError):
        await visual_inputs.read_evidence(
            db, tmp_path, TEACHER, [a, b], None, session_id=p[0], selection=selections
        )


@pytest.mark.parametrize("change", ["revision", "revoked", "wrong_digest", "missing_binding", "fact_lock"])
async def test_change_between_validation_and_publication_never_yields_an_artifact(
    db: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    change: str,
) -> None:
    p, aid, job = await admit_png(db, tmp_path)
    claim = await claimed(db)
    result = await report_for(db, claim, monkeypatch)
    if change == "revision":
        await patch(db, p, job["problemRef"], correction="质量更正为 3 kg")
    else:
        async with db.sessions.begin() as s:
            if change == "fact_lock":
                row = await s.get(QuestionCodeJob, job["id"])
                spec = row.declarative_spec_json
                row.declarative_spec_json = {
                    **spec,
                    "problemBinding": {**spec["problemBinding"], "factLock": "0" * 64},
                }
            elif change == "missing_binding":
                await s.execute(delete(RunProblemBinding).where(RunProblemBinding.run_id == p[1]))
            else:
                values = {"revoked_at": datetime.now(UTC)} if change == "revoked" else {"sha256": "a" * 64}
                await s.execute(update(AgentAttachment).where(AgentAttachment.id == aid).values(**values))
    with pytest.raises(ApiError):
        await jobs.complete_visual_job(db, claim, **result)
    await expire(db, job["id"])
    assert await jobs.claim_visual_job(db, "new-process") is None
    async with db.sessions() as s:
        assert await s.scalar(select(func.count()).select_from(QuestionCodeArtifact)) == 0
        assert (await s.get(QuestionCodeJob, job["id"])).status == "failed"


async def test_signed_zero_cold_reopen_after_focus_moves(
    ledger: Ledger, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Runs on temporary SQLite AND migrated isolated PostgreSQL (its JSONB normalizes numeric -0.0)."""
    original = await ledger.submit(TRANSCRIPTION, problem_ref={"new": True})
    job = await submit(ledger.db, (ledger.sid, original), owner=ledger.actor, brief=BRIEF)
    claim = await claimed(ledger.db)
    result = await report_for(ledger.db, claim, monkeypatch)
    wire = canonical(result["lesson"])
    assert b"-0.0" in wire
    other = await ledger.submit("新题：质量为 8 kg", problem_ref={"new": True})
    assert (await ledger.load(other))["problemId"] != job["problemRef"]["problemId"]
    context = await jobs.load_author_context(ledger.db, claim)
    assert context and context["problemId"] == job["problemRef"]["problemId"] and not context["active"]
    ready = await jobs.complete_visual_job(ledger.db, claim, **result)
    # New engine, new pool, no identity map or shared SQLite in-memory connection.
    is_pg = ledger.db.engine.dialect.name == "postgresql"
    opts = {} if is_pg else {"schema_translate_map": {"physicsos_product": None}}
    cold_engine = create_async_engine(ledger.db.engine.url, execution_options=opts)
    try:
        cold = Database(configured(), engine=cold_engine)
        work = await jobs.get_visual_work(cold, ledger.actor, ready["versionId"])
        assert work["isOriginal"] and not work["superseded"] and work["problemRef"] == job["problemRef"]
        assert canonical(work["lesson"]) == wire
        assert digest(work["lesson"]) == result["validation"]["definitionSha256"]
        assert (
            digest(work["lesson"]["engine"]["variants"][0])
            == result["validation"]["problemAlignment"]["sceneDefaultsSha256"]
        )
        async with cold.sessions.begin() as s:
            await s.execute(
                update(AgentRun).where(AgentRun.session_id == ledger.sid).values(status="completed")
            )
        assert await jobs.claim_visual_delivery(cold, job_id=job["id"])
    finally:
        await cold_engine.dispose()


async def test_historical_work_rechecks_teacher_sources_for_owner_and_grantee(
    db: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    p, aid, job = await admit_png(db, tmp_path)
    claim = await claimed(db)
    result = await report_for(db, claim, monkeypatch)
    report = result["validation"]
    for fake in (None, {**report["problemAlignment"], "sceneDefaultsSha256": "f" * 64}):
        with pytest.raises(ApiError) as caught:
            await jobs.complete_visual_job(
                db, claim, lesson=result["lesson"], validation={**report, "problemAlignment": fake}
            )
        assert caught.value.code == "VISUAL_VALIDATION_MISMATCH"
    ready = await jobs.complete_visual_job(db, claim, **result)
    assert await jobs.complete_visual_job(db, claim, **result) == ready
    version = ready["versionId"]
    expiry = datetime.now(UTC) + timedelta(hours=1)
    await jobs.grant_visual_work(db, TEACHER, version, account_id=STUDENT.account_id, expires_at=expiry)
    owner = await jobs.get_visual_work(db, TEACHER, version)
    shared = await jobs.get_visual_work(db, STUDENT, version)
    assert owner["problemRef"] == job["problemRef"] and owner["originalFacts"] and not owner["superseded"]
    assert shared["isOriginal"] and not shared["canShare"] and not shared["superseded"]
    assert not {"originalFacts", "problemRef"}.intersection(shared)
    assert owner["lesson"] == shared["lesson"]
    assert all(
        x not in json.dumps(shared, ensure_ascii=False)
        for x in (
            aid,
            TRANSCRIPTION,
            p[0],
            "teacher-only-name",
            "factLock",
            "sourceRefs",
            "corrections",
            "transcriptions",
            "stem",
            job["problemRef"]["problemId"],
        )
    )
    async with db.sessions.begin() as s:
        await s.execute(update(AgentRun).where(AgentRun.session_id == p[0]).values(status="completed"))
    notice = await jobs.claim_visual_delivery(db, job_id=job["id"])
    assert notice
    await jobs.check_visual_delivery(db, TEACHER, notice)
    await patch(db, p, job["problemRef"], correction="质量更正为 3 kg")
    with pytest.raises(ApiError):
        await jobs.check_visual_delivery(db, TEACHER, notice)
    with pytest.raises(ApiError):
        await jobs.complete_visual_job(db, claim, **result)  # Idempotency is not a new publication permit.
    for viewer in (TEACHER, STUDENT):
        historical = await jobs.get_visual_work(db, viewer, version)
        assert historical["superseded"] and not historical["canShare"]
    with pytest.raises(ApiError):
        await jobs.grant_visual_work(db, TEACHER, version, account_id=OTHER.account_id, expires_at=expiry)
    free = await turn(db, "请制作一个全新的自由实验，不用原题")
    with pytest.raises(ApiError):
        await submit(db, free, base_version_id=version)
    assert (await submit(db, free))["status"] == "queued"
    async with db.sessions.begin() as s:
        await s.execute(
            update(AgentAttachment).where(AgentAttachment.id == aid).values(revoked_at=datetime.now(UTC))
        )
    for viewer in (TEACHER, STUDENT):
        with pytest.raises(ApiError) as caught:
            await jobs.get_visual_work(db, viewer, version)
        assert caught.value.status == 404
    assert not await jobs.list_visual_jobs(db, TEACHER, session_id=p[0])


async def test_bad_default_and_repair_are_never_sent_to_compute(
    db: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, _, job = await admit_png(db, tmp_path)
    bad = raw("incline")
    bad["parameters"][0]["default"] = 40  # The correct value 30 still exists, but only in an exploration.
    author = AsyncMock(return_value={"lesson": visual_lesson.parse_lesson(bad)})
    compute = AsyncMock(side_effect=AssertionError("mismatched default reached validation"))
    monkeypatch.setattr(visual_worker, "author_lesson", author)
    monkeypatch.setattr(visual_worker, "validate_lesson", compute)
    worker = visual_worker.VisualWorker(
        configured(), db, SimpleNamespace(is_owner_active=AsyncMock(return_value=True)), None
    )
    assert await worker.run_once()
    after = await jobs.get_visual_job(db, TEACHER, job["id"])
    assert (
        author.await_count == 2 and after["status"] == "failed" and after["code"] == "VISUAL_PROBLEM_MISMATCH"
    )
    compute.assert_not_awaited()


async def test_safe_key_retry_stops_when_teacher_revises_after_first_send(
    db: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from pydantic import SecretStr

    p, _, job = await admit_png(db, tmp_path)
    claim = await claimed(db)
    plan = visual_author.Plan(
        "c",
        "1",
        "https://fixture.invalid",
        "openai-responses",
        "fixture",
        64000,
        4600,
        {"revision": "1", "requestBudgetMs": 60000, "attemptTimeoutMs": 30000, "headersTimeoutMs": 1000},
        (("key1", 1), ("key2", 1)),
    )
    monkeypatch.setattr(visual_author, "_plan", AsyncMock(return_value=plan))
    monkeypatch.setattr(visual_author, "_claim_key", AsyncMock(return_value="fixture-only"))
    monkeypatch.setattr(visual_author, "_record", AsyncMock())
    calls = []

    async def upstream(request: httpx.Request) -> httpx.Response:
        calls.append(request.url)
        await patch(db, p, job["problemRef"], correction="质量更正为 3 kg")
        return httpx.Response(429)

    monkeypatch.setattr(
        visual_author, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    )
    settings = configured().model_copy(
        update={"blob_storage_dir": tmp_path, "model_pool_secret": SecretStr("fixture-test-secret")}
    )
    with pytest.raises(ApiError) as caught:
        await visual_author.author_lesson(
            db,
            settings,
            TEACHER,
            claim=claim,
            brief=claim.brief,
            attachment_ids=claim.attachment_ids,
            mode=claim.mode,
        )
    assert caught.value.code == "VISUAL_PROBLEM_CHANGED" and len(calls) == 1
