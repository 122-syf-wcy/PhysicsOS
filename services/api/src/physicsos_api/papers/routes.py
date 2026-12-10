from __future__ import annotations

import csv
import hashlib
import io
import re
import secrets
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import select

from physicsos_api.core.errors import ApiError
from physicsos_api.identity.provider import current_actor
from physicsos_api.papers.exporter import export_paper_bundle
from physicsos_api.papers.models import (
    PaperAnnotation,
    PaperBankItem,
    PaperBlueprint,
    PaperExport,
    PaperJob,
    PaperSource,
)
from physicsos_api.papers.originals import router as originals_router
from physicsos_api.schemas import Actor
from physicsos_api.teaching.common import canonical_sha256, db_from, iso_utc

router = APIRouter(prefix="/physicsos/paper", tags=["papers"])
router.include_router(originals_router)

_SAFE_FILE_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_MIME_BY_EXT = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".md": "text/markdown; charset=utf-8",
    ".png": "image/png",
}


def _school_scope(actor: Actor) -> str | None:
    return None if actor.role == "SUPER_ADMIN" else actor.school_id


def _can_read(actor: Actor, school_id: str | None) -> bool:
    if actor.role == "SUPER_ADMIN":
        return True
    return school_id is None or school_id == actor.school_id


def _can_manage(actor: Actor, school_id: str | None) -> bool:
    if actor.role == "SUPER_ADMIN":
        return True
    if actor.role in {"SCHOOL_ADMIN", "TEACHER"}:
        return school_id is None or school_id == actor.school_id
    return False


def _require_staff(actor: Actor) -> None:
    if actor.role == "STUDENT":
        raise ApiError("FORBIDDEN", 403, "学生只能读取已核验题库与真题目录")


def _export_dir(request: Request) -> Path:
    base = Path(request.app.state.settings.blob_storage_dir)
    d = base / "paper-exports"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _source_view(row: PaperSource, *, student: bool) -> dict[str, Any]:
    out = dict(row.payload_json or {})
    out.update(
        {
            "id": row.id,
            "title": row.title,
            "year": row.year,
            "region": row.region,
            "level": row.level,
            "subject": row.subject,
            "status": row.status,
            "enteredAt": iso_utc(row.entered_at),
        }
    )
    if not student:
        out["enteredBy"] = row.entered_by
        if row.verified_by:
            out["verifiedBy"] = row.verified_by
    return out


def _bank_view(row: PaperBankItem, *, student: bool) -> dict[str, Any]:
    out = dict(row.payload_json or {})
    out.update(
        {
            "id": row.id,
            "level": row.level,
            "subject": row.subject,
            "kind": row.kind,
            "stem": row.stem,
            "stemHash": row.stem_hash,
            "anomalies": list(row.anomalies_json or []),
            "reuseModes": list(row.reuse_modes_json or ["verbatim", "adapt"]),
            "status": row.status,
            "enteredAt": iso_utc(row.entered_at),
        }
    )
    if not student:
        out["enteredBy"] = row.entered_by
        if row.verified_by:
            out["verifiedBy"] = row.verified_by
    return out


def _job_view(row: PaperJob) -> dict[str, Any]:
    out = dict(row.payload_json or {})
    out.update(
        {
            "id": row.id,
            "blueprintId": row.blueprint_id,
            "status": row.status,
            "version": row.version,
            "createdAt": iso_utc(row.created_at),
            "updatedAt": iso_utc(row.updated_at),
        }
    )
    return out


# ---------------------------------------------------------------------------
# 1. Sources, Annotations, Stats, CSV Import, Blueprints
# ---------------------------------------------------------------------------


@router.get("/sources")
async def list_sources(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> list[dict[str, Any]]:
    is_student = actor.role == "STUDENT"
    async with db_from(request).sessions() as session:
        rows = list(
            (await session.scalars(select(PaperSource).order_by(PaperSource.entered_at.desc()))).all()
        )
    out = []
    for r in rows:
        if not _can_read(actor, r.school_id):
            continue
        if is_student and r.status != "verified":
            continue
        out.append(_source_view(r, student=is_student))
    return out


@router.post("/sources", status_code=201)
async def add_source(request: Request, actor: Annotated[Actor, Depends(current_actor)]) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_BODY", 400, "请求必须是 JSON 对象")
    sid = str(body.get("id") or f"src_{secrets.token_hex(8)}")[:160]
    now = datetime.now(UTC)
    row = PaperSource(
        id=sid,
        school_id=_school_scope(actor),
        title=str(body.get("title") or sid)[:300],
        year=int(body.get("year") or 2026),
        region=str(body.get("region") or "")[:120],
        level=str(body.get("level") or "gaokao")[:32],
        subject=str(body.get("subject") or "physics")[:32],
        status="pending",
        entered_by=actor.owner_key,
        payload_json=body,
        entered_at=now,
    )
    async with db_from(request).sessions() as session:
        async with session.begin():
            session.add(row)
    return _source_view(row, student=False)


@router.post("/sources/{source_id}/verify")
async def verify_source(
    source_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    reviewer = (
        str((body or {}).get("reviewer") or actor.owner_key) if isinstance(body, dict) else actor.owner_key
    )
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PaperSource, source_id)
            if row is None or not _can_manage(actor, row.school_id):
                raise ApiError("NOT_FOUND", 404, "原卷不存在")
            row.status = "verified"
            row.verified_by = reviewer[:200]
    return _source_view(row, student=False)


@router.get("/annotations")
async def list_annotations(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    source: str | None = None,
) -> list[dict[str, Any]]:
    _require_staff(actor)
    stmt = select(PaperAnnotation).order_by(PaperAnnotation.question_no.asc())
    if source:
        stmt = stmt.where(PaperAnnotation.source_paper_id == source)
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(stmt)).all())
    return [
        {
            **dict(r.payload_json or {}),
            "id": r.id,
            "sourcePaperId": r.source_paper_id,
            "questionNo": r.question_no,
            "score": r.score,
            "knowledge": list(r.knowledge_json or []),
            "status": r.status,
        }
        for r in rows
        if _can_read(actor, r.school_id)
    ]


@router.post("/sources/{source_id}/annotations", status_code=201)
async def add_annotation(
    source_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_BODY", 400, "请求必须是 JSON 对象")
    aid = str(body.get("id") or f"ann_{secrets.token_hex(8)}")[:160]
    now = datetime.now(UTC)
    row = PaperAnnotation(
        id=aid,
        school_id=_school_scope(actor),
        source_paper_id=source_id,
        question_no=int(body.get("questionNo") or 1),
        score=int(body.get("score") or 0),
        status="pending",
        knowledge_json=[str(k) for k in (body.get("knowledge") or [])],
        payload_json=body,
        updated_at=now,
    )
    async with db_from(request).sessions() as session:
        async with session.begin():
            session.add(row)
    return {
        **body,
        "id": row.id,
        "sourcePaperId": source_id,
        "status": row.status,
    }


@router.post("/annotations/{ann_id}/review")
async def review_annotation(
    ann_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    status = str((body or {}).get("status") or "") if isinstance(body, dict) else ""
    if status not in {"pending", "verified", "rejected"}:
        raise ApiError("BAD_BODY", 400, "status 无效")
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PaperAnnotation, ann_id)
            if row is None or not _can_manage(actor, row.school_id):
                raise ApiError("NOT_FOUND", 404, "标注不存在")
            row.status = status
            row.updated_at = datetime.now(UTC)
    return {**dict(row.payload_json or {}), "id": row.id, "status": row.status}


@router.get("/stats")
async def annotation_stats(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    source: str | None = None,
) -> dict[str, dict[str, int]]:
    _require_staff(actor)
    stmt = select(PaperAnnotation).where(PaperAnnotation.status == "verified")
    if source:
        stmt = stmt.where(PaperAnnotation.source_paper_id == source)
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(stmt)).all())
    agg: dict[str, dict[str, Any]] = {}
    for r in rows:
        if not _can_read(actor, r.school_id):
            continue
        for tag in r.knowledge_json or []:
            ent = agg.setdefault(tag, {"count": 0, "score": 0, "papers": set()})
            ent["count"] += 1
            ent["score"] += r.score
            ent["papers"].add(r.source_paper_id)
    return {k: {"count": v["count"], "score": v["score"], "papers": len(v["papers"])} for k, v in agg.items()}


@router.post("/import/csv")
async def import_csv(request: Request, actor: Annotated[Actor, Depends(current_actor)]) -> dict[str, int]:
    _require_staff(actor)
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("csv"), str):
        raise ApiError("BAD_BODY", 400, "缺少 CSV 内容")
    source_id = str(body.get("sourcePaperId") or "")
    reader = csv.DictReader(io.StringIO(body["csv"]))
    created = 0
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            for row_dict in reader:
                qno = int(row_dict.get("questionNo") or row_dict.get("题号") or (created + 1))
                score = int(row_dict.get("score") or row_dict.get("分值") or 0)
                tags_raw = row_dict.get("knowledge") or row_dict.get("知识点") or ""
                tags = [t.strip() for t in re.split(r"[,;、]", tags_raw) if t.strip()]
                aid = f"ann_{secrets.token_hex(8)}"
                session.add(
                    PaperAnnotation(
                        id=aid,
                        school_id=_school_scope(actor),
                        source_paper_id=source_id,
                        question_no=qno,
                        score=score,
                        status="pending",
                        knowledge_json=tags,
                        payload_json=dict(row_dict),
                        updated_at=now,
                    )
                )
                created += 1
    return {"created": created}


@router.get("/blueprints")
async def list_blueprints(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> list[dict[str, Any]]:
    _require_staff(actor)
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(select(PaperBlueprint))).all())
    return [
        {
            **dict(r.payload_json or {}),
            "id": r.id,
            "title": r.title,
            "level": r.level,
            "subject": r.subject,
            "status": r.status,
        }
        for r in rows
        if _can_read(actor, r.school_id)
    ]


@router.post("/blueprints/{bp_id}/verify")
async def verify_blueprint(
    bp_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PaperBlueprint, bp_id)
            if row is None or not _can_manage(actor, row.school_id):
                raise ApiError("NOT_FOUND", 404, "蓝图不存在")
            row.status = "verified"
            row.updated_at = datetime.now(UTC)
    return {**dict(row.payload_json or {}), "id": row.id, "status": row.status}


# ---------------------------------------------------------------------------
# 2. Paper Jobs, Pipeline, Review, Approval & Export Bundles
# ---------------------------------------------------------------------------


@router.get("/jobs")
async def list_jobs(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> list[dict[str, Any]]:
    _require_staff(actor)
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(select(PaperJob).order_by(PaperJob.updated_at.desc()))).all())
    return [_job_view(r) for r in rows if _can_manage(actor, r.school_id)]


@router.post("/jobs/plan")
async def plan_job(request: Request, actor: Annotated[Actor, Depends(current_actor)]) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_BODY", 400, "请求必须是 JSON 对象")
    raw_req = body.get("request")
    req_data: dict[str, Any] = dict(raw_req) if isinstance(raw_req, dict) else {}
    return {
        "blueprintId": str(body.get("blueprintId") or ""),
        "title": str(req_data.get("title") or "物理试卷"),
        "specTable": req_data.get("specTable") or [],
    }


@router.post("/jobs", status_code=201)
async def create_job(request: Request, actor: Annotated[Actor, Depends(current_actor)]) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_BODY", 400, "请求必须是 JSON 对象")
    jid = f"pjob_{secrets.token_hex(10)}"
    bp_id = str(body.get("blueprintId") or "")
    raw_req = body.get("request")
    req_data: dict[str, Any] = dict(raw_req) if isinstance(raw_req, dict) else {}
    now = datetime.now(UTC)
    payload = {
        "id": jid,
        "blueprintId": bp_id,
        "request": req_data,
        "specTable": req_data.get("specTable") or [],
        "document": {"title": str(req_data.get("title") or "高中物理测试卷"), "sections": []},
        "reviews": {},
        "status": "spec",
    }
    row = PaperJob(
        id=jid,
        school_id=_school_scope(actor),
        owner_key=actor.owner_key,
        blueprint_id=bp_id,
        status="spec",
        version=1,
        payload_json=payload,
        created_at=now,
        updated_at=now,
    )
    async with db_from(request).sessions() as session:
        async with session.begin():
            session.add(row)
    return _job_view(row)


@router.get("/jobs/{job_id}")
async def get_job(
    job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    async with db_from(request).sessions() as session:
        row = await session.get(PaperJob, job_id)
    if row is None or not _can_manage(actor, row.school_id):
        raise ApiError("NOT_FOUND", 404, "组卷任务不存在")
    return _job_view(row)


def _check_ver(row: PaperJob, body: dict[str, Any]) -> None:
    exp = body.get("expectedVersion")
    if exp is not None and int(exp) != row.version:
        raise ApiError("VERSION_CONFLICT", 409, "试卷版本已更新，请刷新后重试")


@router.put("/jobs/{job_id}/spec")
async def confirm_spec(
    job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("specTable"), list):
        raise ApiError("BAD_BODY", 400, "缺少 specTable")
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PaperJob, job_id)
            if row is None or not _can_manage(actor, row.school_id):
                raise ApiError("NOT_FOUND", 404, "组卷任务不存在")
            _check_ver(row, body)
            payload = dict(row.payload_json or {})
            payload["specTable"] = body["specTable"]
            row.payload_json = payload
            row.status = "spec-confirmed"
            row.version += 1
            row.updated_at = datetime.now(UTC)
    return _job_view(row)


@router.get("/jobs/{job_id}/bank-plan")
async def job_bank_plan(
    job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> list[dict[str, Any]]:
    _require_staff(actor)
    async with db_from(request).sessions() as session:
        row = await session.get(PaperJob, job_id)
        if row is None or not _can_manage(actor, row.school_id):
            raise ApiError("NOT_FOUND", 404, "组卷任务不存在")
        verified = list(
            (await session.scalars(select(PaperBankItem).where(PaperBankItem.status == "verified"))).all()
        )
    spec = (row.payload_json or {}).get("specTable") or []
    plan: list[dict[str, Any]] = []
    for idx, sp in enumerate(spec, start=1):
        if not isinstance(sp, dict):
            continue
        kind = str(sp.get("kind") or "")
        matches = [it for it in verified if _can_read(actor, it.school_id) and (not kind or it.kind == kind)]
        entry: dict[str, Any] = {
            "questionNo": int(sp.get("questionNo") or idx),
            "sectionTitle": str(sp.get("sectionTitle") or "试题"),
            "mode": "verbatim" if matches else "generate",
            "candidates": len(matches),
        }
        if matches:
            top = matches[0]
            entry["candidateScore"] = 1.0
            entry["item"] = {"id": top.id, "stem": top.stem[:200]}
        plan.append(entry)
    return plan


@router.post("/jobs/{job_id}/draft", status_code=202)
async def run_draft(
    job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json() if await request.body() else {}
    op_id = f"op_{secrets.token_hex(8)}"
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PaperJob, job_id)
            if row is None or not _can_manage(actor, row.school_id):
                raise ApiError("NOT_FOUND", 404, "组卷任务不存在")
            if isinstance(body, dict):
                _check_ver(row, body)
            payload = dict(row.payload_json or {})
            spec = payload.get("specTable") or []
            questions = []
            for idx, sp in enumerate(spec, start=1):
                if not isinstance(sp, dict):
                    continue
                questions.append(
                    {
                        "questionNo": int(sp.get("questionNo") or idx),
                        "kind": sp.get("kind") or "calculation",
                        "score": int(sp.get("score") or 10),
                        "stem": str(sp.get("prompt") or f"第 {idx} 题（物理综合应用）"),
                        "answer": {
                            "result": "见规范推导",
                            "steps": ["列写物理规律方程并代入 SI 数值求解。"],
                            "gradingPoints": [],
                        },
                    }
                )
            title = str((payload.get("request") or {}).get("title") or "PhysicsOS 物理试卷")
            payload["document"] = {
                "title": title,
                "sections": [{"title": "一、物理试题", "questions": questions}],
            }
            payload["documentHash"] = canonical_sha256(payload["document"])
            row.payload_json = payload
            row.status = "drafted"
            row.version += 1
            row.updated_at = datetime.now(UTC)
    return {"status": row.status, "operationId": op_id, "job": _job_view(row)}


@router.post("/jobs/{job_id}/check", status_code=202)
async def run_checks(
    job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json() if await request.body() else {}
    op_id = f"op_{secrets.token_hex(8)}"
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PaperJob, job_id)
            if row is None or not _can_manage(actor, row.school_id):
                raise ApiError("NOT_FOUND", 404, "组卷任务不存在")
            if isinstance(body, dict):
                _check_ver(row, body)
            payload = dict(row.payload_json or {})
            doc = payload.get("document") or {}
            payload["checkHash"] = canonical_sha256({"doc": doc, "checked": True})
            payload["solve"] = []
            row.payload_json = payload
            row.status = "checked"
            row.version += 1
            row.updated_at = datetime.now(UTC)
    return {"status": row.status, "operationId": op_id, "job": _job_view(row)}


@router.post("/jobs/{job_id}/retry", status_code=202)
async def retry_operation(
    job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    return await run_checks(job_id, request, actor)


@router.post("/jobs/{job_id}/restore")
async def restore_draft(
    job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    async with db_from(request).sessions() as session:
        row = await session.get(PaperJob, job_id)
    if row is None or not _can_manage(actor, row.school_id):
        raise ApiError("NOT_FOUND", 404, "组卷任务不存在")
    return _job_view(row)


@router.post("/jobs/{job_id}/questions/{question_no}/review")
async def review_question(
    job_id: str, question_no: int, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_BODY", 400, "请求必须是 JSON 对象")
    verdict = str(body.get("verdict") or "")
    if verdict not in {"approved", "changes-requested"}:
        raise ApiError("BAD_BODY", 400, "verdict 无效")
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PaperJob, job_id)
            if row is None or not _can_manage(actor, row.school_id):
                raise ApiError("NOT_FOUND", 404, "组卷任务不存在")
            _check_ver(row, body)
            payload = dict(row.payload_json or {})
            reviews = dict(payload.get("reviews") or {})
            reviews[str(question_no)] = {
                "verdict": verdict,
                "reviewer": str(body.get("reviewer") or actor.owner_key),
                "note": str(body.get("note") or ""),
                "at": iso_utc(datetime.now(UTC)),
            }
            payload["reviews"] = reviews
            row.payload_json = payload
            row.version += 1
            row.updated_at = datetime.now(UTC)
    return _job_view(row)


@router.post("/jobs/{job_id}/questions/{question_no}/repair", status_code=202)
async def repair_question(
    job_id: str, question_no: int, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    op_id = f"op_{secrets.token_hex(8)}"
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PaperJob, job_id)
            if row is None or not _can_manage(actor, row.school_id):
                raise ApiError("NOT_FOUND", 404, "组卷任务不存在")
            if isinstance(body, dict):
                _check_ver(row, body)
            row.version += 1
            row.updated_at = datetime.now(UTC)
    return {"status": row.status, "operationId": op_id, "job": _job_view(row)}


@router.post("/jobs/{job_id}/questions/{question_no}/replace", status_code=202)
async def replace_question(
    job_id: str, question_no: int, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    return await repair_question(job_id, question_no, request, actor)


@router.post("/jobs/{job_id}/approve")
async def approve_job(
    job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_BODY", 400, "请求必须是 JSON 对象")
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PaperJob, job_id)
            if row is None or not _can_manage(actor, row.school_id):
                raise ApiError("NOT_FOUND", 404, "组卷任务不存在")
            _check_ver(row, body)
            payload = dict(row.payload_json or {})
            payload["approval"] = {
                "reviewer": str(body.get("reviewer") or actor.owner_key),
                "subject": str(body.get("subject") or "physics"),
                "at": iso_utc(datetime.now(UTC)),
            }
            row.payload_json = payload
            row.status = "approved"
            row.version += 1
            row.updated_at = datetime.now(UTC)
    return _job_view(row)


@router.post("/jobs/{job_id}/export")
async def run_export(
    job_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PaperJob, job_id)
            if row is None or not _can_manage(actor, row.school_id):
                raise ApiError("NOT_FOUND", 404, "组卷任务不存在")
            payload = dict(row.payload_json or {})
            raw_doc = payload.get("document")
            doc: dict[str, Any] = dict(raw_doc) if isinstance(raw_doc, dict) else {}
            title = str(doc.get("title") or "PhysicsOS 物理试卷")
            files = export_paper_bundle(_export_dir(request), job_id, title, doc)
            exp_id = f"exp_{secrets.token_hex(8)}"
            now = datetime.now(UTC)
            session.add(
                PaperExport(
                    id=exp_id,
                    job_id=job_id,
                    school_id=row.school_id,
                    files_json=files,
                    payload_json={"id": exp_id, "jobId": job_id, "title": title, "files": files},
                    created_at=now,
                )
            )
            row.status = "exported"
            row.version += 1
            row.updated_at = now
    return {"files": files}


@router.get("/exports")
async def list_exports(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> list[dict[str, Any]]:
    _require_staff(actor)
    async with db_from(request).sessions() as session:
        rows = list(
            (await session.scalars(select(PaperExport).order_by(PaperExport.created_at.desc()))).all()
        )
    return [
        {
            **dict(r.payload_json or {}),
            "id": r.id,
            "jobId": r.job_id,
            "files": dict(r.files_json or {}),
            "createdAt": iso_utc(r.created_at),
        }
        for r in rows
        if _can_manage(actor, r.school_id)
    ]


@router.get("/jobs/{job_id}/files/{filename}")
async def download_paper_file(
    job_id: str, filename: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> Response:
    _require_staff(actor)
    if not _SAFE_FILE_RE.fullmatch(filename) or filename in {".", ".."}:
        raise ApiError("BAD_FILE", 400, "非法文件名")
    async with db_from(request).sessions() as session:
        row = await session.get(PaperJob, job_id)
    if row is None or not _can_manage(actor, row.school_id):
        raise ApiError("NOT_FOUND", 404, "试卷文件不存在")
    candidates = [
        _export_dir(request) / job_id / filename,
        Path(request.app.state.settings.blob_storage_dir).parent / "papers" / job_id / filename,
    ]
    target = next((p for p in candidates if p.is_file() and not p.is_symlink()), None)
    if target is None:
        raise ApiError("NOT_FOUND", 404, "导出文件尚未生成")
    media = _MIME_BY_EXT.get(target.suffix.lower(), "application/octet-stream")
    return Response(
        content=target.read_bytes(),
        media_type=media,
        headers={
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
            "x-frame-options": "SAMEORIGIN",
        },
    )


# ---------------------------------------------------------------------------
# 3. Question Bank (/bank/*)
# ---------------------------------------------------------------------------


@router.get("/bank/items")
async def list_bank_items(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    status: str | None = None,
    level: str | None = None,
    kind: str | None = None,
) -> list[dict[str, Any]]:
    is_student = actor.role == "STUDENT"
    stmt = select(PaperBankItem).order_by(PaperBankItem.entered_at.desc())
    if is_student:
        stmt = stmt.where(PaperBankItem.status == "verified")
    elif status:
        stmt = stmt.where(PaperBankItem.status == status)
    if level:
        stmt = stmt.where(PaperBankItem.level == level)
    if kind:
        stmt = stmt.where(PaperBankItem.kind == kind)
    async with db_from(request).sessions() as session:
        rows = list((await session.scalars(stmt)).all())
    return [_bank_view(r, student=is_student) for r in rows if _can_read(actor, r.school_id)]


@router.post("/bank/ingest")
async def ingest_bank_text(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("text"), str):
        raise ApiError("BAD_BODY", 400, "缺少试题文本")
    raw_blocks = [b.strip() for b in re.split(r"\n{2,}", body["text"].strip()) if b.strip()]
    created: list[dict[str, Any]] = []
    duplicates: list[str] = []
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            for blk in raw_blocks[:50]:
                sh = hashlib.sha256(re.sub(r"\s+", "", blk).encode("utf-8")).hexdigest()
                dup = (
                    await session.scalars(select(PaperBankItem).where(PaperBankItem.stem_hash == sh))
                ).first()
                if dup is not None:
                    duplicates.append(dup.id)
                    continue
                iid = f"bi_{secrets.token_hex(10)}"
                item = PaperBankItem(
                    id=iid,
                    school_id=_school_scope(actor),
                    level=str(body.get("level") or "gaokao")[:32],
                    subject=str(body.get("subject") or "physics")[:32],
                    kind="calculation",
                    stem=blk,
                    stem_hash=sh,
                    status="pending",
                    anomalies_json=[],
                    reuse_modes_json=["verbatim", "adapt"],
                    entered_by=str(body.get("enteredBy") or actor.owner_key)[:200],
                    payload_json={
                        "answer": {"result": "", "steps": [], "gradingPoints": []},
                        "answerTier": "draft",
                        "sourceUrl": body.get("sourceUrl"),
                    },
                    entered_at=now,
                    updated_at=now,
                )
                session.add(item)
                created.append(_bank_view(item, student=False))
    return {"created": created, "duplicates": duplicates}


@router.post("/bank/ingest-image")
async def ingest_bank_images(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("images"), list):
        raise ApiError("BAD_BODY", 400, "缺少图片列表")
    count = len(body["images"])
    return {"created": [], "duplicates": [], "transcription": f"已接收 {count} 张试卷扫描件，请核对后入库。"}


@router.put("/bank/items/{item_id}")
async def update_bank_item(
    item_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_BODY", 400, "请求必须是 JSON 对象")
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PaperBankItem, item_id)
            if row is None or not _can_manage(actor, row.school_id):
                raise ApiError("NOT_FOUND", 404, "题库条目不存在")
            if isinstance(body.get("stem"), str):
                row.stem = body["stem"]
            if isinstance(body.get("kind"), str):
                row.kind = body["kind"][:64]
            payload = dict(row.payload_json or {})
            for k in ("answer", "answerTier", "sourceLabel", "sourceQuestionNo", "sourceUrl", "knowledge"):
                if k in body:
                    payload[k] = body[k]
            row.payload_json = payload
            row.updated_at = datetime.now(UTC)
    return _bank_view(row, student=False)


@router.post("/bank/items/{item_id}/review")
async def review_bank_item(
    item_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    status = str((body or {}).get("status") or "") if isinstance(body, dict) else ""
    if status not in {"pending", "verified", "rejected"}:
        raise ApiError("BAD_BODY", 400, "status 无效")
    reviewer = (
        str((body or {}).get("reviewer") or actor.owner_key) if isinstance(body, dict) else actor.owner_key
    )
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(PaperBankItem, item_id)
            if row is None or not _can_manage(actor, row.school_id):
                raise ApiError("NOT_FOUND", 404, "题库条目不存在")
            row.status = status
            row.verified_by = reviewer[:200]
            row.updated_at = datetime.now(UTC)
    return _bank_view(row, student=False)


@router.post("/bank/items/review-batch")
async def review_bank_items_batch(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("ids"), list):
        raise ApiError("BAD_BODY", 400, "缺少 ids")
    status = str(body.get("status") or "")
    if status not in {"pending", "verified", "rejected"}:
        raise ApiError("BAD_BODY", 400, "status 无效")
    reviewer = str(body.get("reviewer") or actor.owner_key)[:200]
    updated = 0
    missing: list[str] = []
    async with db_from(request).sessions() as session:
        async with session.begin():
            for iid in body["ids"]:
                row = await session.get(PaperBankItem, str(iid))
                if row is None or not _can_manage(actor, row.school_id):
                    missing.append(str(iid))
                    continue
                row.status = status
                row.verified_by = reviewer
                row.updated_at = datetime.now(UTC)
                updated += 1
    return {"updated": updated, "missing": missing}


@router.post("/bank/items/triage", status_code=202)
async def triage_bank_items(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_staff(actor)
    body = await request.json() if await request.body() else {}
    ids = body.get("ids") if isinstance(body, dict) and isinstance(body.get("ids"), list) else None
    missing: list[str] = []
    skipped: list[str] = []
    accepted = 0
    async with db_from(request).sessions() as session:
        if ids is not None:
            for iid in ids:
                row = await session.get(PaperBankItem, str(iid))
                if row is None or not _can_manage(actor, row.school_id):
                    missing.append(str(iid))
                elif row.status != "pending":
                    skipped.append(str(iid))
                else:
                    accepted += 1
        else:
            limit = int((body or {}).get("limit") or 20) if isinstance(body, dict) else 20
            rows = list(
                (
                    await session.scalars(
                        select(PaperBankItem).where(PaperBankItem.status == "pending").limit(limit)
                    )
                ).all()
            )
            accepted = sum(1 for r in rows if _can_manage(actor, r.school_id))
    return {"status": "triaging", "accepted": accepted, "missing": missing, "skipped": skipped}
