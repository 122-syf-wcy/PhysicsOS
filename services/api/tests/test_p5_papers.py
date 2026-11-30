from __future__ import annotations

import asyncio
import io
import zipfile
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.db.base import Base
from physicsos_api.papers import models as _paper_models  # noqa: F401
from physicsos_api.schemas import Actor


class _SwitchAuth:
    def __init__(self, actor: Actor) -> None:
        self.actor = actor

    async def resolve(self, _request: Any) -> Actor:
        return self.actor

    async def is_owner_active(self, _actor: Actor) -> bool:
        return True

    async def close(self) -> None:
        return None


@pytest.fixture
def p5_client(tmp_path: Path):
    dsn = f"sqlite+aiosqlite:///{tmp_path / 'p5.db'}"
    settings = Settings(
        environment="test",
        database_url=SecretStr(dsn),
        blob_storage_dir=tmp_path / "blobs",
        trusted_hosts=("testserver", "localhost"),
    )
    engine = create_async_engine(
        dsn,
        execution_options={"schema_translate_map": {"physicsos_product": None, "physicsos_migration": None}},
    )
    database = Database(settings, engine=engine)
    teacher = Actor(
        account_id="acc-t",
        owner_key="school-a:teacher",
        school_id="school-a",
        username="teacher",
        role="TEACHER",
    )
    auth = _SwitchAuth(teacher)
    app = create_app(settings, database=database, auth_provider=auth)

    async def _init() -> None:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

    asyncio.run(_init())
    with TestClient(app) as client:
        yield client, auth, teacher
    asyncio.run(database.close())


def test_paper_bank_rbac_pipeline_and_pdf_docx_markdown_exports(p5_client: Any) -> None:
    client, auth, teacher = p5_client

    # 1. Source paper + CSV import + verification
    src = client.post(
        "/physicsos/paper/sources",
        json={
            "title": "2026 高考物理模拟卷",
            "year": 2026,
            "region": "北京",
            "level": "gaokao",
            "subject": "physics",
        },
    )
    assert src.status_code == 201
    src_id = src.json()["id"]
    assert (
        client.post(f"/physicsos/paper/sources/{src_id}/verify", json={"reviewer": "t1"}).status_code == 200
    )

    csv_imp = client.post(
        "/physicsos/paper/import/csv",
        json={
            "sourcePaperId": src_id,
            "csv": "questionNo,score,knowledge\n1,6,力学;牛顿定律\n2,8,电磁学\n",
            "reviewer": "t1",
        },
    )
    assert csv_imp.status_code == 200 and csv_imp.json()["created"] == 2

    # 2. Question bank ingest + deduplication + batch verify
    ing = client.post(
        "/physicsos/paper/bank/ingest",
        json={
            "text": (
                "1. 一物体从静止开始做匀加速直线运动，求 2s 末速度。\n\n2. 光从水射入空气发生全反射的临界角。"
            ),
            "level": "gaokao",
            "subject": "physics",
            "enteredBy": "teacher",
        },
    )
    assert ing.status_code == 200 and len(ing.json()["created"]) == 2
    ids = [it["id"] for it in ing.json()["created"]]
    batch = client.post(
        "/physicsos/paper/bank/items/review-batch",
        json={"ids": ids, "status": "verified", "reviewer": "teacher"},
    )
    assert batch.status_code == 200 and batch.json()["updated"] == 2

    # 3. Student can read verified bank/sources, CANNOT write or access teacher jobs
    auth.actor = Actor(
        account_id="acc-s",
        owner_key="school-a:stu",
        school_id="school-a",
        username="stu",
        role="STUDENT",
    )
    assert len(client.get("/physicsos/paper/bank/items").json()) == 2
    assert (
        client.post("/physicsos/paper/jobs", json={"blueprintId": "bp-1", "request": {}}).status_code == 403
    )

    # 4. Teacher runs full paper job: create -> spec -> draft -> check -> review -> approve -> export
    auth.actor = teacher
    job = client.post(
        "/physicsos/paper/jobs",
        json={"blueprintId": "bp-1", "request": {"title": "高一力学单元测试"}},
    )
    assert job.status_code == 201
    jid = job.json()["id"]

    spec = client.put(
        f"/physicsos/paper/jobs/{jid}/spec",
        json={
            "expectedVersion": 1,
            "specTable": [
                {
                    "questionNo": 1,
                    "sectionTitle": "计算题",
                    "kind": "calculation",
                    "score": 12,
                    "prompt": "求斜面加速度",
                }
            ],
        },
    )
    assert spec.status_code == 200 and spec.json()["version"] == 2
    assert client.post(f"/physicsos/paper/jobs/{jid}/draft", json={"expectedVersion": 2}).status_code == 202
    assert client.post(f"/physicsos/paper/jobs/{jid}/check", json={"expectedVersion": 3}).status_code == 202
    assert (
        client.post(
            f"/physicsos/paper/jobs/{jid}/questions/1/review",
            json={"verdict": "approved", "reviewer": "teacher", "expectedVersion": 4},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/physicsos/paper/jobs/{jid}/approve",
            json={"reviewer": "teacher", "subject": "physics", "expectedVersion": 5},
        ).status_code
        == 200
    )

    exp = client.post(f"/physicsos/paper/jobs/{jid}/export", json={})
    assert exp.status_code == 200
    files = exp.json()["files"]
    assert set(files.values()) >= {"paper.md", "paper.docx", "paper.pdf", "answer.md"}

    md_resp = client.get(f"/physicsos/paper/jobs/{jid}/files/paper.md")
    assert md_resp.status_code == 200 and "高一力学单元测试" in md_resp.text

    docx_resp = client.get(f"/physicsos/paper/jobs/{jid}/files/paper.docx")
    assert docx_resp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(docx_resp.content)) as zf:
        assert "word/document.xml" in zf.namelist()

    pdf_resp = client.get(f"/physicsos/paper/jobs/{jid}/files/paper.pdf")
    assert pdf_resp.status_code == 200 and pdf_resp.content.startswith(b"%PDF-1.4")

    # Path traversal rejected (400 or 404)
    assert client.get(f"/physicsos/paper/jobs/{jid}/files/..%2Fsecret").status_code in (400, 404)
    assert client.get(f"/physicsos/paper/jobs/{jid}/files/bad$name.pdf").status_code == 400
