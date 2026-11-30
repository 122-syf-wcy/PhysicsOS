from __future__ import annotations

import logging
import re
from collections.abc import Sequence
from dataclasses import dataclass

import httpx

from physicsos_api.core.config import Settings
from physicsos_api.knowledge.splitting import lexical_query_terms, lexical_tokens

logger = logging.getLogger("physicsos.knowledge.rerank")

_FORMULA_TOKEN = re.compile(r"\$[^$\n]{1,120}\$|[A-Za-z]+_[A-Za-z0-9]+|[A-Za-z]+\^[0-9+-]+")


@dataclass(frozen=True, slots=True)
class RerankCandidate:
    id: str
    title: str
    heading_path: str | None
    text: str
    base_score: float


def _local_cross_score(query: str, candidate: RerankCandidate) -> float:
    """Deterministic cross-feature physics reranker combining phrase, coverage, heading & formulas."""
    q_terms = lexical_query_terms(query)
    if not q_terms:
        return candidate.base_score
    q_set = set(q_terms)
    doc_tokens = set(lexical_tokens(candidate.text))
    heading_tokens = set(lexical_tokens(f"{candidate.title} {candidate.heading_path or ''}"))

    overlap = len(q_set & doc_tokens) / len(q_set)
    heading_overlap = len(q_set & heading_tokens) / len(q_set)

    # Bigram / phrase bonus for exact Chinese physics concept ordering.
    q_norm = " ".join(query.lower().split())
    text_norm = " ".join(f"{candidate.title} {candidate.heading_path or ''} {candidate.text}".lower().split())
    phrase_bonus = 0.25 if len(q_norm) >= 4 and q_norm in text_norm else 0.0
    if not phrase_bonus:
        # Check multi-char CJK terms appearing verbatim.
        cjk_hits = sum(1 for term in q_terms if len(term) >= 2 and term in text_norm)
        phrase_bonus = 0.15 * (cjk_hits / len(q_terms))

    # Formula / unit exact match bonus.
    q_formulas = set(_FORMULA_TOKEN.findall(query))
    formula_bonus = 0.0
    if q_formulas:
        d_formulas = set(_FORMULA_TOKEN.findall(candidate.text))
        formula_bonus = 0.20 * (len(q_formulas & d_formulas) / len(q_formulas))

    return (
        0.45 * overlap
        + 0.25 * heading_overlap
        + phrase_bonus
        + formula_bonus
        + 0.15 * min(candidate.base_score * 20.0, 1.0)
    )


class KnowledgeReranker:
    """Configurable cross-encoder reranker (HTTP provider with deterministic local physics fallback)."""

    def __init__(self, settings: Settings, *, client: httpx.AsyncClient | None = None) -> None:
        self._enabled = settings.rerank_enabled
        self._base_url = settings.rerank_base_url
        self._api_key = settings.resolved_rerank_api_key()
        self._model = settings.rerank_model
        self._timeout = settings.request_timeout_seconds
        self._client = client

    @property
    def enabled(self) -> bool:
        return self._enabled

    async def rerank(
        self,
        query: str,
        candidates: Sequence[RerankCandidate],
        *,
        top_n: int,
        force_enable: bool | None = None,
    ) -> list[tuple[str, float]]:
        ranked, _backend = await self.rerank_with_backend(
            query, candidates, top_n=top_n, force_enable=force_enable
        )
        return ranked

    async def rerank_with_backend(
        self,
        query: str,
        candidates: Sequence[RerankCandidate],
        *,
        top_n: int,
        force_enable: bool | None = None,
    ) -> tuple[list[tuple[str, float]], str]:
        use_rerank = self._enabled if force_enable is None else force_enable
        if not use_rerank or len(candidates) <= 1:
            return [(item.id, item.base_score) for item in candidates[:top_n]], "none"

        remote_configured = bool(self._base_url and self._model)
        if remote_configured:
            remote = await self._remote_rerank(query, candidates, top_n=top_n)
            if remote is not None:
                return remote, "remote"

        scored = [(item.id, _local_cross_score(query, item)) for item in candidates]
        scored.sort(key=lambda pair: (-pair[1], pair[0]))
        return scored[:top_n], "fallback_local" if remote_configured else "local"

    async def _remote_rerank(
        self, query: str, candidates: Sequence[RerankCandidate], *, top_n: int
    ) -> list[tuple[str, float]] | None:
        assert self._base_url is not None and self._model is not None
        headers = {"Content-Type": "application/json"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"
        payload = {
            "model": self._model,
            "query": query,
            "top_n": min(top_n, len(candidates)),
            "documents": [
                f"{item.title} {item.heading_path or ''}\n{item.text[:1_600]}".strip() for item in candidates
            ],
        }
        http = self._client or httpx.AsyncClient(
            base_url=self._base_url, timeout=httpx.Timeout(self._timeout), follow_redirects=False
        )
        own = self._client is None
        try:
            response = await http.post("/rerank", json=payload, headers=headers)
            response.raise_for_status()
            data = response.json()
            results = data.get("results") if isinstance(data, dict) else None
            if not isinstance(results, list):
                return None
            out: list[tuple[str, float]] = []
            for entry in results:
                if not isinstance(entry, dict):
                    continue
                idx = entry.get("index")
                score = entry.get("relevance_score", entry.get("score"))
                if isinstance(idx, int) and 0 <= idx < len(candidates) and isinstance(score, int | float):
                    out.append((candidates[idx].id, float(score)))
            if not out:
                return None
            out.sort(key=lambda pair: (-pair[1], pair[0]))
            return out[:top_n]
        except Exception as error:
            logger.warning("Remote rerank failed (%s); falling back to local reranker", type(error).__name__)
            return None
        finally:
            if own:
                await http.aclose()
