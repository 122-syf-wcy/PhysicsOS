"""Pi V4 exam originals through public runs, replay, and authenticated asset delivery."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import aclosing
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI, Request
from pydantic import SecretStr
from sqlalchemy import select, update

from physicsos_api.agent import pi_turn
from physicsos_api.agent.models import ModelGateway
from physicsos_api.agent.pi_contract import frame
from physicsos_api.agent.search import SearxngSearchClient
from physicsos_api.agent.worker import AgentWorker
from physicsos_api.agent.workflows import build_workflows
from physicsos_api.api.routes import session_events
from physicsos_api.app import create_app
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentEvent, AgentStepReceipt
from physicsos_api.identity.provider import current_actor
from physicsos_api.papers.models import PaperOriginalRevision
from physicsos_api.schemas import Actor
from test_model_attempt_metering import chunk
from test_p2_platform import FakePhysics
from test_p2_platform import db as db
from test_paper_originals import (
    _headers,
    _import,
    _manifest,
    _pdf,
    _png,
    _ref,
    _review,
    _source,
    _TestAuth,
)
from test_pi_candidate import tavily_fixture_key as tavily_fixture_key
from test_pi_turn import MODEL, URL, _configured

Json = dict[str, Any]
PI_URL = "http://pi-agent:8100"
MODEL_BASE = "https://exam-model.invalid/v1"
PAPER_SEARCH = "联网搜索2025年高考物理原卷"
QUESTION_SEARCH = "搜索一道2025年高考物理题"
QUESTION_CATALOG = "展示2025年物理试卷第2题的题面和原图，不用解题。"
FOLLOWUP = "找其中一道题我看看"
BARE = "找真题"
SEARCH = "research_search_public"
ORIGINAL = "show_approved_original"
UNTRUSTED_DRAFT = "未经核验的模型草稿：第99题是太空弹簧题。"
SUMMARY_URL = "https://example.net/exams/summary"


class _Auth(_TestAuth):
    async def close(self) -> None:
        pass

    async def is_owner_active(self, actor: Actor) -> bool:
        return True


@dataclass
class _Upstream:
    hits: list[Json] = field(default_factory=list)
    queries: list[str] = field(default_factory=list)
    model_requests: list[Json] = field(default_factory=list)

    async def reply(self, request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        payload = json.loads(request.content)
        if str(request.url) == "https://api.tavily.com/search":
            self.queries.append(payload["query"])
            assert payload["include_raw_content"] is False
            return httpx.Response(200, json={"results": self.hits})
        assert str(request.url) == f"{MODEL_BASE}/chat/completions", request.url
        self.model_requests.append(payload)
        messages = payload["messages"]
        question = next(message["content"] for message in reversed(messages) if message["role"] == "user")
        assert question in {PAPER_SEARCH, QUESTION_SEARCH, QUESTION_CATALOG, FOLLOWUP, BARE}
        search_requested = question in {PAPER_SEARCH, QUESTION_SEARCH}
        tools = [message for message in messages if message["role"] == "tool"]
        if search_requested and not tools:
            assert [tool["function"]["name"] for tool in payload["tools"]] == [SEARCH]
            name, arguments = SEARCH, {}
        elif question != BARE and (not tools or (search_requested and len(tools) == 1)):
            name = ORIGINAL
            arguments = {}
            (original,) = [
                tool["function"] for tool in payload["tools"] if tool["function"]["name"] == ORIGINAL
            ]
            assert set(original["parameters"]["properties"]) == {"sourceId"}
            expected = "whole paper" if question == PAPER_SEARCH else "single question"
            assert expected in original["description"]
            if tools:
                sources = json.loads(tools[0]["content"])["sources"]
                arguments["sourceId"] = sources[0]["sourceId"]
        else:
            name, arguments = None, {}
        if name is None:
            text = UNTRUSTED_DRAFT
            delta: Json = {"role": "assistant", "content": text}
            reason = "stop"
        else:
            assert name in {tool["function"]["name"] for tool in payload["tools"]}
            delta = {"role": "assistant", "tool_calls": [{
                "index": 0, "id": f"call_{name}", "type": "function",
                "function": {"name": name, "arguments": json.dumps(arguments)},
            }]}
            reason = "tool_calls"
        return httpx.Response(
            200, headers={"Content-Type": "text/event-stream"},
            content=chunk([{"index": 0, "delta": delta, "finish_reason": reason}]) + b"data: [DONE]\n\n",
        )


def _mock_pi(transport: httpx.ASGITransport, monkeypatch: pytest.MonkeyPatch) -> None:
    async def turn(request: httpx.Request) -> httpx.Response:
        rid = request.url.path.split("/")[-2]
        assert request.url.path == f"/internal/pi/v4/runs/{rid}/turn"
        body = json.loads(request.content)
        manifest = body["manifest"]
        prefix = f"/internal/agent/v4/runs/{rid}"
        async with httpx.AsyncClient(
            transport=transport, base_url="http://testserver",
            headers={"Authorization": "Bearer " + body["runTicket"]},
        ) as callback:
            after: list[str] = []
            for round_no in range(1, body["limits"]["maxModelRounds"] + 1):
                response = await callback.post(f"{prefix}/model-rounds/{round_no}", json={
                    "afterToolCallIds": after, "manifestId": manifest["manifestId"], "contextIds": [],
                })
                result = response.raise_for_status().json()
                assert result["type"] == "message", result
                if result["stopReason"] == "stop":
                    return httpx.Response(200, content=frame(1, "draft", text=result["text"], claims=[]))
                assert result["stopReason"] == "tool_use", result
                (call,) = result["toolCalls"]
                response = await callback.post(f"{prefix}/tools/{call['id']}", json={
                    "name": call["name"], "arguments": call["arguments"],
                })
                response.raise_for_status()
                assert "result" in response.json(), response.text
                after = [call["id"]]
        pytest.fail("Pi did not reach a final model round")

    monkeypatch.setattr(
        pi_turn, "_new_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(turn)),
    )


@dataclass
class _Journey:
    app: FastAPI
    api: httpx.AsyncClient
    worker: AgentWorker
    upstream: _Upstream

    async def session(self) -> str:
        return (await self.api.post(f"{URL}/sessions", json={})).raise_for_status().json()["id"]

    async def run(
        self, sid: str, request_id: str, prompt: str, *, search_enabled: bool = True, **options: Any,
    ) -> Json:
        response = await self.api.post(f"{URL}/sessions/{sid}/runs", json={
            "sessionId": sid, "requestId": request_id, "content": prompt,
            "modelId": MODEL, "searchEnabled": search_enabled, **options,
        })
        assert response.status_code == 202, response.text
        rid = response.json()["runId"]
        assert await self.worker.run_once()
        async with asyncio.timeout(60):
            while True:
                status = (await self.api.get(f"{URL}/runs/{rid}")).raise_for_status().json()["status"]
                if status not in {"queued", "running", "waiting"}:
                    break
                await asyncio.sleep(0.02)
        assert status == "completed", status
        return await self.answer(sid, rid)

    async def answer(self, sid: str, rid: str) -> Json:
        history = (await self.api.get(f"{URL}/sessions/{sid}/history")).raise_for_status().json()
        (event,) = (
            item for item in history if item["runId"] == rid and item["eventType"] == "assistant.message"
        )
        return event


@pytest.fixture
async def journey(
    db: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, tavily_fixture_key: Path,
) -> AsyncIterator[_Journey]:
    settings = _configured(tmp_path, False).model_copy(update={
        "trusted_hosts": ("testserver", "127.0.0.1", "pi-tests", "api"),
        "pi_collision_enabled": False,
        "pi_tutor_enabled": True,
        "pi_tutor_originals_enabled": True,
        "pi_tutor_public_search_enabled": True,
        "model_name": MODEL,
        "model_base_url": MODEL_BASE,
        "model_route_role": "main",
        "model_api_key": SecretStr("synthetic-exam-model"),
        "model_api_key_file": None,
        "model_catalog_json": json.dumps([{
            "id": MODEL, "name": MODEL, "supportsTools": True, "contextWindowTokens": 8_192,
            "reasoningEffortMap": {"medium": "medium"},
        }]),
        "web_search_provider": "tavily",
        "tavily_api_key_file": tavily_fixture_key,
    })

    async def unexpected_page_fetch(
        _client: SearxngSearchClient, _url: str, *, max_chars: int,
    ) -> dict[str, str]:
        pytest.fail("Exam discovery must not fetch a search result page")

    monkeypatch.setattr(SearxngSearchClient, "fetch_public_page", unexpected_page_fetch)
    upstream, auth, physics = _Upstream(), _Auth(), FakePhysics()
    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream.reply), trust_env=False) as http:
        models = ModelGateway(settings, http_async_client=http)
        try:
            search = SearxngSearchClient(settings, client=http)
            app = create_app(
                settings, database=db, auth_provider=auth, model_gateway=models, physics_runtime=physics,
                search_client=search,
            )
            transport = httpx.ASGITransport(app=app)
            _mock_pi(transport, monkeypatch)
            async with app.router.lifespan_context(app), httpx.AsyncClient(
                transport=transport, base_url="http://testserver", headers=_headers("student"),
            ) as api:
                worker = AgentWorker(
                    settings, db, auth, app.state.knowledge_retriever, physics,
                    build_workflows(settings, models), search_client=search,
                )
                yield _Journey(app, api, worker, upstream)
        finally:
            await models.aclose()


async def _approve(
    api: httpx.AsyncClient, source: str, manifest: Json, pdf: bytes, figure: bytes,
) -> tuple[str, Json]:
    path = await _source(api, source)
    imported = await _import(api, path, manifest=manifest, pdf=pdf, figures=[("回路.png", figure)])
    assert imported.status_code == 201, imported.text
    row = imported.json()
    approved = await _review(api, path, row)
    assert approved.status_code == 200, approved.text
    return path, row


def _hit(url: str) -> Json:
    return {"url": url, "title": "2025 高考物理公开资料", "content": "只是一段检索摘要，不是题面。"}


def _original_url(sid: str, event: Json) -> str:
    return f"{URL}/sessions/{sid}/originals/{event['eventId']}"


async def _replay_through(app: FastAPI, sid: str, event_id: str) -> list[Json]:
    # Close at the requested frame, rather than cancelling the ASGI task mid-query.
    async def receive() -> Json:
        await asyncio.Future()
        return {"type": "http.disconnect"}

    request = Request({
        "type": "http",
        "app": app,
        "headers": [(b"cookie", _headers("student")["cookie"].encode())],
    }, receive=receive)
    actor = await current_actor(request)
    response = await session_events(sid, request, actor, after=0, last_event_id=None)
    assert response.media_type == "text/event-stream"
    frames: list[Json] = []
    async with aclosing(response.body_iterator) as stream, asyncio.timeout(30):
        assert await anext(stream) == ": connected\n\n"
        async for body in stream:
            assert isinstance(body, str)
            if body.startswith(":"):
                continue
            event = json.loads(body.split("\ndata: ", 1)[1])
            frames.append(event)
            if event["eventId"] == event_id:
                return frames
    pytest.fail("SSE replay closed before the expected event")


async def _asset(api: httpx.AsyncClient, url: str, media_type: str, expected: bytes) -> None:
    response = (await api.get(url)).raise_for_status()
    assert response.headers["content-type"] == media_type
    assert response.headers["cache-control"] == "private, no-store"
    assert response.content == expected


async def test_pi_original_followup_uses_the_published_edition_and_serves_its_assets(
    journey: _Journey, db: Database,
) -> None:
    api, upstream = journey.api, journey.upstream
    manifest, pdf, figure = _manifest(), _pdf(), _png()
    question = manifest["questions"][1]
    manifest["questions"] = [question]
    path, row = await _approve(api, "pi-published-edition", manifest, pdf, figure)
    upstream.hits = [_hit(manifest["relatedUrls"][0])]
    sid = await journey.session()
    paper = await journey.run(sid, "find-paper", PAPER_SEARCH)
    assert paper["data"]["examOriginal"] == {"version": 1, "status": "available", "kind": "paper"}
    assert paper["data"]["examFollowupAvailable"] is True
    assert [citation["url"] for citation in paper["data"]["webCitations"]] == [upstream.hits[0]["url"]]
    assert "examOriginalRef" not in paper["data"]

    paper_url = _original_url(sid, paper)
    detail = (await api.get(paper_url)).raise_for_status().json()
    assert detail["synthetic"] is True and detail["originUrl"] == manifest["originUrl"]
    assert detail["canPreviewPdf"] is True and "question" not in detail
    await _asset(api, f"{paper_url}/files/paper", "application/pdf", pdf)

    # An equally eligible paper sharing the search URL must not replace the pinned edition.
    await _approve(api, "pi-other-edition", {
        **manifest, "originUrl": "https://example.net/exams/different.pdf",
        "questions": [{**question, "stem": "这道合成题来自另一份已审核的原卷。"}],
    }, pdf, figure)
    start = len(upstream.model_requests)
    selected = await journey.run(sid, "follow-up", FOLLOWUP, examSourceEventId=paper["eventId"])
    assert upstream.queries == [PAPER_SEARCH]
    (initial, _final) = upstream.model_requests[start:]
    assert [tool["function"]["name"] for tool in initial["tools"]] == [ORIGINAL]
    assert selected["data"]["examOriginal"] == {"version": 1, "status": "available", "kind": "question"}
    assert selected["data"]["examFollowupAvailable"] is True

    frames = await _replay_through(journey.app, sid, selected["eventId"])
    replay = frames[-1]
    assert replay["data"] == selected["data"]
    for public in (paper, selected, replay, upstream.model_requests):
        serialized = json.dumps(public, ensure_ascii=False)
        assert all(value not in serialized for value in ("examOriginalRef", row["digest"], question["stem"]))
    assert UNTRUSTED_DRAFT not in selected["data"]["content"]

    question_url = _original_url(sid, selected)
    view = (await api.get(question_url)).raise_for_status().json()
    assert view["originUrl"] == detail["originUrl"]
    q = view["question"]
    assert {key: q[key] for key in ("number", "page", "stem", "choices")} == {
        key: question[key] for key in ("number", "page", "stem", "choices")
    }
    (image,) = q["figures"]
    assert image["alt"] == question["figures"][0]["alt"]
    figure_url = f"{question_url}/files/{image['id']}"
    await _asset(api, figure_url, "image/png", figure)

    async with db.sessions() as sql:
        for event, number in ((paper, None), (selected, question["number"])):
            rows = await sql.scalars(
                select(AgentStepReceipt).where(AgentStepReceipt.run_id == event["runId"]),
            )
            steps = {step.step_key: step.result for step in rows}
            final = steps["pi.final"]
            stored = await sql.get(AgentEvent, event["eventId"])
            assert stored is not None
            assert stored.payload["examOriginal"] == {
                "version": 1, "status": "unavailable", "kind": "paper" if number is None else "question",
            }
            wire = json.dumps(stored.payload, ensure_ascii=False)
            for field in (
                "examOriginalRef", "examOriginalStep", "examOriginalEventId",
                row["digest"], row["sourceId"],
            ):
                assert field not in wire
            assert final["examOriginalEventId"] == event["eventId"]
            tool = steps[final["examOriginalStep"]]
            assert tool["name"] == ORIGINAL
            assert final["examOriginalRef"] == tool["examOriginalRef"] == _ref(row, number).model_dump(
                mode="json", by_alias=True, exclude_none=True,
            )

    other_sid = await journey.session()
    assert (await api.get(_original_url(other_sid, selected))).status_code == 404
    assert (await api.get(figure_url, headers=_headers("foreign-student"))).status_code == 404
    rejected = await api.post(f"{URL}/sessions/{other_sid}/runs", json={
        "sessionId": other_sid, "requestId": "wrong-session", "content": FOLLOWUP,
        "examSourceEventId": paper["eventId"], "searchEnabled": True,
    })
    assert rejected.status_code == 409 and rejected.json()["error"]["code"] == "EXAM_SOURCE_CHANGED"

    withdrawn = await _review(api, path, row, action="withdraw", actor="author")
    assert withdrawn.status_code == 200, withdrawn.text
    data = (await journey.answer(sid, selected["runId"]))["data"]
    assert data["examOriginal"] == {"version": 1, "status": "unavailable", "kind": "question"}
    assert not data.get("examFollowupAvailable")
    assert "examOriginalRef" not in data and row["digest"] not in json.dumps(data)
    for url in (paper_url, question_url, figure_url, f"{paper_url}/files/paper"):
        assert (await api.get(url)).status_code == 410


async def test_pi_can_show_an_approved_question_without_public_sources(journey: _Journey) -> None:
    api, upstream = journey.api, journey.upstream
    manifest, pdf, figure = _manifest(), _pdf(), _png()
    await _approve(api, "pi-catalog-edition", manifest, pdf, figure)
    sid = await journey.session()

    event = await journey.run(sid, "catalog-question", QUESTION_CATALOG, search_enabled=False)

    initial, final = upstream.model_requests
    assert [tool["function"]["name"] for tool in initial["tools"]] == [ORIGINAL]
    system = initial["messages"][0]["content"]
    assert "查询无需网页来源" in system and "传 {}" in system
    call = next(message for message in final["messages"] if message.get("tool_calls"))["tool_calls"][0]
    assert json.loads(call["function"]["arguments"]) == {}
    assert upstream.queries == []
    assert event["data"]["examOriginal"] == {"version": 1, "status": "available", "kind": "question"}
    url = _original_url(sid, event)
    item = (await api.get(url)).raise_for_status().json()
    assert item["synthetic"] is True and item["question"]["number"] == 2
    assert item["question"]["page"] == 2
    assert item["question"]["figures"][0]["id"] == "fig-2-1"
    await _asset(api, f"{url}/files/paper", "application/pdf", pdf)
    await _asset(api, f"{url}/files/{item['question']['figures'][0]['id']}", "image/png", figure)


async def test_bare_exam_lookup_returns_no_original(journey: _Journey) -> None:
    api, upstream = journey.api, journey.upstream
    await _approve(api, "pi-bare-edition", _manifest(), _pdf(), _png())
    sid = await journey.session()
    event = await journey.run(sid, "bare-lookup", BARE, search_enabled=False)
    assert upstream.queries == []
    assert event["data"]["content"] == "没有找到符合条件且获准展示的原件。"
    assert "examOriginal" not in event["data"]
    assert (await api.get(_original_url(sid, event))).status_code == 404


async def test_pi_summary_followup_keeps_references_without_inventing_a_question(journey: _Journey) -> None:
    api, upstream = journey.api, journey.upstream
    # An authorized but unrelated catalog item must not be offered as an original from the web hit.
    await _approve(api, "pi-unrelated-edition", _manifest(), _pdf(), _png())
    upstream.hits = [_hit(SUMMARY_URL)]
    sid = await journey.session()
    initial = (await journey.run(sid, "find-question", QUESTION_SEARCH))["data"]
    assert initial["examFollowupAvailable"] is True
    assert "examOriginal" not in initial and "examOriginalRef" not in initial
    assert [citation["url"] for citation in initial["webCitations"]] == [SUMMARY_URL]
    queries = list(upstream.queries)

    start = len(upstream.model_requests)
    followup = await journey.run(sid, "follow-summary", FOLLOWUP)
    data = followup["data"]
    assert data["webCitations"] == initial["webCitations"]
    assert "examOriginal" not in data and "examOriginalRef" not in data
    assert "没有" in data["content"] and "授权题面或原卷" in data["content"]
    assert UNTRUSTED_DRAFT not in data["content"]
    assert (await api.get(_original_url(sid, followup))).status_code == 404
    (first, _final) = upstream.model_requests[start:]
    assert [tool["function"]["name"] for tool in first["tools"]] == [ORIGINAL]
    assert upstream.queries == queries


async def test_pi_original_disappears_after_expiry(journey: _Journey, db: Database) -> None:
    api = journey.api
    manifest = {**_manifest(), "expiresAt": (datetime.now(UTC) + timedelta(days=1)).isoformat()}
    path, row = await _approve(api, "pi-expiring-edition", manifest, _pdf(), _png())
    sid = await journey.session()
    event = await journey.run(sid, "expiring-question", QUESTION_CATALOG, search_enabled=False)
    assert event["data"]["examOriginal"]["status"] == "available"
    url = _original_url(sid, event)
    assert (await api.get(url)).status_code == 200
    async with db.sessions() as sql, sql.begin():
        await sql.execute(
            update(PaperOriginalRevision)
            .where(
                PaperOriginalRevision.source_id == row["sourceId"],
                PaperOriginalRevision.revision == row["revision"],
            )
            .values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
        )
    data = (await journey.answer(sid, event["runId"]))["data"]
    assert data["examOriginal"] == {"version": 1, "status": "unavailable", "kind": "question"}
    assert not data.get("examFollowupAvailable")
    assert (await api.get(url)).status_code == 410
    assert (await api.get(path, headers=_headers("reviewer"))).status_code == 200
