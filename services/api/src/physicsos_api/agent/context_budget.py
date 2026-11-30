from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from langchain_core.messages import BaseMessage

SYSTEM_AND_TOOL_RESERVE_TOKENS = 32_000
MAX_VISION_IMAGES = 4
VISION_IMAGE_RESERVE_TOKENS = 16_000
AUTOMATIC_CONTEXT_CEILING = 800_000
AUTOMATIC_CONTEXT_STRATEGY = "auto-window-v1"
LEGACY_PI_HISTORY_LIMIT = 24_000


def automatic_context(state: Mapping[str, Any]) -> bool:
    return (
        state.get("context_budget_strategy") == AUTOMATIC_CONTEXT_STRATEGY
        and state.get("context_policy") == "snapshot-v1"
        and state.get("context_window_tokens") is None
    )


def count_context_tokens(text: str) -> int:
    """Use UTF-8 bytes as an offline upper bound; never fetch tokenizer data during a request."""
    return len(text.encode("utf-8"))


def count_message_tokens(messages: Sequence[BaseMessage]) -> int:
    return sum(count_context_tokens(message.model_dump_json()) + 4 for message in messages)


def history_budget_tokens(
    *,
    context_window_tokens: int,
    max_output_tokens: int,
    current_text: str,
    image_count: int = 0,
) -> int:
    """Leave capacity for the active prompt, tools/system instructions, and model output."""
    reserve = (
        SYSTEM_AND_TOOL_RESERVE_TOKENS
        + max_output_tokens
        + count_context_tokens(current_text)
        + min(MAX_VISION_IMAGES, max(0, image_count)) * VISION_IMAGE_RESERVE_TOKENS
    )
    return max(0, context_window_tokens - reserve)
