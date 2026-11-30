from __future__ import annotations

import time
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage, HumanMessage
from langchain_openai import ChatOpenAI

from physicsos_api.agent.model_metering import ModelCallError, ModelMeter, invoke_candidates
from physicsos_api.agent.models import ModelGateway, NoEligibleChatRoute, PoolRoute, candidate_metadata
from physicsos_api.core.config import Settings
from physicsos_api.ops.models import ModelPoolKey
from test_model_attempt_metering import chunk, exported
from test_model_attempt_metering import meter as meter
from test_p6_ops_website import p6_client as p6_client

MODEL = "fixture-model"
POOL = "/physicsos/model-pool"


def _route(name: str, priority: int, weight: int = 1) -> PoolRoute:
    return PoolRoute(
        channel_id=name,
        channel_name=name,
        base_url=f"https://{name}.invalid",
        api_key="offline-test-credential",
        models=(MODEL,),
        context_windows={},
        priority=priority,
        weight=weight,
        key_id=f"{name}-fixture",
    )


def _channels(gateway: ModelGateway, **requirements: Any) -> list[str]:
    return [channel for _, channel, _ in gateway.get_candidate_models(MODEL, **requirements)]


async def test_live_health_order_precedes_priority_for_compatible_routes() -> None:
    gateway = ModelGateway(Settings(environment="test"))
    gateway._native = True
    gateway._retry_count = 3
    cooling, lighter, heavier, recent = (
        _route("cooling", 1),
        _route("lighter", 2, 1),
        _route("heavier", 2, 2),
        _route("recent", 3),
    )
    gateway._pool_routes = [cooling, lighter, heavier, recent]
    try:
        assert _channels(gateway) == ["cooling", "heavier", "lighter", "recent"]
        gateway.mark_route_failed(cooling.health_key(MODEL))
        gateway.mark_route_succeeded(recent.health_key(MODEL))
        assert _channels(gateway) == ["recent", "heavier", "lighter", "cooling"]

        gateway._route_last_ok[recent.health_key(MODEL)] = time.monotonic() - 601
        assert _channels(gateway) == ["heavier", "lighter", "recent", "cooling"]
        for route in (lighter, heavier, recent):
            gateway.mark_route_failed(route.health_key(MODEL))
        assert _channels(gateway) == ["cooling", "heavier", "lighter", "recent"]
    finally:
        await gateway.aclose()


def _create_channel(
    client: TestClient, name: str, priority: int, profile: dict[str, Any] | None = None
) -> tuple[str, str]:
    channel = client.post(
        f"{POOL}/channels",
        json={
            "name": name,
            "baseURL": f"https://{name}.invalid",
            "models": [MODEL],
            "priority": priority,
            **({"modelProfiles": {MODEL: profile}} if profile is not None else {}),
        },
    )
    assert channel.status_code == 201
    channel_id = channel.json()["channel"]["id"]
    key = client.post(f"{POOL}/channels/{channel_id}/keys", json={"key": f"{name}-fixture-only"})
    assert key.status_code == 201
    return channel_id, key.json()["key"]["id"]


def test_catalog_reports_declared_capabilities_but_each_attempt_must_match_both(p6_client: Any) -> None:
    client, _, _ = p6_client
    gateway: ModelGateway = client.app.state.model_gateway
    legacy, _ = _create_channel(client, "legacy", 1)
    [entry] = client.get("/physicsos/v1/models").json()["models"]
    assert not entry["supportsTools"] and not entry["supportsVision"]
    assert "contextWindowTokens" not in entry
    assert _channels(gateway) == [legacy]
    for requirements in (
        {"requires_tools": True},
        {"requires_vision": True},
        {"context_window_tokens": 8192},
    ):
        with pytest.raises(NoEligibleChatRoute):
            _channels(gateway, **requirements)

    tools, _ = _create_channel(client, "tools", 2, {"supportsTools": True})
    vision, _ = _create_channel(client, "vision", 3, {"supportsVision": True})
    [entry] = client.get("/physicsos/v1/models").json()["models"]
    assert entry["supportsTools"] and entry["supportsVision"]
    assert "contextWindowTokens" not in entry
    assert _channels(gateway) == [legacy, tools, vision]
    assert _channels(gateway, requires_tools=True) == [tools]
    assert _channels(gateway, requires_vision=True) == [vision]
    with pytest.raises(NoEligibleChatRoute):
        _channels(gateway, requires_tools=True, requires_vision=True)

    both, _ = _create_channel(client, "both", 4, {"supportsTools": True, "supportsVision": True})
    assert _channels(gateway, requires_tools=True, requires_vision=True) == [both]


def test_admin_reset_reloads_binding_without_changing_metered_route_version(p6_client: Any) -> None:
    client, _, _ = p6_client
    api_gateway: ModelGateway = client.app.state.model_gateway
    worker_gateway = ModelGateway(client.app.state.settings)
    database = client.app.state.database
    assert client.portal is not None
    primary, key_id = _create_channel(client, "primary", 1)
    spare, _ = _create_channel(client, "spare", 2)

    async def persist_cooldown() -> None:
        async with database.sessions.begin() as session:
            key = await session.get(ModelPoolKey, key_id)
            assert key is not None
            key.status = "cooldown"
            key.cooldown_until = int(time.time() * 1000) + 300_000
            key.fail_count = 3

    try:
        assert client.portal.call(worker_gateway.refresh_from_pool, database) == 2
        old_health_key, _, old_model = worker_gateway.get_candidate_models(MODEL)[0]
        for gateway in (api_gateway, worker_gateway):
            gateway.mark_route_failed(old_health_key)
            assert _channels(gateway) == [spare, primary]
            assert client.portal.call(gateway.refresh_from_pool, database) == 2
            assert _channels(gateway) == [spare, primary]

        client.portal.call(persist_cooldown)
        assert client.portal.call(worker_gateway.refresh_from_pool, database) == 1
        assert _channels(worker_gateway) == [spare]
        reset = client.post(f"{POOL}/keys/{key_id}/reset")
        assert reset.status_code == 200
        key = reset.json()["key"]
        assert key["status"] == "active" and key["cooldownUntil"] is None
        assert key["failCount"] == 0 and key["keyVersion"] == 1
        assert client.portal.call(worker_gateway.refresh_from_pool, database) == 2

        for gateway in (api_gateway, worker_gateway):
            gateway.mark_route_failed(old_health_key)  # late failure from an already-selected attempt
            assert _channels(gateway) == [primary, spare]
            health_key, _, model = gateway.get_candidate_models(MODEL)[0]
            assert health_key != old_health_key
            assert candidate_metadata(model)["routeVersion"] == candidate_metadata(old_model)["routeVersion"]
    finally:
        client.portal.call(worker_gateway.aclose)


@pytest.mark.parametrize("unsent", [False, True], ids=["read-timeout-unknown", "connect-timeout-unsent"])
async def test_no_first_token_is_not_evidence_of_a_safe_retry(meter: ModelMeter, unsent: bool) -> None:
    attempts: list[str | None] = []

    async def upstream(request: httpx.Request) -> httpx.Response:
        attempts.append(request.url.host)
        if request.url.host == "primary.invalid":
            error = httpx.ConnectTimeout if unsent else httpx.ReadTimeout
            raise error("fixture timeout", request=request)
        return httpx.Response(
            200,
            headers={"Content-Type": "text/event-stream"},
            content=chunk([{"index": 0, "delta": {"content": "ok"}, "finish_reason": "stop"}])
            + b"data: [DONE]\n\n",
        )

    async def prepare(model: ChatOpenAI) -> Callable[[], Awaitable[AIMessage]]:
        async def dispatch() -> AIMessage:
            reply = await model.ainvoke([HumanMessage(content="offline fixture")])
            assert isinstance(reply, AIMessage)
            return reply

        return dispatch

    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream), trust_env=False) as client:
        gateway = ModelGateway(Settings(environment="test"), http_async_client=client)
        gateway._native = True
        gateway._pool_routes = [_route("primary", 1), _route("spare", 2)]

        async def invoke() -> tuple[AIMessage, dict[str, Any]]:
            return await invoke_candidates(
                gateway,
                gateway.get_candidate_models(MODEL),
                meter=meter,
                step_key="fixture:0",
                role="main",
                requested_model=MODEL,
                requested_effort=None,
                prepare=prepare,
            )

        try:
            if unsent:
                reply, _ = await invoke()
                assert reply.content == "ok"
            else:
                with pytest.raises(ModelCallError, match="MODEL_OUTCOME_UNKNOWN"):
                    await invoke()
        finally:
            await gateway.aclose()

    rows = (await exported(meter))["attempts"]
    assert attempts == (["primary.invalid", "spare.invalid"] if unsent else ["primary.invalid"])
    assert [row["status"] for row in rows] == (["not_sent", "succeeded"] if unsent else ["unknown"])
    assert all(value is None for value in rows[0]["usage"].values())
