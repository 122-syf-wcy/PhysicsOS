from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
from pydantic import Field
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.api.deps import get_db_session, require_cookie_writer
from physicsos_api.config import Settings
from physicsos_api.identity.provider import current_actor
from physicsos_api.knowledge.access import MediaType, Visibility
from physicsos_api.knowledge.library import (
    DocumentMetadata,
    DocumentNotFound,
    InvalidResource,
    KnowledgeError,
    KnowledgeLibrary,
    PublisherRequired,
    ReplacementInput,
    ResourceInput,
    RevisionConflict,
    RevisionInput,
)
from physicsos_api.knowledge.retrieval import RetrievalMode
from physicsos_api.schemas import Actor, Citation, OpaqueId, StrictModel

router = APIRouter(prefix="/physicsos/v1/knowledge", tags=["knowledge"])
DbSession = Annotated[AsyncSession, Depends(get_db_session)]
ReadActor = Annotated[Actor, Depends(current_actor)]
WriteActor = Annotated[Actor, Depends(require_cookie_writer)]


class KnowledgeSearchRequest(StrictModel):
    query: str = Field(min_length=1, max_length=2_000)
    limit: int = Field(default=8, ge=1, le=20)
    mode: RetrievalMode = "hybrid"
    rerank: bool | None = None


class KnowledgeSearchHit(StrictModel):
    title: str
    source_kind: str
    excerpt: str
    score: float
    lexical_rank: int | None = None
    vector_rank: int | None = None
    degraded_channels: list[str] = Field(default_factory=list)
    reranked: bool = False
    citation: Citation


def get_knowledge_library(request: Request) -> KnowledgeLibrary:
    settings: Settings = request.app.state.settings

    async def authorize_commit(actor: Actor) -> None:
        if await current_actor(request) != actor:
            raise HTTPException(status_code=403, detail="publisher authorization changed")

    return KnowledgeLibrary(settings, authorize_commit=authorize_commit)


Library = Annotated[KnowledgeLibrary, Depends(get_knowledge_library)]
_ERROR_CODES = {
    PublisherRequired: status.HTTP_403_FORBIDDEN,
    DocumentNotFound: status.HTTP_404_NOT_FOUND,
    RevisionConflict: status.HTTP_409_CONFLICT,
    InvalidResource: status.HTTP_422_UNPROCESSABLE_CONTENT,
}


def _http_error(error: KnowledgeError) -> HTTPException:
    return HTTPException(status_code=_ERROR_CODES[type(error)], detail=str(error))


@router.post("/documents", status_code=status.HTTP_201_CREATED)
async def publish_document(
    body: ResourceInput, actor: WriteActor, session: DbSession, library: Library
) -> DocumentMetadata:
    try:
        return await library.publish(session, actor, body)
    except KnowledgeError as error:
        raise _http_error(error) from error


@router.post("/documents/upload", status_code=status.HTTP_201_CREATED)
async def upload_document(
    actor: WriteActor,
    session: DbSession,
    library: Library,
    file: Annotated[UploadFile, File(...)],
    title: Annotated[str, Form(min_length=1, max_length=512)],
    visibility: Annotated[Visibility, Form()] = "school",
    rights_attested: Annotated[bool, Form()] = False,
    media_type: Annotated[MediaType | None, Form()] = None,
) -> DocumentMetadata:
    raw = await file.read()
    resolved_type: MediaType
    if media_type is not None:
        resolved_type = media_type
    else:
        ct = (file.content_type or "").split(";", 1)[0].strip().lower()
        name = (file.filename or "").lower()
        if ct == "application/pdf" or name.endswith(".pdf"):
            resolved_type = "application/pdf"
        elif ct in {"text/markdown", "text/x-markdown"} or name.endswith((".md", ".markdown")):
            resolved_type = "text/markdown"
        elif ct == "text/html" or name.endswith((".html", ".htm")):
            resolved_type = "text/html"
        elif name.endswith(".json"):
            resolved_type = "application/vnd.physicsos.question-bank+json"
        else:
            resolved_type = "text/plain"
    try:
        return await library.publish_binary(
            session,
            actor,
            title=title,
            content=raw,
            media_type=resolved_type,
            visibility=visibility,
            rights_attested=rights_attested,
            source_metadata={"filename": (file.filename or "")[:200], "byteSize": len(raw)},
        )
    except KnowledgeError as error:
        raise _http_error(error) from error


@router.post("/search", response_model=list[KnowledgeSearchHit])
async def search_documents(
    body: KnowledgeSearchRequest, request: Request, actor: ReadActor, session: DbSession
) -> list[KnowledgeSearchHit]:
    hits = await request.app.state.knowledge_retriever.search(
        session,
        actor,
        body.query,
        limit=body.limit,
        mode=body.mode,
        rerank=body.rerank,
    )
    return [
        KnowledgeSearchHit(
            title=hit.title,
            source_kind=hit.source_kind,
            excerpt=hit.excerpt,
            score=hit.score,
            lexical_rank=hit.lexical_rank,
            vector_rank=hit.vector_rank,
            degraded_channels=list(hit.degraded_channels),
            reranked=hit.reranked,
            citation=hit.citation,
        )
        for hit in hits
    ]


@router.get("/documents")
async def list_documents(
    actor: ReadActor,
    session: DbSession,
    library: Library,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0, le=100_000)] = 0,
) -> list[DocumentMetadata]:
    return await library.list_documents(session, actor, limit=limit, offset=offset)


@router.get("/documents/{document_id}")
async def get_document(
    document_id: OpaqueId, actor: ReadActor, session: DbSession, library: Library
) -> DocumentMetadata:
    try:
        return await library.get_document(session, actor, document_id)
    except DocumentNotFound as error:
        raise _http_error(error) from error


@router.patch("/documents/{document_id}")
async def replace_document(
    document_id: OpaqueId, body: ReplacementInput, actor: WriteActor, session: DbSession, library: Library
) -> DocumentMetadata:
    """Replace the resource and publish its new revision."""
    try:
        return await library.replace(session, actor, document_id, body)
    except KnowledgeError as error:
        raise _http_error(error) from error


@router.post("/documents/{document_id}/unpublish")
async def unpublish_document(
    document_id: OpaqueId, body: RevisionInput, actor: WriteActor, session: DbSession, library: Library
) -> DocumentMetadata:
    try:
        return await library.unpublish(session, actor, document_id, body.expected_revision)
    except KnowledgeError as error:
        raise _http_error(error) from error
