from __future__ import annotations

import hashlib
import json
import time
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image

from physicsos_api.core.crypto import derive_pool_cipher_key, seal_pool_secret
from physicsos_api.experiments.models import (
    GenerationChannel,
    GenerationChannelKey,
    GenerationChannelSettings,
)
from physicsos_api.generation.channels import open_channel_key
from physicsos_api.teaching.common import canonical_sha256, iso_utc, write_content_blob
from physicsos_api.teaching.models import (
    CanvasHead,
    CanvasObject,
    CanvasReceipt,
    Whiteboard,
    WhiteboardImage,
    WhiteboardReceipt,
)
from test_p3_experiments import p3_client as p3_client

CANVASES = "/physicsos/learning/canvases"
WHITEBOARDS = "/physicsos/whiteboards"
CHANNELS = "/physicsos/model-pool/generation"
NOW = datetime(2026, 11, 24, 1, 0, tzinfo=UTC)


def _put_blob(root: Path, subdir: str, data: bytes) -> tuple[str, str]:
    digest = hashlib.sha256(data).hexdigest()
    return digest, str(write_content_blob(root / subdir, digest, data))


def _seed(client: Any, *rows: Any) -> None:
    async def insert() -> None:
        async with client.app.state.database.sessions.begin() as session:
            session.add_all(rows)

    client.portal.call(insert)


def _canvas(owner: Any, canvas_id: str, title: str, digest: str, *, seq: int = 1) -> CanvasHead:
    return CanvasHead(
        id=f"{owner.owner_key}|{canvas_id}", owner_key=owner.owner_key, school_id=owner.school_id,
        canvas_id=canvas_id, title=title, manifest_digest=digest, version=1, generation=1,
        change_seq=seq, created_at=NOW, updated_at=NOW,
    )


def _canvas_receipt(head: CanvasHead, mutation_id: str, operation: str, request_hash: str) -> CanvasReceipt:
    return CanvasReceipt(
        id=f"{head.id}|{mutation_id}", owner_key=head.owner_key, school_id=head.school_id,
        canvas_id=head.canvas_id, mutation_id=mutation_id, operation=operation, request_hash=request_hash,
        head_json={
            "id": head.canvas_id, "title": head.title, "version": head.version, "generation": head.generation,
            "changeSeq": head.change_seq, "manifestDigest": head.manifest_digest,
            "createdAt": iso_utc(NOW), "updatedAt": iso_utc(NOW),
        }, created_at=NOW,
    )


def _other(owner: Any) -> Any:
    return owner.model_copy(
        update={"account_id": "legacy-other", "owner_key": "school-1:other", "username": "other"}
    )


def test_live_canvas_empty_receipt_replay_duplicate_and_tombstone(p3_client: Any) -> None:
    client, auth, tmp_path = p3_client
    owner = auth.actor
    assert client.get(f"{CANVASES}/changes").json() == {"changes": [], "cursor": 0, "hasMore": False}
    digest = hashlib.sha256(b"{}").hexdigest()
    prior = _canvas(owner, "old-empty", "Empty canvas", digest)
    body = {"id": prior.canvas_id, "title": prior.title, "mutationId": "old-create"}
    legacy_hash = canonical_sha256({"id": prior.canvas_id, "title": prior.title, "manifestDigest": digest})
    _seed(client, prior, _canvas_receipt(prior, "old-create", "create", legacy_hash))

    url = f"{CANVASES}/{prior.canvas_id}"
    opened = client.get(url).json()
    manifest = opened["manifest"]
    assert manifest["id"] == prior.canvas_id and manifest["createdAt"] == iso_utc(NOW)
    assert all(manifest[name] == [] for name in ("nodes", "edges", "instances", "snapshots", "comparisons"))
    projected = opened["head"]["manifestDigest"]
    assert canonical_sha256(manifest) == projected and projected != digest
    replay = client.post(CANVASES, json=body)
    assert replay.status_code == 200 and replay.json()["replayed"] is True
    assert replay.json()["head"] == opened["head"] and replay.json()["missingDigests"] == []
    assert client.post(CANVASES, json={**body, "title": "Changed"}).status_code == 409
    assert client.post(CANVASES, json={**body, "mutationId": "different"}).status_code == 409
    assert not (tmp_path / "blobs" / "canvas-objects" / digest[:2] / digest).exists()

    delete = {"mutationId": "delete", "expectedVersion": 1, "expectedGeneration": 1}
    gone = client.request("DELETE", url, json=delete)
    assert gone.status_code == 200 and gone.json()["head"]["generation"] == 2
    assert client.request("DELETE", url, json=delete).json()["replayed"] is True
    retained = client.get(url)
    assert retained.status_code == 410
    tombstone = retained.json()["error"]["currentHead"]
    assert tombstone["manifestDigest"] == projected
    kept = client.get(f"{url}/objects/{projected}")
    assert kept.status_code == 200 and hashlib.sha256(kept.content).hexdigest() == projected
    assert client.post(f"{url}/commit", json={**delete, "mutationId": "late"}).status_code == 409
    assert client.get(f"{CANVASES}/changes").json()["changes"][0]["head"]["manifestDigest"] == digest
    auth.actor = _other(owner)
    assert client.get(url).status_code == 404
    assert client.get(f"{url}/objects/{projected}").status_code == 404


def test_live_canvas_copy_scopes_digests_and_restores_headerless_objects(p3_client: Any) -> None:
    client, auth, tmp_path = p3_client
    owner = auth.actor
    root = tmp_path / "blobs"
    scene_raw = b'{"kind":"scene","schemaVersion":1,"scene":{}}'
    scene_digest, scene_path = _put_blob(root, "canvas-objects", scene_raw)
    raw_manifest = {
        "schemaVersion": 1, "id": "original", "title": "Stored title", "createdAt": iso_utc(NOW),
        "updatedAt": iso_utc(NOW), "viewport": {"x": 1e-7, "y": 0.0, "zoom": 1},
        "nodes": [], "edges": [], "instances": [], "snapshots": [], "comparisons": [],
        "history": {"kind": "history", "digest": ""},
    }
    history_raw = json.dumps(
        {
            "kind": "history", "schemaVersion": 1, "parents": [],
            "entries": [{"scene": {"kind": "scene", "digest": scene_digest}}],
        },
        separators=(",", ":"),
    ).encode()
    history_digest, history_path = _put_blob(root, "canvas-objects", history_raw)
    raw_manifest["history"]["digest"] = history_digest
    stored = json.dumps(raw_manifest, separators=(",", ":")).encode()
    digest, path = _put_blob(root, "canvas-objects", stored)
    legacy_copy = _canvas(owner, "original-copy", "Copy title", digest, seq=2)

    def obj(data: bytes, sha: str, blob_path: str) -> CanvasObject:
        # Live treated all three headerless uploads as `manifest` regardless of their JSON kind.
        return CanvasObject(
            id=f"{owner.owner_key}|original|{sha}", owner_key=owner.owner_key, school_id=owner.school_id,
            canvas_id="original", digest=sha, kind="manifest", bytes=len(data), blob_path=blob_path,
            status="ready", created_at=NOW, reserved_until=NOW,
        )

    _seed(
        client, _canvas(owner, "original", "Renamed source", digest), legacy_copy,
        _canvas_receipt(legacy_copy, "old-copy", "copy", canonical_sha256({
            "op": "copy", "src": "original", "target": "original-copy",
        })),
        obj(stored, digest, path), obj(scene_raw, scene_digest, scene_path),
        obj(history_raw, history_digest, history_path),
        _canvas(_other(owner), "original", "Foreign head", digest),
    )

    source = client.get(f"{CANVASES}/original").json()
    assert source["manifest"]["title"] == "Renamed source"
    copy_url = f"{CANVASES}/original-copy"
    opened = client.get(copy_url).json()
    assert opened["manifest"]["id"] == "original-copy" and opened["manifest"]["title"] == "Copy title"
    projected = client.get(f"{copy_url}/objects/{opened['head']['manifestDigest']}")
    assert projected.json() == opened["manifest"]
    assert hashlib.sha256(projected.content).hexdigest() == opened["head"]["manifestDigest"]
    assert b'"x":1e-7,"y":0,' in projected.content
    inherited = client.get(f"{copy_url}/objects/{scene_digest}")
    assert inherited.content == scene_raw and inherited.headers["x-physicsos-object-kind"] == "scene"
    body = {"targetId": "original-copy", "title": "Copy title", "mutationId": "old-copy"}
    assert client.post(f"{CANVASES}/original/copy", json=body).json()["replayed"] is True
    assert client.post(f"{CANVASES}/original/copy", json={**body, "title": "Wrong"}).status_code == 409

    fresh = client.post(f"{copy_url}/copy", json={"id": "fresh-copy", "mutationId": "fresh"})
    assert fresh.status_code == 201 and fresh.json()["manifest"]["id"] == "fresh-copy"
    fresh_url = f"{CANVASES}/fresh-copy"
    assert client.get(f"{fresh_url}/objects/{scene_digest}").content == scene_raw
    upload = client.put(f"{fresh_url}/objects/{scene_digest}", content=scene_raw)
    assert upload.json()["kind"] == "scene" and upload.json()["status"] == "ready"
    wrong_kind = client.put(
        f"{fresh_url}/objects/{scene_digest}",
        content=scene_raw,
        headers={"x-physicsos-object-kind": "dataset"},
    )
    assert wrong_kind.status_code == 400
    assert client.put(f"{fresh_url}/objects/{'0' * 64}", content=scene_raw).status_code == 400
    auth.actor = _other(owner)
    assert client.get(copy_url).status_code == 404
    assert client.get(f"{CANVASES}/original").status_code == 503
    assert client.get(f"{CANVASES}/original/objects/{scene_digest}").status_code == 404


def test_live_whiteboard_read_copy_title_drift_and_duplicate(p3_client: Any) -> None:
    client, auth, tmp_path = p3_client
    owner = auth.actor
    root = tmp_path / "blobs"
    png = BytesIO()
    Image.new("RGB", (2, 3), "white").save(png, format="PNG")
    img_digest, img_path = _put_blob(root, "whiteboard-images", png.getvalue())
    image = {"id": "legacy-image", "mimeType": "image/png", "sha256": img_digest,
             "byteLength": len(png.getvalue()), "createdAt": iso_utc(NOW)}
    empty = {"schemaVersion": 1, "strokes": []}
    document = {
        "schemaVersion": 1, "id": "wb-original", "title": "Stored title",
        "scene": {"elements": [], "appState": {"scrollX": 0, "scrollY": 0, "zoom": {"value": 1}}},
        "sourceImages": [
            {**image, "width": 2, "height": 3, "viewBox": {"x": 0, "y": 0, "width": 2, "height": 3}}
        ],
        "appliedGenerationIds": [],
    }

    def board(board_id: str, title: str, data: dict[str, Any]) -> Whiteboard:
        raw = json.dumps(data, separators=(",", ":")).encode()
        digest, _ = _put_blob(root, "whiteboard-docs", raw)
        return Whiteboard(
            id=f"{owner.owner_key}|{board_id}", owner_key=owner.owner_key, school_id=owner.school_id,
            board_id=board_id, title=title, revision=1, generation=1, document_digest=digest,
            document_bytes=len(raw), updated_at=NOW,
        )

    receipt_body = {"id": "wb-empty", "title": "Empty", "operationId": "old-op"}
    _seed(
        client, board("wb-empty", "Empty", empty), board("wb-original", "Renamed", document),
        board("wb-copy", "Copied", document),
        WhiteboardReceipt(
            id=f"{owner.owner_key}|old-op", owner_key=owner.owner_key,
            board_id="wb-empty", operation_id="old-op",
            request_hash=canonical_sha256(receipt_body), kind="create", created_at=NOW,
            response_json={"id": "wb-empty", "title": "Empty", "revision": 1, "generation": 1,
                           "updatedAt": iso_utc(NOW), "document": empty},
        ),
        WhiteboardImage(
            id=f"{owner.owner_key}|wb-original|{image['id']}",
            owner_key=owner.owner_key, school_id=owner.school_id,
            board_id="wb-original", image_id=image["id"], source_json=image, attachment_json={},
            blob_path=img_path, created_at=NOW,
        ),
    )
    assert isinstance(client.get(WHITEBOARDS).json(), list)
    read_empty = client.get(f"{WHITEBOARDS}/wb-empty").json()
    assert read_empty["document"]["scene"]["elements"] == []
    assert client.post(WHITEBOARDS, json=receipt_body).json() == read_empty
    assert client.post(WHITEBOARDS, json={**receipt_body, "operationId": "duplicate"}).status_code == 409
    assert client.post(WHITEBOARDS, json={**receipt_body, "title": "Changed"}).status_code == 409
    assert client.get(f"{WHITEBOARDS}/wb-original").json()["document"]["title"] == "Renamed"
    url = f"{WHITEBOARDS}/wb-copy"
    record = client.get(url).json()
    assert record["document"]["id"] == "wb-copy" and record["document"]["title"] == "Copied"
    source = client.get(f"{url}/images/{image['id']}").json()["source"]
    assert (source["width"], source["height"]) == (2, 3)

    copy_body = {"operationId": "new-copy", "title": "Fresh", "document": record["document"],
                 "expectedRevision": 1, "expectedGeneration": 1}
    saved = client.post(f"{url}/copy", json=copy_body)
    assert saved.status_code == 200
    fresh = saved.json()["document"]
    assert fresh["id"] != "wb-copy" and fresh["title"] == "Fresh"
    assert client.post(f"{url}/copy", json=copy_body).json() == saved.json()
    assert client.post(f"{url}/copy", json={**copy_body, "title": "Changed"}).status_code == 409
    assert client.get(f"{WHITEBOARDS}/{fresh['id']}/images/{image['id']}").status_code == 200
    bad_save = client.put(url, json={"operationId": "bad-save", "document": document})
    assert bad_save.status_code == 400
    delete_body = {"operationId": "delete", "expectedRevision": 1, "expectedGeneration": 1}
    deleted = client.request("DELETE", url, json=delete_body)
    assert deleted.status_code == 200 and deleted.json()["generation"] == 2
    blocked = client.put(url, json={"operationId": "late", "expectedRevision": 2, "expectedGeneration": 2})
    assert blocked.status_code == 410 and blocked.json()["currentHead"]["id"] == "wb-copy"
    assert client.get(url).json()["currentHead"] == blocked.json()["currentHead"]
    assert client.get(f"{url}/retained").json()["document"]["id"] == "wb-copy"
    auth.actor = _other(owner)
    assert client.get(f"{url}/images/{image['id']}").status_code == 404


def test_live_generation_channel_crypto_state_and_admin_reset(p3_client: Any) -> None:
    client, auth, _ = p3_client
    settings = client.app.state.settings
    material = derive_pool_cipher_key(settings.resolved_model_pool_secret() or "")
    original_key = "fixture-old-secret-4321"
    expires_ms = int(time.time() * 1000) - 100_000
    channel = GenerationChannel(
        id="legacy-text", purpose="text", api="openai-completions", name="Legacy text", enabled=True,
        base_url="https://relay.invalid/v1", models_json=[{"id": "fixture-model"}],
        selected_model="fixture-model", priority=100, revision="17",
    )
    key = GenerationChannelKey(
        id="legacy-key", channel_id=channel.id, purpose=channel.purpose, label="Legacy", key_tail="4321",
        sealed_secret_json=seal_pool_secret(material, original_key), enabled=True, weight=100,
        status="cooldown", cooldown_until=expires_ms, cooldown_reason="rate-limited",
    )
    assert open_channel_key(material, channel, key) == original_key
    _seed(client, channel)
    _seed(client, key, GenerationChannelSettings(purpose="text", revision="8", auto_recover=False))

    response = client.get(f"{CHANNELS}/state")
    view = response.json()
    assert response.status_code == 200 and "image" in view and "visualization" in view
    text = view["text"]
    assert text["configRevision"] == "8:17" and text["stats"]["activeKeys"] == 1
    assert text["channels"][0]["keys"][0]["keyTail"] == "4321"
    assert "keyVersion" not in text["channels"][0]["keys"][0] and original_key not in response.text
    path = f"{CHANNELS}/keys/{key.id}"
    rotated = client.patch(path, json={"key": "fixture-rotated-secret-7654"}).json()["key"]
    assert rotated["keyTail"] == "7654" and rotated["status"] == "cooldown"
    reset = client.post(f"{path}/reset").json()["key"]
    assert reset["status"] == "active" and reset["cooldownUntil"] is None
    auth.actor = auth.actor.model_copy(update={"role": "STUDENT"})
    assert client.get(f"{CHANNELS}/state").status_code == 403
