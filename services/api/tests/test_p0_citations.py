from __future__ import annotations

import hashlib
import json
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast

import pytest
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

from physicsos_api.agent.workflows import (
    AgentContext,
    _extract_verified_chunk_ids,
    build_tutor_graph,
    tool_citations,
)
from physicsos_api.api.routes import _public_event
from physicsos_api.config import Settings
from physicsos_api.knowledge import retrieval
from physicsos_api.schemas import Actor, Citation, SessionEvent


def material(cid: str, quote: str) -> Citation:
    return Citation(
        chunk_id=cid, document_id=f"doc-{cid}", document_revision=2, anchor="page:3:char:10-60",
        content_sha256=hashlib.sha256(quote.encode()).hexdigest(), quote=quote,
    )


SOUND = material("sound", "声音传播需要介质。")
SPEED = material("speed.v1", "在该介质中，测得声速为 343.2 m/s。")
ACTOR = Actor(
    account_id="account-a", owner_key="school:owner", school_id="school", username="owner", role="TEACHER"
)


def retrieved(*refs: Citation) -> ToolMessage:
    return ToolMessage(
        name="knowledge_retrieve", tool_call_id="lookup",
        content=json.dumps(
            [{"citation": ref.model_dump(by_alias=True), "excerpt": ref.quote} for ref in refs]
        ),
    )


class AnswerPath:
    """Invoke the real final node and resolver; replace only the DB rows and model transport."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.current = {ref.chunk_id: ref for ref in (SOUND, SPEED)}
        self.calls: list[tuple[Actor, Sequence[str]]] = []
        self.active = True
        self.settings = Settings()
        self.graph = build_tutor_graph(self.settings, cast(Any, object()))
        monkeypatch.setattr(retrieval, "_load_current", self.load_current)

    @asynccontextmanager
    async def sessions(self) -> AsyncIterator[object]:
        yield object()

    async def is_owner_active(self, actor: Actor) -> bool:
        return self.active

    async def load_current(self, session: object, actor: Actor, ids: Sequence[str]) -> dict[Any, Any]:
        self.calls.append((actor, ids))
        return {
            (cid, ref.document_revision, 1, ref.content_sha256): SimpleNamespace(citation=ref)
            for cid in ids if actor == ACTOR and (ref := self.current.get(cid)) is not None
        }

    async def run(
        self, draft: str, *records: ToolMessage, actor: Actor = ACTOR, history: Sequence[BaseMessage] = (),
    ) -> dict[str, Any]:
        context: AgentContext = {
            "actor": actor, "session_id": "s", "run_id": "r", "request_id": "req", "settings": self.settings,
            "retriever": retrieval.KnowledgeRetriever(self.settings), "physics": cast(Any, object()),
            "database": cast(Any, self), "owner_guard": self,
        }
        return await self.graph.ainvoke(
            {"cursor": "answer", "messages": [*history, HumanMessage(content="请依据教学材料说明。"),
                                              *records, AIMessage(content=draft)]}, context=context,
        )


@pytest.fixture
def path(monkeypatch: pytest.MonkeyPatch) -> AnswerPath:
    return AnswerPath(monkeypatch)


@pytest.mark.parametrize("draft", [
    "声音传播需要介质。[cite:sound]", "声音传播需要介质 [cite:sound]。",
    "资料原文：“声音传播需要介质。”[cite:sound]",
])
async def test_authorized_local_claim_is_supported_not_every_hit(path: AnswerPath, draft: str) -> None:
    result = await path.run(draft, retrieved(SPEED, SOUND))
    assert path.calls == [(ACTOR, ("speed.v1", "sound"))]
    assert result["final_kind"] == "supported" and "[cite:" not in result["final"]
    assert result["citations"] == [SOUND.model_dump(by_alias=True)]
    assert result["citation_evidence"] == {
        "status": "supported", "retrievedCount": 2, "claimCount": 1, "supportedClaimCount": 1,
        "claimedChunkIds": ["sound"], "supportedClaims": [{"claimIndex": 1, "chunkIds": ["sound"]}],
    }


@pytest.mark.parametrize("draft", [
    "声音传播需要介质。", "光传播需要介质。[cite:sound]", "声音传播不需要介质。[cite:sound]",
    "在该介质中，测得声速为 343.3 m/s。[cite:speed.v1]", "在该介质中，测得声速为 343.2 km/s。[cite:speed.v1]",
    "测得声速为 343.2 m/s。[cite:speed.v1]", "声音传播需要介质吗？[cite:sound]",
    "声音传播需要介质。[cite:other]", "声音传播需要介质。[cite:sound][cite:speed.v1]",
    "声音传播需[cite:sound]要介质。", "[cite:sound]声音传播需要介质。", "声音传播需要介质。\n[cite:sound]",
    "错误说法：\n声音传播需要介质。[cite:sound]", "声音传播需要介质[cite:sound]，所以光也需要。",
    "声音传播需要介质。<｜DSML tool>声音传播需要介质。[cite:sound]", "声音传播需要介质。[CITE: fake ref]",
])
async def test_real_hits_do_not_prove_an_unbound_or_altered_claim(path: AnswerPath, draft: str) -> None:
    result = await path.run(draft, retrieved(SOUND, SPEED))
    assert result["final_kind"] == "insufficient" and result["citations"] == []
    evidence = result["citation_evidence"]
    assert evidence["status"] == "unverified" and evidence["retrievedCount"] == 2
    assert evidence["claimedChunkIds"] == [] and evidence["supportedClaims"] == []
    assert "[cite:" not in result["final"].lower() and "DSML" not in result["final"]
    assert _extract_verified_chunk_ids(draft, {"sound": SOUND, "speed.v1": SPEED}) == ()


async def test_mixed_claims_are_partial_even_when_the_same_id_is_reused(path: AnswerPath) -> None:
    draft = "声速和温度无关。声音传播需要介质。[cite:sound]声音能在真空传播。[cite:sound]"
    result = await path.run(draft, retrieved(SOUND, SPEED))
    assert result["final_kind"] == "partial" and result["citations"] == [SOUND.model_dump(by_alias=True)]
    assert result["citation_evidence"] == {
        "status": "partial", "retrievedCount": 2, "claimCount": 3, "supportedClaimCount": 1,
        "claimedChunkIds": ["sound"], "supportedClaims": [{"claimIndex": 2, "chunkIds": ["sound"]}],
    }


async def test_all_supported_claims_and_duplicate_source_cards(path: AnswerPath) -> None:
    draft = f"{SOUND.quote}[cite:sound]\n{SPEED.quote}[cite:speed.v1]\n{SOUND.quote}[cite:sound]"
    result = await path.run(draft, retrieved(SPEED, SOUND))
    assert result["final_kind"] == "supported"
    evidence = result["citation_evidence"]
    assert evidence["supportedClaimCount"] == evidence["claimCount"] == 3
    assert [item["chunkId"] for item in result["citations"]] == ["sound", "speed.v1"]


async def test_an_excerpt_of_a_longer_source_requires_literal_attribution(path: AnswerPath) -> None:
    longer = material("lecture", f"{SOUND.quote}{SPEED.quote}")
    path.current[longer.chunk_id] = longer
    literal = await path.run(f"资料原文：“{SPEED.quote}”[cite:lecture]", retrieved(longer))
    assert literal["final_kind"] == "supported"
    bare = await path.run(f"{SPEED.quote}[cite:lecture]", retrieved(longer))
    assert bare["final_kind"] == "insufficient" and bare["citations"] == []


def assert_withheld(result: dict[str, Any], confidential: str) -> None:
    assert result["final_kind"] == "cancelled" and confidential not in result["final"]
    assert result["citations"] == result["web_citations"] == []
    evidence = result["citation_evidence"]
    assert evidence["status"] == "unverified" and evidence["claimedChunkIds"] == []
    assert evidence["claimCount"] == evidence["retrievedCount"] == 0


@pytest.mark.parametrize("change", ["document_id", "document_revision", "content_sha256", "anchor", "quote"])
async def test_changed_canonical_reference_withholds_the_draft(path: AnswerPath, change: str) -> None:
    changed = {"document_id": "other-doc", "document_revision": 3, "content_sha256": "1" * 64,
               "anchor": "page:5", "quote": "当前版本的文本不同。"}
    path.current["sound"] = SOUND.model_copy(update={change: changed[change]})
    result = await path.run(f"{SOUND.quote}[cite:sound]", retrieved(SOUND))
    assert_withheld(result, SOUND.quote)


@pytest.mark.parametrize("draft", ["非公开背景不能外传", "非公开背景不能外传。[cite:private]",
                                    "声音传播需要介质。[cite:sound]非公开背景不能外传。"])
async def test_withdrawn_unclaimed_source_withholds_everything(path: AnswerPath, draft: str) -> None:
    private = material("private", "非公开背景不能外传")
    result = await path.run(draft, retrieved(private, SOUND))
    assert bool(path.calls) and set(path.calls[0][1]) == {"sound", "private"}
    assert_withheld(result, private.quote)


async def test_account_and_tenant_are_rechecked_even_without_a_marker(path: AnswerPath) -> None:
    other = ACTOR.model_copy(update={"account_id": "other", "owner_key": "other:owner", "school_id": "other"})
    result = await path.run(SOUND.quote, retrieved(SOUND), actor=other)
    assert path.calls == [(other, ("sound",))]
    assert_withheld(result, SOUND.quote)
    path.active = False
    result = await path.run(SOUND.quote, retrieved(SOUND))
    assert_withheld(result, SOUND.quote)
    assert len(path.calls) == 1  # No lookup under a deactivated account.


async def test_reauthorization_is_not_capped_at_the_twelve_card_limit(path: AnswerPath) -> None:
    hits = [material(f"c{i}", f"资料片段编号为 {i}。") for i in range(13)]
    path.current.update({ref.chunk_id: ref for ref in hits[:-1]})
    result = await path.run(f"{hits[0].quote}[cite:c0] {hits[-1].quote}", retrieved(*hits))
    assert [len(group) for _, group in path.calls] == [12, 1]
    assert_withheld(result, hits[-1].quote)


async def test_old_turn_is_a_private_dependency_not_a_current_claim(path: AnswerPath) -> None:
    history = [HumanMessage(content="上一题"), retrieved(SOUND), AIMessage(content="上一轮回答")]
    result = await path.run(f"{SOUND.quote}[cite:sound]", history=history)
    assert path.calls == [(ACTOR, ("sound",))]
    assert result["citations"] == [] and result["citation_evidence"]["retrievedCount"] == 0
    path.current.clear()
    assert_withheld(await path.run(SOUND.quote, history=history), SOUND.quote)


async def test_malformed_or_conflicting_material_is_never_an_unguarded_draft(path: AnswerPath) -> None:
    invalid = ToolMessage(
        name="knowledge_retrieve", tool_call_id="broken", content=json.dumps([{"excerpt": "旧资料"}])
    )
    assert_withheld(await path.run("旧资料", invalid), "旧资料")
    old = SOUND.model_copy(update={"document_revision": 1, "quote": "旧资料"})
    assert_withheld(await path.run("旧资料", retrieved(old, SOUND)), "旧资料")


async def test_public_replay_rechecks_but_hides_unclaimed_dependencies(path: AnswerPath) -> None:
    result = await path.run(f"{SOUND.quote}[cite:sound]", retrieved(SOUND, SPEED))
    refs = tool_citations(result["messages"])
    event = SessionEvent(
        session_id="session", seq=1, event_id="event", run_id="run", event_type="assistant.message",
        at=datetime.now(UTC), data={
            "content": result["final"], "citations": result["citations"],
            "citationEvidence": result["citation_evidence"],
            "sourceRefs": [ref.model_dump(by_alias=True) for ref in refs.values()],
        },
    )
    resolver = retrieval.KnowledgeRetriever(path.settings)
    public = await _public_event(cast(Any, object()), ACTOR, event, resolver)
    assert public.data == {key: value for key, value in event.data.items() if key != "sourceRefs"}
    assert SPEED.quote not in public.model_dump_json() and SOUND.quote in public.model_dump_json()
    del path.current["speed.v1"]
    revoked = await _public_event(cast(Any, object()), ACTOR, event, resolver)
    assert revoked.data == {"code": "KNOWLEDGE_SOURCE_CHANGED"}
