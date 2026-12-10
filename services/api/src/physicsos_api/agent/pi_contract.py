from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import re
from collections.abc import AsyncIterator, Mapping
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from pydantic import Field, StringConstraints, ValidationError

from physicsos_api.core.config import Settings
from physicsos_api.schemas import OpaqueId, StrictModel

PI_GRAPH = "physicsos.tutor.pi.v1"
PI_GRAPH_V2 = "physicsos.tutor.pi.v2"
PI_GRAPH_AUTHOR = "physicsos.tutor.pi.v3"
PI_GRAPH_V4 = "physicsos.tutor.pi.v4"
PI_GRAPH_V5 = "physicsos.tutor.pi.v5"
PI_GRAPHS = (PI_GRAPH, PI_GRAPH_V2, PI_GRAPH_AUTHOR, PI_GRAPH_V4, PI_GRAPH_V5)
TOOL_NAME = "physics_verify_collision"
V2_MODEL_ROUNDS = 3
V2_TOOL_CALLS = 4
V4_MODEL_ROUNDS = 5
V4_TOOL_CALLS = 6
V2_HISTORY_ITEMS = 33
V4_CONTEXT_ITEMS = 48
PI_TEACHING_POLICY = "pi_teaching_policy"
EXAM_SOURCE_PIN = "exam_source_pin"
EXAM_ORIGINAL_TOOL = "show_approved_original"
PI_DIALOGUE_TEXT_ONLY = "pi_dialogue_text_only"
V2_TEXT_BUDGET = 8_192
CHECKING_STAGE = "solving"
CHECKING_TEXT = "正在核验"
_TICKET_PREFIX = b"physicsos/pi/v1/"
_TICKET_PART = re.compile(r"[A-Za-z0-9_-]+\Z")
ERROR_CODE = re.compile(
    r"(?:PI|MODEL|RUN|OWNER|PROBLEM|ATTACHMENT|VISUAL|KNOWLEDGE|CONTEXT)_[A-Z0-9_]{1,70}\Z"
)
MAX_RPC_BODY = 128 * 1024


class PiFault(Exception):
    def __init__(self, code: str, status: int = 409) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


class RunTicket(StrictModel):
    run_id: OpaqueId
    lease_epoch: Annotated[int, Field(ge=1, lt=2**53)]
    expires_at: Annotated[int, Field(ge=1, lt=2**53)]


class PiModel(StrictModel):
    id: OpaqueId
    context_window: Annotated[int, Field(ge=8_192, le=4_000_000)]
    max_output_tokens: Annotated[int, Field(ge=256, le=16_384)]


class ModelRound(StrictModel):
    after_tool_call_id: OpaqueId | None


class ToolRequest(StrictModel):
    name: Literal["physics_verify_collision"]
    arguments: dict[str, Any]


class DialogueRound(StrictModel):
    after_tool_call_ids: Annotated[list[OpaqueId], Field(max_length=V2_TOOL_CALLS)]
    manifest_id: OpaqueId
    context_ids: Annotated[list[OpaqueId], Field(max_length=V2_HISTORY_ITEMS)]


class DialogueToolRequest(StrictModel):
    name: Literal["knowledge_retrieve", "physics_list_experiments"]
    arguments: dict[str, Any]


class TeachingRound(DialogueRound):
    after_tool_call_ids: Annotated[list[OpaqueId], Field(max_length=V4_TOOL_CALLS)]
    context_ids: Annotated[list[OpaqueId], Field(max_length=V4_CONTEXT_ITEMS)]


class TeachingToolRequest(StrictModel):
    name: Literal[
        "knowledge_retrieve", "physics_list_experiments", "research_search_public",
        "research_read_public_page", "physics_verify_problem",
        "viz_submit", "show_approved_original",
    ]
    arguments: dict[str, Any]


class TeachingPolicy(StrictModel):
    version: Literal[1]
    project_id: OpaqueId | None
    memory: bool
    lookup: bool
    public_search: bool
    physics: bool
    work: bool
    exam_original: bool = False


def is_public_search_run(graph: str, state: Mapping[str, Any]) -> bool:
    policy = state.get(PI_TEACHING_POLICY)
    return (
        graph == PI_GRAPH_V4 and isinstance(policy, dict)
        and policy.get("publicSearch") is True
        and policy.get("examOriginal") is not True
        and all(policy.get(key) is False for key in ("lookup", "physics", "work"))
    )


def is_narrow_tool_run(graph: str, state: Mapping[str, Any]) -> bool:
    policy = state.get(PI_TEACHING_POLICY)
    return is_public_search_run(graph, state) or (
        graph == PI_GRAPH_V4 and isinstance(policy, dict) and policy.get("examOriginal") is True
    )


class DraftClaim(StrictModel):
    quantity: Literal["common_velocity"]
    value: Annotated[str, StringConstraints(max_length=64, pattern=r"^[+-]?\d+(?:\.\d+)?$")]
    unit: Literal["m/s"]
    receipt_id: OpaqueId | None


class Progress(StrictModel):
    seq: Annotated[int, Field(ge=1)]
    type: Literal["progress"]
    status: Literal["model", "tool"]


class Draft(StrictModel):
    seq: Annotated[int, Field(ge=1)]
    type: Literal["draft"]
    text: Annotated[str, StringConstraints(max_length=32_000)]
    claims: Annotated[list[DraftClaim], Field(max_length=1)]


class Failed(StrictModel):
    seq: Annotated[int, Field(ge=1)]
    type: Literal["error"]
    code: Annotated[str, StringConstraints(max_length=82, pattern=r"^[A-Z][A-Z0-9_]+$")]


_EVENTS: dict[str, type[Progress | Draft | Failed]] = {"progress": Progress, "draft": Draft, "error": Failed}


def utc_date(value: datetime) -> datetime:
    return value.replace(tzinfo=value.tzinfo or UTC).astimezone(UTC)


def ticket_key(settings: Settings) -> bytes:
    try:
        value = settings.resolve_secret(None, settings.pi_ticket_key_file, "PI_TICKET_KEY")
    except ValueError:
        value = None
    if value is None or not 32 <= len(value) <= 256:
        raise PiFault("PI_NOT_CONFIGURED", 503)
    return value.encode()


def _encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _decode(value: str) -> bytes:
    if not _TICKET_PART.fullmatch(value):
        raise ValueError("invalid encoding")
    return base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)


def sign_ticket(key: bytes, ticket: RunTicket) -> str:
    payload = _encode(ticket.model_dump_json(by_alias=True).encode())
    signature = hmac.digest(key, _TICKET_PREFIX + payload.encode("ascii"), hashlib.sha256)
    return payload + "." + _encode(signature)


def authorize_ticket(key: bytes, token: str, run_id: str) -> RunTicket:
    try:
        if not 1 <= len(token) <= 2048:
            raise ValueError("invalid ticket length")
        payload, signature = token.split(".")
        actual = _decode(signature)
        expected = hmac.digest(key, _TICKET_PREFIX + payload.encode("ascii"), hashlib.sha256)
        if not hmac.compare_digest(actual, expected):
            raise ValueError("invalid signature")
        ticket = RunTicket.model_validate_json(_decode(payload), strict=True)
        if ticket.run_id != run_id or ticket.expires_at <= datetime.now(UTC).timestamp():
            raise ValueError("invalid ticket scope")
        return ticket
    except (ValueError, binascii.Error, ValidationError):
        raise PiFault("PI_TICKET_INVALID", 401) from None


def frame(seq: int, kind: str, **fields: Any) -> bytes:
    return (
        json.dumps({"seq": seq, "type": kind, **fields}, ensure_ascii=False, allow_nan=False) + "\n"
    ).encode()


async def turn_events(chunks: AsyncIterator[bytes]) -> AsyncIterator[Progress | Draft | Failed]:
    buffer = bytearray()
    seq = 0
    terminal = False
    async for chunk in chunks:
        buffer.extend(chunk)
        while (end := buffer.find(b"\n")) >= 0:
            if terminal or end > MAX_RPC_BODY or seq >= 16:
                raise PiFault("PI_TURN_PROTOCOL_ERROR", 502)
            line = bytes(buffer[:end])
            del buffer[: end + 1]
            try:
                body = json.loads(line)
                event = _EVENTS[body["type"]].model_validate(body, strict=True)
            except (ValueError, TypeError, KeyError, RecursionError):
                raise PiFault("PI_TURN_PROTOCOL_ERROR", 502) from None
            seq += 1
            if event.seq != seq:
                raise PiFault("PI_TURN_PROTOCOL_ERROR", 502)
            if isinstance(event, Failed) and not ERROR_CODE.fullmatch(event.code):
                raise PiFault("PI_TURN_PROTOCOL_ERROR", 502)
            terminal = event.type != "progress"
            yield event
        if len(buffer) > MAX_RPC_BODY:
            raise PiFault("PI_TURN_PROTOCOL_ERROR", 502)
    if buffer or not terminal:
        raise PiFault("PI_TURN_INCOMPLETE", 502)
