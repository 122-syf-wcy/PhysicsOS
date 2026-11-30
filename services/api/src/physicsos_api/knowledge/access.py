from __future__ import annotations

from typing import Literal

from sqlalchemy import ColumnElement, and_, false, or_

from physicsos_api.db.models import KnowledgeChunk, KnowledgeDocument
from physicsos_api.schemas import Actor

MediaType = Literal[
    "text/plain",
    "text/markdown",
    "application/pdf",
    "text/html",
    "application/vnd.physicsos.question-bank+json",
    "application/vnd.physicsos.courseware+html",
]
Visibility = Literal["private", "school"]
SOURCE_KINDS: dict[MediaType, str] = {
    "text/plain": "teacher_text",
    "text/markdown": "teacher_markdown",
    "application/pdf": "teacher_pdf",
    "text/html": "teacher_html",
    "application/vnd.physicsos.question-bank+json": "question_bank",
    "application/vnd.physicsos.courseware+html": "courseware",
}
RIGHTS_BASIS = "owned"
PUBLISHED = "published"
WITHDRAWN = "withdrawn"


def is_publisher(actor: Actor) -> bool:
    return actor.role in ("TEACHER", "SCHOOL_ADMIN", "SUPER_ADMIN")


def instructional_source() -> ColumnElement[bool]:
    return and_(
        KnowledgeDocument.source_kind.in_(SOURCE_KINDS.values()),
        KnowledgeDocument.rights_basis == RIGHTS_BASIS,
    )


def _owner(actor: Actor) -> ColumnElement[bool]:
    return and_(
        KnowledgeDocument.account_id == actor.account_id,
        KnowledgeDocument.owner_key == actor.owner_key,
    )


def published_for(actor: Actor) -> ColumnElement[bool]:
    return and_(
        instructional_source(),
        KnowledgeDocument.status == PUBLISHED,
        KnowledgeDocument.active_index_generation > 0,
        KnowledgeDocument.school_id == actor.school_id,
        or_(
            KnowledgeDocument.visibility == "school",
            and_(KnowledgeDocument.visibility == "private", _owner(actor)),
        ),
    )


def may_write(actor: Actor, *, moderate_school: bool = False) -> ColumnElement[bool]:
    if not is_publisher(actor):
        return false()
    ownership = _owner(actor)
    if moderate_school and actor.role in ("SCHOOL_ADMIN", "SUPER_ADMIN"):
        ownership = or_(ownership, KnowledgeDocument.visibility == "school")
    return and_(
        instructional_source(),
        KnowledgeDocument.school_id == actor.school_id,
        KnowledgeDocument.visibility.in_(("private", "school")),
        ownership,
    )


def current_chunk() -> ColumnElement[bool]:
    return and_(
        KnowledgeChunk.is_current.is_(True),
        KnowledgeChunk.document_revision == KnowledgeDocument.source_revision,
        KnowledgeChunk.index_generation == KnowledgeDocument.active_index_generation,
    )
