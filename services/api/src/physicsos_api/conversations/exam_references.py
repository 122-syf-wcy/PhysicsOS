"""Originals and public discovery references are bound to published session receipts."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from pydantic import Field, ValidationError
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent.pi_contract import EXAM_ORIGINAL_TOOL, EXAM_SOURCE_PIN, PI_GRAPH_V4
from physicsos_api.agent.search import _is_safe_public_url
from physicsos_api.conversations.timeline import visible_event
from physicsos_api.db.models import AgentEvent, AgentRun, AgentSession, AgentStepReceipt
from physicsos_api.papers.originals import OriginalKind, OriginalRef
from physicsos_api.schemas import Actor, Digest, OpaqueId, RunStatus, StrictModel, WebCitation
from physicsos_api.teaching.common import canonical_sha256

ORIGINAL_CARD = "examOriginal"
ORIGINAL_RESULT = "examOriginalRef"
ORIGINAL_STEP = "examOriginalStep"
ORIGINAL_EVENT = "examOriginalEventId"
SEARCH_TOOL = "research_search_public"
MAX_REFERENCES = 3


class ExamSourcePin(StrictModel):
    event_id: OpaqueId
    before_seq: int = Field(gt=0)
    digest: Digest


@dataclass(frozen=True)
class ExamSources:
    event_id: str
    original: OriginalRef | None
    web: tuple[WebCitation, ...]

    def pin(self, before_seq: int) -> ExamSourcePin:
        return ExamSourcePin(event_id=self.event_id, before_seq=before_seq, digest=canonical_sha256({
            "original": original_wire(self.original) if self.original else None,
            "web": [hit.model_dump(mode="json", by_alias=True) for hit in self.web],
        }))


def original_wire(ref: OriginalRef) -> dict[str, Any]:
    return ref.model_dump(mode="json", by_alias=True, exclude_none=True)


def parse_original(raw: Any) -> OriginalRef | None:
    try:
        return OriginalRef.model_validate(raw, strict=True, by_alias=True, by_name=False)
    except ValidationError:
        return None


def stored_original_kind(raw: Any) -> OriginalKind | None:
    if not isinstance(raw, dict) or raw.get("status") != "unavailable" or raw.get("version") != 1:
        return None
    match raw.get("kind"):
        case "question":
            return "question"
        case "paper":
            return "paper"
    return None


def safe_citations(raw: Any) -> tuple[WebCitation, ...]:
    if not isinstance(raw, list):
        return ()
    result: dict[str, WebCitation] = {}
    for item in raw[:8]:
        try:
            citation = WebCitation.model_validate(item, strict=True)
        except ValidationError:
            continue
        if _is_safe_public_url(citation.url):
            result.setdefault(citation.url, citation)
    return tuple(result.values())


async def _published_sources(db: AsyncSession, event: AgentEvent) -> ExamSources | None:
    stmt = select(AgentStepReceipt).where(
        AgentStepReceipt.run_id == event.run_id,
        or_(AgentStepReceipt.step_key == "pi.final", AgentStepReceipt.step_key.startswith("pi.tool:")),
    ).limit(6)
    steps = {row.step_key: row.result for row in await db.scalars(stmt)}
    final = steps.get("pi.final")
    if not isinstance(final, dict) or final.get("backend") != PI_GRAPH_V4:
        return None
    original = None
    if ORIGINAL_CARD in event.payload:
        kind = stored_original_kind(event.payload[ORIGINAL_CARD])
        original = parse_original(final.get(ORIGINAL_RESULT))
        step = final.get(ORIGINAL_STEP)
        receipt = steps.get(step) if isinstance(step, str) and step.startswith("pi.tool:") else None
        if not (
            original and original.kind == kind
            and final.get(ORIGINAL_EVENT) == event.id
            and isinstance(receipt, dict) and receipt.get("name") == EXAM_ORIGINAL_TOOL
            and parse_original(receipt.get(ORIGINAL_RESULT)) == original
        ):
            return None
    search_receipts = [
        hit for key, receipt in steps.items()
        if key.startswith("pi.tool:") and isinstance(receipt, dict) and receipt.get("name") == SEARCH_TOOL
        for hit in safe_citations(receipt.get("webCitations"))
    ]
    web = tuple(hit for hit in safe_citations(event.payload.get("webCitations")) if hit in search_receipts)
    if original is None and not web:
        return None
    return ExamSources(event.id, original, web[:MAX_REFERENCES])


async def exam_sources(
    db: AsyncSession,
    actor: Actor,
    session_id: str,
    *,
    before_seq: int | None = None,
    event_id: str | None = None,
) -> ExamSources | None:
    stmt = (
        select(AgentEvent)
        .join(AgentRun, AgentRun.id == AgentEvent.run_id)
        .join(AgentSession, AgentSession.id == AgentEvent.session_id)
        .where(
            AgentEvent.session_id == session_id,
            AgentEvent.account_id == actor.account_id,
            AgentEvent.event_type == "assistant.message",
            AgentRun.session_id == session_id,
            AgentRun.account_id == actor.account_id,
            AgentRun.owner_key == actor.owner_key,
            AgentRun.school_id == actor.school_id,
            AgentRun.graph_name == PI_GRAPH_V4,
            AgentRun.status == RunStatus.COMPLETED.value,
            AgentSession.account_id == actor.account_id,
            AgentSession.owner_key == actor.owner_key,
            AgentSession.school_id == actor.school_id,
            ~AgentSession.is_legacy_archive,
            visible_event(),
            or_(AgentEvent.payload[ORIGINAL_CARD].as_string().is_not(None),
                AgentEvent.payload["webCitations"].as_string().is_not(None)),
        )
    )
    if before_seq is not None:
        stmt = stmt.where(AgentEvent.seq < before_seq)
    if event_id is not None:
        stmt = stmt.where(AgentEvent.id == event_id)
    rows = await db.scalars(stmt.order_by(AgentEvent.seq.desc()).limit(1 if event_id else 8))
    for event in rows:
        if result := await _published_sources(db, event):
            return result
    return None


async def pinned_exam_sources(
    db: AsyncSession, actor: Actor, session_id: str, state: dict[str, Any],
) -> ExamSources | None:
    if EXAM_SOURCE_PIN not in state:
        return None
    try:
        pin = ExamSourcePin.model_validate(state[EXAM_SOURCE_PIN], strict=True)
    except ValidationError:
        return None
    current = await exam_sources(db, actor, session_id, before_seq=pin.before_seq, event_id=pin.event_id)
    return current if current and current.pin(pin.before_seq) == pin else None
