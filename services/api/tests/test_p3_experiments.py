from __future__ import annotations

import base64
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.db.base import Base
from physicsos_api.experiments import models as _exp_models  # noqa: F401
from physicsos_api.experiments.catalog import build_experiment_template_zip
from physicsos_api.schemas import Actor


class _SwitchableAuth:
    def __init__(self, actor: Actor) -> None:
        self.actor = actor

    async def resolve(self, _request: Any) -> Actor:
        return self.actor

    async def is_owner_active(self, _actor: Actor) -> bool:
        return True

    async def close(self) -> None:
        return None


@pytest.fixture
def p3_client(tmp_path: Path):
    db_file = tmp_path / "p3.db"
    dsn = f"sqlite+aiosqlite:///{db_file}"
    settings = Settings(
        environment="test",
        database_url=SecretStr(dsn),
        model_pool_secret=SecretStr("test-pool-secret-for-p3-0123456789"),
        blob_storage_dir=tmp_path / "blobs",
        trusted_hosts=("testserver", "localhost"),
    )
    engine = create_async_engine(
        dsn,
        execution_options={
            "schema_translate_map": {
                "physicsos_product": None,
                "physicsos_migration": None,
                "physicsos": None,
            }
        },
    )
    database = Database(settings, engine=engine)
    admin = Actor(
        account_id="acc-admin",
        owner_key="school-1:admin",
        school_id="school-1",
        username="admin",
        role="SUPER_ADMIN",
    )
    auth = _SwitchableAuth(admin)
    app = create_app(settings, database=database, auth_provider=auth)

    async def _init_tables() -> None:
        async with database.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(
                text(
                    """
                    CREATE TABLE IF NOT EXISTS physicsos_visual_materials (
                        id TEXT PRIMARY KEY, owner_key TEXT NOT NULL, school_id TEXT NOT NULL,
                        operation_id TEXT NOT NULL, revision INTEGER NOT NULL, sha256 TEXT NOT NULL,
                        byte_length INTEGER NOT NULL, media_type TEXT NOT NULL, width INTEGER NOT NULL,
                        height INTEGER NOT NULL, kind TEXT NOT NULL, theme TEXT NOT NULL,
                        purpose TEXT NOT NULL, style TEXT, tags TEXT NOT NULL, model TEXT NOT NULL,
                        lifecycle TEXT NOT NULL, visibility TEXT NOT NULL,
                        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
                    )
                    """
                )
            )
            await conn.execute(
                text(
                    """
                    CREATE TABLE IF NOT EXISTS physicsos_visual_material_quotas (
                        scope TEXT NOT NULL, subject TEXT NOT NULL, bytes INTEGER NOT NULL DEFAULT 0,
                        count INTEGER NOT NULL DEFAULT 0, operations INTEGER NOT NULL DEFAULT 0,
                        active_count INTEGER NOT NULL DEFAULT 0, stage_bytes INTEGER NOT NULL DEFAULT 0,
                        PRIMARY KEY (scope, subject)
                    )
                    """
                )
            )

    import asyncio

    asyncio.run(_init_tables())
    with TestClient(app) as client:
        yield client, auth, tmp_path


def test_experiment_catalog_template_upload_review_rollback_and_sandbox_assets(p3_client: Any) -> None:
    client, auth, _tmp = p3_client

    # Public catalog, template ZIP, and developer prompt
    cat = client.get("/physicsos/experiments/catalog")
    assert cat.status_code == 200
    items = cat.json()["items"]
    assert len(items) >= 10
    first_id = items[0]["id"]

    tpl = client.get(f"/physicsos/experiments/{first_id}/template")
    assert tpl.status_code == 200
    assert tpl.headers["content-type"] == "application/zip"

    prompt_md = client.get(f"/physicsos/experiments/{first_id}/developer-prompt")
    assert prompt_md.status_code == 200
    assert first_id in prompt_md.text

    # Student uploads package based on deterministic template
    auth.actor = Actor(
        account_id="acc-stu",
        owner_key="school-1:stu",
        school_id="school-1",
        username="stu",
        role="STUDENT",
    )
    zip_bytes, _, _ = build_experiment_template_zip(first_id)
    up = client.post(
        f"/physicsos/experiments/{first_id}/packages",
        json={
            "zipBase64": base64.b64encode(zip_bytes).decode("ascii"),
            "author": {"name": "物理小达人", "bio": "高二物理社"},
            "note": "首版测试",
        },
    )
    assert up.status_code == 201
    pkg = up.json()["item"]
    assert pkg["status"] == "pending"

    # Author can request private preview
    prev = client.get(f"/physicsos/experiments/packages/{pkg['id']}/preview")
    assert prev.status_code == 200
    assert "/physicsos/experiment-assets/embed/previews/" in prev.json()["entryUrl"]

    # Student cannot review
    forbidden = client.post(
        f"/physicsos/experiments/packages/{pkg['id']}/review",
        json={"action": "approve", "expectedSha256": pkg["sha256"]},
    )
    assert forbidden.status_code == 403

    # SUPER_ADMIN reviews & approves
    auth.actor = Actor(
        account_id="acc-admin",
        owner_key="school-1:admin",
        school_id="school-1",
        username="admin",
        role="SUPER_ADMIN",
    )
    queue = client.get("/physicsos/experiments/review-queue")
    assert queue.status_code == 200
    assert any(i["id"] == pkg["id"] for i in queue.json()["items"])

    approved = client.post(
        f"/physicsos/experiments/packages/{pkg['id']}/review",
        json={"action": "approve", "expectedSha256": pkg["sha256"]},
    )
    assert approved.status_code == 200
    assert approved.json()["item"]["status"] == "approved"

    # Raw HTML without Sec-Fetch-Dest: iframe is refused (sandbox enforcement)
    raw_refused = client.get(f"/physicsos/experiment-assets/packages/{pkg['id']}/dist/index.html")
    assert raw_refused.status_code == 403

    # Embed wrapper returns sandboxed iframe with CSP and trusted MessagePort bridge
    embed = client.get(
        f"/physicsos/experiment-assets/embed/packages/{pkg['id']}/dist/index.html",
        headers={"x-forwarded-proto": "https"},
    )
    assert embed.status_code == 200
    assert 'sandbox="allow-scripts"' in embed.text
    assert 'data-raw-entry="https://testserver/physicsos/experiment-assets/packages/' in embed.text
    assert "experiment/ready" in embed.text and "experiment/connect" in embed.text
    assert "script-src 'sha256-" in embed.headers["content-security-policy"]
    assert "frame-src https://testserver/physicsos/experiment-assets/packages/" in embed.headers[
        "content-security-policy"
    ]

    # Iframe request succeeds with sandbox CSP
    iframe_ok = client.get(
        f"/physicsos/experiment-assets/packages/{pkg['id']}/dist/index.html",
        headers={"sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin"},
    )
    assert iframe_ok.status_code == 200
    assert "sandbox allow-scripts" in iframe_ok.headers["content-security-policy"]

    # Upload second package, approve, then rollback to first
    up2 = client.post(
        f"/physicsos/experiments/{first_id}/packages",
        json={
            "zipBase64": base64.b64encode(zip_bytes).decode("ascii"),
            "author": {"name": "物理小达人"},
        },
    )
    pkg2 = up2.json()["item"]
    client.post(
        f"/physicsos/experiments/packages/{pkg2['id']}/review",
        json={"action": "approve", "expectedSha256": pkg2["sha256"]},
    )
    rb = client.post(
        f"/physicsos/experiments/{first_id}/rollback",
        json={"packageId": pkg["id"], "expectedActiveId": pkg2["id"]},
    )
    assert rb.status_code == 200
    assert rb.json()["item"]["id"] == pkg["id"]


def test_developer_prompts_lifecycle_and_cas(p3_client: Any) -> None:
    client, _auth, _tmp = p3_client
    cur = client.get("/physicsos/developer-prompts/current")
    assert cur.status_code == 200
    assert cur.json()["id"] == "system-default"

    md = client.get("/physicsos/developers/downloads/AGENTS.md")
    assert md.status_code == 200
    assert "physicsos:editable:start" in md.text

    # Save draft -> publish -> verify current updated -> conflict on stale revision
    d = client.post(
        "/physicsos/developer-prompts/admin/draft",
        json={
            "expectedRevision": 0,
            "version": "1.1.0",
            "body": "## 自定义说明\n请保持物理精度。",
            "note": "v1.1",
        },
    )
    assert d.status_code == 200
    assert d.json()["revision"] == 1

    stale = client.post(
        "/physicsos/developer-prompts/admin/publish",
        json={"expectedRevision": 0},
    )
    assert stale.status_code == 409

    pub = client.post(
        "/physicsos/developer-prompts/admin/publish",
        json={"expectedRevision": 1},
    )
    assert pub.status_code == 200
    assert pub.json()["current"]["version"] == "1.1.0"
    ver_id = pub.json()["current"]["id"]

    fetched = client.get(f"/physicsos/developer-prompts/versions/{ver_id}")
    assert fetched.status_code == 200
    assert fetched.json()["version"] == "1.1.0"


def test_generation_channels_hkdf_sealing_and_rbac(p3_client: Any) -> None:
    client, auth, _tmp = p3_client
    st = client.get("/physicsos/model-pool/generation/state")
    assert st.status_code == 200
    assert st.json()["encryptionReady"] is True

    ch = client.post(
        "/physicsos/model-pool/generation/channels",
        json={
            "purpose": "image",
            "api": "openai-images",
            "name": "Lab Image Gen",
            "baseURL": "https://img.example.test/v1",
            "models": [{"id": "gpt-image-1"}],
            "selectedModel": "gpt-image-1",
            "priority": 10,
            "enabled": True,
        },
    )
    assert ch.status_code == 201
    cid = ch.json()["channel"]["id"]

    key_resp = client.post(
        f"/physicsos/model-pool/generation/channels/{cid}/keys",
        json={"key": "synthetic-provider-fixture-4321", "label": "primary", "weight": 100},
    )
    assert key_resp.status_code == 201
    assert key_resp.json()["key"]["keyTail"] == "4321"
    assert "sk-secret" not in key_resp.text

    # Student must be blocked
    auth.actor = Actor(
        account_id="acc-stu",
        owner_key="school-1:stu",
        school_id="school-1",
        username="stu",
        role="STUDENT",
    )
    assert client.get("/physicsos/model-pool/generation/state").status_code == 403


def test_declarative_3d_generation_mechanics_optics_magnetic_and_stale_rejection(p3_client: Any) -> None:
    client, _auth, _tmp = p3_client

    scenes = [
        (
            "mechanics",
            {
                "schemaVersion": "physics-scene/1.0",
                "id": "mech-slope-1",
                "revision": 1,
                "dimension": "3d",
                "metadata": {"title": "斜面滑块运动", "tags": ["mechanics"]},
                "bodies": [{"id": "block-a"}],
            },
        ),
        (
            "optics",
            {
                "schemaVersion": "physics-scene/1.0",
                "id": "optics-lens-1",
                "revision": 2,
                "dimension": "3d",
                "metadata": {"title": "凸透镜成像", "tags": ["optics"]},
                "optics": {"focalLength": 0.1},
            },
        ),
        (
            "magnetic",
            {
                "schemaVersion": "physics-scene/1.0",
                "id": "mag-orbit-1",
                "revision": 3,
                "dimension": "3d",
                "metadata": {"title": "带电粒子在匀强磁场中做圆周运动", "tags": ["magnetic"]},
                "bodies": [{"id": "particle-1", "geometry": {"radius": 0.2}}],
                "fields": [{"kind": "magnetic", "B": 0.5}],
            },
        ),
    ]

    for expected_domain, scene in scenes:
        resp = client.post("/physicsos/question-code/regenerate", json={"scene": scene})
        assert resp.status_code == 200
        body = resp.json()
        assert body["ok"] is True
        assert body["definition"]["domain"] == expected_domain
        assert body["definition"]["renderer"] == "three-webgl"
        assert body["job"]["status"] == "ready"
        assert body["job"]["validation"]["passed"] is True

        # Fetch job, candidate, preview, source, and validate-only endpoint
        job_id = body["job"]["jobId"]
        art_id = body["artifact"]["artifactId"]
        art_sha = body["artifact"]["sha256"]
        assert client.get(f"/physicsos/question-code/jobs/{job_id}").status_code == 200
        assert client.get(f"/physicsos/question-code/jobs/{job_id}/candidate").status_code == 200
        # Stale leaseEpoch must be rejected with 409
        assert (
            client.get(f"/physicsos/question-code/jobs/{job_id}/candidate?leaseEpoch=99").status_code == 409
        )
        assert (
            client.get(f"/physicsos/question-code/artifacts/{art_id}/preview?sha256={art_sha}").status_code
            == 200
        )
        assert (
            client.get(f"/physicsos/question-code/artifacts/{art_id}/source?sha256={art_sha}").status_code
            == 200
        )
        # Non-empty body to /validate must be rejected
        assert (
            client.post(f"/physicsos/question-code/jobs/{job_id}/validate", json={"hack": True}).status_code
            == 400
        )
        reval = client.post(f"/physicsos/question-code/jobs/{job_id}/validate", json={})
        assert reval.status_code == 200
        assert reval.json()["job"]["validation"]["passed"] is True
