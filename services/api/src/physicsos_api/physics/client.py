from __future__ import annotations

import json
from typing import Any, Literal

import httpx

from physicsos_api.config import Settings


class PhysicsUnavailable(RuntimeError):
    """The private compute process did not return a usable response."""


class PhysicsRejected(ValueError):
    """The authoritative runtime rejected the input or its revision."""

    def __init__(
        self,
        message: str = "scene, revision, or inputs were rejected",
        *,
        code: str | None = None,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.details = details


class PhysicsRuntimeClient:
    """Call the stateless TypeScript runtime with a complete, already authorized scene."""

    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None) -> None:
        self._base_url = settings.physics_runtime_url
        self._token = settings.resolve_secret(
            settings.physics_runtime_token, settings.physics_runtime_token_file, "PHYSICS_RUNTIME_TOKEN"
        )
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(
            timeout=httpx.Timeout(settings.request_timeout_seconds), follow_redirects=False, trust_env=False
        )

    @property
    def enabled(self) -> bool:
        return bool(self._base_url and self._token)

    async def _request(self, method: str, path: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        if not self.enabled:
            raise PhysicsUnavailable("verified physics runtime unavailable")
        try:
            async with self._client.stream(
                method,
                f"{self._base_url}{path}",
                json=payload,
                headers={"Authorization": f"Bearer {self._token}", "Accept": "application/json"},
            ) as response:
                if response.status_code in {400, 409, 413, 422}:
                    err_body = bytearray()
                    async for part in response.aiter_bytes():
                        err_body.extend(part)
                        if len(err_body) > 1024 * 1024:
                            break
                    code: str | None = None
                    details: dict[str, Any] | None = None
                    message = "scene, revision, or inputs were rejected"
                    try:
                        parsed_err = json.loads(err_body)
                        err_obj = parsed_err.get("error") if isinstance(parsed_err, dict) else None
                        if isinstance(err_obj, dict):
                            raw_code = err_obj.get("code")
                            if isinstance(raw_code, str):
                                code = raw_code
                            raw_msg = err_obj.get("message")
                            if isinstance(raw_msg, str):
                                message = raw_msg
                            raw_details = err_obj.get("details")
                            if isinstance(raw_details, dict):
                                details = raw_details
                    except Exception:
                        pass
                    raise PhysicsRejected(message, code=code, details=details)
                if response.status_code != 200:
                    raise PhysicsUnavailable("verified physics runtime unavailable")
                body = bytearray()
                async for part in response.aiter_bytes():
                    body.extend(part)
                    if len(body) > 1024 * 1024:
                        raise PhysicsUnavailable("physics response exceeds the wire limit")
            result = json.loads(body)
        except (httpx.HTTPError, ValueError) as error:
            if isinstance(error, PhysicsRejected):
                raise
            raise PhysicsUnavailable("verified physics runtime unavailable") from error
        if not isinstance(result, dict):
            raise PhysicsUnavailable("invalid physics response")
        return result

    async def capabilities(self) -> dict[str, Any]:
        result = await self._request("GET", "/physics/v1/capabilities")
        if result.get("apiVersion") != "physics/v1" or result.get("stateless") is not True:
            raise PhysicsUnavailable("incompatible physics runtime")
        return result

    async def solve_question(self, question: str, operation_id: str) -> dict[str, Any]:
        return await self._request(
            "POST", "/physics/v1/questions/solve", {"question": question, "operationId": operation_id}
        )

    async def scene_operation(
        self,
        operation: Literal["describe", "simulate"],
        scene: dict[str, Any],
        revision: int,
        operation_id: str,
    ) -> dict[str, Any]:
        return await self._request(
            "POST",
            f"/physics/v1/scenes/{operation}",
            {"scene": scene, "expectedRevision": revision, "operationId": operation_id},
        )

    async def collision_evidence(
        self, scene: dict[str, Any], revision: int, operation_id: str
    ) -> dict[str, Any]:
        return await self._request(
            "POST",
            "/physics/v1/scenes/collision-evidence",
            {"scene": scene, "expectedRevision": revision, "operationId": operation_id},
        )

    async def validate_scene_commands(
        self,
        scene: dict[str, Any],
        revision: int,
        commands: list[dict[str, Any]],
        operation_id: str,
    ) -> dict[str, Any]:
        return await self._request(
            "POST",
            "/physics/v1/scenes/commands/validate",
            {
                "scene": scene,
                "expectedRevision": revision,
                "commands": commands,
                "operationId": operation_id,
            },
        )

    async def apply_scene_commands(
        self,
        scene: dict[str, Any],
        revision: int,
        commands: list[dict[str, Any]],
        operation_id: str,
    ) -> dict[str, Any]:
        return await self._request(
            "POST",
            "/physics/v1/scenes/commands/apply",
            {
                "scene": scene,
                "expectedRevision": revision,
                "commands": commands,
                "operationId": operation_id,
            },
        )

    async def close(self) -> None:
        if self._owns_client:
            await self._client.aclose()
