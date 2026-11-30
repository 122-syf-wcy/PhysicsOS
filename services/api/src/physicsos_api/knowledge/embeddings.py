from __future__ import annotations

import hashlib
import json
import math
from collections.abc import Sequence
from dataclasses import dataclass

import httpx

from physicsos_api.config import Settings
from physicsos_api.db.models import EMBEDDING_DIMENSIONS


class EmbeddingUnavailable(RuntimeError):
    """The optional provider cannot supply a compatible embedding batch."""


@dataclass(frozen=True, slots=True)
class EmbeddingBatch:
    model_key: str
    vectors: tuple[list[float], ...]


class EmbeddingClient:
    """Embed against the explicitly configured OpenAI-compatible endpoint."""

    def __init__(self, settings: Settings, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._settings = settings
        self._transport = transport

    @property
    def enabled(self) -> bool:
        return bool(
            self._settings.vector_index_enabled
            and self._settings.embedding_base_url
            and self._settings.embedding_model
            and self._settings.embedding_dimensions == EMBEDDING_DIMENSIONS
        )

    async def embed(self, texts: Sequence[str]) -> EmbeddingBatch:
        base_url = self._settings.embedding_base_url
        model = self._settings.embedding_model
        if not self.enabled or not base_url or not model:
            raise EmbeddingUnavailable("embedding provider is not configured for this schema")
        try:
            api_key = self._settings.resolved_embedding_api_key()
            headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
            async with httpx.AsyncClient(
                timeout=self._settings.request_timeout_seconds,
                follow_redirects=False,
                trust_env=False,
                transport=self._transport,
            ) as client:
                response = await client.post(
                    f"{base_url}/embeddings",
                    headers=headers,
                    json={
                        "model": model,
                        "input": list(texts),
                        "dimensions": EMBEDDING_DIMENSIONS,
                        "encoding_format": "float",
                    },
                )
                response.raise_for_status()
                data = response.json()
            if not isinstance(data, dict) or not isinstance(data.get("model"), str) or not data["model"]:
                raise ValueError("embedding response is missing its model identity")
            rows = data.get("data")
            if not isinstance(rows, list) or len(rows) != len(texts):
                raise ValueError("embedding response has the wrong batch size")
            vectors: dict[int, list[float]] = {}
            for row in rows:
                if not isinstance(row, dict):
                    raise ValueError("invalid embedding response item")
                index = row.get("index")
                if type(index) is not int or not 0 <= index < len(texts) or index in vectors:
                    raise ValueError("invalid embedding response index")
                vectors[index] = _unit_vector(row.get("embedding"))
        except (httpx.HTTPError, httpx.InvalidURL, ValueError, OverflowError) as error:
            raise EmbeddingUnavailable("embedding provider did not return a compatible batch") from error

        # Include the reported model so retargeting a provider alias separates old and new vectors.
        identity = json.dumps([base_url, model, data["model"], EMBEDDING_DIMENSIONS], ensure_ascii=True)
        model_key = "openai-compatible:v1:" + hashlib.sha256(identity.encode("ascii")).hexdigest()
        return EmbeddingBatch(model_key, tuple(vectors[index] for index in range(len(texts))))


def _unit_vector(value: object) -> list[float]:
    if not isinstance(value, list) or len(value) != EMBEDDING_DIMENSIONS:
        raise ValueError("wrong embedding dimensions")
    if any(isinstance(item, bool) or not isinstance(item, (int, float)) for item in value):
        raise ValueError("non-numeric embedding")
    vector = [float(item) for item in value]
    norm = math.hypot(*vector)
    if not math.isfinite(norm) or norm == 0:
        raise ValueError("invalid embedding norm")
    return [item / norm for item in vector]
