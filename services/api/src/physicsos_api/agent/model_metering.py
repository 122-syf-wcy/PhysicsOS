"""Durable provider attempts. Never persist prompts, headers, keys, response text or exception messages."""

from __future__ import annotations

import asyncio
import inspect
import re
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

import httpx
from langchain_core.messages import AIMessage
from langchain_openai import ChatOpenAI
from sqlalchemy import or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.core.db import Database
from physicsos_api.teaching.common import as_utc, canonical_sha256, iso_utc, shanghai_day
from physicsos_api.teaching.models import UsageReceipt

SOURCE = "model_attempt_v1"
TOKENS = (
    "inputTokens",
    "outputTokens",
    "cacheReadTokens",
    "cacheWriteTokens",
    "reasoningTokens",
    "totalTokens",
)
Outcome = Literal["succeeded", "rejected", "not_sent", "failed", "unknown", "cancelled"]
_OUTCOMES = {"succeeded", "rejected", "not_sent", "failed", "unknown", "cancelled"}
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/@+\-]{0,199}\Z")
_SECRET = re.compile(r"://|(?:^|[:/])(?:sk-|sk_|sess-|ghp_|github_pat_|eyJ[A-Za-z0-9_-]*\.)", re.I)
_ERROR = re.compile(r"(?:MODEL|VISUAL)_[A-Z][A-Z0-9_]{0,75}\Z")


class MeteringReplay(RuntimeError):
    """A previous process has already reserved this exact provider send. Do not dispatch."""

    def __init__(self) -> None:
        super().__init__("MODEL_ATTEMPT_ALREADY_STARTED")


class ModelCallError(RuntimeError):
    """Only bounded public codes may escape an SDK operation."""


def _identifier(value: object) -> str | None:
    return value if isinstance(value, str) and _ID.fullmatch(value) and not _SECRET.search(value) else None


def _map(value: Any) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def _count(*values: Any) -> int | None:
    return next((v for v in values if type(v) is int and 0 <= v < 2**63), None)


def _usage(raw: Mapping[str, Any]) -> dict[str, int | None]:
    """Both Chat Completions/Responses wire shapes and LangChain's UsageMetadata."""
    inp = _map(
        raw.get("prompt_tokens_details") or raw.get("input_tokens_details") or raw.get("input_token_details")
    )
    out = _map(
        raw.get("completion_tokens_details")
        or raw.get("output_tokens_details")
        or raw.get("output_token_details")
    )
    return {
        "inputTokens": _count(raw.get("prompt_tokens"), raw.get("input_tokens")),
        "outputTokens": _count(raw.get("completion_tokens"), raw.get("output_tokens")),
        "cacheReadTokens": _count(
            inp.get("cached_tokens"),
            inp.get("cache_read"),
            inp.get("priority_cache_read"),
            inp.get("flex_cache_read"),
            raw.get("prompt_cache_hit_tokens"),
            raw.get("cache_read_input_tokens"),
        ),
        "cacheWriteTokens": _count(
            inp.get("cache_write_tokens"),
            inp.get("cache_creation"),
            inp.get("priority_cache_creation"),
            inp.get("flex_cache_creation"),
            raw.get("cache_creation_input_tokens"),
        ),
        "reasoningTokens": _count(
            out.get("reasoning_tokens"),
            out.get("reasoning"),
            out.get("priority_reasoning"),
            out.get("flex_reasoning"),
        ),
        "totalTokens": _count(raw.get("total_tokens")),
    }


def _cost(payload: Mapping[str, Any], usage: Mapping[str, Any]) -> dict[str, Any] | None:
    for data in (usage, payload):
        value = data.get("cost")
        amount, currency = (
            (_map(value).get("amount"), _map(value).get("currency"))
            if isinstance(value, Mapping)
            else (value, data.get("currency"))
        )
        if not isinstance(currency, str) or not re.fullmatch(r"[A-Z]{3}", currency):
            continue
        if type(amount) not in (str, int, float, Decimal) or len(str(amount)) > 48:
            continue
        try:
            number = Decimal(str(amount))
        except InvalidOperation:
            continue
        exponent = number.as_tuple().exponent
        if number.is_finite() and number >= 0 and type(exponent) is int and -36 <= exponent <= 24:
            return {
                "amount": format(number, "f"),
                "currency": currency,
                "source": "provider",
                "rateVersion": None,
            }
    return None


@dataclass
class _Observation:
    usage: dict[str, int | None] = field(default_factory=lambda: _usage({}))
    cost: dict[str, Any] | None = None
    model: str | None = None
    wire_seen: bool = False
    stream_seen: bool = False
    finish_seen: bool = False
    piece_seen: bool = False

    def raw(self, payload: Mapping[str, Any], *, stream: bool = False) -> None:
        self.wire_seen = True
        self.stream_seen |= stream
        self.piece_seen |= stream
        self.model = _identifier(payload.get("model")) or self.model
        usage = _map(payload.get("usage"))
        # OpenAI-compatible usage frames are cumulative snapshots, not additive deltas.
        parsed_usage = _usage(usage)
        self.usage.update({k: v for k, v in parsed_usage.items() if v is not None})
        self.cost = _cost(payload, usage) or self.cost
        if stream:
            self.finish_seen |= any(
                _map(c).get("finish_reason") is not None for c in payload.get("choices") or []
            ) or (
                not payload.get("choices")
                and any(v is not None for v in parsed_usage.values())
            )

    def message(self, response: Any) -> None:
        if isinstance(response, Mapping):
            self.raw(response)
        elif not self.wire_seen:
            meta = _map(getattr(response, "response_metadata", None))
            self.model = _identifier(meta.get("model_name") or meta.get("model")) or self.model
            usage = meta.get("token_usage") or meta.get("usage") or getattr(response, "usage_metadata", None)
            if isinstance(usage, Mapping):
                self.usage.update({k: v for k, v in _usage(usage).items() if v is not None})
                self.cost = _cost(meta, usage) or self.cost


_CURRENT: ContextVar[_Observation | None] = ContextVar("provider_attempt", default=None)


class MeteredChatOpenAI(ChatOpenAI):
    """LangChain fills absent input/output with zeros; collect wire field presence before normalization."""

    def _convert_chunk_to_generation_chunk(self, chunk: dict[str, Any], *args: Any, **kwargs: Any) -> Any:
        observation = _CURRENT.get()
        if observation is not None:
            observation.raw(chunk, stream=True)
        return super()._convert_chunk_to_generation_chunk(chunk, *args, **kwargs)

    def _create_chat_result(self, response: Any, *args: Any, **kwargs: Any) -> Any:
        observation = _CURRENT.get()
        if observation is not None:
            payload = response if isinstance(response, dict) else response.model_dump(exclude_unset=True)
            observation.raw(_map(payload))
        return super()._create_chat_result(response, *args, **kwargs)


def observe_stream_piece(piece: Any) -> None:
    observation = _CURRENT.get()
    if observation is not None:
        observation.piece_seen = True  # includes tool-argument, refusal and reasoning-only chunks
        observation.message(piece)


@dataclass(frozen=True, kw_only=True)
class _Scope:
    run_id: str
    session_id: str
    owner_key: str
    school_id: str
    parent_run_id: str | None = None
    visual_job_id: str | None = None


@dataclass(frozen=True)
class ModelMeter(_Scope):
    database: Database

    async def begin(
        self,
        *,
        step_key: str,
        role: str,
        attempt_index: int = 0,
        provider: str | None = None,
        route_id: str | None = None,
        requested_model: str | None = None,
        sent_model: str | None = None,
        requested_effort: str | None = None,
        effective_effort: str | None = None,
        tariff_version: str | None = None,
        effort_status: str | None = None,
    ) -> ModelAttempt:
        if not (0 < len(step_key) <= 1024 and type(attempt_index) is int and 0 <= attempt_index <= 1024):
            raise ValueError("MODEL_ATTEMPT_INVALID")
        # The route, model, worker, lease epoch and wall clock can all change on reclaim.
        digest = canonical_sha256(
            [
                self.school_id,
                self.owner_key,
                self.session_id,
                self.run_id,
                self.visual_job_id,
                step_key,
                attempt_index,
            ]
        )
        now = datetime.now(UTC)
        payload = {
            "attemptId": "ma-" + digest,
            "runId": self.run_id,
            "parentRunId": self.parent_run_id,
            "visualJobId": self.visual_job_id,
            "role": _identifier(role),
            "attemptIndex": attempt_index,
            "provider": _identifier(provider),
            "routeId": _identifier(route_id),
            "requestedModel": _identifier(requested_model),
            "sentModel": _identifier(sent_model),
            "responseModel": None,
            "requestedEffort": _identifier(requested_effort),
            "effectiveEffort": _identifier(effective_effort),
            "status": "pending",
            "errorCode": None,
            "tariffVersion": _identifier(tariff_version),
            "effortStatus": effort_status
            if effort_status in {"applied", "unsupported", "unknown", "not_requested"}
            else None,
            "startedAt": iso_utc(now),
            "elapsedMs": None,
            "usage": _usage({}),
            "cost": None,
        }
        try:
            async with self.database.sessions.begin() as session:
                session.add(
                    UsageReceipt(
                        id=payload["attemptId"],
                        source=SOURCE,
                        scope="account",
                        owner_key=self.owner_key,
                        school_id=self.school_id,
                        provider=payload["provider"] or "unknown",
                        model=payload["sentModel"] or "unknown",
                        date=shanghai_day(now),
                        at=now,
                        request_hash=digest,
                        revision=1,
                        session_id=self.session_id,
                        usage_json=payload,
                    )
                )
        except IntegrityError:
            # A unique reservation is a dispatch fence, not a cue to choose the next route.
            raise MeteringReplay() from None
        return ModelAttempt(self, payload)


@dataclass
class ModelAttempt:
    meter: ModelMeter
    data: dict[str, Any]
    started: float = field(default_factory=time.monotonic)
    observation: _Observation = field(default_factory=_Observation)

    async def finish(
        self, *, status: Outcome, response: Any = None, error_code: str | None = None
    ) -> dict[str, Any]:
        if status not in _OUTCOMES:
            raise ValueError("MODEL_ATTEMPT_INVALID_STATUS")
        if self.data["status"] != "pending":
            return self.data
        elapsed = int((time.monotonic() - self.started) * 1000)
        self.observation.message(response)
        data = {
            **self.data,
            "status": status,
            "elapsedMs": elapsed,
            "responseModel": self.observation.model,
            "usage": dict(self.observation.usage),
            "cost": self.observation.cost,
            "errorCode": error_code if isinstance(error_code, str) and _ERROR.fullmatch(error_code) else None,
        }
        async with self.meter.database.sessions.begin() as session:
            # CAS, including across independent handles: the first final outcome is authoritative.
            wrote = await session.scalar(
                update(UsageReceipt)
                .where(
                    UsageReceipt.id == data["attemptId"],
                    UsageReceipt.source == SOURCE,
                    UsageReceipt.revision == 1,
                )
                .values(revision=2, usage_json=data)
                .returning(UsageReceipt.id)
            )
            if wrote is None:
                row = await session.get(UsageReceipt, data["attemptId"])
                if row is None or row.source != SOURCE or row.revision != 2:
                    raise ModelCallError("MODEL_ATTEMPT_RECEIPT_UNAVAILABLE")
                data = dict(row.usage_json or {})
        self.data = data
        return data


async def settle_interrupted_attempts(
    session: AsyncSession,
    *,
    run_id: str,
    session_id: str,
    owner_key: str,
    school_id: str,
) -> None:
    """Close abandoned sends in the run's terminal transaction, without estimating usage."""
    rc = UsageReceipt
    pending = await session.execute(
        select(rc.id, rc.usage_json).where(
            rc.source == SOURCE,
            rc.scope == "account",
            rc.revision == 1,
            rc.session_id == session_id,
            rc.owner_key == owner_key,
            rc.school_id == school_id,
            rc.usage_json["runId"].as_string() == run_id,
            rc.usage_json["visualJobId"].as_string().is_(None),
        )
    )
    for attempt_id, data in pending:
        if not isinstance(data, Mapping):
            continue
        # Let a real provider result win if it settled while we were reading.
        await session.execute(
            update(rc)
            .where(rc.id == attempt_id, rc.source == SOURCE, rc.revision == 1)
            .values(
                revision=2, usage_json={**data, "status": "unknown", "errorCode": "MODEL_OUTCOME_UNKNOWN"}
            )
        )


async def read_run_metering(
    session: AsyncSession,
    *,
    run_id: str,
    session_id: str,
    owner_key: str,
    school_id: str,
    task_wall_ms: int | None = None,
) -> dict[str, Any]:
    """Caller authorizes the run; never traverse to another owner, school or conversation."""
    rc = UsageReceipt
    query = (
        select(rc.usage_json)
        .where(
            rc.source == SOURCE,
            rc.scope == "account",
            rc.session_id == session_id,
            rc.owner_key == owner_key,
            rc.school_id == school_id,
            or_(
                rc.usage_json["runId"].as_string() == run_id,
                rc.usage_json["parentRunId"].as_string() == run_id,
            ),
        )
        .order_by(rc.at, rc.id)
    )
    result: Any = await session.scalars(query)
    attempts: list[dict[str, Any]] = []
    for row in result:
        if isinstance(row, Mapping):
            attempts.append(dict(row))
    return {
        "schemaVersion": 1,
        "runId": run_id,
        "sessionId": session_id,
        "taskWallMs": task_wall_ms,
        "attempts": attempts,
    }


def task_wall_ms(created_at: datetime, end: datetime | None = None) -> int:
    return max(0, int((as_utc(end or datetime.now(UTC)) - as_utc(created_at)).total_seconds() * 1000))


def _call_getter(getter: Callable[..., Any], model_id: str | None, kwargs: dict[str, Any]) -> Any:
    params = inspect.signature(getter).parameters
    any_kw = any(p.kind == p.VAR_KEYWORD for p in params.values())
    accepted = {k: v for k, v in kwargs.items() if any_kw or k in params}
    if any(p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD, p.VAR_POSITIONAL) for p in params.values()):
        return getter(model_id, **accepted)
    if "model_id" in params or any_kw:
        accepted["model_id"] = model_id
    return getter(**accepted)


def select_candidates(
    models: Any, model_id: str | None, **requirements: Any
) -> list[tuple[str | None, str, Any]]:
    # getattr_static avoids inventing a candidate API on dynamic legacy/fake gateways.
    if inspect.getattr_static(models, "get_candidate_models", None) is not None:
        return list(_call_getter(models.get_candidate_models, model_id, requirements))
    return [(None, "default", _call_getter(models.get_chat_model, model_id, {}))]


def _failure(error: Exception, partial: bool) -> tuple[Outcome, str, bool]:
    from physicsos_api.agent.models import is_explicit_provider_rejection

    if not partial:
        cause: BaseException | None = error
        for _ in range(4):
            if isinstance(cause, (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout)):
                return "not_sent", "MODEL_CONNECTION_NOT_ESTABLISHED", True
            cause = cause.__cause__ if cause is not None else None
        if is_explicit_provider_rejection(error):
            return "rejected", "MODEL_PROVIDER_REJECTED", True
    return "unknown", "MODEL_OUTCOME_UNKNOWN", False


Prepare = Callable[[Any], Awaitable[Callable[[], Awaitable[AIMessage]]]]


async def invoke_candidates(
    models: Any,
    candidates: Sequence[tuple[str | None, str, Any]],
    *,
    meter: ModelMeter | None,
    step_key: str,
    role: str,
    requested_model: str | None,
    requested_effort: str | None,
    prepare: Prepare,
    recheck: Callable[[], Awaitable[None]] | None = None,
    on_fallback: Callable[[], None] | None = None,
    allow_redial: bool = True,
) -> tuple[AIMessage, dict[str, Any]]:
    from physicsos_api.agent.models import ModelGateway, candidate_metadata

    attempts = list(candidates)
    for index, (route, _label, base) in enumerate(attempts):
        dispatch = await prepare(base)  # binding/hydration are not provider calls
        info = candidate_metadata(base)
        attempt = None
        if meter is not None:
            attempt = await meter.begin(
                step_key=step_key,
                role=role,
                attempt_index=index,
                provider=info.get("provider"),
                route_id=info.get("routeVersion") or route,
                requested_model=requested_model,
                sent_model=info.get("modelId"),
                requested_effort=requested_effort,
                effective_effort=info.get("effectiveEffort"),
                tariff_version=info.get("tariffVersion"),
                effort_status=info.get("effortStatus"),
            )
        elif isinstance(base, ChatOpenAI):
            raise ModelCallError("MODEL_ATTEMPT_METER_REQUIRED")
        observation = attempt.observation if attempt else _Observation()
        if recheck is not None:
            try:
                await recheck()  # reservation can wait on storage; never dispatch after revocation
            except (Exception, asyncio.CancelledError):
                if attempt:
                    await attempt.finish(status="not_sent", error_code="MODEL_INPUT_RECHECK_FAILED")
                raise
        start = time.monotonic()
        if attempt:
            attempt.started = start
        token = _CURRENT.set(observation)
        try:
            reply = await dispatch()
            if not isinstance(reply, AIMessage) or (observation.stream_seen and not observation.finish_seen):
                raise ModelCallError("MODEL_OUTCOME_UNKNOWN")
        except asyncio.CancelledError:
            if attempt:
                await attempt.finish(status="cancelled", error_code="MODEL_CANCELLED")
            raise
        except Exception as exc:
            status, code, retry = _failure(exc, observation.piece_seen)
            if attempt:
                await attempt.finish(status=status, error_code=code)
            if (
                route
                and not isinstance(exc, ModelCallError)
                and callable(mark := getattr(models, "mark_route_failed", None))
            ):
                mark(route)
            # A single binding can redial once only if the transport never sent the POST.
            if (
                allow_redial and status == "not_sent" and role == "main" and index == 0 and len(attempts) == 1
                and isinstance(models, ModelGateway) and models.retry_count > 0
            ):
                attempts.append(attempts[0])
            if not retry or index + 1 == len(attempts):
                if recheck is not None:
                    await recheck()  # surface revoked input even when ambiguous failure precludes fallback
                raise ModelCallError(code) from None
            if on_fallback:
                on_fallback()
            continue
        finally:
            _CURRENT.reset(token)
        meta = _map(reply.response_metadata)
        length = meta.get("finish_reason") == "length"
        refused = (
            meta.get("finish_reason") == "content_filter"
            or meta.get("normalized_finish_reason") == "refusal"
            or bool(reply.additional_kwargs.get("refusal"))
        )
        status = "rejected" if refused else "failed" if length else "succeeded"
        if attempt:
            result = await attempt.finish(
                status=status, response=reply,
                error_code="MODEL_RESPONSE_REFUSED" if refused else "MODEL_LENGTH" if length else None,
            )
        else:
            observation.message(reply)
            result = {
                "status": status,
                "usage": observation.usage,
                "elapsedMs": int((time.monotonic() - start) * 1000),
                "responseModel": observation.model,
                "sentModel": info.get("modelId"),
            }
        if refused:
            raise ModelCallError("MODEL_RESPONSE_REFUSED")  # never route around a safety refusal
        if not length and route and callable(mark := getattr(models, "mark_route_succeeded", None)):
            mark(route)
        result = {
            **result,
            "route": {
                key: info.get(key)
                for key in (
                    "modelId",
                    "provider",
                    "routeVersion",
                    "tariffVersion",
                    "requestedEffort",
                    "effectiveEffort",
                    "effortStatus",
                )
            },
        }
        return reply, result
    raise ModelCallError("MODEL_ROUTE_UNAVAILABLE")
