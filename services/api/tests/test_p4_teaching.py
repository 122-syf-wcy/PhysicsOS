from __future__ import annotations

import base64
import hashlib
import json
import uuid
from io import BytesIO
from pathlib import Path
from typing import Any
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.db.base import Base
from physicsos_api.identity.models import AuthSchool, AuthUser
from physicsos_api.schemas import Actor
from physicsos_api.teaching import models as _teaching_models  # noqa: F401


class _SwitchAuth:
    def __init__(self, actor: Actor) -> None:
        self.actor = actor

    async def resolve(self, _request: Any) -> Actor:
        return self.actor

    async def is_owner_active(self, _actor: Actor) -> bool:
        return True

    async def close(self) -> None:
        return None


def _owner_hdr(actor: Actor) -> str:
    return quote(json.dumps({"schoolId": actor.school_id, "username": actor.username}))


@pytest.fixture
def p4_client(tmp_path: Path):
    dsn = f"sqlite+aiosqlite:///{tmp_path / 'p4.db'}"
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
        account_id="acc-t1",
        owner_key="school-a:teacher1",
        school_id="school-a",
        username="teacher1",
        role="SCHOOL_ADMIN",
    )
    auth = _SwitchAuth(teacher)
    app = create_app(settings, database=database, auth_provider=auth)

    async def _init() -> None:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with database.sessions.begin() as session:
            session.add(AuthSchool(id=teacher.school_id, name="P4 test school"))
            session.add(AuthUser(id=teacher.account_id, owner_key=teacher.owner_key, school_id=teacher.school_id,
                                 username=teacher.username, display_name="P4 test teacher",
                                 role=teacher.role, password_hash="unused-for-this-fixture"))

    import asyncio

    asyncio.run(_init())
    with TestClient(app) as client:
        yield client, auth, teacher
    asyncio.run(database.close())


def test_learning_attempts_scenes_product_state_tombstones_and_owner_fencing(p4_client: Any) -> None:
    client, auth, teacher = p4_client
    hdr = {"x-physicsos-learning-owner": _owner_hdr(teacher)}

    cap = client.get("/physicsos/learning/capabilities", headers=hdr)
    assert cap.status_code == 200 and cap.json()["lifecycleBridge"] is True

    # Owner header mismatch fails closed (409)
    wrong_hdr = {
        "x-physicsos-learning-owner": quote(json.dumps({"schoolId": "school-a", "username": "other"}))
    }
    assert client.get("/physicsos/learning/attempts", headers=wrong_hdr).status_code == 409

    # Attempts & Scenes roundtrip
    att = client.put(
        "/physicsos/learning/attempts/att-1",
        headers=hdr,
        json={
            "id": "att-1",
            "questionId": "q1",
            "questionTitle": "凸透镜成像",
            "selfCheckId": "sc1",
            "prompt": "u > 2f 成像性质",
            "answerId": "a1",
            "answerLabel": "倒立缩小实像",
            "correct": True,
            "knowledge": ["光学", "凸透镜"],
            "at": "2026-11-24T10:00:00Z",
        },
    )
    assert att.status_code == 200
    assert len(client.get("/physicsos/learning/attempts", headers=hdr).json()["items"]) == 1

    sc = client.put(
        "/physicsos/learning/scenes/sc-1",
        headers=hdr,
        json={
            "sceneId": "sc-1",
            "title": "凸透镜实验",
            "domain": "optics",
            "kind": "experiment",
            "scene": {"schemaVersion": "physics-scene/1.0", "id": "sc-1", "revision": 1, "dimension": "3d"},
        },
    )
    assert sc.status_code == 200

    # Personal product state lifecycle: live -> archived -> deleted -> restore (back to archived!)
    r1 = client.post(
        "/physicsos/learning/product-state/recent-scenes/sc-1",
        headers=hdr,
        json={"action": "archive", "expectedGeneration": 0, "expectedVersion": 0, "operationId": "op-1"},
    )
    assert r1.status_code == 200 and r1.json()["state"]["recentState"] == "archived"

    # Offline draft fencing: stale version rejected with 409 + current state
    stale = client.post(
        "/physicsos/learning/product-state/recent-scenes/sc-1",
        headers=hdr,
        json={"action": "delete", "expectedGeneration": 0, "expectedVersion": 0, "operationId": "op-stale"},
    )
    assert stale.status_code == 409

    # Delete increments generation and remembers restoreState='archived'
    r2 = client.post(
        "/physicsos/learning/product-state/recent-scenes/sc-1",
        headers=hdr,
        json={"action": "delete", "expectedGeneration": 0, "expectedVersion": 1, "operationId": "op-2"},
    )
    assert r2.status_code == 200
    assert r2.json()["state"]["recentState"] == "deleted"
    assert r2.json()["state"]["recentGeneration"] == 1

    # Restore brings it back to 'archived' and bumps generation to 2
    r3 = client.post(
        "/physicsos/learning/product-state/recent-scenes/sc-1",
        headers=hdr,
        json={"action": "restore", "expectedGeneration": 1, "expectedVersion": 2, "operationId": "op-3"},
    )
    assert r3.status_code == 200
    assert r3.json()["state"]["recentState"] == "archived"
    assert r3.json()["state"]["recentGeneration"] == 2


def test_canvas_and_whiteboard_cas_tombstones_and_idempotency(p4_client: Any) -> None:
    client, _auth, teacher = p4_client
    hdr = {"x-physicsos-canvas-owner": _owner_hdr(teacher)}

    # Resource policy and empty/paginated change feed follow strict Workbench v1 contracts.
    policy = client.get("/physicsos/learning/canvases/policy", headers=hdr)
    assert policy.status_code == 200 and policy.json()["schemaVersion"] == 1
    assert policy.json()["limits"]["maxBytes"] == 64 * 1024 * 1024
    empty = client.get("/physicsos/learning/canvases/changes", headers=hdr)
    assert empty.status_code == 200 and empty.json() == {"changes": [], "cursor": 0, "hasMore": False}

    # Canvas object upload + create + commit + archive/delete/restore.
    manifest = {
        "schemaVersion": 1,
        "id": "cnv-1",
        "title": "力学画布",
        "createdAt": "2026-11-24T10:00:00Z",
        "updatedAt": "2026-11-24T10:00:00Z",
        "viewport": {"x": 0, "y": 0, "zoom": 1},
        "nodes": [],
        "edges": [],
        "instances": [],
        "snapshots": [],
        "comparisons": [],
    }
    blob = json.dumps(manifest, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    digest = hashlib.sha256(blob).hexdigest()
    up = client.put(
        f"/physicsos/learning/canvases/cnv-1/objects/{digest}",
        headers={**hdr, "x-physicsos-object-kind": "manifest"},
        content=blob,
    )
    assert up.status_code == 200
    assert up.json() == {
        "digest": digest,
        "kind": "manifest",
        "bytes": len(blob),
        "byteLength": len(blob),
        "existed": False,
    }
    assert client.get(f"/physicsos/learning/canvases/cnv-1/objects/{digest}", headers=hdr).content == blob

    cr = client.post(
        "/physicsos/learning/canvases",
        headers=hdr,
        json={"id": "cnv-1", "title": "力学画布", "manifestDigest": digest, "mutationId": "m-create"},
    )
    assert cr.status_code == 201 and cr.json()["replayed"] is False
    assert cr.json()["manifest"] == manifest
    assert client.get("/physicsos/learning/canvases/cnv-1", headers=hdr).json()["manifest"] == manifest
    change = client.get("/physicsos/learning/canvases/changes", headers=hdr).json()
    assert change["cursor"] == 1 and change["hasMore"] is False
    assert change["changes"][0]["seq"] == change["changes"][0]["head"]["changeSeq"] == 1
    assert change["changes"][0]["operation"] == "create"
    assert change["changes"][0]["mutationId"] == "m-create"
    # Replay same mutationId returns 200 + replayed=True
    cr_replay = client.post(
        "/physicsos/learning/canvases",
        headers=hdr,
        json={"id": "cnv-1", "title": "力学画布", "manifestDigest": digest, "mutationId": "m-create"},
    )
    assert cr_replay.status_code == 200 and cr_replay.json()["replayed"] is True
    assert cr_replay.json()["manifest"] == manifest

    copied_canvas = client.post(
        "/physicsos/learning/canvases/cnv-1/copy",
        headers=hdr,
        json={"targetId": "cnv-copy", "title": "力学画布副本", "mutationId": "m-copy"},
    )
    assert copied_canvas.status_code == 201
    assert copied_canvas.json()["manifest"]["id"] == "cnv-copy"
    assert copied_canvas.json()["manifest"]["title"] == "力学画布副本"
    first_page = client.get("/physicsos/learning/canvases/changes?limit=1", headers=hdr).json()
    assert first_page["cursor"] == 1 and first_page["hasMore"] is True
    second_page = client.get(
        f"/physicsos/learning/canvases/changes?cursor={first_page['cursor']}&limit=1", headers=hdr
    ).json()
    assert second_page["cursor"] == 2 and second_page["hasMore"] is False
    assert second_page["changes"][0]["operation"] == "copy"
    assert second_page["changes"][0]["mutationId"] == "m-copy"

    # Delete then verify commit fails closed (410) until restored
    dl = client.request(
        "DELETE",
        "/physicsos/learning/canvases/cnv-1",
        headers=hdr,
        json={"expectedVersion": 1, "expectedGeneration": 1, "mutationId": "m-del"},
    )
    assert dl.status_code == 200 and dl.json()["head"]["generation"] == 2
    blocked = client.post(
        "/physicsos/learning/canvases/cnv-1/commit",
        headers=hdr,
        json={"expectedVersion": 2, "expectedGeneration": 2, "manifestDigest": digest, "mutationId": "m-blk"},
    )
    assert blocked.status_code == 410

    rs = client.post(
        "/physicsos/learning/canvases/cnv-1/restore",
        headers=hdr,
        json={"expectedVersion": 2, "expectedGeneration": 2, "mutationId": "m-res"},
    )
    assert rs.status_code == 200 and rs.json()["head"]["generation"] == 3

    # Whiteboard create/read/save/copy and image responses match the strict client parsers.
    wb = client.post(
        "/physicsos/whiteboards",
        headers=hdr,
        json={"id": "wb-1", "title": "黑板1", "operationId": "wop-1"},
    )
    assert wb.status_code == 200
    record = wb.json()
    assert set(record) == {"document", "revision", "generation", "updatedAt"}
    assert record["document"] == {
        "schemaVersion": 1,
        "id": "wb-1",
        "title": "黑板1",
        "scene": {"elements": [], "appState": {"scrollX": 0, "scrollY": 0, "zoom": {"value": 1}}},
        "sourceImages": [],
        "appliedGenerationIds": [],
    }
    assert (
        client.post(
            "/physicsos/whiteboards",
            headers=hdr,
            json={"id": "wb-1", "title": "黑板1", "operationId": "wop-1"},
        ).json()
        == record
    )
    assert client.get("/physicsos/whiteboards/wb-1", headers=hdr).json() == record
    assert client.get("/physicsos/whiteboards", headers=hdr).json()[0]["id"] == "wb-1"
    assert (
        client.put(
            "/physicsos/whiteboards/wb-1",
            headers=hdr,
            json={"expectedRevision": 99, "expectedGeneration": 1, "operationId": "wop-bad", "title": "冲突"},
        ).status_code
        == 409
    )
    saved_doc = {**record["document"], "title": "黑板1·修改"}
    saved = client.put(
        "/physicsos/whiteboards/wb-1",
        headers=hdr,
        json={
            "expectedRevision": 1,
            "expectedGeneration": 1,
            "operationId": "wop-save",
            "document": saved_doc,
        },
    )
    assert (
        saved.status_code == 200 and saved.json()["document"] == saved_doc and saved.json()["revision"] == 2
    )
    copied = client.post(
        "/physicsos/whiteboards/wb-1/copy", headers=hdr, json={"targetId": "wb-2", "title": "黑板副本"}
    )
    assert copied.status_code == 200 and copied.json()["document"]["id"] == "wb-2"
    assert copied.json()["document"]["title"] == "黑板副本"

    png = BytesIO()
    Image.new("RGB", (3, 2), "white").save(png, format="PNG")
    image = client.post(
        "/physicsos/whiteboards/wb-1/images",
        headers=hdr,
        json={"mimeType": "image/png", "base64": base64.b64encode(png.getvalue()).decode("ascii")},
    )
    assert image.status_code == 200
    assert image.json()["width"] == 3 and image.json()["height"] == 2
    assert image.json()["viewBox"] == {"x": 0, "y": 0, "width": 3, "height": 2}
    image_read = client.get(f"/physicsos/whiteboards/wb-1/images/{image.json()['id']}", headers=hdr)
    assert image_read.json()["source"] == image.json()

    job = client.post(
        "/physicsos/whiteboards/wb-1/generations",
        headers=hdr,
        json={
            "imageId": image.json()["id"],
            "expectedRevision": 2,
            "expectedGeneration": 1,
            "operationId": "wop-gen",
        },
    )
    assert job.status_code == 200
    assert job.json()["status"] == "error" and "createdAt" not in job.json()
    assert (
        client.get(f"/physicsos/whiteboards/wb-1/generations/{job.json()['id']}", headers=hdr).json()
        == job.json()
    )


@pytest.mark.parametrize(
    ("path", "counter", "id_key"),
    [
        ("/physicsos/learning/canvases", "version", "mutationId"),
        ("/physicsos/whiteboards", "revision", "operationId"),
    ],
)
def test_archive_fences_old_editor_writes_and_replays_receipts(
    p4_client: Any, path: str, counter: str, id_key: str,
) -> None:
    client, _auth, teacher = p4_client
    headers = {"x-physicsos-canvas-owner": _owner_hdr(teacher)}
    canvas = counter == "version"
    expected_counter = f"expected{counter.title()}"
    resource = f"{path}/archive-epoch"
    create = client.post(
        path, headers=headers, json={"id": "archive-epoch", "title": "Draft", id_key: "create"},
    )
    assert create.status_code == (201 if canvas else 200)
    initial = client.get(resource, headers=headers).json()["manifest" if canvas else "document"]

    for generation, action in enumerate(("archive", "unarchive"), start=1):
        body = {expected_counter: generation, "expectedGeneration": generation, id_key: action}
        result = client.post(f"{resource}/{action}", headers=headers, json=body)
        assert result.status_code == 200
        payload = result.json()
        head = payload["head"] if canvas else payload
        assert head[counter] == head["generation"] == generation + 1
        assert ("archivedAt" in head) == (action == "archive")
        retry = client.post(f"{resource}/{action}", headers=headers, json=body)
        assert retry.status_code == 200
        assert retry.json() == ({**payload, "replayed": True} if canvas else payload)

    reopened = client.get(resource, headers=headers).json()
    assert reopened["manifest" if canvas else "document"] == initial
    edit_url = f"{resource}/rename" if canvas else resource
    edit_method = "POST" if canvas else "PUT"
    edit = {expected_counter: 3, "expectedGeneration": 1, id_key: "edit", "title": "Edited"}
    assert client.request(edit_method, edit_url, headers=headers, json=edit).status_code == 409
    saved = client.request(edit_method, edit_url, headers=headers, json={**edit, "expectedGeneration": 3})
    assert saved.status_code == 200
    head = saved.json()["head"] if canvas else saved.json()
    assert head[counter] == 4 and head["generation"] == 3


def test_courseware_iframe_isolation_usage_activity_and_experiment_runs(p4_client: Any) -> None:
    client, _auth, teacher = p4_client
    cw_hdr = {
        "x-physicsos-canvas-owner": _owner_hdr(teacher),
        "x-physicsos-courseware-capability": "courseware-v1",
    }

    cap = client.get("/physicsos/courseware/capabilities", headers=cw_hdr)
    assert cap.status_code == 200
    cap_body = cap.json()
    assert cap_body["capability"] == "courseware-v1"
    assert cap_body["schemaVersion"] == 1
    assert cap_body["canImport"] is True and cap_body["canTeach"] is True
    assert cap_body["limits"]["maxFileBytes"] == 16 * 1024 * 1024
    assert cap_body["limits"]["maxCoverBytes"] == 2 * 1024 * 1024

    html_doc = b"<!doctype html><html><body><section data-slide-id='s1'>Wave</section></body></html>"
    imp = client.post(
        "/physicsos/courseware",
        headers=cw_hdr,
        json={
            "title": "机械波课件",
            "description": "高二物理",
            "operationId": "cw-1",
            "htmlBase64": base64.b64encode(html_doc).decode("ascii"),
        },
    )
    assert imp.status_code == 200
    rec = imp.json()
    deck = rec["deck"]
    deck_id = deck["id"]
    ver_id = deck["activeVersionId"]
    assert deck["canManage"] is True and deck["canTeach"] is True

    # Issue 43-char capability ticket & verify strict Fetch Metadata iframe isolation
    tkt = client.post(f"/physicsos/courseware/{deck_id}/tickets", headers=cw_hdr, json={"versionId": ver_id})
    assert tkt.status_code == 200
    tkt_body = tkt.json()
    embed_url = tkt_body["wrapperUrl"]
    assert tkt_body["nonce"] and tkt_body["presentation"]["slideIds"] == ["slide-1"]
    assert tkt_body["presentation"]["mode"] == "document"
    token = embed_url.rsplit("/", 1)[-1]
    assert len(token) == 43

    # Wrapper serves sandboxed iframe + strict CSP
    wrap = client.get(embed_url)
    assert wrap.status_code == 200
    assert "sandbox=''" in wrap.text
    wrapper_csp = wrap.headers["content-security-policy"]
    assert "frame-ancestors 'self'" in wrapper_csp
    assert f"frame-src http://testserver/physicsos/courseware/content/{token}" in wrapper_csp

    # Direct top-level navigation to /content/{token} MUST be rejected (403)
    direct = client.get(f"/physicsos/courseware/content/{token}")
    assert direct.status_code == 403
    content = client.get(
        f"/physicsos/courseware/content/{token}",
        headers={"sec-fetch-dest": "iframe", "sec-fetch-mode": "navigate", "sec-fetch-site": "same-origin"},
        params={"cwNonce": tkt_body["nonce"], "parentOrigin": "http://testserver"},
    )
    assert content.status_code == 200 and content.content == html_doc
    assert "script-src 'none'" in content.headers["content-security-policy"]

    # Usage & Activity + Experiment-runs permit handshake
    u_ev = client.post(
        "/physicsos/usage/events",
        headers={"x-physicsos-usage-owner": _owner_hdr(teacher)},
        json={"id": "ue-1", "kind": "visit", "surface": "lab"},
    )
    assert u_ev.status_code == 200
    u_sum = client.get("/physicsos/usage", headers={"x-physicsos-usage-owner": _owner_hdr(teacher)})
    assert u_sum.status_code == 200 and u_sum.json()["visits"] == 1

    act_hdr = {"x-physicsos-activity-owner": _owner_hdr(teacher)}
    a1 = client.post(
        "/physicsos/activity/v1/events",
        headers=act_hdr,
        json={
            "kind": "visit",
            "id": "1732400000000_00000000-0000-4000-8000-000000000001",
            "pageInstanceId": "1732400000000_00000000-0000-4000-8000-000000000001",
            "module": "app",
        },
    )
    assert a1.status_code == 200 and a1.json()["status"] == "recorded"
    a1_dup = client.post(
        "/physicsos/activity/v1/events",
        headers=act_hdr,
        json={
            "kind": "visit",
            "id": "1732400000000_00000000-0000-4000-8000-000000000001",
            "pageInstanceId": "1732400000000_00000000-0000-4000-8000-000000000001",
            "module": "app",
        },
    )
    assert a1_dup.status_code == 200 and a1_dup.json()["status"] == "duplicate"

    run_hdr = {
        "x-physicsos-experiment-run-owner": _owner_hdr(teacher),
        "x-physicsos-experiment-run-capability": "experiment-run-v1",
    }
    rcap = client.get("/physicsos/experiment-runs/v1/capabilities", headers=run_hdr)
    assert rcap.status_code == 200
    gen = rcap.json()["capabilityGeneration"]
    rid = str(uuid.uuid4())
    prep = client.post(
        "/physicsos/experiment-runs/v1/prepare",
        headers=run_hdr,
        json={"runId": rid, "experimentId": "convex-lens", "expectedCapabilityGeneration": gen},
    )
    assert prep.status_code == 200 and len(prep.json()["permit"]) == 43
    rec = client.post(
        "/physicsos/experiment-runs/v1/record",
        headers=run_hdr,
        json={
            "runId": rid,
            "experimentId": "convex-lens",
            "expectedCapabilityGeneration": gen,
            "permit": prep.json()["permit"],
        },
    )
    assert rec.status_code == 200 and rec.json()["replayed"] is False
    rec2 = client.post(
        "/physicsos/experiment-runs/v1/record",
        headers=run_hdr,
        json={
            "runId": rid,
            "experimentId": "convex-lens",
            "expectedCapabilityGeneration": gen,
            "permit": prep.json()["permit"],
        },
    )
    assert rec2.status_code == 200 and rec2.json()["replayed"] is True


def test_courseware_cover_follows_authorized_version(p4_client: Any) -> None:
    client, auth, teacher = p4_client
    root = "/physicsos/courseware"
    headers = {"x-physicsos-courseware-capability": "courseware-v1"}
    png = BytesIO()
    Image.new("RGB", (160, 90), "white").save(png, "PNG")
    body = {"operationId": "cover-first", "title": "Cover fixture", "htmlBase64": "PGgxPk9uZTwvaDE+",
            "coverBase64": base64.b64encode(png.getvalue()).decode("ascii")}
    invalid = client.post(root, headers=headers, json={**body, "coverBase64": "bm90LXBORw=="})
    assert invalid.status_code == 400
    assert client.get(root).json()["items"] == []
    created = client.post(root, headers=headers, json=body)
    assert created.status_code == 200
    deck = created.json()["deck"]
    assert deck["cover"] == {"width": 160, "height": 90}
    original = deck["activeVersionId"]
    endpoint = f"{root}/{deck['id']}"
    cover = f"{endpoint}/cover/{original}"
    image = client.get(cover)
    assert image.status_code == 200 and image.headers["content-type"] == "image/png"
    assert image.headers["cache-control"] == "private, no-store"
    assert client.post(root, headers=headers, json=body).json() == created.json()
    assert client.post(root, headers=headers, json={**body, "title": "Changed"}).status_code == 409
    auth.actor = teacher.model_copy(update={"owner_key": "school-a:student", "username": "student",
                                            "account_id": "student", "role": "STUDENT"})
    assert client.get(cover).status_code == 404
    assert client.post(root, headers=headers, json=body).status_code == 403
    auth.actor = teacher
    replacement = client.post(f"{endpoint}/versions", headers=headers, json={
        "operationId": "coverless-replacement", "htmlBase64": body["htmlBase64"], "expectedActiveId": original,
    })
    assert replacement.status_code == 200
    current = replacement.json()["deck"]
    assert "cover" not in current
    rollback = client.post(f"{endpoint}/activate", headers=headers, json={
        "versionId": original, "expectedActiveId": current["activeVersionId"],
    })
    assert rollback.status_code == 200 and rollback.json()["deck"]["cover"] == deck["cover"]
