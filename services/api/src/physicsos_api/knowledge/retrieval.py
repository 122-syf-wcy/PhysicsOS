from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import uuid4

from pgvector.sqlalchemy import Vector
from sqlalchemy import ColumnClause, Float, Select, bindparam, cast, func, literal_column, select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent_os.observability import safe_error_code
from physicsos_api.config import Settings
from physicsos_api.db.models import EMBEDDING_DIMENSIONS, KnowledgeChunk, KnowledgeDocument
from physicsos_api.knowledge.access import current_chunk, published_for
from physicsos_api.knowledge.embeddings import EmbeddingBatch, EmbeddingClient, EmbeddingUnavailable
from physicsos_api.knowledge.rerank import KnowledgeReranker, RerankCandidate
from physicsos_api.knowledge.splitting import lexical_query_terms
from physicsos_api.schemas import Actor, Citation

logger = logging.getLogger(__name__)
_ChunkVersion = tuple[str, int, int, str]
_SIMPLE: ColumnClause[str] = literal_column("'simple'")
RetrievalMode = Literal["hybrid", "lexical", "vector"]
ObservationSink = Callable[[Sequence[Mapping[str, Any]]], Awaitable[None]]


def _observation_start() -> tuple[datetime, float]:
    return datetime.now(UTC), time.perf_counter()


def _append_observation(
    target: list[dict[str, Any]] | None,
    *,
    stage: str,
    status: str,
    started: tuple[datetime, float],
    invocation_id: str,
    error_code: str | None = None,
    attributes: Mapping[str, Any] | None = None,
) -> None:
    if target is None:
        return
    target.append({
        "stage": stage,
        "status": status,
        "startedAt": started[0],
        "durationMs": max(0, int((time.perf_counter() - started[1]) * 1_000)),
        "errorCode": error_code,
        "attributes": dict(attributes or {}),
        "invocationId": f"{invocation_id}:{len(target)}",
    })


@dataclass(frozen=True, slots=True)
class RetrievedEvidence:
    citation: Citation
    title: str
    source_kind: str
    excerpt: str
    score: float
    lexical_rank: int | None
    vector_rank: int | None
    degraded_channels: tuple[str, ...] = ()
    reranked: bool = False
    fusion_rank: int | None = None
    fusion_score: float | None = None


@dataclass(frozen=True, slots=True)
class _CurrentEvidence:
    citation: Citation
    title: str
    source_kind: str
    heading_path: str | None
    embedding_model: str | None


def _scoped_versions(actor: Actor) -> Select[str, int, int, str]:
    return (
        select(
            KnowledgeChunk.id,
            KnowledgeChunk.document_revision,
            KnowledgeChunk.index_generation,
            KnowledgeChunk.content_sha256,
        )
        .join(KnowledgeDocument, KnowledgeDocument.id == KnowledgeChunk.document_id)
        .where(published_for(actor), current_chunk())
    )


def _lexical_rank(actor: Actor, terms: tuple[str, ...], limit: int) -> Select[str, int, int, str]:
    query = func.to_tsquery(_SIMPLE, " | ".join(terms))
    corpus = func.to_tsvector(_SIMPLE, KnowledgeChunk.lexical_text)
    return (
        _scoped_versions(actor)
        .where(corpus.bool_op("@@")(query))
        .order_by(func.ts_rank(corpus, query).desc(), KnowledgeChunk.id)
        .limit(limit)
    )


def _dense_rank(
    actor: Actor, batch: EmbeddingBatch, limit: int, *, use_vector_index: bool = False
) -> Select[str, int, int, str]:
    vector_type = Vector(EMBEDDING_DIMENSIONS)
    query = cast(bindparam("query_embedding", batch.vectors[0], type_=vector_type), vector_type)
    if use_vector_index:
        # Large-corpus mode: allow PG planner to use HNSW index directly without MATERIALIZED fence.
        distance = KnowledgeChunk.embedding.op("<=>", return_type=Float())(query)
        return (
            _scoped_versions(actor)
            .where(KnowledgeChunk.embedding_model == batch.model_key, KnowledgeChunk.embedding.is_not(None))
            .order_by(distance, KnowledgeChunk.id)
            .limit(limit)
        )
    # Small-corpus mode: exact cosine inside authorized scope without HNSW/MATERIALIZED conflict.
    scoped = (
        _scoped_versions(actor)
        .add_columns(KnowledgeChunk.embedding)
        .where(KnowledgeChunk.embedding_model == batch.model_key, KnowledgeChunk.embedding.is_not(None))
        .cte("scoped_embeddings")
    )
    distance = scoped.c.embedding.op("<=>", return_type=Float())(query)
    return (
        select(scoped.c.id, scoped.c.document_revision, scoped.c.index_generation, scoped.c.content_sha256)
        .order_by(distance, scoped.c.id)
        .limit(limit)
    )


async def _rank_versions(
    session: AsyncSession, statement: Select[str, int, int, str]
) -> dict[_ChunkVersion, int]:
    result = await session.execute(statement)
    return {
        (chunk_id, revision, generation, digest): rank
        for rank, (chunk_id, revision, generation, digest) in enumerate(result.tuples(), start=1)
    }


async def _load_current(
    session: AsyncSession, actor: Actor, ids: Sequence[str]
) -> dict[_ChunkVersion, _CurrentEvidence]:
    if not ids:
        return {}
    result = await session.execute(
        _scoped_versions(actor)
        .add_columns(
            KnowledgeChunk.document_id,
            KnowledgeChunk.anchor,
            KnowledgeChunk.heading_path,
            KnowledgeChunk.text,
            KnowledgeDocument.title,
            KnowledgeDocument.source_kind,
            KnowledgeChunk.embedding_model,
            KnowledgeChunk.embedding.is_not(None).label("has_embedding"),
        )
        .where(KnowledgeChunk.id.in_(ids))
    )
    return {
        (row.id, row.document_revision, row.index_generation, row.content_sha256): _CurrentEvidence(
            citation=Citation(
                document_id=row.document_id,
                document_revision=row.document_revision,
                chunk_id=row.id,
                content_sha256=row.content_sha256,
                anchor=row.anchor,
                quote=row.text[:2_000],
                heading_path=row.heading_path,
            ),
            title=row.title,
            source_kind=row.source_kind,
            heading_path=row.heading_path,
            embedding_model=row.embedding_model if row.has_embedding else None,
        )
        for row in result
    }


class KnowledgeRetriever:
    """Tenant-filtered lexical, dense, RRF hybrid and optional rerank retrieval over active revisions."""

    def __init__(
        self,
        settings: Settings,
        embeddings: EmbeddingClient | None = None,
        reranker: KnowledgeReranker | None = None,
    ) -> None:
        self._settings = settings
        self._embeddings = embeddings or EmbeddingClient(settings)
        self._reranker = reranker or KnowledgeReranker(settings)

    async def resolve_citations(
        self,
        session: AsyncSession,
        actor: Actor,
        citations: list[Citation],
    ) -> tuple[Citation, ...]:
        ids = tuple(dict.fromkeys(item.chunk_id for item in citations))[:12]
        current = await _load_current(session, actor, ids)
        by_id = {evidence.citation.chunk_id: evidence.citation for evidence in current.values()}
        verified: dict[str, Citation] = {}
        for requested in citations:
            actual = by_id.get(requested.chunk_id)
            if (
                actual is not None
                and actual.document_id == requested.document_id
                and actual.document_revision == requested.document_revision
                and actual.content_sha256 == requested.content_sha256
                and actual.anchor == requested.anchor
            ):
                verified[actual.chunk_id] = actual
        return tuple(verified.values())

    async def search(
        self,
        session: AsyncSession,
        actor: Actor,
        query: str,
        *,
        limit: int = 8,
        mode: RetrievalMode = "hybrid",
        rerank: bool | None = None,
        observation_sink: ObservationSink | None = None,
    ) -> tuple[RetrievedEvidence, ...]:
        invocation_id = uuid4().hex
        observations: list[dict[str, Any]] = []
        overall = _observation_start()
        try:
            hits = await self._search_impl(
                session, actor, query, limit=limit, mode=mode, rerank=rerank,
                _observations=observations, _invocation_id=invocation_id,
            )
        except asyncio.CancelledError:
            _append_observation(
                observations, stage="retrieval_complete", status="cancelled", started=overall,
                invocation_id=invocation_id, error_code="RUN_CANCELLED",
                attributes={"retrievalMode": mode},
            )
            await self._flush_observations(observation_sink, observations)
            raise
        except Exception as error:
            failed_stage = "retrieval_complete"
            _append_observation(
                observations, stage=failed_stage, status="failed", started=overall,
                invocation_id=invocation_id, error_code=safe_error_code(error),
                attributes={"retrievalMode": mode},
            )
            await self._flush_observations(observation_sink, observations)
            raise

        stage_channels = {
            "retrieval_embedding": "embedding",
            "retrieval_lexical": "lexical",
            "retrieval_vector": "dense",
            "retrieval_rerank": "rerank",
        }
        failed_channels = {
            stage_channels[item["stage"]]
            for item in observations
            if item["stage"] in stage_channels and item["status"] in {"failed", "degraded"}
        }
        degraded = set(failed_channels)
        for hit in hits:
            degraded.update(hit.degraded_channels)
        fusion: dict[str, Any] = next(
            (item["attributes"] for item in observations if item["stage"] == "retrieval_fusion"), {}
        )
        ranking_rows = [
            {
                "finalRank": index,
                "finalScore": hit.score,
                **({"fusionRank": hit.fusion_rank} if hit.fusion_rank is not None else {}),
                **({"fusionScore": hit.fusion_score} if hit.fusion_score is not None else {}),
                **({"lexicalRank": hit.lexical_rank} if hit.lexical_rank is not None else {}),
                **({"vectorRank": hit.vector_rank} if hit.vector_rank is not None else {}),
            }
            for index, hit in enumerate(hits[:20], start=1)
        ]
        reason = None
        for item in observations:
            candidate_reason = item.get("attributes", {}).get("outcomeReason")
            if isinstance(candidate_reason, str):
                reason = candidate_reason
                break
        complete_attributes: dict[str, Any] = {
            "retrievalMode": mode,
            "resultCount": len(hits),
            "candidateCount": fusion.get("candidateCount", len(hits)),
            "lexicalCandidates": fusion.get("lexicalCandidates", 0),
            "vectorCandidates": fusion.get("vectorCandidates", 0),
            "fusionCandidates": fusion.get("candidateCount", len(hits)),
            "rerankCandidates": next((
                item["attributes"].get("rerankCandidates", 0)
                for item in observations if item["stage"] == "retrieval_rerank"
            ), 0),
            "scoreKind": "reranker" if any(hit.reranked for hit in hits) else "rrf" if hits else "none",
            "reranked": any(hit.reranked for hit in hits),
            "degradedChannels": sorted(degraded),
            "rankings": ranking_rows,
        }
        if reason:
            complete_attributes["outcomeReason"] = reason
        _append_observation(
            observations,
            stage="retrieval_complete",
            status="degraded" if degraded else "completed",
            started=overall,
            invocation_id=invocation_id,
            attributes=complete_attributes,
        )
        await self._flush_observations(observation_sink, observations)
        return hits

    @staticmethod
    async def _flush_observations(
        sink: ObservationSink | None, observations: Sequence[Mapping[str, Any]]
    ) -> None:
        if sink is None or not observations:
            return
        try:
            await sink(observations)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            logger.warning("Knowledge retrieval observation skipped (%s)", type(error).__name__)

    async def _search_impl(
        self,
        session: AsyncSession,
        actor: Actor,
        query: str,
        *,
        limit: int = 8,
        mode: RetrievalMode = "hybrid",
        rerank: bool | None = None,
        _observations: list[dict[str, Any]] | None = None,
        _invocation_id: str = "",
    ) -> tuple[RetrievedEvidence, ...]:
        normalized = " ".join(query[:2_000].split())
        if not normalized:
            _append_observation(
                _observations, stage="retrieval_fusion", status="skipped",
                started=_observation_start(), invocation_id=_invocation_id,
                attributes={"outcomeReason": "empty_query"},
            )
            return ()
        # Fast-path when the actor has no published documents; this avoids cold-loading jieba and embeddings.
        if hasattr(session, "scalar"):
            has_docs = await session.scalar(select(KnowledgeDocument.id).where(published_for(actor)).limit(1))
            if has_docs is None:
                _append_observation(
                    _observations, stage="retrieval_fusion", status="skipped",
                    started=_observation_start(), invocation_id=_invocation_id,
                    attributes={"outcomeReason": "no_published_documents"},
                )
                return ()
        lexical_started = _observation_start()
        terms = await asyncio.to_thread(lexical_query_terms, normalized)
        if not terms and mode == "lexical":
            _append_observation(
                _observations, stage="retrieval_lexical", status="skipped",
                started=lexical_started, invocation_id=_invocation_id,
                attributes={"outcomeReason": "no_lexical_terms"},
            )
            return ()

        bounded = min(max(limit, 1), 20)
        candidate_limit = max(bounded * 4, 24)
        batch: EmbeddingBatch | None = None
        if mode in ("hybrid", "vector"):
            if self._embeddings.enabled:
                embedding_started = _observation_start()
                try:
                    batch = await self._embeddings.embed((normalized,))
                except EmbeddingUnavailable:
                    _append_observation(
                        _observations, stage="retrieval_embedding", status="failed",
                        started=embedding_started, invocation_id=_invocation_id,
                        error_code="EMBEDDING_UNAVAILABLE",
                    )
                    logger.warning(
                        "Knowledge retrieval used lexical mode because the embedding provider failed"
                    )
                else:
                    _append_observation(
                        _observations, stage="retrieval_embedding", status="completed",
                        started=embedding_started, invocation_id=_invocation_id,
                    )
            else:
                skipped_started = _observation_start()
                _append_observation(
                    _observations, stage="retrieval_embedding", status="skipped",
                    started=skipped_started, invocation_id=_invocation_id,
                    attributes={"outcomeReason": "embedding_not_configured"},
                )

        lexical_ranks: dict[_ChunkVersion, int] = {}
        if mode in ("hybrid", "lexical") and terms:
            try:
                lexical_ranks = await _rank_versions(session, _lexical_rank(actor, terms, candidate_limit))
            except Exception as error:
                _append_observation(
                    _observations, stage="retrieval_lexical", status="failed",
                    started=lexical_started, invocation_id=_invocation_id,
                    error_code=safe_error_code(error),
                )
                raise
            _append_observation(
                _observations, stage="retrieval_lexical", status="completed",
                started=lexical_started, invocation_id=_invocation_id,
                attributes={"candidateCount": len(lexical_ranks), "lexicalCandidates": len(lexical_ranks)},
            )
        elif mode in ("hybrid", "lexical"):
            _append_observation(
                _observations, stage="retrieval_lexical", status="skipped",
                started=lexical_started, invocation_id=_invocation_id,
                attributes={"outcomeReason": "no_lexical_terms"},
            )

        vector_ranks: dict[_ChunkVersion, int] = {}
        if mode in ("hybrid", "vector") and batch is not None:
            vector_started = _observation_start()
            try:
                async with session.begin_nested():
                    vector_ranks = await _rank_versions(
                        session,
                        _dense_rank(
                            actor,
                            batch,
                            candidate_limit,
                            use_vector_index=self._settings.vector_index_enabled,
                        ),
                    )
            except DBAPIError as error:
                _append_observation(
                    _observations, stage="retrieval_vector", status="failed",
                    started=vector_started, invocation_id=_invocation_id,
                    error_code="DENSE_QUERY_FAILED",
                )
                if error.connection_invalidated:
                    raise
                logger.warning("Knowledge retrieval used fallback ranking after dense query failure")
            else:
                _append_observation(
                    _observations, stage="retrieval_vector", status="completed",
                    started=vector_started, invocation_id=_invocation_id,
                    attributes={"candidateCount": len(vector_ranks), "vectorCandidates": len(vector_ranks)},
                )
        elif mode in ("hybrid", "vector"):
            skipped_started = _observation_start()
            _append_observation(
                _observations, stage="retrieval_vector", status="skipped",
                started=skipped_started, invocation_id=_invocation_id,
                attributes={
                    "outcomeReason": (
                        "embedding_unavailable" if self._embeddings.enabled else "embedding_not_configured"
                    )
                },
            )

        fusion_started = _observation_start()
        versions = lexical_ranks.keys() | vector_ranks.keys()
        if not versions:
            _append_observation(
                _observations, stage="retrieval_fusion", status="skipped",
                started=fusion_started, invocation_id=_invocation_id,
                attributes={
                    "outcomeReason": "no_candidates",
                    "lexicalCandidates": len(lexical_ranks),
                    "vectorCandidates": len(vector_ranks),
                },
            )
            return ()
        current = await _load_current(session, actor, tuple({version[0] for version in versions}))
        model_key = batch.model_key if batch else None
        vector_rank_count = len(vector_ranks)
        vector_ranks = {
            version: rank
            for version, rank in vector_ranks.items()
            if version in current and current[version].embedding_model == model_key
        }
        if vector_rank_count and not vector_ranks and model_key is not None:
            _append_observation(
                _observations,
                stage="retrieval_vector",
                status="degraded",
                started=vector_started,
                invocation_id=_invocation_id,
                error_code="EMBEDDING_INDEX_MODEL_MISMATCH",
                attributes={"outcomeReason": "embedding_index_model_mismatch"},
            )
        hits: list[RetrievedEvidence] = []
        for version, evidence in current.items():
            lexical_rank = lexical_ranks.get(version)
            vector_rank = vector_ranks.get(version)
            if lexical_rank is None and vector_rank is None:
                continue
            score = sum(1.0 / (60 + rank) for rank in (lexical_rank, vector_rank) if rank is not None)
            degraded = (
                ()
                if mode == "lexical" or (vector_ranks and evidence.embedding_model == model_key)
                else ("dense",)
            )
            hits.append(
                RetrievedEvidence(
                    citation=evidence.citation,
                    title=evidence.title,
                    source_kind=evidence.source_kind,
                    excerpt=evidence.citation.quote,
                    score=score,
                    lexical_rank=lexical_rank,
                    vector_rank=vector_rank,
                    degraded_channels=degraded,
                    fusion_score=score,
                )
            )
        hits.sort(key=lambda item: (-item.score, item.citation.chunk_id))
        hits = [replace(hit, fusion_rank=index) for index, hit in enumerate(hits, start=1)]
        _append_observation(
            _observations,
            stage="retrieval_fusion",
            status="completed",
            started=fusion_started,
            invocation_id=_invocation_id,
            attributes={
                "candidateCount": len(hits),
                "fusionCandidates": len(hits),
                "lexicalCandidates": len(lexical_ranks),
                "vectorCandidates": len(vector_ranks),
            },
        )

        use_rerank = self._reranker.enabled if rerank is None else rerank
        if use_rerank and len(hits) > 1:
            candidates = [
                RerankCandidate(
                    id=item.citation.chunk_id,
                    title=item.title,
                    heading_path=item.citation.heading_path,
                    text=item.excerpt,
                    base_score=item.score,
                )
                for item in hits[: min(len(hits), max(bounded * 3, 24))]
            ]
            rerank_started = _observation_start()
            try:
                reranked_pairs, rerank_backend = await self._reranker.rerank_with_backend(
                    normalized, candidates, top_n=bounded, force_enable=True
                )
            except Exception as error:
                _append_observation(
                    _observations, stage="retrieval_rerank", status="failed",
                    started=rerank_started, invocation_id=_invocation_id,
                    error_code=safe_error_code(error),
                    attributes={"rerankCandidates": len(candidates)},
                )
                raise
            _append_observation(
                _observations, stage="retrieval_rerank",
                status="degraded" if rerank_backend == "fallback_local" else "completed",
                started=rerank_started, invocation_id=_invocation_id,
                attributes={
                    "rerankCandidates": len(candidates),
                    "resultCount": len(reranked_pairs),
                    "reranked": True,
                    "rerankBackend": rerank_backend,
                },
                error_code="RERANK_REMOTE_FALLBACK" if rerank_backend == "fallback_local" else None,
            )
            by_id = {item.citation.chunk_id: item for item in hits}
            reranked_hits: list[RetrievedEvidence] = []
            for chunk_id, new_score in reranked_pairs:
                orig = by_id.get(chunk_id)
                if orig is None:
                    continue
                reranked_hits.append(
                    RetrievedEvidence(
                        citation=orig.citation,
                        title=orig.title,
                        source_kind=orig.source_kind,
                        excerpt=orig.excerpt,
                        score=new_score,
                        lexical_rank=orig.lexical_rank,
                        vector_rank=orig.vector_rank,
                        degraded_channels=orig.degraded_channels,
                        reranked=True,
                        fusion_rank=orig.fusion_rank,
                        fusion_score=orig.fusion_score,
                    )
                )
            return tuple(reranked_hits[:bounded])

        if use_rerank:
            reason = "not_enough_candidates"
        else:
            reason = "rerank_disabled"
        _append_observation(
            _observations,
            stage="retrieval_rerank",
            status="skipped",
            started=_observation_start(),
            invocation_id=_invocation_id,
            attributes={"outcomeReason": reason, "reranked": False, "rerankBackend": "none"},
        )
        return tuple(hits[:bounded])
