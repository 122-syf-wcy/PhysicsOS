from __future__ import annotations

import json

import pytest

from physicsos_api.agent.context_budget import history_budget_tokens
from physicsos_api.agent.models import ModelGateway, PoolRoute
from physicsos_api.core.config import Settings
from physicsos_api.schemas import AgentRequest, ModelCatalogResponse, ModelDescriptor


def test_context_window_is_explicit_model_metadata_not_model_name_guessing() -> None:
    configured = Settings(
        environment="test",
        model_name="deepseek-v4.1-flash",
        model_catalog_json=json.dumps(
            [
                {
                    "id": "deepseek-v4.1-flash",
                    "name": "DeepSeek V4.1 Flash",
                    "contextWindowTokens": 1_000_000,
                }
            ]
        ),
    )
    gateway = ModelGateway(configured)
    assert gateway.list_models().models[0].context_window_tokens == 1_000_000
    assert ModelDescriptor(id="unconfigured-model", name="Unconfigured").context_window_tokens is None
    with pytest.raises(ValueError):
        AgentRequest(
            requestId="r1",
            sessionId="s1",
            content="question",
            contextWindowTokens=4_000_001,
        )


def test_context_window_catalog_uses_the_smallest_capacity_on_every_active_route() -> None:
    gateway = ModelGateway(Settings(environment="test", model_name="physicsos-assistant"))
    gateway._pool_routes = [
        PoolRoute(
            "large",
            "Large",
            "https://large.example/v1",
            "key-one",
            ("model-1",),
            {"model-1": 1_000_000},
            1,
            1,
        ),
        PoolRoute(
            "small", "Small", "https://small.example/v1", "key-two", ("model-1",), {"model-1": 128_000}, 2, 1
        ),
    ]
    gateway._catalog = ModelCatalogResponse(
        models=[ModelDescriptor(id="model-1", name="Model", contextWindowTokens=1_000_000)],
        defaultModel="model-1",
    )
    eligible = gateway._ordered_routes_for_model("model-1", 1_000_000)
    assert [route[0] for route in eligible] == ["large:model-1"]
    gateway._catalog = ModelCatalogResponse(
        models=[ModelDescriptor(id="model-1", name="Model", contextWindowTokens=128_000)],
        defaultModel="model-1",
    )
    assert gateway._ordered_routes_for_model("model-1", 1_000_000) == []
    assert gateway._ordered_routes_for_model("model-1", 1_000_001) == []


def test_context_history_budget_reserves_current_input_system_and_output() -> None:
    budget = history_budget_tokens(
        context_window_tokens=1_000_000,
        max_output_tokens=4_096,
        current_text="一段当前物理问题与引用背景",
        image_count=1,
    )
    assert 900_000 < budget < 1_000_000
    assert (
        history_budget_tokens(
            context_window_tokens=8_192,
            max_output_tokens=4_096,
            current_text="当前问题",
        )
        == 0
    )
