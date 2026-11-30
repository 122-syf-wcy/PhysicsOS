from __future__ import annotations

import json

import httpx
import pytest

from physicsos_api.core.config import Settings
from physicsos_api.physics.client import PhysicsRejected, PhysicsRuntimeClient


def _settings() -> Settings:
    return Settings(
        physics_runtime_url="http://physics-compute.local",
        physics_runtime_token="test-token",
        physics_runtime_token_file=None,
    )


@pytest.mark.asyncio
async def test_physics_client_scene_commands_200_422_and_409() -> None:
    def _handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer test-token"
        body = json.loads(request.content.decode("utf-8"))
        if request.url.path == "/physics/v1/scenes/commands/validate":
            return httpx.Response(
                200,
                json={"ok": True, "errors": [], "revision": body["expectedRevision"] + 1},
            )
        if request.url.path == "/physics/v1/scenes/commands/apply":
            mode = body["operationId"]
            if mode == "ok":
                return httpx.Response(
                    200,
                    json={
                        "scene": {**body["scene"], "revision": 2},
                        "revision": 2,
                        "applied": len(body["commands"]),
                        "events": ["MagneticFieldStrengthUpdated"],
                    },
                )
            if mode == "reject-422":
                return httpx.Response(
                    422,
                    json={
                        "error": {
                            "code": "SCENE_COMMAND_REJECTED",
                            "message": "rejected",
                            "details": {
                                "errors": [{"index": 0, "code": "INVALID_FIELD", "message": "B <= 0"}]
                            },
                        }
                    },
                )
            if mode == "conflict-409":
                return httpx.Response(
                    409,
                    json={
                        "error": {
                            "code": "SCENE_REVISION_CONFLICT",
                            "message": "stale revision",
                            "details": {"expectedRevision": 1, "currentRevision": 3},
                        }
                    },
                )
        return httpx.Response(404, json={"error": {"code": "NOT_FOUND", "message": "not found"}})

    async_client = httpx.AsyncClient(transport=httpx.MockTransport(_handler))
    client = PhysicsRuntimeClient(_settings(), client=async_client)
    try:
        val = await client.validate_scene_commands(
            {"id": "s1", "revision": 1},
            1,
            [{"type": "SetMagneticFieldStrength", "payload": {"fieldId": "f1"}}],
            "val",
        )
        assert val == {"ok": True, "errors": [], "revision": 2}

        applied = await client.apply_scene_commands(
            {"id": "s1", "revision": 1},
            1,
            [{"type": "SetMagneticFieldStrength", "payload": {"fieldId": "f1"}}],
            "ok",
        )
        assert applied["revision"] == 2
        assert applied["applied"] == 1

        with pytest.raises(PhysicsRejected) as exc_422:
            await client.apply_scene_commands({"id": "s1", "revision": 1}, 1, [], "reject-422")
        assert exc_422.value.code == "SCENE_COMMAND_REJECTED"
        assert exc_422.value.details == {
            "errors": [{"index": 0, "code": "INVALID_FIELD", "message": "B <= 0"}]
        }

        with pytest.raises(PhysicsRejected) as exc_409:
            await client.apply_scene_commands({"id": "s1", "revision": 1}, 1, [], "conflict-409")
        assert exc_409.value.code == "SCENE_REVISION_CONFLICT"
        assert exc_409.value.details == {"expectedRevision": 1, "currentRevision": 3}
    finally:
        await client.close()
        await async_client.aclose()
