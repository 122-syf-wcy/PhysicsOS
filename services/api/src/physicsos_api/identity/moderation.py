from __future__ import annotations

from collections.abc import Sequence
from typing import Annotated, Any, Literal

from pydantic import Field, StringConstraints, ValidationError
from sqlalchemy import ColumnElement, case, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.core.errors import ApiError
from physicsos_api.identity.models import AuthUser, ModerationCase
from physicsos_api.schemas import StrictModel
from physicsos_api.teaching.common import iso_utc

ModerationStatus = Literal["pending", "reviewing", "allowed", "flagged", "error", "dismissed", "banned"]
AccountStatus = Literal["active", "disabled", "missing"]
DecisionAction = Literal["dismiss", "ban"]
OwnerRef = tuple[str, str]
ReviewCategory = Literal[
    "none", "illegal_assistance", "abuse", "self_harm", "sexual", "violence", "privacy", "other"
]
UnavailableCode = Literal[
    "BAN_UNAVAILABLE", "AUTOMATIC_REVIEW_UNAVAILABLE", "RETRY_UNAVAILABLE", "SCAN_UNAVAILABLE"
]


class ModerationReview(StrictModel):
    risk: Literal["allow", "review"]
    category: ReviewCategory
    severity: Literal["none", "low", "medium", "high"]
    confidence: float = Field(ge=0, le=1)
    reason: str = Field(min_length=1, max_length=2_000)
    evidence: list[Annotated[str, StringConstraints(min_length=1, max_length=4_000)]] = Field(max_length=20)


class ModerationDecisionRecord(StrictModel):
    decision: DecisionAction
    reason: str = Field(min_length=1, max_length=2_000)
    actor_key: str = Field(min_length=1)
    decided_at: str


class ModerationDecisionInput(StrictModel):
    version: int = Field(strict=True, ge=1, le=2_147_483_646)
    decision: DecisionAction
    reason: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2_000, pattern=r"^[^\x00]+$")
    ]


class ModerationCaseResponse(StrictModel):
    id: str = Field(min_length=1)
    owner_key: str = Field(min_length=1)
    school_id: str = Field(min_length=1)
    username: str = Field(min_length=1)
    user_id: str = Field(min_length=1)
    session_id: str = Field(min_length=1, max_length=256)
    message_id: str = Field(min_length=1, max_length=256)
    session_title: str | None = Field(default=None, max_length=256)
    text: str = Field(max_length=12_000)
    context: str = Field(max_length=4_000)
    text_truncated: bool
    context_truncated: bool
    status: ModerationStatus
    version: int = Field(ge=1)
    created_at: str = Field(min_length=1)
    updated_at: str = Field(min_length=1)
    review: ModerationReview | None = None
    error: str | None = Field(default=None, max_length=64)
    decision: ModerationDecisionRecord | None = None
    account_status: AccountStatus


class ModerationPageResponse(StrictModel):
    cases: list[ModerationCaseResponse] = Field(max_length=50)
    total: int = Field(ge=0)
    page: int = Field(ge=1, le=1_000_000)
    limit: int = Field(ge=1, le=50)


class ModerationCapabilities(StrictModel):
    automatic_review: bool
    retry: bool
    backfill: bool
    ban: bool


class ModerationSettingsInput(StrictModel):
    version: int = Field(strict=True, ge=1, le=2_147_483_646)
    enabled: bool = Field(strict=True)


class ModerationRetryInput(StrictModel):
    version: int = Field(strict=True, ge=1, le=2_147_483_646)


class ModerationScanResponse(StrictModel):
    scanned: int = Field(ge=0, le=20)
    captured: int = Field(ge=0, le=20)


class ModerationEmptyInput(StrictModel):
    pass


class ModerationSettingsResponse(StrictModel):
    version: int = Field(ge=1)
    enabled: bool = Field(description="Historical setting, not a runtime capability.")
    updated_at: str
    capture_failures: int = Field(ge=0, le=1_000_000_000)
    last_capture_failure: Literal["CAPTURE_CAPACITY"] | None = None
    capabilities: ModerationCapabilities


class ModerationUnavailableError(StrictModel):
    code: UnavailableCode
    message: str
    details: None


class ModerationUnavailableResponse(StrictModel):
    error: ModerationUnavailableError


MODERATION_CAPABILITIES = ModerationCapabilities(
    automatic_review=True, retry=True, backfill=True, ban=True
)
_UNAVAILABLE_MESSAGES: dict[UnavailableCode, str] = {
    "BAN_UNAVAILABLE": "当前环境不支持封禁账号。",
    "AUTOMATIC_REVIEW_UNAVAILABLE": "当前环境不支持自动审查。",
    "RETRY_UNAVAILABLE": "当前环境不支持重试 AI 审查。",
    "SCAN_UNAVAILABLE": "当前环境不支持历史补扫。",
}
_EVIDENCE_FIELDS = (
    "sessionId", "messageId", "sessionTitle", "text", "context", "textTruncated", "contextTruncated",
    "review", "error", "decision",
)


def moderation_unavailable(code: UnavailableCode) -> ApiError:
    return ApiError(code, 503, _UNAVAILABLE_MESSAGES[code])


def effective_case_status() -> ColumnElement[str]:
    # The previous Python writer stored 'resolved'; a recorded human action takes precedence.
    decision = ModerationCase.payload_json["decision"]["decision"].as_string()
    return case(
        (decision == "dismiss", "dismissed"), (decision == "ban", "banned"), else_=ModerationCase.status
    )


async def load_account_statuses(
    session: AsyncSession, rows: Sequence[ModerationCase]
) -> dict[OwnerRef, AccountStatus]:
    owners = {(row.owner_key, row.user_id) for row in rows}
    if not owners:
        return {}
    accounts = await session.execute(
        select(AuthUser.owner_key, AuthUser.id, AuthUser.status)
        .where(tuple_(AuthUser.owner_key, AuthUser.id).in_(owners))
    )
    return {
        (owner_key, user_id): "active" if status == "active" else "disabled"
        for owner_key, user_id, status in accounts
    }


def case_payload(row: ModerationCase) -> dict[str, Any]:
    if not isinstance(row.payload_json, dict):
        raise ApiError("MODERATION_RECORD_INVALID", 500, "审核记录格式无效。")
    return row.payload_json


def project_case(
    row: ModerationCase, status: str, accounts: dict[OwnerRef, AccountStatus]
) -> ModerationCaseResponse:
    payload = case_payload(row)
    try:
        return ModerationCaseResponse.model_validate(
            {
                **{key: payload[key] for key in _EVIDENCE_FIELDS if key in payload},
                "id": row.id,
                "ownerKey": row.owner_key,
                "schoolId": row.school_id,
                "username": row.username,
                "userId": row.user_id,
                "status": status,
                "version": row.version,
                "createdAt": iso_utc(row.created_at),
                "updatedAt": iso_utc(row.updated_at),
                "accountStatus": accounts.get((row.owner_key, row.user_id), "missing"),
            },
            strict=True,
        )
    except ValidationError:
        # A validation traceback could include the private evidence.
        raise ApiError("MODERATION_RECORD_INVALID", 500, "审核记录格式无效。") from None
