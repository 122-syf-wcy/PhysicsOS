from __future__ import annotations

import asyncio
import hashlib
import logging
import unicodedata
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Literal
from uuid import uuid4

from pydantic import Field, StringConstraints, field_validator
from sqlalchemy import Select, and_, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.config import Settings
from physicsos_api.db.models import KnowledgeChunk, KnowledgeDocument
from physicsos_api.knowledge.access import (
    PUBLISHED,
    RIGHTS_BASIS,
    SOURCE_KINDS,
    WITHDRAWN,
    MediaType,
    Visibility,
    current_chunk,
    is_publisher,
    may_write,
    published_for,
)
from physicsos_api.knowledge.embeddings import EmbeddingBatch, EmbeddingClient, EmbeddingUnavailable
from physicsos_api.knowledge.splitting import KnowledgeChunkDraft, chunk_sections, extract_sections
from physicsos_api.schemas import Actor, StrictModel

logger = logging.getLogger(__name__)
MAX_TEXT_CHARS = 32_000
MAX_TEXT_BYTES = 96_000
MAX_UPLOAD_BYTES = 12_000_000
MAX_CHUNKS = 64
MAX_UPLOAD_CHUNKS = 256
_MEDIA_TYPES = {kind: media_type for media_type, kind in SOURCE_KINDS.items()}


class ResourceInput(StrictModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=512)]
    text: str = Field(min_length=1, max_length=MAX_TEXT_CHARS)
    media_type: MediaType
    visibility: Visibility
    rights_attested: Literal[True] = Field(
        description=(
            "I authored this instructional material and can share it with the selected audience. "
            "It excludes student work, learner records and quiz answers."
        )
    )

    @field_validator("title")
    @classmethod
    def validate_title(cls, value: str) -> str:
        if any(unicodedata.category(char) in {"Cc", "Cs"} for char in value):
            raise ValueError("title contains invalid characters")
        return unicodedata.normalize("NFC", value)

    @field_validator("rights_attested", mode="before")
    @classmethod
    def require_attestation(cls, value: object) -> Literal[True]:
        if value is not True:
            raise ValueError("explicit rights and instructional-content attestation is required")
        return True


class RevisionInput(StrictModel):
    expected_revision: int = Field(strict=True, ge=1, le=2_147_483_647)


class ReplacementInput(ResourceInput, RevisionInput):
    pass


class DocumentMetadata(StrictModel):
    id: str
    title: str
    source_kind: str
    source_ref: str
    source_revision: int
    source_sha256: str
    media_type: MediaType
    visibility: str
    status: str
    rights_basis: str
    active_index_generation: int
    chunk_count: int
    index_mode: Literal["hybrid", "lexical", "inactive"]
    can_replace: bool
    can_unpublish: bool
    created_at: datetime
    updated_at: datetime


class KnowledgeError(Exception):
    pass


class PublisherRequired(KnowledgeError):
    pass


class DocumentNotFound(KnowledgeError):
    pass


class RevisionConflict(KnowledgeError):
    pass


class InvalidResource(KnowledgeError):
    pass


@dataclass(frozen=True, slots=True)
class _PreparedSource:
    source_sha256: str
    chunks: tuple[KnowledgeChunkDraft, ...]
    embeddings: EmbeddingBatch | None


def _split_resource(resource: ResourceInput) -> tuple[str, tuple[KnowledgeChunkDraft, ...]]:
    try:
        sections = extract_sections(
            resource.text.encode("utf-8"), resource.media_type, max_bytes=MAX_TEXT_BYTES
        )
        chunks = chunk_sections(sections, max_chunks=MAX_CHUNKS)
    except UnicodeError as error:
        raise InvalidResource("resource text must be valid UTF-8") from error
    except ValueError as error:
        raise InvalidResource(str(error)) from error
    canonical = "\n\n".join(section.text for section in sections)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest(), chunks


def _split_binary(content: bytes, media_type: MediaType) -> tuple[str, tuple[KnowledgeChunkDraft, ...]]:
    try:
        sections = extract_sections(content, media_type, max_bytes=MAX_UPLOAD_BYTES)
        chunks = chunk_sections(sections, max_chunks=MAX_UPLOAD_CHUNKS)
    except UnicodeError as error:
        raise InvalidResource("resource text must be valid UTF-8") from error
    except ValueError as error:
        raise InvalidResource(str(error)) from error
    return hashlib.sha256(content).hexdigest(), chunks


def _metadata_query(actor: Actor) -> Select[KnowledgeDocument, int, int, int, bool, bool]:
    published = KnowledgeDocument.status == PUBLISHED
    owner_write = may_write(actor)
    moderate = may_write(actor, moderate_school=True)
    return (
        select(
            KnowledgeDocument,
            func.count(KnowledgeChunk.id),
            func.count(KnowledgeChunk.embedding_model).filter(KnowledgeChunk.embedding.is_not(None)),
            func.count(KnowledgeChunk.embedding_model.distinct()),
            and_(published, owner_write),
            and_(published, moderate),
        )
        .outerjoin(KnowledgeChunk, and_(KnowledgeChunk.document_id == KnowledgeDocument.id, current_chunk()))
        .where(or_(published_for(actor), and_(KnowledgeDocument.status == WITHDRAWN, moderate)))
        .group_by(KnowledgeDocument.id)
        .execution_options(populate_existing=True)
    )


def _metadata(
    document: KnowledgeDocument,
    chunk_count: int,
    vector_count: int,
    model_count: int,
    can_replace: bool,
    can_unpublish: bool,
) -> DocumentMetadata:
    index_mode: Literal["hybrid", "lexical", "inactive"]
    if not chunk_count:
        index_mode = "inactive"
    elif chunk_count == vector_count and model_count == 1:
        index_mode = "hybrid"
    else:
        index_mode = "lexical"
    return DocumentMetadata(
        id=document.id,
        title=document.title,
        source_kind=document.source_kind,
        source_ref=document.source_ref,
        source_revision=document.source_revision,
        source_sha256=document.source_sha256,
        media_type=_MEDIA_TYPES[document.source_kind],
        visibility=document.visibility,
        status=document.status,
        rights_basis=document.rights_basis,
        active_index_generation=document.active_index_generation,
        chunk_count=chunk_count,
        index_mode=index_mode,
        can_replace=can_replace,
        can_unpublish=can_unpublish,
        created_at=document.created_at,
        updated_at=document.updated_at,
    )


class KnowledgeLibrary:
    """Publish complete index generations in a single write transaction per operation."""

    def __init__(
        self,
        settings: Settings,
        embeddings: EmbeddingClient | None = None,
        *,
        authorize_commit: Callable[[Actor], Awaitable[None]] | None = None,
    ) -> None:
        self._embeddings = embeddings or EmbeddingClient(settings)
        self._authorize_commit = authorize_commit

    async def list_documents(
        self, session: AsyncSession, actor: Actor, *, limit: int = 50, offset: int = 0
    ) -> list[DocumentMetadata]:
        rows = await session.execute(
            _metadata_query(actor)
            .order_by(KnowledgeDocument.updated_at.desc(), KnowledgeDocument.id)
            .limit(limit)
            .offset(offset)
        )
        return [_metadata(*row) for row in rows.tuples()]

    async def get_document(self, session: AsyncSession, actor: Actor, document_id: str) -> DocumentMetadata:
        result = await session.execute(_metadata_query(actor).where(KnowledgeDocument.id == document_id))
        row = result.tuples().one_or_none()
        if row is None:
            raise DocumentNotFound("knowledge document not found")
        return _metadata(*row)

    async def publish(self, session: AsyncSession, actor: Actor, resource: ResourceInput) -> DocumentMetadata:
        _require_publisher(actor)
        prepared = await self._prepare(resource)
        if self._authorize_commit is not None:
            await self._authorize_commit(actor)
        document_id = f"kd_{uuid4().hex}"
        async with session.begin():
            session.add(
                KnowledgeDocument(
                    id=document_id,
                    account_id=actor.account_id,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    title=resource.title,
                    source_kind=SOURCE_KINDS[resource.media_type],
                    source_ref=f"physicsos:knowledge:{document_id}",
                    source_revision=1,
                    source_sha256=prepared.source_sha256,
                    visibility=resource.visibility,
                    status=PUBLISHED,
                    rights_basis=RIGHTS_BASIS,
                    active_index_generation=1,
                    created_by=actor.account_id,
                )
            )
            await session.flush()
            _insert_chunks(session, document_id, 1, 1, prepared)
            await session.flush()
            return await self.get_document(session, actor, document_id)

    async def replace(
        self, session: AsyncSession, actor: Actor, document_id: str, resource: ReplacementInput
    ) -> DocumentMetadata:
        _require_publisher(actor)
        # Authorize before embedding. A conditional UPDATE rechecks both access and revision at commit time.
        async with session.begin():
            await _check_revision(session, actor, document_id, resource.expected_revision)
        prepared = await self._prepare(resource)
        if self._authorize_commit is not None:
            await self._authorize_commit(actor)
        async with session.begin():
            generation = await _advance_revision(
                session,
                actor,
                document_id,
                resource.expected_revision,
                title=resource.title,
                source_kind=SOURCE_KINDS[resource.media_type],
                source_sha256=prepared.source_sha256,
                visibility=resource.visibility,
                active_index_generation=KnowledgeDocument.active_index_generation + 1,
            )
            _insert_chunks(session, document_id, resource.expected_revision + 1, generation, prepared)
            await session.flush()
            return await self.get_document(session, actor, document_id)

    async def unpublish(
        self, session: AsyncSession, actor: Actor, document_id: str, expected_revision: int
    ) -> DocumentMetadata:
        _require_publisher(actor)
        async with session.begin():
            await _advance_revision(
                session,
                actor,
                document_id,
                expected_revision,
                moderate_school=True,
                status=WITHDRAWN,
                active_index_generation=0,
            )
            return await self.get_document(session, actor, document_id)

    async def publish_binary(
        self,
        session: AsyncSession,
        actor: Actor,
        *,
        title: str,
        content: bytes,
        media_type: MediaType,
        visibility: Visibility,
        rights_attested: bool,
        source_metadata: dict[str, object] | None = None,
    ) -> DocumentMetadata:
        _require_publisher(actor)
        if not rights_attested:
            raise InvalidResource("explicit rights and instructional-content attestation is required")
        clean_title = unicodedata.normalize("NFC", title.strip())[:512]
        if not clean_title or any(unicodedata.category(ch) in {"Cc", "Cs"} for ch in clean_title):
            raise InvalidResource("invalid document title")
        prepared = await self._prepare_binary(content, media_type)
        if self._authorize_commit is not None:
            await self._authorize_commit(actor)
        document_id = f"kd_{uuid4().hex}"
        async with session.begin():
            session.add(
                KnowledgeDocument(
                    id=document_id,
                    account_id=actor.account_id,
                    owner_key=actor.owner_key,
                    school_id=actor.school_id,
                    title=clean_title,
                    source_kind=SOURCE_KINDS[media_type],
                    source_ref=f"physicsos:knowledge:{document_id}",
                    source_revision=1,
                    source_sha256=prepared.source_sha256,
                    visibility=visibility,
                    status=PUBLISHED,
                    rights_basis=RIGHTS_BASIS,
                    source_metadata=source_metadata,
                    active_index_generation=1,
                    created_by=actor.account_id,
                )
            )
            await session.flush()
            _insert_chunks(session, document_id, 1, 1, prepared)
            await session.flush()
            return await self.get_document(session, actor, document_id)

    async def _prepare(self, resource: ResourceInput) -> _PreparedSource:
        source_sha256, chunks = await asyncio.to_thread(_split_resource, resource)
        return await self._embed_prepared(source_sha256, chunks)

    async def _prepare_binary(self, content: bytes, media_type: MediaType) -> _PreparedSource:
        source_sha256, chunks = await asyncio.to_thread(_split_binary, content, media_type)
        return await self._embed_prepared(source_sha256, chunks)

    async def _embed_prepared(
        self, source_sha256: str, chunks: tuple[KnowledgeChunkDraft, ...]
    ) -> _PreparedSource:
        if self._embeddings.enabled:
            try:
                batch = await self._embeddings.embed([chunk.text for chunk in chunks])
                return _PreparedSource(source_sha256, chunks, batch)
            except EmbeddingUnavailable:
                logger.warning("Knowledge indexing used lexical mode because the embedding provider failed")
        return _PreparedSource(source_sha256, chunks, None)


def _require_publisher(actor: Actor) -> None:
    if not is_publisher(actor):
        raise PublisherRequired("only teachers and school administrators can publish knowledge")


async def _check_revision(
    session: AsyncSession,
    actor: Actor,
    document_id: str,
    expected_revision: int,
    *,
    moderate_school: bool = False,
) -> None:
    result = await session.execute(
        select(KnowledgeDocument.source_revision, KnowledgeDocument.status).where(
            KnowledgeDocument.id == document_id, may_write(actor, moderate_school=moderate_school)
        )
    )
    current = result.one_or_none()
    if current is None:
        raise DocumentNotFound("knowledge document not found")
    if current.source_revision != expected_revision or current.status != PUBLISHED:
        raise RevisionConflict("document revision or publication status has changed")


async def _advance_revision(
    session: AsyncSession,
    actor: Actor,
    document_id: str,
    expected_revision: int,
    *,
    moderate_school: bool = False,
    **changes: object,
) -> int:
    generation = await session.scalar(
        update(KnowledgeDocument)
        .where(
            KnowledgeDocument.id == document_id,
            KnowledgeDocument.status == PUBLISHED,
            KnowledgeDocument.source_revision == expected_revision,
            may_write(actor, moderate_school=moderate_school),
        )
        .values(source_revision=KnowledgeDocument.source_revision + 1, **changes)
        .returning(KnowledgeDocument.active_index_generation)
    )
    if generation is None:
        await _check_revision(session, actor, document_id, expected_revision, moderate_school=moderate_school)
        raise RevisionConflict("document changed before the operation committed")
    await session.execute(
        update(KnowledgeChunk)
        .where(KnowledgeChunk.document_id == document_id, KnowledgeChunk.is_current.is_(True))
        .values(is_current=False)
    )
    return generation


def _insert_chunks(
    session: AsyncSession, document_id: str, revision: int, generation: int, prepared: _PreparedSource
) -> None:
    batch = prepared.embeddings
    session.add_all(
        KnowledgeChunk(
            id=f"kc_{uuid4().hex}",
            document_id=document_id,
            document_revision=revision,
            index_generation=generation,
            anchor=draft.anchor,
            heading_path=draft.heading_path,
            text=draft.text,
            lexical_text=draft.lexical_text,
            content_sha256=draft.content_sha256,
            character_count=draft.character_count,
            page_number=draft.page_number,
            is_current=True,
            embedding_model=batch.model_key if batch else None,
            embedding=batch.vectors[index] if batch else None,
        )
        for index, draft in enumerate(prepared.chunks)
    )
