from __future__ import annotations

import asyncio
import hashlib
import json
import runpy
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from io import BytesIO, StringIO
from pathlib import Path
from typing import Any

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import FastAPI, HTTPException, Request
from httpx import ASGITransport, AsyncClient, Response
from PIL import Image
from pydantic import SecretStr, ValidationError
from pypdf import PdfWriter
from pypdf.actions import JavaScript
from sqlalchemy import update
from sqlalchemy.engine import Connection
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.sql.elements import ColumnElement

from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.core.errors import register_error_handlers
from physicsos_api.papers import originals
from physicsos_api.papers.models import PaperOriginalRevision, PaperSource
from physicsos_api.papers.originals import (
    OriginalRef,
    file_spec,
    find_originals,
    read_original_asset,
    resolve_original,
)
from physicsos_api.papers.routes import router
from physicsos_api.schemas import Actor

_BASE = "/physicsos/paper/sources"
_ORIGIN = "https://example.org/physics/paper.pdf"
_RELATED = "https://example.org/physics/index"
_MIGRATION = Path(__file__).parents[1] / "migrations/versions/0018_paper_originals.py"

_ACTORS = {
    name: Actor(account_id=name, owner_key=f"{school}:{name}", school_id=school, username=name, role=role)
    for name, school, role in (
        ("author", "school-a", "TEACHER"),
        ("reviewer", "school-a", "SCHOOL_ADMIN"),
        ("foreign", "school-b", "TEACHER"),
        ("root", "school-platform", "SUPER_ADMIN"),
        ("student", "school-a", "STUDENT"),
        ("foreign-student", "school-b", "STUDENT"),
    )
}


class _TestAuth:
    async def resolve(self, request: Request) -> Actor:
        actor = _ACTORS.get(request.cookies.get("physicsos_session", ""))
        if actor is None:
            raise HTTPException(status_code=401)
        return actor


def _headers(name: str) -> dict[str, str]:
    return {"cookie": f"physicsos_session={name}", "origin": "http://testserver"}


def _path(source_id: str) -> str:
    return f"{_BASE}/{source_id}/originals"


@pytest.fixture
async def env(tmp_path: Path) -> AsyncIterator[tuple[AsyncClient, Database, Settings]]:
    dsn = f"sqlite+aiosqlite:///{tmp_path / 'originals.db'}"
    engine = create_async_engine(dsn, execution_options={"schema_translate_map": {"physicsos_product": None}})
    settings = Settings(environment="test", database_url=SecretStr(dsn), blob_storage_dir=tmp_path / "blobs")
    database = Database(settings, engine=engine)
    app = FastAPI()
    app.state.settings, app.state.database, app.state.auth_provider = settings, database, _TestAuth()
    register_error_handlers(app)
    app.include_router(router)
    migration = runpy.run_path(str(_MIGRATION))

    def create(sync: Connection) -> None:
        PaperSource.__table__.create(sync)
        with Operations.context(MigrationContext.configure(sync)):
            migration["upgrade"]()

    async with engine.begin() as connection:
        await connection.run_sync(create)
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            yield client, database, settings
    finally:
        await engine.dispose()


async def _source(client: AsyncClient, name: str, actor: str = "author", *, verify: bool = True) -> str:
    response = await client.post(
        _BASE, headers=_headers(actor), json={"id": name, "title": "2025 区域物理卷", "year": 2025}
    )
    assert response.status_code == 201, response.text
    if verify:
        response = await client.post(
            f"{_BASE}/{name}/verify", headers=_headers(actor), json={"reviewer": "legacy-untrusted-reviewer"}
        )
        assert response.status_code == 200, response.text
    return _path(name)


def _pdf(*, pages: int = 2, javascript: bool = False) -> bytes:
    pdf = PdfWriter()
    for _ in range(pages):
        pdf.add_blank_page(width=120, height=120)
    if javascript:
        pdf.add_open_action(JavaScript("void(0)"))
    out = BytesIO()
    pdf.write(out)
    return out.getvalue()


def _png() -> bytes:
    out = BytesIO()
    Image.new("RGB", (508, 230), "white").save(out, format="PNG")
    return out.getvalue()


def _manifest(*, with_figure: bool = True, display: dict[str, bool] | None = None) -> dict[str, Any]:
    return {
        "edition": "区域卷",
        "originUrl": _ORIGIN,
        "relatedUrls": [_RELATED],
        "rightsBasis": "本校合成测试题，获书面许可在指定范围展示",
        "display": display if display is not None else {"text": True, "figures": True, "pdf": True},
        "synthetic": True,
        "questions": [
            {
                "number": 1,
                "page": 1,
                "stem": "匀速运动时，求物体速度。",
                "choices": [],
                "needsFigure": False,
                "figures": [],
            },
            {
                "number": 2,
                "page": 2,
                "stem": "电磁感应图中电流方向如何？",
                "choices": [{"label": "A", "text": "顺时针"}, {"label": "B", "text": "逆时针"}],
                "needsFigure": with_figure,
                "figures": [{"fileName": "回路.png", "alt": "一只线圈"}] if with_figure else [],
            },
        ],
    }


async def _import(
    client: AsyncClient,
    path: str,
    *,
    actor: str = "author",
    manifest: dict[str, Any] | None = None,
    pdf: bytes | None = None,
    figures: list[tuple[str, bytes]] | None = None,
    pdf_name: str = "原卷.pdf",
    named_manifest: bool = False,
) -> Response:
    manifest = manifest if manifest is not None else _manifest()
    if figures is None:
        figures = (
            [("回路.png", _png())]
            if manifest.get("questions", []) and manifest["questions"][-1].get("figures")
            else []
        )
    json_blob = json.dumps(manifest, ensure_ascii=False)
    files = [
        ("manifest", ("manifest.json" if named_manifest else None, json_blob, "application/json")),
        ("pdf", (pdf_name, _pdf() if pdf is None else pdf, "application/pdf")),
        *(("figures", (name, image, "image/png")) for name, image in figures),
    ]
    return await client.post(path, headers=_headers(actor), files=files)


def _ref(row: dict[str, Any], number: int | None = None) -> OriginalRef:
    return OriginalRef.model_validate(
        {
            "schema": "exam-original/1",
            "sourceId": row["sourceId"],
            "revision": row["revision"],
            "digest": row["digest"],
            "kind": "paper" if number is None else "question",
            **({"questionNo": number} if number is not None else {}),
        }
    )


async def _review(
    client: AsyncClient,
    path: str,
    row: dict[str, Any],
    *,
    actor: str = "reviewer",
    action: str = "approve",
    **extra: Any,
) -> Response:
    payload = {"digest": row["digest"], **({"confirmed": True} if action == "approve" else {}), **extra}
    return await client.post(f"{path}/{row['revision']}/{action}", headers=_headers(actor), json=payload)


async def test_manual_import_review_resolution_and_revocation(
    env: tuple[AsyncClient, Database, Settings],
) -> None:
    client, database, settings = env
    path = await _source(client, "roadmap", verify=False)
    assert (await _import(client, path)).status_code == 409
    assert (
        await client.post(f"{_BASE}/roadmap/verify", headers=_headers("author"), json={})
    ).status_code == 200
    response = await _import(client, path, named_manifest=True)
    assert response.status_code == 201, response.text
    row = response.json()
    assert row["status"] == "pending" and row["revision"] == 1 and row["questionCount"] == 2
    assert row["importedBy"] == "school-a:author" and row["approvedBy"] is None
    assert "questions" not in row and "storagePath" not in row
    paper_ref, qref = _ref(row), _ref(row, 2)
    async with database.sessions() as db:
        assert await resolve_original(db, _ACTORS["student"], qref, settings=settings) is None
        assert await find_originals(db, _ACTORS["student"], kind="paper", year=2025, settings=settings) == []

    url = f"{path}/1/review"
    params = {"digest": row["digest"]}
    details = await client.get(url, headers=_headers("reviewer"), params=params)
    assert details.status_code == 200, details.text
    assert details.json()["relatedUrls"] == [_RELATED]
    assert details.json()["questions"][1]["figures"] == [{"id": "fig-2-1", "alt": "一只线圈"}]
    assert (await client.get(url, headers=_headers("student"), params=params)).status_code == 403
    assert (await client.get(url, headers=_headers("foreign"), params=params)).status_code == 404
    for name, media, content in (("paper", "application/pdf", _pdf()), ("fig-2-1", "image/png", _png())):
        file_response = await client.get(f"{url}/files/{name}", headers=_headers("reviewer"), params=params)
        assert file_response.status_code == 200, file_response.text
        assert file_response.headers["content-type"] == media and file_response.content == content
        assert file_response.headers["cache-control"] == "private, no-store"
        assert file_response.headers["content-disposition"].startswith("attachment;")
    assert (await _review(client, path, row, confirmed=False)).status_code == 400
    assert (await _review(client, path, row, confirmed=1)).status_code == 400
    assert (await _review(client, path, row, reviewer="forged")).status_code == 400
    assert (await _review(client, path, row, digest="0" * 64)).status_code == 409
    approved = await _review(client, path, row)
    assert approved.status_code == 200, approved.text
    assert approved.json()["approvedBy"] == "school-a:reviewer"
    assert (await _review(client, path, row)).status_code == 409

    async with database.sessions() as db, db.begin():
        view = await resolve_original(db, _ACTORS["student"], qref, lock=True, settings=settings)
        assert view is not None and view.ref == qref
        assert view.public_dict() == {
            "title": "2025 区域物理卷",
            "year": 2025,
            "edition": "区域卷",
            "synthetic": True,
            "originUrl": _ORIGIN,
            "pageCount": 2,
            "canPreviewPdf": True,
            "question": {
                "number": 2,
                "page": 2,
                "stem": "电磁感应图中电流方向如何？",
                "choices": [{"label": "A", "text": "顺时针"}, {"label": "B", "text": "逆时针"}],
                "figures": [{"id": "fig-2-1", "alt": "一只线圈"}],
            },
        }
        fig = file_spec(view, "fig-2-1")
        assert fig is not None and await read_original_asset(settings, fig) == _png()
        assert file_spec(view, "回路.png") is None and file_spec(view, "../paper") is None
        paper = await resolve_original(db, _ACTORS["student"], paper_ref, settings=settings)
        assert paper is not None and "question" not in paper.public_dict()
        assert file_spec(paper, "fig-2-1") is None and file_spec(paper, "paper") is not None
        assert await resolve_original(db, _ACTORS["foreign-student"], qref, settings=settings) is None
        assert await resolve_original(db, _ACTORS["root"], qref, settings=settings) is None
        choices = await find_originals(
            db,
            _ACTORS["student"],
            kind="question",
            source_ref=paper_ref,
            source_ids=(row["sourceId"],),
            source_urls=(_RELATED,),
            terms=("电磁感应",),
            settings=settings,
        )
        assert [v.ref for v in choices] == [qref]
        assert not await find_originals(
            db,
            _ACTORS["student"],
            kind="paper",
            source_urls=(_RELATED + "/",),
            year=2025,
            settings=settings,
        )
        assert not await find_originals(
            db,
            _ACTORS["student"],
            kind="paper",
            source_ids=("other-id",),
            source_urls=(_ORIGIN,),
            settings=settings,
        )
    withdrawn = await _review(client, path, row, action="withdraw", actor="author")
    assert withdrawn.status_code == 200 and withdrawn.json()["withdrawnBy"] == "school-a:author"
    assert withdrawn.json()["approvedBy"] == "school-a:reviewer"
    assert (await _review(client, path, row)).status_code == 409
    assert (await client.get(url, headers=_headers("reviewer"), params=params)).status_code == 404
    async with database.sessions() as db:
        assert await resolve_original(db, _ACTORS["student"], qref, settings=settings) is None
        assert not await find_originals(
            db, _ACTORS["student"], kind="paper", source_ref=paper_ref, settings=settings
        )


async def test_permissions_and_explicit_display_rights(env: tuple[AsyncClient, Database, Settings]) -> None:
    client, database, settings = env
    own = await _source(client, "school-only")
    wide = await _source(client, "platform", actor="root")
    assert (await client.get(own)).status_code == 401
    assert (await client.get(own, headers=_headers("foreign"))).status_code == 404
    assert (await client.get(own, headers=_headers("root"))).status_code == 404
    assert (await _import(client, wide, actor="reviewer")).status_code == 404
    assert (await _import(client, own, actor="student")).status_code == 403
    assert (
        await client.post(own, headers={**_headers("author"), "origin": "https://example.net"})
    ).status_code == 403
    assert (
        await client.post(own, headers={**_headers("author"), "authorization": "Bearer test"})
    ).status_code == 403
    text_only = _manifest(display={"text": True, "figures": False, "pdf": False})
    school = await _import(client, own, manifest=text_only)
    assert school.status_code == 201, school.text
    school_row = school.json()
    assert (await _review(client, own, school_row, actor="foreign")).status_code == 404
    assert (await _review(client, own, school_row, actor="foreign", action="withdraw")).status_code == 404
    assert (await _review(client, own, school_row)).status_code == 200
    paper_only = _manifest(display={"text": False, "figures": False, "pdf": True})
    platform = await _import(client, wide, actor="root", manifest=paper_only)
    assert platform.status_code == 201, platform.text
    platform_row = platform.json()
    assert (await _review(client, wide, platform_row, actor="root")).status_code == 200
    async with database.sessions() as db:
        view = await resolve_original(db, _ACTORS["student"], _ref(school_row, 1), settings=settings)
        assert view is not None and file_spec(view, "paper") is None
        assert await resolve_original(db, _ACTORS["student"], _ref(school_row, 2), settings=settings) is None
        assert await resolve_original(db, _ACTORS["student"], _ref(school_row), settings=settings) is None
        assert (
            await resolve_original(db, _ACTORS["student"], _ref(platform_row, 1), settings=settings) is None
        )
        assert (
            await resolve_original(db, _ACTORS["foreign-student"], _ref(platform_row), settings=settings)
            is not None
        )
        assert await resolve_original(db, _ACTORS["root"], _ref(platform_row), settings=settings) is not None


async def test_bad_uploads_and_asset_changes_fail_closed(
    env: tuple[AsyncClient, Database, Settings],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, database, settings = env
    path = await _source(client, "bad-files")
    extra = _manifest()
    extra["questions"][0]["answer"] = "Not admitted"
    markup = _manifest()
    markup["questions"][0]["stem"] = "<svg></svg>"
    abnormal_url = {**_manifest(), "originUrl": "https://user:pass@example.org/paper"}
    expired = {**_manifest(), "expiresAt": "2020-01-01T00:00:00Z"}
    required = _manifest()
    required["questions"][1]["figures"] = []
    for changes in (
        {"manifest": extra},
        {"manifest": markup},
        {"manifest": abnormal_url},
        {"manifest": required},
        {"figures": []},
        {"figures": [("回路.png", _png()), ("extra.png", _png())]},
        {"figures": [("回路.png", b"<svg/>")]},
        {"figures": [("回路.png", _png() + b"<html>")]},
        {"pdf_name": "../paper.pdf"},
        {"pdf": b"%PDF-fake"},
        {"pdf": _pdf(pages=1)},
        {"pdf": _pdf(pages=61)},
        {"pdf": _pdf(javascript=True)},
    ):
        response = await _import(client, path, **changes)
        assert response.status_code == 400, (changes.keys(), response.text)
    assert (await _import(client, path, manifest=expired)).status_code == 409
    with monkeypatch.context() as patch:
        patch.setattr(originals, "_MAX_UPLOAD_BYTES", 512)
        assert (await _import(client, path)).status_code == 413
    assert (await client.get(path, headers=_headers("reviewer"))).json() == []

    imported = await _import(client, path)
    assert imported.status_code == 201, imported.text
    row = imported.json()
    for expected in (_png(), _pdf()):
        digest = hashlib.sha256(expected).hexdigest()
        blob = settings.blob_storage_dir / "paper-originals" / digest[:2] / digest
        blob.unlink()
        assert (await _review(client, path, row)).status_code == 409
        blob.write_bytes(expected)
    assert (await _review(client, path, row)).status_code == 200
    original = _png()
    digest = hashlib.sha256(original).hexdigest()
    file = settings.blob_storage_dir / "paper-originals" / digest[:2] / digest
    file.write_bytes(original[:10] + bytes([original[10] ^ 1]) + original[11:])
    async with database.sessions() as db:
        assert await resolve_original(db, _ACTORS["student"], _ref(row, 2), settings=settings) is None
        metadata = await resolve_original(
            db, _ACTORS["student"], _ref(row, 2), settings=settings, verify_assets=False
        )
        assert metadata is not None
        spec = file_spec(metadata, "fig-2-1")
        assert spec is not None and await read_original_asset(settings, spec) is None
    response = await client.get(
        f"{path}/1/review/files/fig-2-1", headers=_headers("reviewer"), params={"digest": row["digest"]}
    )
    assert response.status_code == 404


async def test_atomic_replacement_immutable_manifest_and_expiry(
    env: tuple[AsyncClient, Database, Settings],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, database, settings = env
    path = await _source(client, "versions")
    imports = await asyncio.gather(_import(client, path), _import(client, path))
    assert [response.status_code for response in imports] == [201, 201]
    old, new = sorted((response.json() for response in imports), key=lambda row: row["revision"])
    assert [old["revision"], new["revision"]] == [1, 2] and old["digest"] != new["digest"]
    assert (await _review(client, path, old)).status_code == 200
    expiry = datetime.now(UTC) + timedelta(days=1)
    third = await _import(client, path, manifest={**_manifest(), "expiresAt": expiry.isoformat()})
    assert third.status_code == 201, third.text
    current = third.json()
    responses = await asyncio.gather(_review(client, path, current), _review(client, path, current))
    assert sorted(response.status_code for response in responses) == [200, 409]
    assert (await _review(client, path, new)).status_code == 409
    history = (await client.get(path, headers=_headers("reviewer"))).json()
    assert [row["status"] for row in history] == ["approved", "pending", "withdrawn"]
    async with database.sessions() as db:
        with pytest.raises(DBAPIError, match="immutable original exam revision"):
            async with db.begin():
                await db.execute(
                    update(PaperOriginalRevision)
                    .where(
                        PaperOriginalRevision.source_id == current["sourceId"],
                        PaperOriginalRevision.revision == 3,
                    )
                    .values(manifest_json={})
                )
        assert await resolve_original(db, _ACTORS["student"], _ref(old), settings=settings) is None
        assert await resolve_original(db, _ACTORS["student"], _ref(current), settings=settings) is not None

    class _Later(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> datetime:
            return (expiry + timedelta(seconds=1)).astimezone(tz)

    monkeypatch.setattr(originals, "datetime", _Later)
    async with database.sessions() as db:
        assert await resolve_original(db, _ACTORS["student"], _ref(current), settings=settings) is None
        assert not await find_originals(db, _ACTORS["student"], kind="paper", year=2025, settings=settings)
    assert (await _review(client, path, current, action="withdraw")).status_code == 200


async def test_locked_resolution_serializes_withdrawal(
    env: tuple[AsyncClient, Database, Settings],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, database, settings = env
    path = await _source(client, "lock")
    imported = await _import(client, path)
    assert imported.status_code == 201, imported.text
    row = imported.json()
    assert (await _review(client, path, row)).status_code == 200
    ref = _ref(row)
    lock_source = originals._lock_source
    writer_waiting = asyncio.Event()

    async def observe(db: AsyncSession, *clauses: ColumnElement[bool], read: bool) -> PaperSource | None:
        if not read:
            writer_waiting.set()
        return await lock_source(db, *clauses, read=read)

    monkeypatch.setattr(originals, "_lock_source", observe)
    async with database.sessions() as db:
        async with db.begin():
            assert await resolve_original(db, _ACTORS["student"], ref, lock=True, settings=settings)
            withdrawal = asyncio.create_task(_review(client, path, row, action="withdraw"))
            await asyncio.wait_for(writer_waiting.wait(), timeout=2)
            assert not withdrawal.done()
        assert (await asyncio.wait_for(withdrawal, timeout=2)).status_code == 200
        assert await resolve_original(db, _ACTORS["student"], ref, settings=settings) is None


def test_migration_postgresql_ddl_renders_offline() -> None:
    ddl = StringIO()
    context = MigrationContext.configure(
        dialect_name="postgresql", opts={"as_sql": True, "output_buffer": ddl}
    )
    with Operations.context(context):
        runpy.run_path(str(_MIGRATION))["upgrade"]()
    sql = ddl.getvalue()
    assert "REFERENCES physicsos_product.paper_sources (id) ON DELETE RESTRICT" in sql
    assert "CREATE UNIQUE INDEX uq_paper_original_revisions_current" in sql
    assert "WHERE status = 'approved'" in sql
    assert "CREATE TRIGGER reject_paper_original_rewrite" in sql


def test_original_ref_contract() -> None:
    payload = {
        "schema": "exam-original/1",
        "sourceId": "src_1",
        "revision": 1,
        "digest": "1" * 64,
        "kind": "paper",
    }
    assert (
        OriginalRef.model_validate(payload).model_dump(mode="json", by_alias=True, exclude_none=True)
        == payload
    )
    for change in ({"kind": "question"}, {"questionNo": 1}, {"revision": "1"}, {"digest": "A" * 64}):
        with pytest.raises(ValidationError):
            OriginalRef.model_validate({**payload, **change})
