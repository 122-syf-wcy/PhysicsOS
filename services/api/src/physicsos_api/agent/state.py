from __future__ import annotations

import json
from typing import Any

from langchain_core.messages import BaseMessage, messages_from_dict, messages_to_dict


class InvalidWorkflowState(ValueError):
    """Persisted LangGraph state is not safe to resume."""


def encode_workflow_state(state: dict[str, Any]) -> dict[str, Any]:
    payload: dict[str, Any] = {}
    for key, value in state.items():
        if key == "messages":
            if not isinstance(value, list) or not all(isinstance(message, BaseMessage) for message in value):
                raise InvalidWorkflowState("workflow messages have an invalid type")
            payload["messages"] = messages_to_dict(value)
        else:
            payload[key] = value
    try:
        encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    except (TypeError, ValueError) as error:
        raise InvalidWorkflowState("workflow state is not JSON serializable") from error
    if len(encoded.encode("utf-8")) > 768_000:
        raise InvalidWorkflowState("workflow state exceeds the durable size budget")
    return payload


def decode_workflow_state(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise InvalidWorkflowState("workflow state must be an object")
    state = dict(payload)
    raw_messages = state.get("messages", [])
    if not isinstance(raw_messages, list) or len(raw_messages) > 256:
        raise InvalidWorkflowState("workflow message history exceeds the allowed bound")
    try:
        state["messages"] = messages_from_dict(raw_messages)
    except Exception as error:
        raise InvalidWorkflowState("workflow messages cannot be restored") from error
    try:
        json.dumps(encode_workflow_state(state), ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as error:
        raise InvalidWorkflowState("workflow state cannot be validated") from error
    return state
