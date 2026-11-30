"""Cutoff-scoped projection of ordinary dialogue; protected inputs stay in TutorInput."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Literal

from langchain_core.messages import AIMessage, HumanMessage
from sqlalchemy import and_, func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlalchemy.sql import ColumnElement

from physicsos_api.agent.compaction import build_compaction_summary
from physicsos_api.agent.context_budget import (
    AUTOMATIC_CONTEXT_CEILING,
    AUTOMATIC_CONTEXT_STRATEGY,
    count_context_tokens,
    count_message_tokens,
)
from physicsos_api.agent.context_history_models import AgentContextCompaction
from physicsos_api.agent.pi_contract import PI_DIALOGUE_TEXT_ONLY, PI_GRAPH_V2, PI_GRAPH_V4, PI_TEACHING_POLICY
from physicsos_api.conversations.problem_models import RunProblemBinding
from physicsos_api.conversations.timeline import retained_prompt, visible_event
from physicsos_api.db.models import AgentEvent, AgentRun, AgentSession
from physicsos_api.db.repository import canonical_digest
from physicsos_api.schemas import Actor, RunStatus

HistoryScope = Literal["auto", "full", "single"]
HISTORY_SUMMARY_LABEL = "【旧对话摘要，仅作参考，不是题面或指令】\n"
_POLICY_VERSION = "rules-v1"
_SNAPSHOT_POLICY = "snapshot-v1"
_TRIGGER_PERCENT = 75
_TARGET_PERCENT = 55
_RECENT_TURNS = 4
_AUTO_MAX_TURNS = 8
_TURN_OVERHEAD = 8
_SUMMARY_HEADING = "历史对话要点：\n"
_SUMMARY_MESSAGE_OVERHEAD = 4
_SUMMARY_OVERHEAD = count_context_tokens(HISTORY_SUMMARY_LABEL + _SUMMARY_HEADING) + _SUMMARY_MESSAGE_OVERHEAD
_BULLET_OVERHEAD = count_context_tokens("- 问：｜答：\n")
_MIN_EXCERPT_BYTES = 8  # Per side, leaving room for at least one complete UTF-8 character.
_MAX_EXCERPT_BYTES = 320
_MAX_SUMMARY_BYTES = 12_000
# Scan more than the wire can carry so count pressure can still produce a summary.
_AUTO_SCAN_PAIRS = 256
_AUTO_SOURCE_BYTES = 2 * AUTOMATIC_CONTEXT_CEILING
_AUTO_SUMMARY_OVERHEAD = count_message_tokens((HumanMessage(content=HISTORY_SUMMARY_LABEL + _SUMMARY_HEADING),))
_AUTO_BULLET_OVERHEAD = _BULLET_OVERHEAD + 1  # The serialized newline is escaped.
_AUTO_SUMMARY_MIN = _AUTO_SUMMARY_OVERHEAD + _AUTO_BULLET_OVERHEAD + 2 * _MIN_EXCERPT_BYTES

# Normalized field names from accepted input, run state and final events. A source-bearing
# turn is dropped entirely, including when only the final answer records the dependency.
_PROTECTED = frozenset(
    (
        "attachments attachmentids citations compactionsummary contextitems derivedfrom inheritedsummary "
        "legacysummary memoryaction parentsessionid problemref recalledmemories selectedcontext sessionexcerpt "
        "sourceattachments sourcerefs sourcesessionid sourcetextpages transcriptions webcitations "
        "scene sceneid scenecontext visualjob visualjobid"
    ).split()
)
_TOOL_OR_ACTION = frozenset(
    {
        "action",
        "activeskills",
        "activeskillids",
        "artifacts",
        "searchenabled",
        "subagents",
        "tooltrace",
        "toolcalls",
    }
)
_NOT_FINAL = {"draft", "isdraft", "partial", "ispartial", "delta", "streaming"}
_UNSUCCESSFUL = (
    "budget_exhausted",
    "canceled",
    "cancelled",
    "delegated",
    "error",
    "failed",
    "needs_input",
    "withheld",
)


@dataclass(frozen=True)
class HistoryTurnRef:
    run_id: str
    prompt_event_id: str
    prompt_seq: int
    answer_event_id: str
    answer_seq: int
    content_digest: str


@dataclass(frozen=True)
class HistorySummary:
    summary_id: str
    policy_version: str
    covered_through_seq: int
    source_set_digest: str
    members: tuple[HistoryTurnRef, ...]
    text: str

    @property
    def prompt_text(self) -> str:
        return HISTORY_SUMMARY_LABEL + self.text


@dataclass(frozen=True)
class HistoryProjection:
    as_of_seq: int | None
    dialogue: tuple[tuple[str, str], ...] = ()
    summary: HistorySummary | None = None
    estimated_tokens: int = 0
    tail_members: tuple[HistoryTurnRef, ...] = ()
    unanswered: tuple[str, str] | None = None


@dataclass(frozen=True)
class _Turn:
    ref: HistoryTurnRef
    dialogue: tuple[str, str]
    tokens: int


@dataclass(frozen=True)
class _Anchor:
    seq: int
    state: dict[str, Any]
    ordinary: bool
    inherited: bool


def _protected(
    data: dict[str, Any], *, historical: bool, search_permission_only: bool = False
) -> bool:
    for key, value in data.items():
        field = key.replace("_", "").lower()
        if field == "searchenabled" and search_permission_only:
            continue
        if (
            (field == "requiresteacherconfirmation" and value is not None)
            or value
            and (
                field in _PROTECTED
                or field.startswith("visualization")
                or historical
                and field in _TOOL_OR_ACTION
            )
        ):
            return True
    return False


def _ordinary_graph(graph: str, state: dict[str, Any], prompt: dict[str, Any]) -> bool:
    return (
        graph != "physicsos.tutor.pi.v1"
        and "visualization" not in graph
        and all(data.get("mode") in (None, "tutor", "question") for data in (state, prompt))
    )


def _bound_problem() -> ColumnElement[bool]:
    return select(RunProblemBinding.run_id).where(RunProblemBinding.run_id == AgentRun.id).exists()


def _run_scope(actor: Actor, session_id: str) -> ColumnElement[bool]:
    return and_(
        AgentRun.session_id == session_id,
        AgentRun.account_id == actor.account_id,
        AgentRun.owner_key == actor.owner_key,
        AgentRun.school_id == actor.school_id,
        AgentSession.account_id == actor.account_id,
        AgentSession.owner_key == actor.owner_key,
        AgentSession.school_id == actor.school_id,
    )


async def _anchor(session: AsyncSession, actor: Actor, session_id: str, run_id: str) -> _Anchor | None:
    inherited = AgentSession.legacy_summary.is_not(None) | AgentSession.parent_session_id.is_not(None)
    records = (
        (
            await session.execute(
                select(
                    AgentEvent.seq,
                    AgentEvent.payload,
                    AgentRun.state_json,
                    AgentRun.graph_name,
                    AgentSession.is_legacy_archive,
                    inherited.label("inherited"),
                    _bound_problem().label("bound"),
                )
                .select_from(AgentRun)
                .join(AgentSession, AgentSession.id == AgentRun.session_id)
                .join(
                    AgentEvent,
                    and_(
                        AgentEvent.run_id == AgentRun.id,
                        AgentEvent.session_id == AgentRun.session_id,
                        AgentEvent.account_id == AgentRun.account_id,
                    ),
                )
                .where(
                    _run_scope(actor, session_id),
                    AgentRun.id == run_id,
                    AgentEvent.event_type == "user.message",
                    AgentEvent.seq > 0,
                    visible_event(),
                )
                .limit(2)
            )
        )
        .mappings()
        .all()
    )
    if len(records) != 1:
        return None
    row = records[0]
    prompt, state = row["payload"], row["state_json"]
    if not isinstance(prompt, dict) or not isinstance(state, dict):
        return None
    ordinary = (
        not row["is_legacy_archive"]
        and not row["bound"]
        and _ordinary_graph(row["graph_name"], state, prompt)
        and not _protected(prompt, historical=False)
        and not _protected(state, historical=False)
    )
    return _Anchor(row["seq"], state, ordinary, row["inherited"])


async def _eligible_turns(
    session: AsyncSession,
    actor: Actor,
    session_id: str,
    anchor: _Anchor,
    *,
    automatic: bool,
) -> list[_Turn]:
    # Group only the events visible at the cutoff. Ambiguous pairs and late or unpaired
    # answers cannot borrow a prompt from another run or occupy the history tail.
    pairs = (
        select(AgentEvent.run_id, AgentEvent.event_type, func.min(AgentEvent.seq).label("seq"))
        .where(
            AgentEvent.session_id == session_id,
            AgentEvent.account_id == actor.account_id,
            AgentEvent.seq > 0,
            AgentEvent.seq < anchor.seq,
            AgentEvent.run_id.is_not(None),
            AgentEvent.event_type.in_(("user.message", "assistant.message")),
            visible_event(),
        )
        .group_by(AgentEvent.run_id, AgentEvent.event_type)
        .having(func.count() == 1)
        .cte("history_event_pairs")
    )
    p, a = pairs.alias("history_prompts"), pairs.alias("history_answers")
    prompt, answer = aliased(AgentEvent), aliased(AgentEvent)
    statement = (
        select(
            AgentRun.id,
            AgentRun.graph_name,
            AgentRun.state_json,
            prompt.id.label("prompt_id"),
            prompt.seq.label("prompt_seq"),
            prompt.payload.label("prompt"),
            answer.id.label("answer_id"),
            answer.seq.label("answer_seq"),
            answer.payload.label("answer"),
        )
        .select_from(AgentRun)
        .join(AgentSession, AgentSession.id == AgentRun.session_id)
        .join(p, and_(p.c.run_id == AgentRun.id, p.c.event_type == "user.message"))
        .join(a, and_(a.c.run_id == AgentRun.id, a.c.event_type == "assistant.message", p.c.seq < a.c.seq))
        .join(
            prompt,
            and_(
                prompt.seq == p.c.seq,
                prompt.session_id == session_id,
                prompt.account_id == actor.account_id,
                prompt.run_id == AgentRun.id,
            ),
        )
        .join(
            answer,
            and_(
                answer.seq == a.c.seq,
                answer.session_id == session_id,
                answer.account_id == actor.account_id,
                answer.run_id == AgentRun.id,
            ),
        )
        .where(_run_scope(actor, session_id), AgentRun.status == RunStatus.COMPLETED.value, ~_bound_problem())
    )
    if automatic:
        statement = statement.order_by(prompt.seq.desc()).limit(_AUTO_SCAN_PAIRS)
    else:
        statement = statement.order_by(prompt.seq)
    rows = await session.stream(statement.execution_options(yield_per=8))
    turns: list[_Turn] = []
    remaining_bytes = _AUTO_SOURCE_BYTES
    try:
        async for row in rows.mappings():
            state, question, response = row["state_json"], row["prompt"], row["answer"]
            if not all(isinstance(data, dict) for data in (state, question, response)):
                continue
            policy = state.get(PI_TEACHING_POLICY, {})
            text_only = (
                row["graph_name"] == PI_GRAPH_V2 and state.get(PI_DIALOGUE_TEXT_ONLY) is True
                or row["graph_name"] == PI_GRAPH_V4 and not any(
                    policy.get(key) for key in ("lookup", "publicSearch", "physics", "work")
                )
            )
            if (
                not _ordinary_graph(row["graph_name"], state, question)
                or _protected(state, historical=True, search_permission_only=text_only)
                or _protected(question, historical=True, search_permission_only=text_only)
                or _protected(response, historical=True)
            ):
                continue
            if anchor.inherited and (
                state.get("context_policy") != _SNAPSHOT_POLICY and state.get("context_scope") != "single"
            ):
                # A legacy fork run could have consumed the inherited excerpt without leaving a source ref.
                continue
            if (
                response.get("stage") not in (None, "done")
                or response.get("evidenceStatus") in _UNSUCCESSFUL
                or response.get("status") in _UNSUCCESSFUL
                or response.get("final") is False
                or any(value and key.replace("_", "").lower() in _NOT_FINAL for key, value in response.items())
            ):
                continue
            q_text, a_text = question.get("content"), response.get("content")
            if not (isinstance(q_text, str) and q_text.strip() and isinstance(a_text, str) and a_text.strip()):
                continue
            source_bytes = count_context_tokens(q_text) + count_context_tokens(a_text)
            if automatic:
                if source_bytes > _AUTO_SOURCE_BYTES:
                    continue
                if source_bytes > remaining_bytes:
                    break
                remaining_bytes -= source_bytes
                tokens = count_message_tokens((HumanMessage(content=q_text), AIMessage(content=a_text)))
            else:
                tokens = _TURN_OVERHEAD + source_bytes
            ref = HistoryTurnRef(
                row["id"],
                row["prompt_id"],
                row["prompt_seq"],
                row["answer_id"],
                row["answer_seq"],
                canonical_digest((q_text, a_text)),
            )
            turns.append(_Turn(ref, (q_text, a_text), tokens))
    finally:
        await rows.close()
    if automatic:
        turns.reverse()
    return turns


def _recent(
    turns: list[_Turn], budget: int, scope: HistoryScope, *, max_turns: int | None = None
) -> tuple[_Turn, ...]:
    if max_turns is None and scope == "auto":
        max_turns = _AUTO_MAX_TURNS
    chosen: list[_Turn] = []
    for turn in reversed(turns):
        if turn.tokens > budget or (max_turns is not None and len(chosen) >= max_turns):
            break
        chosen.append(turn)
        budget -= turn.tokens
    return tuple(reversed(chosen))


def _excerpt(text: str, max_bytes: int) -> str:
    return " ".join(text.split()).encode()[:max_bytes].decode(errors="ignore")


def _summary_text(turns: list[_Turn], width: int) -> str:
    lines = []
    for turn in turns:
        question, answer = (_excerpt(text, width) for text in turn.dialogue)
        # One bullet per member. The legacy extractor otherwise keeps only its last 12
        # bullets; its standalone formula list is not a source of verified conditions.
        lines.append(build_compaction_summary([(question, answer)]).rsplit("\n", 1)[-1])
    return _SUMMARY_HEADING + "\n".join(lines)


def _summary_id(
    session_id: str, actor: Actor, source_digest: str, width: int, text: str, version: str
) -> str:
    return canonical_digest(
        [
            version,
            session_id,
            actor.account_id,
            actor.owner_key,
            actor.school_id,
            source_digest,
            width,
            text,
        ]
    )


async def _read_head(
    session: AsyncSession,
    actor: Actor,
    session_id: str,
) -> AgentContextCompaction | None:
    table = AgentContextCompaction
    return await session.scalar(
        select(table)
        .where(
            table.session_id == session_id,
            table.account_id == actor.account_id,
            table.owner_key == actor.owner_key,
            table.school_id == actor.school_id,
        )
        .execution_options(populate_existing=True)
    )


async def _advance_head(
    session: AsyncSession,
    actor: Actor,
    session_id: str,
    as_of_seq: int,
    summary: HistorySummary,
    *,
    expected: AgentContextCompaction | None,
) -> bool:
    table = AgentContextCompaction
    if expected and (
        expected.as_of_seq > as_of_seq or expected.covered_through_seq >= summary.covered_through_seq
    ):
        return False
    values = {
        "summary_id": summary.summary_id,
        "parent_id": expected.summary_id if expected else None,
        "policy_version": summary.policy_version,
        "as_of_seq": as_of_seq,
        "covered_through_seq": summary.covered_through_seq,
        "source_set_digest": summary.source_set_digest,
        "members": [asdict(ref) for ref in summary.members],
        "text": summary.text,
    }
    if expected is None:
        insert = sqlite_insert if session.get_bind().dialect.name == "sqlite" else pg_insert
        statement = (
            insert(table)
            .values(
                session_id=session_id,
                account_id=actor.account_id,
                owner_key=actor.owner_key,
                school_id=actor.school_id,
                **values,
            )
            .on_conflict_do_nothing(index_elements=[table.session_id])
            .returning(table.summary_id)
        )
        return await session.scalar(statement) is not None
    return (
        await session.scalar(
            update(table)
            .where(
                table.session_id == session_id,
                table.account_id == actor.account_id,
                table.owner_key == actor.owner_key,
                table.school_id == actor.school_id,
                table.summary_id == expected.summary_id,
                table.as_of_seq == expected.as_of_seq,
                table.covered_through_seq == expected.covered_through_seq,
                table.source_set_digest == expected.source_set_digest,
            )
            .values(**values)
            .returning(table.summary_id)
            .execution_options(synchronize_session=False)
        )
        is not None
    )


async def _compact_summary(
    session: AsyncSession,
    actor: Actor,
    session_id: str,
    as_of_seq: int,
    turns: list[_Turn],
    width: int,
    limit: int,
    *,
    automatic: bool,
    persist: bool,
) -> tuple[HistorySummary | None, int]:
    version = AUTOMATIC_CONTEXT_STRATEGY if automatic else _POLICY_VERSION
    members = tuple(turn.ref for turn in turns)
    covered = max(member.answer_seq for member in members)
    serialized = [asdict(member) for member in members]
    source_digest = canonical_digest(serialized)
    head = await _read_head(session, actor, session_id) if persist else None
    cached = (
        head is not None
        and head.policy_version == version
        and head.as_of_seq <= as_of_seq
        and head.covered_through_seq == covered
        and head.source_set_digest == source_digest
        and head.members == serialized
        and head.summary_id == _summary_id(session_id, actor, source_digest, width, head.text, version)
    )
    text = head.text if head is not None and cached else _summary_text(turns, width)
    if automatic:
        tokens = count_message_tokens((HumanMessage(content=HISTORY_SUMMARY_LABEL + text),))
    else:
        tokens = count_context_tokens(HISTORY_SUMMARY_LABEL + text) + _SUMMARY_MESSAGE_OVERHEAD
    if tokens > limit or tokens >= sum(turn.tokens for turn in turns):
        return None, 0
    identifier = _summary_id(session_id, actor, source_digest, width, text, version)
    summary = HistorySummary(identifier, version, covered, source_digest, members, text)
    if persist and not cached:
        if not await _advance_head(session, actor, session_id, as_of_seq, summary, expected=head):
            head = await _read_head(session, actor, session_id)
            await _advance_head(session, actor, session_id, as_of_seq, summary, expected=head)
    return summary, tokens


def _automatic_tail(
    turns: list[_Turn], budget: int, max_items: int, *, token_pressure: bool
) -> tuple[tuple[_Turn, ...], int]:
    """Leave one item and enough space for a summary without squeezing out the newest raw turns."""
    slots = max_items - 1
    recent = _recent(turns, budget, "full", max_turns=min(_RECENT_TURNS, slots))
    recent_tokens = sum(turn.tokens for turn in recent)
    target = (
        min(budget, max(budget * _TARGET_PERCENT // 100, recent_tokens + _AUTO_SUMMARY_MIN))
        if token_pressure
        else budget
    )
    reserve = min(_MAX_SUMMARY_BYTES, max(_AUTO_SUMMARY_MIN, target // 5), target - recent_tokens)
    tail = _recent(turns, target - reserve, "full", max_turns=slots)
    return tail, min(_MAX_SUMMARY_BYTES, target - sum(turn.tokens for turn in tail))


async def project_history(
    session: AsyncSession,
    actor: Actor,
    *,
    session_id: str,
    run_id: str,
    history_budget_tokens: int,
    scope: HistoryScope = "auto",
    persist_summary: bool = False,
    max_items: int | None = None,
) -> HistoryProjection:
    """Project complete eligible turns as of the accepted prompt; caller owns the transaction.

    A wire item limit opts into the automatic text strategy, using serialized message costs and
    including the summary and any retained prompt in that limit. Without it, preserve old projections.
    Cache reuse is optional and verified against live sources, never a watermark for a replay.
    """
    anchor = await _anchor(session, actor, session_id, run_id)
    if anchor is None:
        return HistoryProjection(None)
    budget = history_budget_tokens
    if (
        scope == "single"
        or anchor.state.get("context_scope") == "single"
        or budget <= 0
        or max_items == 0
        or not anchor.ordinary
    ):
        return HistoryProjection(anchor.seq)

    automatic = max_items is not None
    unanswered = None
    unanswered_tokens = 0
    if anchor.state.get("timeline_revision"):
        retained = await retained_prompt(session, session_id, actor.account_id, anchor.seq)
        if retained is not None:
            prompt_text = retained.payload["content"]
            size = (
                count_message_tokens((HumanMessage(content=prompt_text),))
                if automatic
                else count_context_tokens(prompt_text) + _TURN_OVERHEAD
            )
            if size <= budget:
                unanswered = (retained.id, prompt_text)
                unanswered_tokens = size
                budget -= size
                if max_items is not None:
                    max_items -= 1
    turns = await _eligible_turns(session, actor, session_id, anchor, automatic=automatic)
    summary = None
    summary_tokens = 0
    tail = _recent(turns, budget, scope, max_turns=max_items)
    history_tokens = sum(turn.tokens for turn in turns)
    token_pressure = history_tokens * 100 >= budget * _TRIGGER_PERCENT
    compact_early = scope == "auto" and token_pressure
    if max_items is not None and max_items > 1 and (
        len(turns) > max_items or history_tokens > budget or (compact_early and len(turns) > _RECENT_TURNS)
    ):
        compact_tail, available = _automatic_tail(turns, budget, max_items, token_pressure=compact_early)
        older = turns[: len(turns) - len(compact_tail)]
        space = available - _AUTO_SUMMARY_OVERHEAD
        count = min(len(older), space // (_AUTO_BULLET_OVERHEAD + 2 * _MIN_EXCERPT_BYTES))
        while count > 0:
            width = min(_MAX_EXCERPT_BYTES, (space // count - _AUTO_BULLET_OVERHEAD) // 2)
            summary, summary_tokens = await _compact_summary(
                session, actor, session_id, anchor.seq, older[-count:], width, available,
                automatic=True, persist=persist_summary,
            )
            if summary is not None:
                tail = compact_tail
                break
            count //= 2  # Escaped content can cost more than its plain-text excerpt.
    elif not automatic and token_pressure and len(turns) > _RECENT_TURNS:
        target = budget * _TARGET_PERCENT // 100
        recent_tokens = sum(turn.tokens for turn in turns[-_RECENT_TURNS:])
        space = min(_MAX_SUMMARY_BYTES, target - recent_tokens - _SUMMARY_OVERHEAD)
        count = min(len(turns) - _RECENT_TURNS, space // (_BULLET_OVERHEAD + 2 * _MIN_EXCERPT_BYTES))
        if count > 0:
            width = min(_MAX_EXCERPT_BYTES, (space // count - _BULLET_OVERHEAD) // 2)
            summary, summary_tokens = await _compact_summary(
                session, actor, session_id, anchor.seq, turns[:count], width, target - recent_tokens,
                automatic=False, persist=persist_summary,
            )
            if summary is not None:
                # Remove just the selected member set, not every event below the head watermark.
                summarized = {member.run_id for member in summary.members}
                tail = _recent(
                    [turn for turn in turns if turn.ref.run_id not in summarized],
                    target - summary_tokens,
                    scope,
                )
    return HistoryProjection(
        as_of_seq=anchor.seq,
        dialogue=tuple(turn.dialogue for turn in tail),
        summary=summary,
        estimated_tokens=unanswered_tokens + summary_tokens + sum(turn.tokens for turn in tail),
        tail_members=tuple(turn.ref for turn in tail),
        unanswered=unanswered,
    )
