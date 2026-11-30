from __future__ import annotations

import pytest

from physicsos_api.agent.models import ModelGateway, PoolRoute, candidate_metadata
from physicsos_api.core.config import Settings
from physicsos_api.schemas import ModelCatalogResponse, ModelDescriptor, ModelExecutionProfile


def profile(*, vision=False, tools=True, effort=None, quality="standard", latency="standard"):
    return ModelExecutionProfile.model_validate(
        {
            "provider": "offline-test",
            "supports_vision": vision,
            "supports_tools": tools,
            "reasoning_effort_map": effort,
            "quality_tier": quality,
            "latency_tier": latency,
            "stream_usage": True,
            "tariff_version": "fixture-r1",
        }
    )


def route(channel, model, *, priority=100, role="main", capability=None, key_id=None):
    return PoolRoute(
        channel_id=channel,
        channel_name=channel,
        base_url="https://mock.invalid/v1",
        api_key="offline-fixture-key",
        models=(model,),
        context_windows={model: 32_000},
        priority=priority,
        weight=10,
        key_id=key_id or f"key-{channel}",
        key_version=1,
        revision=1,
        role=role,
        profiles={model: capability or profile()},
    )


def gateway(*routes):
    result = ModelGateway(Settings(environment="test", model_name="fast"))
    result._native = True
    result._retry_count = 5
    result._pool_routes = list(routes)
    result._catalog = ModelCatalogResponse(
        models=[
            ModelDescriptor(id="fast", name="Fast", context_window_tokens=32_000),
            ModelDescriptor(id="quality", name="Quality", context_window_tokens=32_000),
        ],
        default_model="fast",
    )
    return result


def test_requirements_choose_only_a_declared_qualified_model_and_thread_the_wire_effort():
    fast = route(
        "ch-fast",
        "fast",
        priority=1,
        capability=profile(
            vision=False, tools=True, effort={"low": "low"}, quality="standard", latency="fast"
        ),
    )
    quality = route(
        "ch-quality",
        "quality",
        priority=100,
        capability=profile(vision=True, tools=True, effort={"extra_high": "xhigh"}, quality="high"),
    )
    model_pool = gateway(fast, quality)
    candidates = model_pool.get_candidate_models(
        None,
        reasoning_effort="extra_high",
        requires_vision=True,
        requires_tools=True,
        task_class="complex",
        latency_preference="quality",
    )
    assert [channel for _, channel, _ in candidates] == ["ch-quality"]
    meta = candidate_metadata(candidates[0][2])
    assert meta["modelId"] == "quality"
    assert meta["provider"] == "offline-test"
    assert meta["routeVersion"]
    assert meta["tariffVersion"] == "fixture-r1"
    assert (meta["requestedEffort"], meta["effectiveEffort"], meta["effortStatus"]) == (
        "extra_high",
        "xhigh",
        "applied",
    )
    # Check the SDK's serialized request params, not only the operator-facing route metadata.
    assert candidates[0][2]._default_params.get("reasoning_effort") == "xhigh"


@pytest.mark.parametrize(
    "requirements",
    [
        {"requires_vision": True},
        {"requires_tools": True},
    ],
)
def test_unknown_legacy_capabilities_fail_closed(requirements):
    legacy = route("ch-old", "fast", capability=ModelExecutionProfile())
    with pytest.raises(ValueError, match="no eligible chat route"):
        gateway(legacy).get_candidate_models(None, **requirements)


def test_unknown_effort_is_reported_unknown_never_applied():
    legacy = route("ch-old", "fast", capability=ModelExecutionProfile())
    candidate = gateway(legacy).get_candidate_models("fast", reasoning_effort="high")[0]
    meta = candidate_metadata(candidate[2])
    assert meta["requestedEffort"] == "high"
    assert meta["effectiveEffort"] is None
    assert meta["effortStatus"] == "unknown"
    assert "reasoning_effort" not in candidate[2].model_kwargs


def test_explicit_unknown_model_is_not_silently_replaced_and_roles_do_not_borrow():
    main = route("ch-main", "fast", role="main")
    specialist = route(
        "ch-specialist", "quality", role="specialist", capability=profile(tools=True, quality="high")
    )
    model_pool = gateway(main, specialist)
    with pytest.raises(ValueError, match="no eligible chat route"):
        model_pool.get_candidate_models("typo-model")
    assert (
        model_pool.get_candidate_models(None, role="specialist", requires_tools=True)[0][1] == "ch-specialist"
    )
    with pytest.raises(ValueError, match="no eligible chat route"):
        model_pool.get_candidate_models("fast", role="specialist", requires_vision=True)


def test_fallbacks_share_model_effort_and_declared_quality():
    efforts = {"high": "high"}
    routes = [
        route(
            f"ch-{i}",
            "quality",
            priority=i,
            capability=profile(effort=efforts, quality="high"),
            key_id=f"key-{i}",
        )
        for i in range(3)
    ]
    selected = gateway(*routes).get_candidate_models(
        "quality", reasoning_effort="high", task_class="complex", latency_preference="quality"
    )
    assert len(selected) == 3 and all(channel.startswith("ch-") for _, channel, _ in selected)
    incompatible = routes + [
        route(
            "ch-slow",
            "quality",
            priority=4,
            capability=profile(effort={"high": "medium"}, quality="standard"),
        )
    ]
    selected = gateway(*incompatible).get_candidate_models(
        "quality", reasoning_effort="high", task_class="complex", latency_preference="quality"
    )
    assert all(channel != "ch-slow" for _, channel, _ in selected)
