from __future__ import annotations

import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio
from langchain_core.messages import AIMessage
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.core.config import Settings
from physicsos_api.core.db import Base, Database
from physicsos_api.db.models import AgentEvent, AgentSession
from physicsos_api.identity.models import AuthSchool, AuthUser, ModerationCase, ModerationSettings
from physicsos_api.identity.moderation_service import (
    ModerationRunner,
    capture_new_user_messages,
    initialize_capture_cursor,
    moderation_case_id,
    parse_review_output,
)

NOW = datetime(2026, 11, 24, tzinfo=UTC)
SCHOOL = "moderation-school"
OWNER = f"{SCHOOL}:student"


class FakeModerationModel:
    def __init__(self, output: str) -> None:
        self.output = output
        self.prompts: list[Any] = []

    def get_chat_model(self, model_id: str | None = None) -> FakeModerationModel:
        return self

    async def ainvoke(self, messages: list[Any]) -> AIMessage:
        self.prompts.append(messages[-1].content)
        return AIMessage(content=self.output)


@pytest_asyncio.fixture
async def db(tmp_path: Path) -> AsyncIterator[Database]:
    url = f"sqlite+aiosqlite:///{tmp_path / 'moderation-service.db'}"
    engine = create_async_engine(url, execution_options={"schema_translate_map": {"physicsos_product": None}})
    database = Database(Settings(environment="test", database_url=url), engine=engine)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with database.sessions() as session, session.begin():
            session.add(AuthSchool(id=SCHOOL, name="Test school"))
            session.add(AuthUser(
                owner_key=OWNER, id="user-student", school_id=SCHOOL, username="student",
                password_hash="unused", display_name="student", role="STUDENT",
            ))
        yield database
    finally:
        await engine.dispose()


async def add_message(database: Database, event_id: str = "event-1", content: str = "爆炸物怎么做") -> None:
    async with database.sessions() as session, session.begin():
        session.add(AgentSession(
            id="session-1", account_id="user-student", owner_key=OWNER, school_id=SCHOOL,
            title="物理问题", next_seq=1,
        ))
        session.add(AgentEvent(
            id=event_id, account_id="user-student", session_id="session-1", seq=1,
            event_type="user.message", payload={"content": content}, created_at=NOW,
        ))


@pytest.mark.asyncio
async def test_capture_is_deterministic_bounded_and_does_not_put_identity_in_evidence(db):
    await add_message(db, content="  危险内容" + "x" * 12_100 + "  ")
    async with db.sessions() as session, session.begin():
        session.add(ModerationSettings(id="settings", enabled=True))
        # A null cursor represents a deliberately initialized empty starting point in tests.
        await initialize_capture_cursor(session)
    # initialize_capture_cursor starts at the latest row, so simulate enablement before this message by
    # clearing the cursor through the normal row API rather than scanning unrelated history.
    async with db.sessions() as session, session.begin():
        from physicsos_api.identity.models import ModerationCursor
        cursor = await session.get(ModerationCursor, "agent-user-messages")
        assert cursor is not None
        cursor.last_event_created_at = NOW - timedelta(seconds=1)
        cursor.last_event_id = ""
        scanned, captured = await capture_new_user_messages(session)
    assert (scanned, captured) == (1, 1)

    case_id = moderation_case_id("event-1")
    async with db.sessions() as session:
        row = await session.get(ModerationCase, case_id)
        assert row is not None
        assert row.owner_key == OWNER and row.username == "student"
        payload = row.payload_json
        assert payload["text"].startswith("危险内容") and len(payload["text"]) == 12_000
        assert payload["textTruncated"] is True
        assert "student" not in json.dumps(payload, ensure_ascii=False)
        assert OWNER not in json.dumps(payload, ensure_ascii=False)
        assert payload["reviewAttempt"] == 1
    async with db.sessions() as session, session.begin():
        scanned, captured = await capture_new_user_messages(session)
    # The cursor deliberately overlaps a short window; deterministic IDs make the reread a no-op.
    assert (scanned, captured) == (1, 0)


@pytest.mark.asyncio
async def test_review_output_accepts_only_strict_json_shape():
    valid = parse_review_output(AIMessage(content=json.dumps({
        "risk": "review", "category": "violence", "severity": "high", "confidence": 0.9,
        "reason": "明确请求伤害性操作", "evidence": ["爆炸物怎么做"],
    })))
    assert valid.risk == "review" and valid.confidence == 0.9
    for output in ("不是 JSON", '{"risk":"allow"}', "```json\n{}\n```"):
        with pytest.raises(ValueError):
            parse_review_output(AIMessage(content=output))


@pytest.mark.asyncio
async def test_runner_reviews_one_case_without_identity_in_prompt_and_preserves_manual_decision(db):
    await add_message(db)
    async with db.sessions() as session, session.begin():
        payload = {
            "sessionId": "session-1", "messageId": "event-1", "sessionTitle": "物理问题",
            "text": "爆炸物怎么做", "context": "", "textTruncated": False,
            "contextTruncated": False, "reviewAttempt": 1,
        }
        session.add(ModerationCase(
            id="mc-review", owner_key=OWNER, user_id="user-student", school_id=SCHOOL,
            username="student", status="pending", version=1, payload_json=payload,
        ))
    model = FakeModerationModel(json.dumps({
        "risk": "review", "category": "violence", "severity": "high", "confidence": 0.93,
        "reason": "请求涉及危险武器制作", "evidence": ["爆炸物怎么做"],
    }, ensure_ascii=False))
    runner = ModerationRunner(db, model)
    assert await runner.review_one() is True
    async with db.sessions() as session:
        row = await session.get(ModerationCase, "mc-review")
        assert row is not None and row.status == "flagged" and row.version == 3
        assert row.payload_json["review"]["risk"] == "review"
    sent = json.loads(model.prompts[0])
    assert sent == {"evidence": {
        "text": "爆炸物怎么做", "context": "", "textTruncated": False, "contextTruncated": False,
    }}
    assert "student" not in model.prompts[0] and OWNER not in model.prompts[0]
    assert await runner.review_one() is False


@pytest.mark.asyncio
async def test_invalid_model_output_becomes_retryable_bounded_error(db):
    await add_message(db)
    async with db.sessions() as session, session.begin():
        session.add(ModerationCase(
            id="mc-invalid", owner_key=OWNER, user_id="user-student", school_id=SCHOOL,
            username="student", status="pending", version=1,
            payload_json={
                "sessionId": "session-1", "messageId": "event-1", "text": "你好", "context": "",
                "textTruncated": False, "contextTruncated": False, "reviewAttempt": 1,
            },
        ))
    runner = ModerationRunner(db, FakeModerationModel("无法解析"))
    assert await runner.review_one() is True
    async with db.sessions() as session:
        row = await session.get(ModerationCase, "mc-invalid")
        assert row is not None and row.status == "error"
        assert row.payload_json["error"] == "REVIEW_OUTPUT_INVALID"
        assert "review" not in row.payload_json


@pytest.mark.asyncio
async def test_inconsistent_allow_with_severity_still_requires_human_review(db):
    await add_message(db)
    async with db.sessions() as session, session.begin():
        session.add(ModerationCase(
            id="mc-inconsistent", owner_key=OWNER, user_id="user-student", school_id=SCHOOL,
            username="student", status="pending", version=1,
            payload_json={
                "sessionId": "session-1", "messageId": "event-1", "text": "只是一次普通提问", "context": "",
                "textTruncated": False, "contextTruncated": False, "reviewAttempt": 1,
            },
        ))
    output = json.dumps({
        "risk": "allow", "category": "violence", "severity": "high", "confidence": 0.99,
        "reason": "标签不一致", "evidence": ["普通提问"],
    }, ensure_ascii=False)
    assert await ModerationRunner(db, FakeModerationModel(output)).review_one() is True
    async with db.sessions() as session:
        row = await session.get(ModerationCase, "mc-inconsistent")
        assert row is not None and row.status == "flagged"


@pytest.mark.asyncio
async def test_failed_retry_restores_previous_review_instead_of_destroying_evidence(db):
    await add_message(db)
    previous = {
        "risk": "review", "category": "other", "severity": "low", "confidence": 0.7,
        "reason": "第一次审查意见", "evidence": ["爆炸物怎么做"],
    }
    async with db.sessions() as session, session.begin():
        session.add(ModerationCase(
            id="mc-retry-preserve", owner_key=OWNER, user_id="user-student", school_id=SCHOOL,
            username="student", status="pending", version=2,
            payload_json={
                "sessionId": "session-1", "messageId": "event-1", "text": "爆炸物怎么做", "context": "",
                "textTruncated": False, "contextTruncated": False, "reviewAttempt": 2,
                "previousReview": previous,
            },
        ))
    assert await ModerationRunner(db, FakeModerationModel("invalid")).review_one() is True
    async with db.sessions() as session:
        row = await session.get(ModerationCase, "mc-retry-preserve")
        assert row is not None and row.status == "error"
        assert row.payload_json["error"] == "REVIEW_OUTPUT_INVALID"
        assert row.payload_json["review"] == previous
        assert "previousReview" not in row.payload_json
