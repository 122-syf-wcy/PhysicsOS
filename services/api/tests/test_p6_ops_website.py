from __future__ import annotations

import asyncio
import base64
import io
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.db.base import Base
from physicsos_api.ops import models as _ops_models  # noqa: F401
from physicsos_api.ops import notice_website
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


def _make_png_b64() -> str:
    buf = io.BytesIO()
    Image.new("RGB", (4, 4), color=(16, 185, 129)).save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


@pytest.fixture
def p6_client(tmp_path: Path):
    notice_website._ip_hits.clear()
    notice_website._global_hits.clear()
    dsn = f"sqlite+aiosqlite:///{tmp_path / 'p6.db'}"
    settings = Settings(
        environment="test",
        database_url=SecretStr(dsn),
        model_pool_secret=SecretStr("p6-test-model-pool-secret-0123456789"),
        blob_storage_dir=tmp_path / "blobs",
        trusted_hosts=("testserver", "localhost"),
    )
    engine = create_async_engine(
        dsn,
        execution_options={"schema_translate_map": {"physicsos_product": None, "physicsos_migration": None}},
    )
    database = Database(settings, engine=engine)
    super_admin = Actor(
        account_id="acc-sa",
        owner_key="platform:admin",
        school_id="platform",
        username="admin",
        role="SUPER_ADMIN",
    )
    auth = _SwitchAuth(super_admin)
    app = create_app(settings, database=database, auth_provider=auth)

    async def _init() -> None:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

    asyncio.run(_init())
    with TestClient(app) as client:
        yield client, auth, super_admin
    asyncio.run(database.close())


def test_mandatory_official_website_admin_feedback_screenshots_rbac_and_persistence(p6_client: Any) -> None:
    client, auth, super_admin = p6_client

    # 1. Public feedback rejects spoofed non-image bytes (422)
    bad = client.post(
        "/physicsos/notice/public/website-feedback",
        json={
            "kind": "idea",
            "body": "希望官网新增电磁感应互动动画展示！",
            "contact": "private@example.com",
            "images": [
                {
                    "data": base64.b64encode(b"not a real png").decode("ascii"),
                    "mediaType": "image/png",
                    "name": "fake.png",
                }
            ],
        },
    )
    assert bad.status_code == 422

    # 2. Public feedback accepts valid Pillow-verified PNG screenshot (private, NOT publicly exposed)
    good = client.post(
        "/physicsos/notice/public/website-feedback",
        json={
            "kind": "idea",
            "body": "官网三维物理实验非常直观，期待更多光学与磁场演示！",
            "contact": "teacher-secret@school.edu.cn",
            "context": "https://physicsos.dongsiwei.com/",
            "images": [{"data": _make_png_b64(), "mediaType": "image/png", "name": "shot.png"}],
        },
    )
    assert good.status_code == 201
    fb_id = good.json()["id"]
    assert good.json()["images"] == 1

    # 3. Non-SUPER_ADMIN is forbidden from website admin & inbox
    auth.actor = Actor(
        account_id="acc-t",
        owner_key="school-a:teacher",
        school_id="school-a",
        username="teacher",
        role="TEACHER",
    )
    assert client.get("/physicsos/notice/website").status_code == 403
    assert client.get("/physicsos/notice/website-feedback").status_code == 403

    # 4. SUPER_ADMIN lists inbox, views screenshot (with sandbox CSP), replies, and publishes curated content
    auth.actor = super_admin
    inbox = client.get("/physicsos/notice/website-feedback?status=open&offset=0&limit=20")
    assert inbox.status_code == 200 and inbox.json()["total"] == 1
    row = inbox.json()["feedback"][0]
    assert row["id"] == fb_id and row["contact"] == "teacher-secret@school.edu.cn"
    assert len(row["images"]) == 1
    img_resp = client.get(row["images"][0]["url"])
    assert img_resp.status_code == 200
    assert img_resp.headers["content-type"] == "image/png"
    assert "sandbox" in img_resp.headers["content-security-policy"]

    # Cookie-only write check: Authorization header rejected on admin write
    assert (
        client.post(
            f"/physicsos/notice/website-feedback/{fb_id}/reply",
            headers={"Authorization": "Bearer pso_fake"},
            json={"reply": "感谢建议", "status": "answered"},
        ).status_code
        == 403
    )

    rep = client.post(
        f"/physicsos/notice/website-feedback/{fb_id}/reply",
        json={"reply": "感谢建议，已安排排期！", "status": "answered"},
    )
    assert rep.status_code == 200 and rep.json()["feedback"]["status"] == "answered"

    # 5. Save Website Content (featured feedback + contributors + ordering + enabled/disabled + CAS)
    save = client.put(
        "/physicsos/notice/website",
        json={
            "expectedVersion": 0,
            "testimonials": [
                {
                    "id": "t-2",
                    "name": "张老师",
                    "role": "高中物理教师",
                    "quote": "三维物理实验非常直观！",
                    "topic": "光学实验",
                    "color": "#10b981",
                    "order": 2,
                    "enabled": True,
                    "sourceFeedbackId": fb_id,
                },
                {
                    "id": "t-1",
                    "name": "李同学",
                    "role": "高一学生",
                    "quote": "力学推导很清晰。",
                    "topic": "力学",
                    "color": "#38bdf8",
                    "order": 1,
                    "enabled": True,
                },
                {
                    "id": "t-hidden",
                    "name": "草稿",
                    "role": "内部",
                    "quote": "未上架反馈不应出现在公开接口",
                    "topic": "草稿",
                    "color": "#64748b",
                    "order": 0,
                    "enabled": False,
                },
            ],
            "contributors": [
                {
                    "id": "c-1",
                    "name": "Alice",
                    "role": "核心开发者",
                    "project": "凸透镜三维光具座",
                    "description": "高精度薄透镜折射可视化",
                    "url": "https://github.com/example/physicsos",
                    "avatar": "https://physicsos.dongsiwei.com/physicsos/avatars/alice.png",
                    "color": "#0ea5e9",
                    "order": 1,
                    "enabled": True,
                }
            ],
        },
    )
    assert save.status_code == 200 and save.json()["content"]["version"] == 1

    # Stale expectedVersion rejected with 409
    stale = client.put(
        "/physicsos/notice/website",
        json={"expectedVersion": 0, "testimonials": [], "contributors": []},
    )
    assert stale.status_code == 409

    # 6. Public website projection returns ONLY enabled items sorted by order, NEVER private contact/images!
    pub = client.get("/physicsos/notice/public/website")
    assert pub.status_code == 200
    body = pub.json()
    assert [t["id"] for t in body["testimonials"]] == ["t-1", "t-2"]
    assert "t-hidden" not in str(body)
    assert "teacher-secret@school.edu.cn" not in str(body)
    assert len(body["contributors"]) == 1 and body["contributors"][0]["project"] == "凸透镜三维光具座"


def test_model_pool_hkdf_sealing_notices_and_ops_metrics(p6_client: Any) -> None:
    client, _auth, _sa = p6_client

    # Model pool channel + HKDF-sealed key + settings
    ch = client.post(
        "/physicsos/model-pool/channels",
        json={
            "name": "UltraRouter",
            "baseURL": "https://ultrarouter.org",
            "models": ["deepseek-v4.1-flash"],
            "contextWindows": {"deepseek-v4.1-flash": 1_000_000},
        },
    )
    assert ch.status_code == 201
    cid = ch.json()["channel"]["id"]
    assert ch.json()["channel"]["contextWindows"] == {"deepseek-v4.1-flash": 1_000_000}
    invalid_context = client.patch(
        f"/physicsos/model-pool/channels/{cid}",
        json={"contextWindows": {"unknown-model": 1_000_000}},
    )
    assert invalid_context.status_code == 400
    key = client.post(
        f"/physicsos/model-pool/channels/{cid}/keys",
        json={"label": "prod-1", "key": "sk-secret-value-9876", "weight": 100},
    )
    assert key.status_code == 201
    assert key.json()["key"]["keyTail"] == "9876"
    assert "sk-secret-value-9876" not in key.text
    catalog = client.get("/physicsos/v1/models")
    assert catalog.status_code == 200
    assert catalog.json()["models"][0]["contextWindowTokens"] == 1_000_000

    state = client.get("/physicsos/model-pool/state")
    assert state.status_code == 200
    assert state.json()["encryptionReady"] is True
    assert state.json()["stats"]["activeKeys"] == 1

    # Tenant notice + platform notice + ack
    pn = client.put(
        "/physicsos/notice/platform-notice",
        json={"title": "公测升级通知", "body": "已完成 Python 架构升级", "enabled": True},
    )
    assert pn.status_code == 200 and pn.json()["notice"]["version"] == 1
    ack = client.post("/physicsos/notice/platform-notice/ack", json={"version": 1})
    assert ack.status_code == 200 and ack.json()["acknowledgedVersion"] == 1

    # Ops metrics
    ops = client.get("/physicsos/ops/metrics")
    assert ops.status_code == 200
    assert ops.json()["health"]["postgres"]["ok"] is True
