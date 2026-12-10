"""Reviewed original exam content. Provenance URLs are metadata only, never fetched."""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import json
import os
import re
import stat
from collections.abc import AsyncGenerator, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi import Path as PathParam
from PIL import Image
from pydantic import (
    AfterValidator,
    AwareDatetime,
    Field,
    StrictBool,
    StringConstraints,
    field_validator,
    model_validator,
)
from pypdf import PdfReader
from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject, NameObject, NumberObject
from sqlalchemy import Select, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser
from starlette.requests import ClientDisconnect

from physicsos_api.conversations.attachments import (
    MAX_ATTACHMENT_BYTES,
    MAX_PDF_PAGES,
    MAX_VISION_IMAGE_BYTES,
    AttachmentError,
    detect_media_type,
)
from physicsos_api.core.config import Settings, get_settings
from physicsos_api.core.errors import ApiError
from physicsos_api.core.permissions import require_cookie_writer
from physicsos_api.identity.provider import current_actor
from physicsos_api.papers.models import OriginalStatus, PaperOriginalRevision, PaperOriginalUrl, PaperSource
from physicsos_api.schemas import Actor, Digest, OpaqueId, StrictModel
from physicsos_api.teaching.common import as_utc, canonical_sha256, db_from, iso_opt, iso_utc

_SCHEMA = "exam-original/1"
_MAX_UPLOAD_BYTES = 25 * 1024 * 1024
_MAX_MANIFEST_BYTES = 256 * 1024
_MAX_FIGURES = 24
_MAX_URLS = 12
_MAX_QUESTION_NO = 500
_MAX_REVISION = 2_147_483_647
_MAX_SEARCH_ROWS = 24
_MAX_SEARCH_RESULTS = 8
_MAX_IMAGE_PIXELS = 8_000_000
_PDF_TYPE = "application/pdf"
_IMAGE_FORMATS = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP"}
_MEDIA_BY_SUFFIX = {
    ".pdf": _PDF_TYPE,
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}
_SAFE_FILENAME = re.compile(r"[A-Za-z0-9_一-鿿][A-Za-z0-9._ \-一-鿿]{0,127}")
_SAFE_SOURCE_ID = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._:-]{0,159}")
_SHA256_RE = re.compile(r"[0-9a-f]{64}")
_CONTROLS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]")
_MARKUP = re.compile(r"<\s*(?:/?[A-Za-z][\w:.-]*(?:\s+[^<>]*?)?\s*/?>|!|\?)|!\[[^\]\n]*\]\(")
_DNS_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_UNSAFE_CATALOG_KEYS = frozenset({"/AA", "/AcroForm", "/AF", "/Collection", "/OpenAction", "/Outlines"})

OriginalKind = Literal["question", "paper"]
_OriginalMedia = Literal["application/pdf", "image/png", "image/jpeg", "image/webp"]
_QuestionNo = Annotated[int, Field(strict=True, ge=1, le=_MAX_QUESTION_NO)]
_RevisionParam = Annotated[int, PathParam(ge=1, le=_MAX_REVISION)]
_SourceId = Annotated[OpaqueId, Field(max_length=160)]


def _plain_text(value: str) -> str:
    if not value.strip() or _CONTROLS.search(value) or _MARKUP.search(value):
        raise ValueError("expected plain text")
    return value


def _origin_url(value: str) -> str:
    if (
        len(value) > 2048
        or "\\" in value
        or _CONTROLS.search(value)
        or any(ch.isspace() or ch in '<>"' for ch in value)
        or len(value.encode("utf-8")) > 2048
    ):
        raise ValueError("invalid provenance URL")
    url = urlsplit(value)
    if (
        url.scheme not in {"http", "https"}
        or not url.hostname
        or url.username is not None
        or url.password is not None
        or url.port not in (None, 443 if url.scheme == "https" else 80)
    ):
        raise ValueError("expected a public HTTP(S) provenance URL")
    host = url.hostname.rstrip(".").encode("idna").decode("ascii").lower()
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        labels = host.split(".")
        if (
            len(labels) < 2
            or any(not _DNS_LABEL.fullmatch(label) for label in labels)
            or not labels[-1][0:1].isalpha()
            or labels[-1] in {"local", "localhost", "internal", "lan"}
        ):
            raise ValueError("invalid public provenance host") from None
    else:
        if not address.is_global or address.is_multicast or address.is_reserved:
            raise ValueError("invalid public provenance host")
    return value  # Match the exact reviewed value without canonicalizing or resolving it.


def _file_name(value: str) -> str:
    if not _SAFE_FILENAME.fullmatch(value) or value.endswith((".", " ")):
        raise ValueError("invalid upload filename")
    return value


_Url = Annotated[str, AfterValidator(_origin_url)]
_FileName = Annotated[str, AfterValidator(_file_name)]
_Edition = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=120), AfterValidator(_plain_text)
]


class OriginalRef(StrictModel):
    schema_version: Literal["exam-original/1"] = Field(alias="schema")
    source_id: _SourceId
    revision: int = Field(strict=True, ge=1, le=_MAX_REVISION)
    digest: Digest
    kind: OriginalKind
    question_no: _QuestionNo | None = None

    @model_validator(mode="after")
    def question_number_matches_kind(self) -> OriginalRef:
        if (self.kind == "question") != (self.question_no is not None):
            raise ValueError("questionNo is required only for a question")
        return self


class _Display(StrictModel):
    text: StrictBool
    figures: StrictBool
    pdf: StrictBool


class _Choice(StrictModel):
    label: Annotated[
        str, StringConstraints(strip_whitespace=True, max_length=16), AfterValidator(_plain_text)
    ]
    text: Annotated[str, StringConstraints(max_length=2000), AfterValidator(_plain_text)]


class _Figure(StrictModel):
    file_name: _FileName
    alt: Annotated[str, StringConstraints(max_length=320), AfterValidator(_plain_text)]


class _Question(StrictModel):
    number: _QuestionNo
    page: int = Field(strict=True, ge=1, le=MAX_PDF_PAGES)
    stem: Annotated[str, StringConstraints(max_length=8000), AfterValidator(_plain_text)]
    choices: tuple[_Choice, ...] = Field(max_length=12)
    needs_figure: StrictBool
    figures: tuple[_Figure, ...] = Field(max_length=8)

    @model_validator(mode="after")
    def validate_assets_and_choices(self) -> _Question:
        if self.needs_figure and not self.figures:
            raise ValueError("a required figure must be supplied")
        if len({figure.file_name for figure in self.figures}) != len(self.figures):
            raise ValueError("duplicate figure filename in a question")
        if len({choice.label.casefold() for choice in self.choices}) != len(self.choices):
            raise ValueError("duplicate choice label")
        return self


class _Manifest(StrictModel):
    edition: _Edition
    origin_url: _Url
    related_urls: tuple[_Url, ...] = Field(default=(), max_length=_MAX_URLS)
    rights_basis: Annotated[str, StringConstraints(max_length=2000), AfterValidator(_plain_text)]
    display: _Display
    synthetic: StrictBool
    expires_at: AwareDatetime | None = None
    questions: tuple[_Question, ...] = Field(min_length=1, max_length=100)

    @field_validator("expires_at", mode="before")
    @classmethod
    def expiry_is_iso(cls, value: Any) -> Any:
        if value is not None and (not isinstance(value, str) or "T" not in value or len(value) > 50):
            raise ValueError("expiresAt must be an ISO timestamp with an offset")
        return value

    @field_validator("expires_at")
    @classmethod
    def expiry_to_utc(cls, value: datetime | None) -> datetime | None:
        try:
            return value.astimezone(UTC) if value is not None else None
        except OverflowError as error:
            raise ValueError("expiresAt is out of range") from error

    @property
    def urls(self) -> tuple[str, ...]:
        return (self.origin_url, *self.related_urls)

    @property
    def figure_names(self) -> set[str]:
        return {figure.file_name for q in self.questions for figure in q.figures}

    @model_validator(mode="after")
    def validate_catalogue(self) -> _Manifest:
        if len(set(self.urls)) != len(self.urls):
            raise ValueError("duplicate provenance URL")
        if len({q.number for q in self.questions}) != len(self.questions):
            raise ValueError("duplicate question number")
        if sum(len(q.figures) for q in self.questions) > _MAX_FIGURES:
            raise ValueError("too many figures in the manifest")
        if not (self.display.text or self.display.figures or self.display.pdf):
            raise ValueError("at least one display right is required")
        return self


class OriginalFileSpec(StrictModel):
    media_type: _OriginalMedia
    digest: Digest
    byte_size: int = Field(strict=True, ge=1, le=MAX_ATTACHMENT_BYTES)

    @model_validator(mode="after")
    def enforce_image_size(self) -> OriginalFileSpec:
        if self.media_type != _PDF_TYPE and self.byte_size > MAX_VISION_IMAGE_BYTES:
            raise ValueError("image too large")
        return self


class _Bundle(StrictModel):
    manifest: _Manifest
    pdf: OriginalFileSpec
    page_count: int = Field(strict=True, ge=1, le=MAX_PDF_PAGES)
    figures: dict[_FileName, OriginalFileSpec] = Field(max_length=_MAX_FIGURES)

    @model_validator(mode="after")
    def bind_pages_and_files(self) -> _Bundle:
        if self.pdf.media_type != _PDF_TYPE or any(q.page > self.page_count for q in self.manifest.questions):
            raise ValueError("question pages must exist in the supplied PDF")
        if self.figures.keys() != self.manifest.figure_names or any(
            spec.media_type not in _IMAGE_FORMATS
            or spec.media_type != _MEDIA_BY_SUFFIX.get(Path(name).suffix.lower())
            for name, spec in self.figures.items()
        ):
            raise ValueError("supplied figure files must match the manifest")
        return self


@dataclass(frozen=True, slots=True)
class _ViewFigure:
    id: str
    alt: str
    spec: OriginalFileSpec


@dataclass(frozen=True, slots=True)
class OriginalView:
    ref: OriginalRef
    title: str
    year: int
    edition: str
    synthetic: bool
    origin_url: str
    page_count: int
    can_preview_pdf: bool
    _pdf: OriginalFileSpec
    _question: _Question | None
    _figures: tuple[_ViewFigure, ...]

    def public_dict(self) -> dict[str, Any]:
        result = {
            "title": self.title,
            "year": self.year,
            "edition": self.edition,
            "synthetic": self.synthetic,
            "originUrl": self.origin_url,
            "pageCount": self.page_count,
            "canPreviewPdf": self.can_preview_pdf,
        }
        q = self._question
        if q is not None:
            result["question"] = {
                "number": q.number,
                "page": q.page,
                "stem": q.stem,
                "choices": [{"label": c.label, "text": c.text} for c in q.choices],
                "figures": [{"id": f.id, "alt": f.alt} for f in self._figures],
            }
        return result


def file_spec(view: OriginalView, asset: str) -> OriginalFileSpec | None:
    if asset == "paper":
        return view._pdf if view.can_preview_pdf else None
    return next((figure.spec for figure in view._figures if figure.id == asset), None)


def matches_question_pdf(view: OriginalView, digest: str, page: int) -> bool:
    return view._pdf.digest == digest and view._question is not None and view._question.page == page


# Content-addressed files are private, independent of the upload name, and never stored by path in SQL.
def _asset_root(settings: Settings | None) -> Path:
    return (settings or get_settings()).blob_storage_dir / "paper-originals"


def _blob_path(root: Path, spec: OriginalFileSpec) -> Path:
    return root / spec.digest[:2] / spec.digest


def _probe_blob(root: Path, spec: OriginalFileSpec) -> bool:
    if not _SHA256_RE.fullmatch(spec.digest):
        return False
    path = _blob_path(root, spec)
    try:
        if root.is_symlink() or path.parent.is_symlink():
            return False
        info = path.lstat()
        return stat.S_ISREG(info.st_mode) and info.st_size == spec.byte_size
    except OSError:
        return False


def _read_blob(root: Path, spec: OriginalFileSpec) -> bytes | None:
    if not _probe_blob(root, spec):
        return None
    try:
        with os.fdopen(
            os.open(_blob_path(root, spec), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb"
        ) as f:
            info = os.fstat(f.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size != spec.byte_size:
                return None
            data = f.read(spec.byte_size + 1)
        if len(data) != spec.byte_size or hashlib.sha256(data).hexdigest() != spec.digest:
            return None
        return data if detect_media_type(data, None, "") == spec.media_type else None
    except (OSError, AttachmentError):
        return None


async def read_original_asset(settings: Settings, spec: OriginalFileSpec) -> bytes | None:
    return await asyncio.to_thread(_read_blob, _asset_root(settings), spec)


def _write_blobs(root: Path, files: Sequence[tuple[OriginalFileSpec, bytes]]) -> None:
    for spec, data in files:
        target = _blob_path(root, spec)
        if root.is_symlink() or target.parent.is_symlink() or target.is_symlink():
            raise OSError("invalid original blob location")
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if _read_blob(root, spec) is not None:
            continue
        with NamedTemporaryFile(prefix=".original-", dir=target.parent, delete=False) as handle:
            tmp = Path(handle.name)
            try:
                handle.write(data)
                handle.close()
                os.replace(tmp, target)
            finally:
                tmp.unlink(missing_ok=True)


def _files_match(root: Path, files: Sequence[OriginalFileSpec]) -> bool:
    return all(_read_blob(root, spec) is not None for spec in set(files))


def _revision_digest(source: PaperSource, revision: int, manifest: dict[str, Any]) -> str:
    return canonical_sha256(
        {
            "schema": _SCHEMA,
            "sourceId": source.id,
            "revision": revision,
            "schoolId": source.school_id,
            "title": source.title,
            "year": source.year,
            "level": source.level,
            "region": source.region,
            "manifest": manifest,
        }
    )


def _validated_bundle(row: PaperOriginalRevision, source: PaperSource) -> _Bundle | None:
    if row.school_id != source.school_id:
        return None
    try:
        bundle = _Bundle.model_validate(row.manifest_json)
        if (
            _revision_digest(source, row.revision, row.manifest_json) == row.digest
            and bundle.manifest.edition == row.edition
            and bundle.manifest.expires_at == (as_utc(row.expires_at) if row.expires_at is not None else None)
        ):
            return bundle
    except (ValueError, TypeError, RecursionError):
        pass
    return None


def _question_figures(bundle: _Bundle, q: _Question) -> tuple[_ViewFigure, ...]:
    return tuple(
        _ViewFigure(f"fig-{q.number}-{index}", figure.alt, bundle.figures[figure.file_name])
        for index, figure in enumerate(q.figures, start=1)
    )


def _make_view(ref: OriginalRef, source: PaperSource, bundle: _Bundle) -> OriginalView | None:
    m = bundle.manifest
    question: _Question | None = None
    figures: tuple[_ViewFigure, ...] = ()
    if ref.kind == "paper":
        if not m.display.pdf:
            return None
    else:
        if not m.display.text:
            return None
        question = next((q for q in m.questions if q.number == ref.question_no), None)
        if question is None or (question.needs_figure and not m.display.figures):
            return None
        if m.display.figures:
            figures = _question_figures(bundle, question)
    return OriginalView(
        ref,
        source.title,
        source.year,
        m.edition,
        m.synthetic,
        m.origin_url,
        bundle.page_count,
        m.display.pdf,
        bundle.pdf,
        question,
        figures,
    )


def _assets_available(root: Path, view: OriginalView, verify_digest: bool) -> bool:
    required = [view._pdf, *(figure.spec for figure in view._figures)]
    if verify_digest:
        return _files_match(root, required)
    return all(_probe_blob(root, spec) for spec in required)


def _read_scope(actor: Actor) -> ColumnElement[bool]:
    platformwide = PaperSource.school_id.is_(None)
    return (
        platformwide
        if actor.role == "SUPER_ADMIN"
        else or_(platformwide, PaperSource.school_id == actor.school_id)
    )


def _eligible_source() -> tuple[ColumnElement[bool], ...]:
    return PaperSource.status == "verified", PaperSource.subject == "physics"


def _approved_rows(actor: Actor) -> Select[PaperOriginalRevision, PaperSource]:
    return (
        select(PaperOriginalRevision, PaperSource)
        .join(PaperSource, PaperSource.id == PaperOriginalRevision.source_id)
        .where(
            _read_scope(actor),
            *_eligible_source(),
            PaperOriginalRevision.school_id.is_not_distinct_from(PaperSource.school_id),
            PaperOriginalRevision.status == OriginalStatus.APPROVED,
            PaperOriginalRevision.approved_at.is_not(None),
            PaperOriginalRevision.approved_by.is_not(None),
            or_(
                PaperOriginalRevision.expires_at.is_(None),
                PaperOriginalRevision.expires_at > datetime.now(UTC),
            ),
        )
        .execution_options(populate_existing=True)
    )


def _expired(expiry: datetime | None) -> bool:
    return expiry is not None and as_utc(expiry) <= datetime.now(UTC)


async def _lock_source(db: AsyncSession, *clauses: ColumnElement[bool], read: bool) -> PaperSource | None:
    if db.get_bind().dialect.name == "sqlite":
        # SQLite ignores row locks; take its write reservation before reading the revision head.
        await db.execute(update(PaperSource).where(*clauses).values(status=PaperSource.status))
    return await db.scalar(
        select(PaperSource)
        .where(*clauses)
        .with_for_update(read=read)
        .execution_options(populate_existing=True)
    )


async def resolve_original(
    db: AsyncSession,
    actor: Actor,
    ref: OriginalRef,
    *,
    lock: bool = False,
    settings: Settings | None = None,
    verify_assets: bool = True,
) -> OriginalView | None:
    """Resolve the exact, still-approved grant. A requested lock lasts through the caller's transaction."""
    if (
        lock
        and await _lock_source(
            db,
            PaperSource.id == ref.source_id,
            _read_scope(actor),
            *_eligible_source(),
            read=True,
        )
        is None
    ):
        return None
    query = _approved_rows(actor).where(
        PaperOriginalRevision.source_id == ref.source_id,
        PaperOriginalRevision.revision == ref.revision,
        PaperOriginalRevision.digest == ref.digest,
    )
    if lock:
        query = query.with_for_update(of=PaperOriginalRevision, read=True)
    item = (await db.execute(query)).one_or_none()
    if item is None:
        return None
    row, source = item
    bundle = _validated_bundle(row, source)
    view = _make_view(ref, source, bundle) if bundle is not None else None
    if view is None or not await asyncio.to_thread(
        _assets_available, _asset_root(settings), view, verify_assets
    ):
        return None
    return None if _expired(row.expires_at) else view


def _question_term_score(question: _Question, keys: set[str]) -> int:
    if not keys:
        return 0
    text = "\n".join((question.stem, *(choice.text for choice in question.choices))).casefold()
    return sum(key in text for key in keys)


async def find_originals(
    db: AsyncSession,
    actor: Actor,
    *,
    kind: OriginalKind,
    year: int | None = None,
    edition: str | None = None,
    question_no: int | None = None,
    source_urls: Sequence[str] = (),
    source_ids: Sequence[str] = (),
    source_ref: OriginalRef | None = None,
    level: str | None = None,
    terms: Sequence[str] = (),
    limit: int = 3,
    settings: Settings | None = None,
) -> list[OriginalView]:
    """Search only bounded approved rows. Hash selected content later at resolution/serving."""
    if (
        kind not in ("paper", "question")
        or (kind == "paper" and question_no is not None)
        or (question_no is not None and not 1 <= question_no <= _MAX_QUESTION_NO)
        or (year is not None and not 1 <= year <= 9999)
        or limit < 1
    ):
        return []
    query = _approved_rows(actor)
    if year is not None:
        query = query.where(PaperSource.year == year)
    if edition is not None:
        query = query.where(func.lower(PaperOriginalRevision.edition) == edition.strip().lower()[:121])
    if level is not None:
        query = query.where(PaperSource.level == level[:33])
    if source_ref is not None:
        query = query.where(
            PaperOriginalRevision.source_id == source_ref.source_id,
            PaperOriginalRevision.revision == source_ref.revision,
            PaperOriginalRevision.digest == source_ref.digest,
        )
    if source_ids:
        ids = {value for value in source_ids[: _MAX_URLS + 1] if _SAFE_SOURCE_ID.fullmatch(value)}
        if not ids:
            return []
        query = query.where(PaperOriginalRevision.source_id.in_(ids))
    urls: set[str] = set()
    if source_urls:
        for url in source_urls[: _MAX_URLS + 1]:
            try:
                urls.add(_origin_url(url))
            except ValueError:
                continue
        if not urls:
            return []
        query = query.where(
            select(PaperOriginalUrl.source_id)
            .where(
                PaperOriginalUrl.source_id == PaperOriginalRevision.source_id,
                PaperOriginalUrl.revision == PaperOriginalRevision.revision,
                PaperOriginalUrl.url.in_(urls),
            )
            .exists()
        )

    keys = {term.strip().casefold() for term in terms[:8] if 0 < len(term.strip()) <= 80}
    anchored = bool(year is not None or edition or level or source_ref or source_ids or urls)
    if not (anchored or keys):
        return []
    root = _asset_root(settings)
    results: list[OriginalView] = []
    rows = await db.execute(
        query.order_by(
            PaperOriginalRevision.approved_at.desc(),
            PaperOriginalRevision.source_id,
        ).limit(_MAX_SEARCH_ROWS)
    )
    for row, source in rows:
        bundle = _validated_bundle(row, source)
        if bundle is None or (urls and urls.isdisjoint(bundle.manifest.urls)):
            continue
        m = bundle.manifest
        source_text = "\n".join((source.title, source.region, m.edition)).casefold() if keys else ""
        source_matches = anchored or any(key in source_text for key in keys)
        question_choices: Sequence[int | None]
        if kind == "paper":
            if not source_matches:
                continue
            question_choices = [None]
        else:
            if not m.display.text:
                continue
            ranked = sorted(
                (-_question_term_score(q, keys), q.number)
                for q in m.questions
                if (question_no is None or q.number == question_no)
                and (not q.needs_figure or m.display.figures)
            )
            question_choices = [number for score, number in ranked if source_matches or score < 0][:2]
        for number in question_choices:
            ref = OriginalRef(
                schema_version=_SCHEMA,
                source_id=row.source_id,
                revision=row.revision,
                digest=row.digest,
                kind=kind,
                question_no=number,
            )
            view = _make_view(ref, source, bundle)
            if view is not None and await asyncio.to_thread(_assets_available, root, view, False):
                if not _expired(row.expires_at):
                    results.append(view)
                break
        if len(results) >= min(limit, _MAX_SEARCH_RESULTS):
            break
    return results


# The staff API uses authenticated authorship and is separate from legacy source verification.
router = APIRouter(prefix="/sources/{source_id}/originals")
_StaffReader = Annotated[Actor, Depends(current_actor)]
_StaffWriter = Annotated[Actor, Depends(require_cookie_writer)]


class _Withdraw(StrictModel):
    digest: Digest


class _Approve(_Withdraw):
    confirmed: StrictBool = Field(
        description="Attest that the reviewed rights permit this display, the PDF is question-only with no "
        "answers/solutions, and the supplied question text, page numbers and figures match this exact PDF."
    )


def _require_managing_role(actor: Actor) -> None:
    if actor.role not in {"SUPER_ADMIN", "SCHOOL_ADMIN", "TEACHER"}:
        raise ApiError("FORBIDDEN", 403, "只有本校教职人员可管理本校真题，平台真题仅由平台管理员管理")


async def _managed_source(
    db: AsyncSession,
    actor: Actor,
    source_id: str,
    *,
    lock: bool = False,
    read: bool = False,
) -> PaperSource:
    _require_managing_role(actor)
    school_id = None if actor.role == "SUPER_ADMIN" else actor.school_id
    clauses = (PaperSource.id == source_id, PaperSource.school_id == school_id)
    if lock:
        row = await _lock_source(db, *clauses, read=read)
    else:
        row = await db.scalar(select(PaperSource).where(*clauses))
    if row is None:
        raise ApiError("NOT_FOUND", 404, "原卷不存在")
    return row


def _require_verified(source: PaperSource) -> None:
    if source.status != "verified" or source.subject != "physics":
        raise ApiError("ORIGINAL_SOURCE_INELIGIBLE", 409, "须先核验物理原卷来源")
    try:
        _plain_text(source.title)
    except ValueError as error:
        raise ApiError("ORIGINAL_SOURCE_INELIGIBLE", 409, "原卷标题须为纯文本") from error
    if not 1 <= source.year <= 9999:
        raise ApiError("ORIGINAL_SOURCE_INELIGIBLE", 409, "原卷年份无效")


def _load_json(raw: bytes | str) -> Any:
    def unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("duplicate JSON key")
            result[key] = value
        return result

    return json.loads(raw, object_pairs_hook=unique_object)


class _UploadTooLarge(MultiPartException):
    pass


async def _limited_stream(request: Request, limit: int) -> AsyncGenerator[bytes, None]:
    length = request.headers.get("content-length")
    if length is not None and (not re.fullmatch(r"[0-9]{1,20}", length) or int(length) > limit):
        raise _UploadTooLarge("original body exceeds size limit")
    received = 0
    async for chunk in request.stream():
        received += len(chunk)
        if received > limit:
            raise _UploadTooLarge("original body exceeds size limit")
        yield chunk


def _content_type(request: Request) -> str:
    return request.headers.get("content-type", "").split(";", 1)[0].strip().lower()


async def _file_bytes(upload: UploadFile, limit: int) -> bytes:
    if upload.size is not None and upload.size > limit:
        raise _UploadTooLarge("original file exceeds size limit")
    data = await upload.read(limit + 1)
    if len(data) > limit:
        raise _UploadTooLarge("original file exceeds size limit")
    if not data:
        raise ValueError("empty file")
    return data


def _pdf_page_count(data: bytes) -> int:
    """Reject active PDF features. Content/page correspondence still requires human review."""
    if not data.startswith(b"%PDF-") or not data.rstrip(b" \t\r\n\x0c").endswith(b"%%EOF"):
        raise ValueError("invalid PDF signature")
    try:
        reader = PdfReader(BytesIO(data), strict=True)
        if reader.is_encrypted:
            raise ValueError("encrypted PDF")
        catalog = reader.trailer["/Root"]
        if not isinstance(catalog, DictionaryObject) or _UNSAFE_CATALOG_KEYS.intersection(catalog):
            raise ValueError("interactive PDF catalog")
        if "/Names" in catalog:
            names = catalog["/Names"]
            if not isinstance(names, DictionaryObject) or {"/JavaScript", "/EmbeddedFiles"}.intersection(
                names
            ):
                raise ValueError("active PDF names")
        pages = catalog["/Pages"]
        declared = pages["/Count"] if isinstance(pages, DictionaryObject) else None
        if not isinstance(declared, NumberObject) or not 1 <= declared <= MAX_PDF_PAGES:
            raise ValueError("invalid PDF page count")
        # Independently bound the actual page tree rather than trusting its /Count.
        pending = [catalog.raw_get("/Pages")]
        seen: set[tuple[int, int]] = set()
        count = visited = 0
        while pending:
            ref = pending.pop()
            visited += 1
            if isinstance(ref, IndirectObject):
                key = (ref.idnum, ref.generation)
                if key in seen:
                    raise ValueError("duplicate or cyclic page reference")
                seen.add(key)
            node = ref.get_object()
            if not isinstance(node, DictionaryObject) or {"/AA", "/AF", "/Annots"}.intersection(node):
                raise ValueError("invalid or interactive PDF page")
            node_type = node["/Type"]
            if not isinstance(node_type, NameObject):
                raise ValueError("invalid PDF page type")
            if node_type == "/Page":
                count += 1
                if count > MAX_PDF_PAGES:
                    raise ValueError("too many PDF pages")
                if not any(name in node for name in ("/Parent", "/MediaBox")):
                    raise ValueError("invalid PDF page")
            elif node_type == "/Pages":
                kids = node["/Kids"]
                if (
                    not isinstance(kids, ArrayObject)
                    or len(kids) + len(pending) + visited > 4 * MAX_PDF_PAGES
                ):
                    raise ValueError("invalid or oversized PDF page tree")
                pending.extend(kids)
            else:
                raise ValueError("invalid PDF page type")
        if count != declared:
            raise ValueError("PDF page count mismatch")
        return count
    except Exception as error:
        raise ValueError("expected a bounded, unencrypted, non-interactive PDF") from error


def _validated_file(name: str, data: bytes) -> OriginalFileSpec:
    media = _MEDIA_BY_SUFFIX.get(Path(name).suffix.lower())
    try:
        if media is None or detect_media_type(data, None, "") != media:
            raise ValueError("file extension and bytes do not match")
        if media != _PDF_TYPE:
            if (
                (media == "image/png" and not data.endswith(b"\x00\x00\x00\x00IEND\xaeB`\x82"))
                or (media == "image/jpeg" and not data.endswith(b"\xff\xd9"))
                or (media == "image/webp" and int.from_bytes(data[4:8], "little") + 8 != len(data))
            ):
                raise ValueError("invalid raster container")
            formats = [_IMAGE_FORMATS[media]]
            with Image.open(BytesIO(data), formats=formats) as image:
                if (
                    not 1 <= image.width <= 4096
                    or not 1 <= image.height <= 4096
                    or image.width * image.height > _MAX_IMAGE_PIXELS
                    or getattr(image, "n_frames", 1) != 1
                ):
                    raise ValueError("invalid raster dimensions or frame count")
                image.verify()
            with Image.open(BytesIO(data), formats=formats) as image:
                image.load()
    except (OSError, SyntaxError, AttachmentError, Image.DecompressionBombError) as error:
        raise ValueError("invalid raster asset") from error
    return OriginalFileSpec.model_validate(
        {
            "mediaType": media,
            "digest": hashlib.sha256(data).hexdigest(),
            "byteSize": len(data),
        }
    )


def _prepare_bundle(
    manifest: _Manifest,
    pdf_name: str,
    pdf: bytes,
    figures: dict[str, bytes],
) -> tuple[_Bundle, list[tuple[OriginalFileSpec, bytes]]]:
    page_count = _pdf_page_count(pdf)
    pdf_spec = _validated_file(pdf_name, pdf)
    figure_specs = {name: _validated_file(name, data) for name, data in figures.items()}
    bundle = _Bundle(manifest=manifest, pdf=pdf_spec, page_count=page_count, figures=figure_specs)
    return bundle, [(pdf_spec, pdf), *((figure_specs[name], data) for name, data in figures.items())]


async def _read_import(request: Request) -> tuple[_Bundle, list[tuple[OriginalFileSpec, bytes]]]:
    if _content_type(request) != "multipart/form-data":
        raise ApiError("BAD_ORIGINAL_UPLOAD", 415, "须提交 multipart 清单与文件")
    try:
        form = await MultiPartParser(
            request.headers,
            _limited_stream(request, _MAX_UPLOAD_BYTES),
            max_files=_MAX_FIGURES + 2,
            max_fields=1,
            max_part_size=_MAX_MANIFEST_BYTES,
        ).parse()
        try:
            manifests, pdfs = form.getlist("manifest"), form.getlist("pdf")
            if set(form) - {"manifest", "pdf", "figures"} or len(manifests) != 1 or len(pdfs) != 1:
                raise ValueError("expected exactly one manifest and PDF")
            part = manifests[0]
            raw = await _file_bytes(part, _MAX_MANIFEST_BYTES) if isinstance(part, UploadFile) else part
            if isinstance(raw, str) and len(raw.encode("utf-8")) > _MAX_MANIFEST_BYTES:
                raise _UploadTooLarge("original manifest exceeds size limit")
            manifest = _Manifest.model_validate(_load_json(raw))
            pdf = pdfs[0]
            if (
                not isinstance(pdf, UploadFile)
                or Path(pdf_name := _file_name(pdf.filename or "")).suffix.lower() != ".pdf"
            ):
                raise ValueError("expected a named PDF upload")
            uploads: dict[str, UploadFile] = {}
            for figure in form.getlist("figures"):
                if not isinstance(figure, UploadFile):
                    raise ValueError("figure uploads must be files")
                name = _file_name(figure.filename or "")
                if name in uploads or _MEDIA_BY_SUFFIX.get(Path(name).suffix.lower()) not in _IMAGE_FORMATS:
                    raise ValueError("duplicate or invalid raster filename")
                uploads[name] = figure
            if uploads.keys() != manifest.figure_names:
                raise ValueError("figure uploads must exactly match the manifest")
            pdf_bytes = await _file_bytes(pdf, MAX_ATTACHMENT_BYTES)
            figure_bytes = {name: await _file_bytes(f, MAX_VISION_IMAGE_BYTES) for name, f in uploads.items()}
        finally:
            await form.close()
        return await asyncio.to_thread(_prepare_bundle, manifest, pdf_name, pdf_bytes, figure_bytes)
    except _UploadTooLarge as error:
        raise ApiError("ORIGINAL_UPLOAD_TOO_LARGE", 413, "原卷清单或上传文件超出容量上限") from error
    except (ValueError, MultiPartException, ClientDisconnect, RecursionError) as error:
        raise ApiError("BAD_ORIGINAL_UPLOAD", 400, "清单、题页或上传文件有误，请核对格式与文件名") from error


async def _review_input(request: Request, *, approve: bool) -> Digest:
    if _content_type(request) != "application/json":
        raise ApiError("BAD_ORIGINAL_REVIEW", 415, "审核请求须为 JSON")
    try:
        raw = b"".join([chunk async for chunk in _limited_stream(request, 4096)])
        body = _load_json(raw)
        if approve:
            review = _Approve.model_validate(body)
            if not review.confirmed:
                raise ValueError("review attestation required")
            return review.digest
        return _Withdraw.model_validate(body).digest
    except _UploadTooLarge as error:
        raise ApiError("BAD_ORIGINAL_REVIEW", 413, "审核请求过长") from error
    except (ValueError, ClientDisconnect, RecursionError) as error:
        raise ApiError(
            "BAD_ORIGINAL_REVIEW", 400, "须核对摘要；批准须确认授权、原卷无答案且题文页码配图相符"
        ) from error


def _summary(row: PaperOriginalRevision, bundle: _Bundle | None) -> dict[str, Any]:
    out: dict[str, Any] = {
        "sourceId": row.source_id,
        "schoolId": row.school_id,
        "revision": row.revision,
        "digest": row.digest,
        "status": row.status,
        "edition": row.edition,
        "expiresAt": iso_opt(row.expires_at),
        "importedBy": row.imported_by,
        "importedAt": iso_utc(row.imported_at),
        "approvedBy": row.approved_by,
        "approvedAt": iso_opt(row.approved_at),
        "withdrawnBy": row.withdrawn_by,
        "withdrawnAt": iso_opt(row.withdrawn_at),
        "questionCount": len(bundle.manifest.questions) if bundle else 0,
        "pageCount": bundle.page_count if bundle else 0,
    }
    if bundle is not None:
        m = bundle.manifest
        out.update(
            originUrl=m.origin_url,
            display=m.display.model_dump(),
            rightsBasis=m.rights_basis,
            synthetic=m.synthetic,
        )
    return out


@router.post("", status_code=201)
async def import_original(source_id: _SourceId, request: Request, actor: _StaffWriter) -> dict[str, Any]:
    database = db_from(request)
    async with database.sessions() as db:
        _require_verified(await _managed_source(db, actor, source_id))
    bundle, files = await _read_import(request)
    if _expired(bundle.manifest.expires_at):
        raise ApiError("ORIGINAL_RIGHTS_EXPIRED", 409, "原卷展示授权已到期")
    async with database.sessions() as db, db.begin():
        source = await _managed_source(db, actor, source_id, lock=True)
        _require_verified(source)
        revision = 1 + (
            await db.scalar(
                select(func.max(PaperOriginalRevision.revision)).where(
                    PaperOriginalRevision.source_id == source.id,
                )
            )
            or 0
        )
        if revision > _MAX_REVISION:
            raise ApiError("ORIGINAL_VERSION_CONFLICT", 409, "原卷版本号已达上限")
        manifest_json = bundle.model_dump(mode="json", by_alias=True)
        row = PaperOriginalRevision(
            source_id=source.id,
            revision=revision,
            school_id=source.school_id,
            status=OriginalStatus.PENDING,
            edition=bundle.manifest.edition,
            digest=_revision_digest(source, revision, manifest_json),
            manifest_json=manifest_json,
            expires_at=bundle.manifest.expires_at,
            imported_by=actor.owner_key,
        )
        db.add(row)
        await db.flush()
        db.add_all(
            PaperOriginalUrl(source_id=source.id, revision=revision, url=url) for url in bundle.manifest.urls
        )
        try:
            await asyncio.to_thread(_write_blobs, _asset_root(request.app.state.settings), files)
        except OSError as error:
            raise ApiError("ORIGINAL_STORAGE_UNAVAILABLE", 503, "原卷文件暂无法保存") from error
    return _summary(row, bundle)


@router.get("")
async def list_original_revisions(
    source_id: _SourceId,
    request: Request,
    actor: _StaffReader,
    before_revision: Annotated[int | None, Query(ge=1, le=_MAX_REVISION)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
) -> list[dict[str, Any]]:
    async with db_from(request).sessions() as db:
        source = await _managed_source(db, actor, source_id)
        query = select(PaperOriginalRevision).where(
            PaperOriginalRevision.source_id == source.id,
            PaperOriginalRevision.school_id == source.school_id,
        )
        if before_revision is not None:
            query = query.where(PaperOriginalRevision.revision < before_revision)
        rows = await db.scalars(query.order_by(PaperOriginalRevision.revision.desc()).limit(limit))
        return [_summary(row, _validated_bundle(row, source)) for row in rows]


async def _reviewable_revision(
    db: AsyncSession,
    actor: Actor,
    source_id: str,
    revision: int,
    digest: str,
    *,
    lock: bool = False,
) -> tuple[PaperSource, PaperOriginalRevision, _Bundle]:
    source = await _managed_source(db, actor, source_id, lock=lock, read=True)
    _require_verified(source)
    stmt = select(PaperOriginalRevision).where(
        PaperOriginalRevision.source_id == source.id,
        PaperOriginalRevision.school_id == source.school_id,
        PaperOriginalRevision.revision == revision,
        PaperOriginalRevision.digest == digest,
        PaperOriginalRevision.status.in_((OriginalStatus.PENDING, OriginalStatus.APPROVED)),
    )
    row = await db.scalar(stmt.with_for_update(read=True) if lock else stmt)
    bundle = _validated_bundle(row, source) if row is not None else None
    if row is None or bundle is None or _expired(row.expires_at):
        raise ApiError("NOT_FOUND", 404, "原卷审核版本不可用")
    return source, row, bundle


@router.get("/{revision}/review")
async def get_original_review(
    source_id: _SourceId,
    revision: _RevisionParam,
    request: Request,
    actor: _StaffReader,
    digest: Annotated[Digest, Query()],
) -> dict[str, Any]:
    async with db_from(request).sessions() as db:
        source, row, bundle = await _reviewable_revision(db, actor, source_id, revision, digest)
        return {
            **_summary(row, bundle),
            "title": source.title,
            "relatedUrls": list(bundle.manifest.related_urls),
            "questions": [
                {
                    "number": q.number,
                    "page": q.page,
                    "stem": q.stem,
                    "choices": [{"label": c.label, "text": c.text} for c in q.choices],
                    "needsFigure": q.needs_figure,
                    "figures": [{"id": f.id, "alt": f.alt} for f in _question_figures(bundle, q)],
                }
                for q in bundle.manifest.questions
            ],
        }


@router.get("/{revision}/review/files/{asset}", response_class=Response)
async def read_original_review_file(
    source_id: _SourceId,
    revision: _RevisionParam,
    request: Request,
    actor: _StaffReader,
    asset: Annotated[str, PathParam(min_length=1, max_length=32)],
    digest: Annotated[Digest, Query()],
) -> Response:
    async with db_from(request).sessions() as db:
        _, row, bundle = await _reviewable_revision(db, actor, source_id, revision, digest, lock=True)
        spec = (
            bundle.pdf
            if asset == "paper"
            else next(
                (
                    figure.spec
                    for q in bundle.manifest.questions
                    for figure in _question_figures(bundle, q)
                    if figure.id == asset
                ),
                None,
            )
        )
        data = await read_original_asset(request.app.state.settings, spec) if spec is not None else None
        if spec is None or data is None or _expired(row.expires_at):
            raise ApiError("NOT_FOUND", 404, "原卷审核文件不可用")
        extension = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", _PDF_TYPE: "pdf"}
        return Response(
            data,
            media_type=spec.media_type,
            headers={
                "cache-control": "private, no-store",
                "content-disposition": f'attachment; filename="{asset}.{extension[spec.media_type]}"',
                "content-security-policy": "default-src 'none'; sandbox",
                "x-content-type-options": "nosniff",
                "x-frame-options": "DENY",
            },
        )


def _mark_withdrawn(row: PaperOriginalRevision, actor: Actor, when: datetime) -> None:
    row.status = OriginalStatus.WITHDRAWN
    row.withdrawn_by = actor.owner_key
    row.withdrawn_at = when


async def _review_revision(
    request: Request,
    actor: Actor,
    source_id: str,
    revision: int,
    *,
    approve: bool,
) -> dict[str, Any]:
    _require_managing_role(actor)
    digest = await _review_input(request, approve=approve)
    async with db_from(request).sessions() as db, db.begin():
        source = await _managed_source(db, actor, source_id, lock=True)
        query = select(PaperOriginalRevision).where(PaperOriginalRevision.source_id == source.id)
        row = await db.scalar(
            query.where(
                PaperOriginalRevision.revision == revision,
                PaperOriginalRevision.school_id == source.school_id,
            ).with_for_update()
        )
        if row is None:
            raise ApiError("NOT_FOUND", 404, "原卷版本不存在")
        if row.digest != digest or row.status == OriginalStatus.WITHDRAWN:
            raise ApiError("ORIGINAL_VERSION_CONFLICT", 409, "摘要不匹配或版本已撤回，请刷新后重试")
        bundle = _validated_bundle(row, source)
        if approve:
            _require_verified(source)
            newer = await db.scalar(
                query.with_only_columns(PaperOriginalRevision.revision)
                .where(
                    PaperOriginalRevision.revision > revision,
                    PaperOriginalRevision.approved_at.is_not(None),
                )
                .limit(1)
            )
            if row.status != OriginalStatus.PENDING or newer is not None:
                raise ApiError("ORIGINAL_VERSION_CONFLICT", 409, "只能批准仍待审且未被新版取代的原卷版本")
            if bundle is None or not await asyncio.to_thread(
                _files_match,
                _asset_root(request.app.state.settings),
                [bundle.pdf, *bundle.figures.values()],
            ):
                raise ApiError("ORIGINAL_ASSETS_CHANGED", 409, "原卷或配图已缺失或摘要不匹配，请重新导入")
            if _expired(row.expires_at):
                raise ApiError("ORIGINAL_RIGHTS_EXPIRED", 409, "原卷展示授权已到期")
            current = await db.scalar(
                query.where(PaperOriginalRevision.status == OriginalStatus.APPROVED).with_for_update()
            )
            now = datetime.now(UTC)
            if current is not None:
                _mark_withdrawn(current, actor, now)
                await db.flush()  # The partial unique index permits only one active revision per source.
            row.status, row.approved_by, row.approved_at = OriginalStatus.APPROVED, actor.owner_key, now
        else:
            _mark_withdrawn(row, actor, datetime.now(UTC))
    return _summary(row, bundle)


@router.post("/{revision}/approve")
async def approve_original(
    source_id: _SourceId,
    revision: _RevisionParam,
    request: Request,
    actor: _StaffWriter,
) -> dict[str, Any]:
    """Approve only after manually verifying rights, question-only PDF, pages, text and figures."""
    return await _review_revision(request, actor, source_id, revision, approve=True)


@router.post("/{revision}/withdraw")
async def withdraw_original(
    source_id: _SourceId,
    revision: _RevisionParam,
    request: Request,
    actor: _StaffWriter,
) -> dict[str, Any]:
    return await _review_revision(request, actor, source_id, revision, approve=False)
