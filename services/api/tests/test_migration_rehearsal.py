"""Data rehearsal only; the caller runs Alembic and takes/restores the SQL and blob backups."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
from collections.abc import AsyncIterator
from contextlib import aclosing, asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
import pytest_asyncio
import sqlalchemy as sa
from fastapi import FastAPI, Request
from sqlalchemy.engine import Connection, make_url
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, async_sessionmaker, create_async_engine

from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.schemas import Actor

SCHEMA = "physicsos_product"
ROLE = "physicsos_verify"
OLD = "0008_p7_identity"
HEAD = "0014_agent_memory_store"
ROOT = Path("/rehearsal")
BASELINE = "baseline.json"
SCHOOL = "rehearsal-school"
OWNER = "teacher"
OTHER = "colleague"
SID = "rehearsal-chat"
CHILD = "rehearsal-child"
RID = "rehearsal-run"
REQUEST_ID = "rehearsal-request"
PROMPT = "Explain why a moving object can have zero acceleration."
ANSWER = "Velocity is constant, so acceleration is zero."
GRAPH = "physicsos.tutor.v1"
SCENE = {"id": "rehearsal-scene", "revision": 2, "metadata": {"title": "Uniform motion"}}
ATTACHMENT = "rehearsal-upload"
ATTACHMENT_FILE = "attachments/rehearsal.txt"
ARTIFACT = "qcode_" + "a" * 32
JOB = "rehearsal-legacy-job"
MODEL = "rehearsal-model"
CHANNEL = "rehearsal-main"
KEY = "rehearsal-key"

BUNDLE = {
    "dist/index.html": b"<!doctype html><title>Synthetic rehearsal</title><script src=renderer.js></script>",
    "dist/renderer.js": b"globalThis.syntheticRehearsalArtifact = true;\n",
}
FILES = {
    ATTACHMENT_FILE: b"Synthetic source: mass m = 2 kg; speed v = 3 m/s.\n",
    **{f"question-code/{ARTIFACT}/{name}": data for name, data in BUNDLE.items()},
}

LEGACY_REQUEST = {
    "requestId": REQUEST_ID,
    "sessionId": SID,
    "content": PROMPT,
    "mode": "tutor",
    "sceneId": None,
    "sceneRevision": None,
    "attachments": [],
    "interrupt": False,
    "modelId": None,
    "searchEnabled": False,
    "contextScope": "auto",
    "contextItems": [],
    "autonomyMode": "auto",
    "reasoningEffort": "medium",
    "slashCommand": None,
    "activeSkillIds": [],
    "projectId": None,
}

TABLE_COUNTS = {
    "auth_schools": 1,
    "auth_users": 2,
    "auth_sessions": 2,
    "model_pool_channels": 2,
    "model_pool_keys": 1,
    "agent_sessions": 2,
    "agent_runs": 1,
    "agent_scenes": 1,
    "agent_events": 3,
    "agent_step_receipts": 1,
    "agent_outbox": 3,
    "agent_attachments": 1,
    "question_code_jobs": 1,
    "question_code_artifacts": 1,
}

pytestmark = pytest.mark.skipif(
    os.environ.get("PHYSICSOS_REHEARSAL") != "1", reason="requires a seeded, isolated PostgreSQL rehearsal"
)


class RehearsalError(RuntimeError):
    pass


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise RehearsalError(message)


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _timestamp(value: object) -> str:
    if isinstance(value, datetime) and value.tzinfo is not None:
        return value.astimezone(UTC).isoformat(timespec="microseconds")
    raise TypeError(f"unsupported fixture value type: {type(value).__name__}")


def _canonical(value: object) -> bytes:
    return json.dumps(
        value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":"), default=_timestamp
    ).encode("utf-8")


def _cookie(username: str) -> str:
    return _sha(f"synthetic rehearsal session for {username}".encode())


def _account(username: str) -> dict[str, str]:
    return {"account_id": f"rehearsal-{username}", "owner_key": f"{SCHOOL}:{username}", "school_id": SCHOOL}


def _pool_material() -> str:
    return _sha(b"synthetic rehearsal model pool encryption material")


def _artifact_sha() -> str:
    # The legacy bundle hashes ordered names and bytes, not an archive container.
    return _sha(b"".join(name.encode() + b"\0" + data for name, data in sorted(BUNDLE.items())))


def _legacy_digest(document: Any) -> str:
    _require(
        isinstance(document, dict)
        and set(document) == {"request", "input_sha256"}
        and _canonical(document["request"]) == _canonical(LEGACY_REQUEST)
        and document["input_sha256"] == _sha(_canonical(document["request"])),
        "expected the agreed synthetic request dump and digest from the live-code helper",
    )
    # Seed with the supplied digest, never with a reserialized candidate AgentRequest.
    return document["input_sha256"]


def _checked_url(*, restored: bool) -> sa.URL:
    _require(os.environ.get("PHYSICSOS_REHEARSAL") == "1", "PHYSICSOS_REHEARSAL=1 is required")
    _require(os.environ.get("PHYSICSOS_BACKEND_ENVIRONMENT") == "test", "test environment required")
    _require(
        os.environ.get("PHYSICSOS_REHEARSAL_DIR") == str(ROOT) and ROOT.is_dir() and ROOT.resolve() == ROOT,
        "mount a dedicated, non-symlink /rehearsal directory in the verification container",
    )
    host, name = (
        ("pg-restore", "physicsos_verify_restored") if restored else ("pg", "physicsos_verify_upgrade")
    )
    try:
        url = make_url(os.environ.get("PHYSICSOS_REHEARSAL_DATABASE_URL", ""))
    except (sa.exc.ArgumentError, ValueError):
        raise RehearsalError("a dedicated asyncpg rehearsal URL is required") from None
    _require(
        url.drivername == "postgresql+asyncpg"
        and url.host == host
        and url.port in (None, 5432)
        and url.database == name
        and url.username == ROLE
        and not url.query,
        "the URL must address the dedicated database and role for this rehearsal phase",
    )
    return url


@asynccontextmanager
async def _rehearsal_engine(revision: str, *, restored: bool = False) -> AsyncIterator[AsyncEngine]:
    url = _checked_url(restored=restored)
    engine = create_async_engine(
        url,
        hide_parameters=True,
        connect_args={"timeout": 10, "server_settings": {"statement_timeout": "10000", "timezone": "UTC"}},
    )
    try:
        async with engine.begin() as connection:
            await connection.execute(sa.text("SET TRANSACTION READ ONLY"))
            verified = await connection.scalar(
                sa.text("""
                    SELECT current_database() = :database AND current_user = :role AND session_user = :role
                        AND CAST(current_setting(:version_setting) AS integer) BETWEEN 170000 AND 179999
                        AND pg_get_userbyid(d.datdba) = current_user
                        AND pg_get_userbyid(n.nspowner) = current_user
                        AND NOT EXISTS (
                            SELECT FROM pg_roles r WHERE pg_has_role(current_user, r.oid, :membership)
                            AND (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
                                 OR r.rolreplication OR r.rolbypassrls)
                        )
                        AND NOT EXISTS (
                            SELECT FROM pg_class c WHERE c.relnamespace = n.oid
                            AND CAST(c.relkind AS text) IN (:table_kind, :part_kind)
                            AND pg_get_userbyid(c.relowner) <> current_user
                        )
                        AND EXISTS (SELECT FROM pg_extension WHERE extname = :extension)
                    FROM pg_database d CROSS JOIN pg_namespace n
                    WHERE d.datname = current_database() AND n.nspname = :schema
                """),
                {
                    "database": url.database,
                    "role": ROLE,
                    "schema": SCHEMA,
                    "extension": "vector",
                    "version_setting": "server_version_num",
                    "membership": "MEMBER",
                    "table_kind": "r",
                    "part_kind": "p",
                },
            )
            _require(
                verified is True, "expected the non-admin owner of a scratch PostgreSQL 17 + vector database"
            )
            revisions = (
                await connection.scalars(sa.text("SELECT version_num FROM public.alembic_version_physicsos"))
            ).all()
            _require(revisions == [revision], f"expected exactly one installed revision: {revision}")
        yield engine
    finally:
        await engine.dispose()


def _tables(connection: Connection, *names: str) -> dict[str, sa.Table]:
    metadata = sa.MetaData(schema=SCHEMA)
    return {name: sa.Table(name, metadata, autoload_with=connection, resolve_fks=False) for name in names}


def _snapshot(connection: Connection, expected: dict[str, Any] | None = None) -> dict[str, Any]:
    snapshot = {}
    for name, table in _tables(connection, *TABLE_COUNTS).items():
        primary_key = list(table.primary_key.columns.keys())
        before = expected[name] if expected is not None else None
        columns = before["columns"] if before is not None else sorted(table.c.keys())
        if before is not None:
            _require(primary_key == before["primary_key"], f"primary key changed for {name}")
            _require(set(columns) <= set(table.c.keys()), f"old columns missing from {name}")
        _require(bool(primary_key), f"missing primary key for {name}")
        # JSONB text preserves the distinction between SQL NULL and a stored JSON null.
        selected = [
            sa.cast(column, sa.Text).label(column.name) if isinstance(column.type, sa.JSON) else column
            for column in (table.c[key] for key in columns)
        ]
        rows = connection.execute(sa.select(*selected)).mappings()
        digests = {
            _canonical([row[key] for key in primary_key]).decode(): _sha(_canonical(dict(row)))
            for row in rows
        }
        _require(len(digests) == TABLE_COUNTS[name], f"unexpected row count for {name}")
        if before is not None:
            _require(digests == before["rows"], f"old row or column values changed in {name}")
        snapshot[name] = {"primary_key": primary_key, "columns": columns, "rows": digests}
    return snapshot


def _seed_rows(digest: str) -> dict[str, list[dict[str, Any]]]:
    from physicsos_api.core.crypto import derive_pool_cipher_key, seal_pool_secret

    teacher = _account(OWNER)
    started = datetime(2026, 1, 1, 12, tzinfo=UTC)
    ended = started + timedelta(seconds=3)
    bundle_sha = _artifact_sha()
    scene_sha = _sha(_canonical(SCENE))
    scene_ref = {"id": SCENE["id"], "revision": SCENE["revision"], "sha256": scene_sha}
    events = [
        ("user.message", {"request_id": REQUEST_ID, "content": PROMPT, "attachments": [], "mode": "tutor"}),
        ("run.progress", {"text": "Synthetic verification checkpoint"}),
        ("assistant.message", {"content": ANSWER, "scene": scene_ref}),
    ]
    fake_key = _sha(b"synthetic rehearsal provider key")
    sealed = seal_pool_secret(derive_pool_cipher_key(_pool_material()), fake_key)
    return {
        "auth_schools": [
            {
                "id": SCHOOL,
                "name": "Synthetic Rehearsal School",
                "short_name": "Rehearsal",
                "credential_version": 3,
                "extra_json": {"synthetic": True},
            }
        ],
        "auth_users": [
            {
                "id": _account(name)["account_id"],
                "owner_key": _account(name)["owner_key"],
                "school_id": SCHOOL,
                "username": name,
                "role": "TEACHER",
                "display_name": name.capitalize(),
                "password_hash": "synthetic-disabled-password",
                "credential_version": 2,
            }
            for name in (OWNER, OTHER)
        ],
        "auth_sessions": [
            {
                "token_hash": _sha(_cookie(name).encode()),
                "id": f"rehearsal-auth-{name}",
                "user_id": _account(name)["account_id"],
                "owner_key": _account(name)["owner_key"],
                "school_id": SCHOOL,
                "username": name,
                "credential_version": 2,
                "school_credential_version": 3,
                "remember": True,
                "expires_at": datetime.now(UTC) + timedelta(days=7),
            }
            for name in (OWNER, OTHER)
        ],
        "model_pool_channels": [
            {
                "id": channel,
                "name": channel,
                "base_url": f"https://{channel}.invalid/v1",
                "models_json": [MODEL],
                "enabled": enabled,
                "priority": priority,
                "updated_by": teacher["owner_key"],
            }
            for channel, enabled, priority in ((CHANNEL, True, 5), ("rehearsal-disabled", False, 2))
        ],
        "model_pool_keys": [
            {
                "id": KEY,
                "channel_id": CHANNEL,
                "key_tail": sealed["tail"],
                "sealed_secret_json": sealed,
                "request_count": 12,
                "failure_count": 1,
            }
        ],
        "agent_sessions": [
            {
                **teacher,
                "id": SID,
                "title": "Synthetic old conversation",
                "next_seq": 3,
                "model_id": MODEL,
                "parent_session_id": None,
                "compaction_summary": "Legacy summary",
                "compacted_up_to_seq": 1,
                "created_at": started,
                "updated_at": ended,
            },
            {
                **teacher,
                "id": CHILD,
                "title": "Synthetic old generation session",
                "next_seq": 0,
                "model_id": MODEL,
                "parent_session_id": SID,
                "compaction_summary": None,
                "compacted_up_to_seq": 0,
                "created_at": started,
                "updated_at": ended,
            },
        ],
        "agent_runs": [
            {
                **teacher,
                "id": RID,
                "session_id": SID,
                "request_id": REQUEST_ID,
                "role": "TEACHER",
                "graph_name": GRAPH,
                "input_sha256": digest,
                "status": "completed",
                "cursor": "completed",
                "step_index": 1,
                "lease_epoch": 1,
                "state_json": {
                    "mode": "tutor",
                    "attachment_ids": [],
                    "model_id": MODEL,
                    "context_scope": "auto",
                },
                "workflow_state_json": {"cursor": "completed"},
                "created_at": started,
                "updated_at": ended,
                "completed_at": ended,
            }
        ],
        "agent_scenes": [
            {
                "session_id": SID,
                "scene_id": SCENE["id"],
                "revision": SCENE["revision"],
                "sha256": scene_sha,
                "snapshot": SCENE,
            }
        ],
        "agent_events": [
            {
                "id": f"rehearsal-event-{seq}",
                "run_id": RID,
                "account_id": teacher["account_id"],
                "session_id": SID,
                "seq": seq,
                "event_type": kind,
                "payload": payload,
                "created_at": started + timedelta(seconds=seq),
            }
            for seq, (kind, payload) in enumerate(events, 1)
        ],
        "agent_step_receipts": [
            {
                "id": "rehearsal-step",
                "run_id": RID,
                "step_key": "answer",
                "operation_id": "rehearsal-answer",
                "input_sha256": digest,
                "result": {"content": ANSWER},
                "created_at": ended,
            }
        ],
        "agent_outbox": [
            {
                "id": f"rehearsal-outbox-{seq}",
                "event_id": f"rehearsal-event-{seq}",
                "run_id": RID,
                "message_type": "agent.run.accepted" if seq == 1 else "agent.event.committed",
                "payload": {"session_id": SID, "run_id": RID, "seq": seq},
                "attempts": 1,
                "published_at": ended,
            }
            for seq in range(1, 4)
        ],
        "agent_attachments": [
            {
                **teacher,
                "id": ATTACHMENT,
                "session_id": SID,
                "filename": "rehearsal.txt",
                "media_type": "text/plain",
                "byte_size": len(FILES[ATTACHMENT_FILE]),
                "sha256": _sha(FILES[ATTACHMENT_FILE]),
                "storage_path": str(ROOT / "blobs" / ATTACHMENT_FILE),
                "extracted_text": FILES[ATTACHMENT_FILE].decode().strip(),
            }
        ],
        "question_code_jobs": [
            {
                "id": JOB,
                "owner_session_id": SID,
                "owner_key": teacher["owner_key"],
                "scene_id": SCENE["id"],
                "scene_revision": SCENE["revision"],
                "scene_sha256": scene_sha,
                "status": "ready",
                "result_ref": ARTIFACT,
                "result_sha256": bundle_sha,
                "attempts_json": [{"index": 0, "status": "passed", "candidateSha256": bundle_sha}],
                "declarative_spec_json": {"scene": SCENE},
            }
        ],
        "question_code_artifacts": [
            {
                "id": ARTIFACT,
                "owner_session_id": SID,
                "owner_key": teacher["owner_key"],
                "child_session_id": CHILD,
                "generation_id": JOB,
                "attempt": 1,
                "publication_policy": "browser-v1",
                "scene_id": SCENE["id"],
                "scene_revision": SCENE["revision"],
                "scene_sha256": scene_sha,
                "experiment_id": "uniform-motion",
                "sha256": bundle_sha,
                "title": "Uniform motion",
                "files_json": [
                    {"name": name, "size": len(data), "sha256": _sha(data), "contentType": "text/plain"}
                    for name, data in sorted(BUNDLE.items())
                ],
            }
        ],
    }


def _seed_db(connection: Connection, rows: dict[str, list[dict[str, Any]]]) -> dict[str, Any]:
    tables = _tables(connection, *TABLE_COUNTS)
    _require(rows.keys() == tables.keys(), "fixture table list mismatch")
    for name, table in tables.items():
        _require(
            connection.scalar(sa.select(sa.literal(1)).select_from(table).limit(1)) is None,
            f"refusing to seed nonempty {name}",
        )
    for name, values in rows.items():
        connection.execute(tables[name].insert(), values)
    return _snapshot(connection)


def _blob_checksums() -> dict[str, str]:
    blob_dir = ROOT / "blobs"
    _require(blob_dir.is_dir() and blob_dir.resolve() == blob_dir, "missing rehearsal blob directory")
    result = {}
    for name in sorted(FILES):
        path = blob_dir / name
        _require(path.is_file() and path.resolve() == path, f"missing rehearsal blob: {name}")
        result[name] = _sha(path.read_bytes())
    return result


def _check_seed_paths(request_path: Path) -> None:
    _require(
        request_path.is_relative_to(ROOT)
        and request_path.is_file()
        and request_path.resolve() == request_path,
        "legacy request must be a regular file under /rehearsal",
    )
    target = ROOT / BASELINE
    blob_dir = ROOT / "blobs"
    _require(not target.exists() and not target.is_symlink(), "refusing to overwrite the rehearsal manifest")
    _require(not blob_dir.exists() and not blob_dir.is_symlink(), "refusing to overwrite rehearsal blobs")


def _write_baseline(document: dict[str, Any], snapshot: dict[str, Any]) -> dict[str, Any]:
    blob_dir = ROOT / "blobs"
    blob_dir.mkdir(mode=0o700)
    for name, data in FILES.items():
        path = blob_dir / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as handle:
            handle.write(data)
    baseline = {"revision": OLD, "request": document, "tables": snapshot, "blobs": _blob_checksums()}
    with (ROOT / BASELINE).open("xb") as handle:
        handle.write(_canonical(baseline) + b"\n")
    return baseline


async def _seed(engine: AsyncEngine, request_path: Path) -> None:
    _check_seed_paths(request_path)
    document = json.loads(await asyncio.to_thread(request_path.read_bytes))
    rows = _seed_rows(_legacy_digest(document))
    async with engine.begin() as connection:
        snapshot = await connection.run_sync(_seed_db, rows)
        baseline = await asyncio.to_thread(_write_baseline, document, snapshot)
    _print_summary("seeded", baseline)


async def _audit(engine: AsyncEngine, *, restored: bool = False) -> dict[str, Any]:
    path = ROOT / BASELINE
    _require(path.is_file() and path.resolve() == path, "missing original rehearsal manifest")
    baseline = json.loads(path.read_bytes())
    _require(
        baseline["revision"] == OLD and baseline["tables"].keys() == TABLE_COUNTS.keys(),
        "unexpected rehearsal manifest revision or table list",
    )
    digest = _legacy_digest(baseline["request"])
    _require(
        _blob_checksums() == baseline["blobs"] == {name: _sha(data) for name, data in FILES.items()},
        "rehearsal blob checksum mismatch",
    )
    async with engine.begin() as connection:
        await connection.execute(sa.text("SET TRANSACTION READ ONLY"))
        await connection.run_sync(_snapshot, baseline["tables"])
        runs = (await connection.run_sync(_tables, "agent_runs"))["agent_runs"]
        _require(
            digest == await connection.scalar(sa.select(runs.c.input_sha256).where(runs.c.id == RID)),
            "legacy fingerprint differs from the live-code fixture",
        )
        if restored:

            def has_upgrade_schema(conn: Connection) -> bool:
                inspection = sa.inspect(conn)
                return (
                    inspection.has_table("agent_context_compactions", schema=SCHEMA)
                    or inspection.has_table("conversation_problems", schema=SCHEMA)
                    or any(
                        {column["name"] for column in inspection.get_columns(table, schema=SCHEMA)}
                        != set(record["columns"])
                        for table, record in baseline["tables"].items()
                    )
                )

            _require(
                not await connection.run_sync(has_upgrade_schema), "restored database has post-0008 schema"
            )
    return baseline


def _print_summary(phase: str, baseline: dict[str, Any]) -> None:
    print(
        f"{phase} {OLD}: {sum(TABLE_COUNTS.values())} rows / {len(TABLE_COUNTS)} tables, "
        f"{len(FILES)} blobs; manifest sha256={_sha(_canonical(baseline))}"
    )


async def _run_cli(phase: str, legacy_request: Path | None) -> None:
    async with _rehearsal_engine(OLD, restored=phase == "restored") as engine:
        if phase == "seed":
            if legacy_request is None:
                raise RehearsalError("seed requires --legacy-request")
            await _seed(engine, legacy_request)
        else:
            _print_summary("restored", await _audit(engine, restored=True))


def _main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    phases = parser.add_subparsers(dest="phase", required=True)
    phases.add_parser("seed").add_argument("--legacy-request", type=Path, required=True)
    phases.add_parser("restored")
    arguments = parser.parse_args()
    try:
        asyncio.run(_run_cli(arguments.phase, getattr(arguments, "legacy_request", None)))
    except RehearsalError as error:
        parser.exit(1, f"rehearsal refused: {error}\n")
    except (OSError, ValueError, sa.exc.SQLAlchemyError) as error:
        state = getattr(getattr(error, "orig", None), "sqlstate", None)
        detail = f" (SQLSTATE {state})" if state else ""
        parser.exit(1, f"rehearsal failed: {type(error).__name__}{detail}\n")


@pytest_asyncio.fixture
async def upgraded() -> AsyncIterator[AsyncEngine]:
    async with _rehearsal_engine(HEAD) as engine:
        await _audit(engine)
        yield engine


def _settings() -> Settings:
    from pydantic import SecretStr

    # Bypass environment-sourced application settings; only the checked engine is injected.
    return Settings.model_construct(
        environment="test",
        model_name=MODEL,
        model_pool_secret=SecretStr(_pool_material()),
        blob_storage_dir=ROOT / "blobs",
        in_process_chat_streaming=False,
    )


@asynccontextmanager
async def _rollback_connection(engine: AsyncEngine) -> AsyncIterator[AsyncConnection]:
    async with engine.connect() as connection:
        transaction = await connection.begin()
        try:
            yield connection
        finally:
            await transaction.rollback()


def _rollback_database(connection: AsyncConnection) -> Database:
    # Service transactions use savepoints so they exercise real PG writes and constraints without
    # committing the probe data or retaining any authorization changes in the migrated fixture.
    database = Database(_settings(), engine=connection.engine)
    database.sessions = async_sessionmaker(
        bind=connection, join_transaction_mode="create_savepoint", expire_on_commit=False, autoflush=False
    )
    return database


def _http_headers(username: str) -> dict[str, str]:
    from physicsos_api.identity.provider import SESSION_COOKIE_NAME

    return {"Cookie": f"{SESSION_COOKIE_NAME}={_cookie(username)}", "Origin": "http://testserver"}


def _deny_outbound(_: httpx.Request) -> httpx.Response:
    raise AssertionError("outbound model calls are not part of the data rehearsal")


@asynccontextmanager
async def _api_client(database: Database) -> AsyncIterator[tuple[httpx.AsyncClient, FastAPI]]:
    from physicsos_api.agent.models import ModelGateway
    from physicsos_api.app import create_app
    from physicsos_api.identity.provider import NativeIdentityProvider

    settings = _settings()
    async with httpx.AsyncClient(transport=httpx.MockTransport(_deny_outbound), trust_env=False) as outbound:
        gateway = ModelGateway(settings, http_async_client=outbound)
        app = create_app(
            settings, database=database, auth_provider=NativeIdentityProvider(database), model_gateway=gateway
        )
        # ASGITransport does not invoke lifespan: no bootstrap, model workers, scheduling, or public listener.
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            headers=_http_headers(OWNER),
            trust_env=False,
        ) as client:
            yield client, app


def _actor(username: str) -> Actor:
    return Actor(**_account(username), username=username, role="TEACHER")


@pytest.mark.asyncio
async def test_upgrade_defaults_do_not_grant_capabilities(upgraded: AsyncEngine) -> None:
    from physicsos_api.agent.models import ModelGateway
    from physicsos_api.db.models import AgentAttachment
    from physicsos_api.experiments.models import QuestionCodeArtifact, QuestionCodeJob
    from physicsos_api.ops.models import ModelPoolChannel, ModelPoolKey

    settings = _settings()
    database = Database(settings, engine=upgraded)
    async with database.sessions() as session:
        channels = (await session.scalars(sa.select(ModelPoolChannel))).all()
        assert len(channels) == 2
        for channel in channels:
            assert channel.context_windows_json == channel.model_profiles_json == {}
            assert (channel.route_role, channel.revision) == ("main", 1)
        key = await session.get(ModelPoolKey, KEY)
        assert key is not None and key.key_version == 1
        job = await session.get(QuestionCodeJob, JOB)
        assert job is not None and all(
            getattr(job, field) is None
            for field in (
                "parent_run_id",
                "account_id",
                "school_id",
                "call_key",
                "event_seq",
                "lease_owner",
                "lease_until",
            )
        )
        artifact = await session.get(QuestionCodeArtifact, ARTIFACT)
        assert artifact is not None and artifact.visual_job_id is None
        attachment = await session.get(AgentAttachment, ATTACHMENT)
        assert attachment is not None and attachment.revoked_at is None

    async with httpx.AsyncClient(transport=httpx.MockTransport(_deny_outbound), trust_env=False) as outbound:
        gateway = ModelGateway(settings, http_async_client=outbound)
        assert await gateway.refresh_from_pool(database=database) == 1
        catalog = gateway.list_models()
        assert catalog.default_model == MODEL
        (model,) = catalog.models
        assert model.id == MODEL
        assert not model.supports_tools and not model.supports_vision and not model.stream_usage
        assert model.context_window_tokens is None and model.reasoning_effort_map is None


async def _sse_after(app: FastAPI, seq: int) -> dict[str, Any]:
    from physicsos_api.api.routes import session_events

    # Consume one frame rather than buffering the open SSE stream in ASGITransport.
    async def receive() -> dict[str, Any]:
        await asyncio.Future()
        return {"type": "http.disconnect"}

    request = Request(
        {
            "type": "http",
            "app": app,
            "headers": [
                (name.lower().encode(), value.encode()) for name, value in _http_headers(OWNER).items()
            ],
        },
        receive=receive,
    )
    response = await session_events(SID, request, _actor(OWNER), last_event_id=str(seq))
    async with aclosing(response.body_iterator) as stream:
        assert await asyncio.wait_for(anext(stream), 5) == ": connected\n\n"
        frame = await asyncio.wait_for(anext(stream), 5)
        assert frame.startswith(f"id: {seq + 1}\n")
        return json.loads(frame.split("\ndata: ", 1)[1])


@pytest.mark.asyncio
async def test_legacy_cookie_replay_resume_and_assets(upgraded: AsyncEngine) -> None:
    from physicsos_api.db.repository import RunConflict, RunRepository
    from physicsos_api.schemas import AgentRequest

    database = Database(_settings(), engine=upgraded)
    chat = f"/physicsos/v1/sessions/{SID}"
    run = f"/physicsos/v1/runs/{RID}"
    attachment = f"/physicsos/v1/attachments/{ATTACHMENT}"
    scene = f"{chat}/scenes/{SCENE['id']}?revision={SCENE['revision']}"
    artifact = f"/physicsos/question-code/artifacts/{ARTIFACT}"
    job = f"/physicsos/question-code/jobs/{JOB}"
    other = _http_headers(OTHER)
    async with _api_client(database) as (client, app):
        me = await client.get("/physicsos/auth/me")
        assert me.status_code == 200
        user = me.json()["user"]
        assert (user["id"], user["schoolId"], user["role"]) == (
            _account(OWNER)["account_id"],
            SCHOOL,
            "TEACHER",
        )
        previous = await client.get(run)
        assert previous.status_code == 200 and previous.json()["status"] == "completed"
        for payload in (LEGACY_REQUEST, {**LEGACY_REQUEST, "contextWindowTokens": None, "problemRef": None}):
            replay = await client.post(f"{chat}/runs", json=payload)
            assert replay.status_code == 202
            assert replay.json() == previous.json() and replay.json()["runId"] == RID
        for change in ({"content": "Explain acceleration instead."}, {"problemRef": {"new": True}}):
            conflict = await client.post(f"{chat}/runs", json={**LEGACY_REQUEST, **change})
            assert conflict.status_code == 409
        # The HTTP catalog rejects unsupported windows before admission. Exercise the digest fence directly.
        async with database.sessions() as session:
            with pytest.raises(RunConflict):
                await RunRepository(session).enqueue(
                    _actor(OWNER),
                    AgentRequest.model_validate({**LEGACY_REQUEST, "contextWindowTokens": 8192}),
                    GRAPH,
                )
        resumed = await client.get(f"{chat}/history", params={"after": 1})
        assert resumed.status_code == 200
        assert [(row["seq"], row["eventType"]) for row in resumed.json()] == [
            (2, "run.progress"),
            (3, "assistant.message"),
        ]
        assert resumed.json()[-1]["data"]["content"] == ANSWER
        frame = await _sse_after(app, 2)
        assert (frame["seq"], frame["eventType"], frame["data"]) == (
            3,
            "assistant.message",
            resumed.json()[-1]["data"],
        )
        scene_read = await client.get(scene)
        assert scene_read.status_code == 200
        assert scene_read.json() == {"sha256": _sha(_canonical(SCENE)), "scene": SCENE}
        upload = await client.get(attachment)
        assert upload.status_code == 200 and upload.content == FILES[ATTACHMENT_FILE]
        old_job = await client.get(job)
        assert old_job.status_code == 200
        assert (
            old_job.json()["job"]["status"] == "ready"
            and old_job.json()["job"]["resultSha256"] == _artifact_sha()
        )
        source = await client.get(f"{artifact}/source", params={"sha256": _artifact_sha()})
        assert source.status_code == 200 and source.json()["ref"]["childSessionId"] == CHILD
        assert source.json()["source"]["rendererJs"] == BUNDLE["dist/renderer.js"].decode()
        preview = await client.get(f"{artifact}/preview", params={"sha256": _artifact_sha()})
        assert preview.status_code == 200
        page = await client.get(preview.json()["entryUrl"])
        assert page.status_code == 200 and page.content == BUNDLE["dist/index.html"]
        for target in (
            f"{chat}/history",
            run,
            scene,
            attachment,
            job,
            f"{artifact}/source",
            f"{artifact}/preview",
        ):
            assert (await client.get(target, headers=other)).status_code == 404
        assert (await client.post(f"{chat}/runs", json=LEGACY_REQUEST, headers=other)).status_code == 404

    # Audit on a separate connection without rolling back the replay first: unexpected writes must be visible.
    await _audit(upgraded)


async def _expect_pg_error(connection: AsyncConnection, statement: Any, sqlstate: str) -> None:
    with pytest.raises(sa.exc.DBAPIError) as error:
        async with connection.begin_nested():
            await connection.execute(statement)
    assert getattr(error.value.orig, "sqlstate", None) == sqlstate


@pytest.mark.asyncio
async def test_new_problem_revision_and_source_withdrawal(upgraded: AsyncEngine) -> None:
    from physicsos_api.conversations.problems import load_problem_context

    chat = f"/physicsos/v1/sessions/{SID}"
    attachment = f"/physicsos/v1/attachments/{ATTACHMENT}"
    payload = {
        "requestId": "new-rehearsal-problem",
        "sessionId": SID,
        "content": "New problem: mass m = 2 kg and speed v = 3 m/s. Find the kinetic energy.",
        "attachments": [ATTACHMENT],
        "problemRef": {"new": True},
    }
    async with _rollback_connection(upgraded) as connection:
        database = _rollback_database(connection)
        async with _api_client(database) as (client, _):
            response = await client.post(f"{chat}/runs", json=payload)
            assert response.status_code == 202
            run_id = response.json()["runId"]
            context = await load_problem_context(database, _actor(OWNER), session_id=SID, run_id=run_id)
            assert context is not None and context["revision"] == 1
            assert context["sourceRefs"][0]["sha256"] == _sha(FILES[ATTACHMENT_FILE])
            problem = f"{chat}/problems/{context['problemId']}"
            assert (await client.get(problem)).status_code == 200
            assert (await client.get(problem, headers=_http_headers(OTHER))).status_code == 404
            assert (await client.delete(attachment, headers=_http_headers(OTHER))).status_code == 404

            tables = await connection.run_sync(
                _tables, "conversation_problem_versions", "agent_run_problem_bindings"
            )
            version, binding = tables.values()
            await _expect_pg_error(
                connection,
                version.update()
                .where(
                    version.c.session_id == SID,
                    version.c.problem_id == context["problemId"],
                    version.c.revision == 1,
                )
                .values(stem="must not rewrite a source revision"),
                "P0001",
            )
            await _expect_pg_error(
                connection, binding.update().where(binding.c.run_id == run_id).values(scope="full"), "P0001"
            )
            revised = await client.patch(
                problem, json={"expectedRevision": 1, "correction": "The speed is 4 m/s."}
            )
            assert revised.status_code == 200 and revised.json()["revision"] == 2
            historical = await client.get(f"{problem}/revisions/1")
            assert historical.status_code == 200 and historical.json()["digest"] == context["digest"]

            assert (await client.delete(attachment)).status_code == 204
            assert (await client.get(attachment)).status_code == 404
            assert (await client.get(f"{problem}/revisions/1")).status_code == 404
            assert (await client.post(f"{chat}/runs", json=payload)).status_code == 404
            history = await client.get(f"{chat}/history", params={"after": 3})
            assert history.status_code == 200 and [item["seq"] for item in history.json()] == [4, 5]
            assert all(item["data"] == {"code": "PROBLEM_SOURCE_CHANGED"} for item in history.json())


@pytest.mark.asyncio
async def test_new_visual_call_key_and_lease_fence(upgraded: AsyncEngine) -> None:
    from physicsos_api.core.errors import ApiError
    from physicsos_api.db.repository import RunRepository
    from physicsos_api.generation import visual_jobs
    from physicsos_api.schemas import AgentRequest

    async with _rollback_connection(upgraded) as connection:
        database = _rollback_database(connection)
        actor = _actor(OWNER)
        async with database.sessions() as session:
            repo = RunRepository(session)
            request = AgentRequest(
                request_id="rehearsal-visual-request",
                session_id=CHILD,
                content="Show a cart moving along a straight line.",
            )
            receipt = await repo.enqueue(actor, request, GRAPH)
            parent = await repo.claim_specific_run(receipt.run_id, "rehearsal-chat-worker", lease_seconds=120)
        assert parent is not None
        lease = (parent.lease_owner, parent.lease_epoch)
        inputs = dict(
            session_id=CHILD,
            parent_run_id=receipt.run_id,
            call_key="rehearsal-call",
            brief="Show a uniform-motion demonstration.",
            mode="auto",
            attachment_ids=[],
        )
        job = await visual_jobs.submit_visual_job(database, actor, **inputs, parent_lease=lease)
        assert job["status"] == "queued" and job["eventSeq"] == 2
        assert await visual_jobs.submit_visual_job(database, actor, **inputs, parent_lease=lease) == job
        with pytest.raises(ApiError) as conflict:
            await visual_jobs.submit_visual_job(
                database, actor, **{**inputs, "brief": "Different request."}, parent_lease=lease
            )
        assert (conflict.value.status, conflict.value.code) == (409, "VISUAL_CALL_CONFLICT")
        with pytest.raises(ApiError) as stale:
            await visual_jobs.submit_visual_job(
                database, actor, **inputs, parent_lease=(lease[0], lease[1] - 1)
            )
        assert (stale.value.status, stale.value.code) == (409, "VISUAL_PARENT_LEASE_LOST")
        with pytest.raises(ApiError) as foreign:
            await visual_jobs.get_visual_job(database, _actor(OTHER), job["id"])
        assert foreign.value.status == 404
        async with database.sessions() as session:
            events = await RunRepository(session).events_after(actor, CHILD, 0)
        assert events is not None and [(e.seq, e.event_type) for e in events] == [
            (1, "user.message"),
            (2, "visualization.job"),
        ]

        (jobs,) = (await connection.run_sync(_tables, "question_code_jobs")).values()
        row = dict((await connection.execute(sa.select(jobs).where(jobs.c.id == job["id"]))).mappings().one())
        assert row["scene_id"] is row["scene_revision"] is row["scene_sha256"] is None
        await _expect_pg_error(
            connection, jobs.insert().values({**row, "id": "rehearsal-duplicate-job"}), "23505"
        )
        claim = await visual_jobs.claim_visual_job(database, "rehearsal-author-worker", lease_seconds=120)
        assert claim is not None and claim.job_id == job["id"] and claim.lease_epoch == 1
        owner, live = (
            await connection.execute(
                sa.select(jobs.c.lease_owner, jobs.c.lease_until > sa.func.clock_timestamp()).where(
                    jobs.c.id == job["id"]
                )
            )
        ).one()
        assert (owner, live) == ("rehearsal-author-worker", True)


@pytest.mark.asyncio
async def test_compaction_cache_rejects_invalid_coverage(upgraded: AsyncEngine) -> None:
    async with _rollback_connection(upgraded) as connection:
        (cache,) = (await connection.run_sync(_tables, "agent_context_compactions")).values()
        assert await connection.scalar(sa.select(sa.func.count()).select_from(cache)) == 0
        record = {
            **_account(OWNER),
            "session_id": SID,
            "summary_id": _sha(b"synthetic summary"),
            "policy_version": "synthetic",
            "as_of_seq": 3,
            "covered_through_seq": 1,
            "source_set_digest": _sha(b"synthetic event set"),
            "members": [{"seq": 1, "eventId": "rehearsal-event-1"}],
            "text": "Synthetic context cache",
        }
        for coverage in (0, 3):
            await _expect_pg_error(
                connection, cache.insert().values({**record, "covered_through_seq": coverage}), "23514"
            )
        await _expect_pg_error(
            connection, cache.insert().values({**record, "session_id": "missing-session"}), "23503"
        )
        await connection.execute(cache.insert().values(record))
        await _expect_pg_error(connection, cache.insert().values(record), "23505")
        assert await connection.scalar(sa.select(cache.c.covered_through_seq)) == 1


if __name__ == "__main__":
    _main()
