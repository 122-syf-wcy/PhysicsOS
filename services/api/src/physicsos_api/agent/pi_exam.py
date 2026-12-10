"""Read-only exam selection. Original bytes never enter model context."""

from __future__ import annotations

import json
from typing import Any

from langchain_core.messages import AIMessage, ToolMessage
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent.context_budget import count_message_tokens
from physicsos_api.agent.exam_intent import OriginalKind, exam_intent
from physicsos_api.agent.pi_contract import EXAM_ORIGINAL_TOOL, EXAM_SOURCE_PIN, PiFault
from physicsos_api.agent.pi_dialogue import _dump
from physicsos_api.agent.problem_context import RunInputError, TutorInput
from physicsos_api.conversations.exam_references import (
    ORIGINAL_RESULT,
    SEARCH_TOOL,
    ExamSources,
    original_wire,
    parse_original,
    pinned_exam_sources,
    safe_citations,
)
from physicsos_api.papers.originals import OriginalRef, find_originals, resolve_original
from physicsos_api.schemas import WebCitation
from physicsos_api.teaching.common import canonical_sha256

Json = dict[str, Any]


def exam_tool(kind: OriginalKind) -> Json:
    target = "single question" if kind == "question" else "whole paper"
    return {
        "name": EXAM_ORIGINAL_TOOL,
        "description": (
            f"Look up the approved {target} in the catalog for this request without needing web sources. "
            "Call with {} unless selecting a sourceId from the offered references."
        ),
        "parameters": {
            "type": "object",
            "properties": {"sourceId": {"type": "string", "minLength": 24, "maxLength": 24}},
            "additionalProperties": False,
        },
    }


def exam_arguments(raw: Any) -> Json:
    if (
        not isinstance(raw, dict) or raw.keys() - {"sourceId"}
        or ("sourceId" in raw and (not isinstance(raw["sourceId"], str) or len(raw["sourceId"]) != 24))
    ):
        raise PiFault("PI_TOOL_INVALID", 422)
    return dict(raw)


def _short(value: str, limit: int) -> str:
    return value.encode("utf-8")[:limit].decode("utf-8", errors="ignore")


def source_id(anchor: str, url: str) -> str:
    return "src-" + canonical_sha256((anchor, url))[:20]


def discovery_data(
    hits: tuple[WebCitation, ...], anchor: str, call_id: str, *, outcome: str, budget: int,
) -> Json:
    results: list[Json] = []
    call = AIMessage(content="", tool_calls=[{"id": call_id, "name": SEARCH_TOOL, "args": {}}])
    cost = count_message_tokens([call])
    for hit in hits:
        item = {
            "sourceId": source_id(anchor, hit.url),
            "title": _short(hit.title, 85),
            "snippet": _short(hit.snippet, 140),
        }
        payload = {"status": "references", "sources": [*results, item]}
        message = ToolMessage(content=_dump(payload), tool_call_id=call_id, name=SEARCH_TOOL)
        if cost + count_message_tokens([message]) > budget:
            break
        results.append(item)
    return {"status": "references" if results or hits else outcome, "sources": results}


async def prior_sources(db: AsyncSession, tutor: TutorInput) -> ExamSources | None:
    claim = tutor.claim
    source = await pinned_exam_sources(db, tutor.actor, claim.session_id, claim.state)
    if source is None and EXAM_SOURCE_PIN in claim.state:
        raise RunInputError("PROBLEM_SOURCE_CHANGED")
    return source


async def verify_exam_receipt(
    db: AsyncSession, tutor: TutorInput, receipt: Json, *, lock: bool = False,
) -> None:
    if ORIGINAL_RESULT not in receipt:
        return
    ref = parse_original(receipt[ORIGINAL_RESULT])
    if ref is None or await resolve_original(
        db, tutor.actor, ref, lock=lock, settings=tutor.settings, verify_assets=lock,
    ) is None:
        raise RunInputError("PROBLEM_SOURCE_CHANGED")


def _search_source_offered(receipt: Json | None, source: str) -> bool:
    # Budget clipping can omit hints without removing their public citations from the receipt.
    try:
        sources = json.loads((receipt or {})["result"])["sources"]
    except (KeyError, TypeError, ValueError):
        return False
    return isinstance(sources, list) and any(
        isinstance(item, dict) and item.get("sourceId") == source for item in sources
    )


async def show_original(
    tutor: TutorInput, arguments: Json, search_receipt: Json | None,
) -> tuple[Json, Json]:
    intent = exam_intent(tutor.question, tutor.claim.state.get("slash_command"))
    if intent is None:
        raise PiFault("PI_TOOL_INVALID", 422)
    arguments = exam_arguments(arguments)
    async with tutor.database.sessions() as db:
        previous = await prior_sources(db, tutor) if intent.followup else None
        hits = previous.web if previous else safe_citations((search_receipt or {}).get("webCitations"))
        anchor = previous.event_id if previous else tutor.claim.run_id
        ref = previous.original if previous else None
        selected = arguments.get("sourceId")
        urls = tuple(hit.url for hit in hits if selected is None or selected == source_id(anchor, hit.url))
        if selected is not None and (
            not urls or (previous is None and not _search_source_offered(search_receipt, selected))
        ):
            raise PiFault("PI_TOOL_NOT_OFFERED", 403)
        if ref is not None:
            # Continue the exact approved edition. An attached web reference cannot replace it.
            if selected is not None:
                raise PiFault("PI_TOOL_NOT_OFFERED", 403)
            urls = ()
        if intent.followup and not (ref or urls):
            return {"status": "no_source"}, {"examOutcome": "no_source"}
        if search_receipt is not None and not urls:
            return {"status": "no_original"}, {"examOutcome": "no_original"}
        matches = await find_originals(
            db, tutor.actor, kind=intent.kind, year=intent.year, edition=intent.edition,
            question_no=intent.question_no, level=intent.level, terms=intent.terms,
            source_urls=urls, source_ref=ref, settings=tutor.settings,
            limit=2 if intent.followup else 1,
        )
        if len(matches) > 1:
            return {"status": "choose_source"}, {"examOutcome": "choose_source"}
        if matches:
            return await _original_result(db, tutor, matches[0].ref)

    # A local miss does not authorize reading external pages; web sources remain links only.
    status = "source_only" if urls else "unavailable" if ref else "no_original"
    return {"status": status}, {"examOutcome": status}


async def _original_result(db: AsyncSession, tutor: TutorInput, ref: OriginalRef) -> tuple[Json, Json]:
    try:
        view = await resolve_original(db, tutor.actor, ref, settings=tutor.settings)
    except ValidationError:
        view = None
    if view is None:
        return {"status": "unavailable"}, {"examOutcome": "unavailable"}
    return {"status": "available", "kind": view.ref.kind, "questionNo": view.ref.question_no}, {
        "examOutcome": "available", ORIGINAL_RESULT: original_wire(view.ref),
    }


def exam_terminal(tools: list[Json], *, followup: bool, has_web: bool) -> str:
    receipt = next((tool for tool in tools if tool.get("name") == EXAM_ORIGINAL_TOOL), {})
    outcome = receipt.get("examOutcome")
    if outcome == "available":
        return "已找到符合条件的审核原件。"
    if outcome == "choose_source":
        return "上一轮参考对应多份原卷。请选择一条来源，或指定年份和卷别。"
    if outcome == "unavailable":
        return "这份原件已不可预览，可能已撤回、过期或缺少文件。"
    if has_web or outcome == "source_only":
        return "已保留相关网页参考，但没有与这些来源匹配的授权题面或原卷。网页摘要不等于原题。"
    if followup and outcome == "no_source":
        return "当前对话中没有可沿用的已发布来源，暂时不能从中选题。"
    if outcome is None and followup:
        return "本轮未取得原件，不能用摘要代替题面。"
    return "没有找到符合条件且获准展示的原件。"
