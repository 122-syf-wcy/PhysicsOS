from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from physicsos_api.agent import pi_teaching
from physicsos_api.agent.pi_contract import PI_GRAPH_V4
from physicsos_api.agent.search import (
    exam_candidates,
    exam_needs_paper_query,
    exam_original_query,
    exam_substantive,
    public_query,
)
from physicsos_api.agent.turn_router import TeachingFeatures, public_search_intent, select_public_search
from physicsos_api.core.errors import ApiError
from physicsos_api.schemas import AgentRequest, WebCitation

EXAM_QUESTION = "搜索一道贵州高考大题"
FEATURES = TeachingFeatures(enabled=True, public_search=True)
PUBLIC_STATE = {"search_enabled": True, "slash_command": None}
PROBLEM_QUESTION = "搜索一道高考物理题：一个物块从静止沿光滑斜面滑下，求加速度。"
EXAM_STEM = "质量为 2 kg 的物块从光滑斜面由静止下滑，求离开斜面时的速度。"


def exam_request(question: str, **overrides: object) -> AgentRequest:
    return AgentRequest.model_validate({
        "sessionId": "fixture-session", "requestId": "fixture-request",
        "content": question, "searchEnabled": True, "reasoningEffort": "extra_high",
        "autonomyMode": "turbo", **overrides,
    })


@pytest.mark.parametrize("question", [
    EXAM_QUESTION,
    "搜索一道贵州物理高考大题",
    "贵州物理高考大题",
    "2025年贵州高考物理真题",
    "请帮我搜一下2025年贵州省高考物理计算题。",
    "查找一道山东2024年高考物理真题",
    "搜索一道高考物理题：一个物块从静止沿光滑斜面滑下，求加速度。",
])
def test_public_exam_lookup_selects_search_only_graph(question: str) -> None:
    request = exam_request(question)
    assert public_search_intent(request, FEATURES)
    route = select_public_search(request, workspace=None, bound=False)
    assert route.graph == PI_GRAPH_V4 and route.snapshot
    assert route.teaching == {
        "version": 1, "projectId": None, "memory": False, "lookup": False,
        "publicSearch": True, "physics": False, "work": False,
    }


@pytest.mark.parametrize("overrides, question, expected", [
    ({"searchEnabled": False}, EXAM_QUESTION, "PUBLIC_SEARCH_DISABLED"),
    ({"searchEnabled": False}, "贵州物理高考大题", None),
    ({"contextScope": "full"}, EXAM_QUESTION, "PUBLIC_SEARCH_NOT_ALLOWED"),
    ({"attachments": ["private-attachment"]}, EXAM_QUESTION, "PUBLIC_SEARCH_NOT_ALLOWED"),
    ({}, "搜索一道贵州高考大题，只用本地题库。", "PUBLIC_SEARCH_NOT_ALLOWED"),
    ({}, "搜索一道贵州高考大题，仅限本地题库", "PUBLIC_SEARCH_NOT_ALLOWED"),
    ({}, "搜索一道贵州高考大题，带上未授权的备注。", "PUBLIC_SEARCH_NOT_ALLOWED"),
    ({"slashCommand": " "}, "搜索一道贵州高考大题，带上未授权的备注。", "PUBLIC_SEARCH_NOT_ALLOWED"),
    ({}, "搜索一道高考物理题，仅限本地题库", "PUBLIC_SEARCH_NOT_ALLOWED"),
    ({}, "寻找公开物理题", None),
])
def test_exam_lookup_keeps_consent_and_scope(
    overrides: dict[str, object], question: str, expected: str | None,
) -> None:
    request = exam_request(question, **overrides)
    if expected is None:
        assert not public_search_intent(request, FEATURES)
        return
    assert public_search_intent(request, FEATURES)
    with pytest.raises(ApiError) as error:
        select_public_search(request, workspace=None, bound=False)
    assert error.value.code == expected


def test_no_web_grant_for_exam_topic_or_other_slash_command() -> None:
    for text, slash in (("贵州高考物理大题一般考什么？", None), (EXAM_QUESTION, "/quiz")):
        request = exam_request(text, slashCommand=slash)
        assert not public_search_intent(request, FEATURES)
        assert not public_query(text, {"search_enabled": True, "slash_command": slash}, protected=False)


@pytest.mark.parametrize("question, expected", [
    (EXAM_QUESTION, "贵州高考物理计算题"),
    ("搜索一道贵州物理高考大题", "贵州高考物理计算题"),
    ("贵州物理高考大题", "贵州高考物理计算题"),
    ("2025年贵州高考物理真题", "2025年贵州高考物理真题"),
    ("请帮我搜一下2025年贵州省高考物理计算题。", "2025年贵州省高考物理计算题"),
    ("查找一道山东2024年高考物理真题", "2024年山东高考物理真题"),
])
def test_exam_query_is_bounded_and_deterministic(question: str, expected: str) -> None:
    assert public_query(question, PUBLIC_STATE, protected=False) == expected


def test_exam_query_keeps_authorized_problem_and_slash_search() -> None:
    # A question the user typed is already the query; normalization must not drop its physics text.
    assert public_query(PROBLEM_QUESTION, PUBLIC_STATE, protected=False) == PROBLEM_QUESTION
    assert public_query(
        "高考物理力学练习题", {"search_enabled": True, "slash_command": "/search"}, protected=False,
    ) == "高考物理力学练习题"


@pytest.mark.parametrize("question", [
    "搜索一道贵州高考大题，带上未授权的备注。",
    "搜索一道贵州高考大题 随便聊聊",
    "搜索一道贵州物理高考大题，附上联系方式。",
])
def test_exam_query_never_sends_appended_text(question: str) -> None:
    assert public_query(question, PUBLIC_STATE, protected=False) == ""


def _hit(title: str, snippet: str = "", *, path: str = "exam") -> WebCitation:
    return WebCitation(url=f"https://example.org/{path}", title=title, snippet=snippet, engine="tavily")


def test_exam_candidates_drop_other_subjects_and_flag_title_only_pages() -> None:
    composition = _hit("2024年贵州高考语文作文题及范文", "作文题：以坚持为题。", path="composition")
    title_only = _hit("2024年贵州高考物理真题及答案汇总", path="collection")
    listing = _hit("2024年贵州高考物理真题及答案解析（收集中）", path="listing")
    substantive = _hit("贵州高考物理试题", EXAM_STEM)
    kept = exam_candidates([composition, title_only, listing, substantive])
    assert kept == [substantive, title_only, listing]
    assert exam_substantive(kept[0].snippet)
    assert not exam_substantive(kept[1].snippet)
    assert not exam_substantive(kept[2].snippet)


def test_exam_candidates_rank_papers_over_commentary_and_dedupe() -> None:
    commentary = _hit("2024年贵州高考物理备考攻略", EXAM_STEM, path="commentary")
    collection = _hit("2024年贵州高考物理真题及答案汇总", path="collection")
    paper = _hit("2024年贵州高考物理试题", EXAM_STEM)
    duplicate = WebCitation(
        url="https://example.org/exam/", title=paper.title, snippet=paper.snippet, engine="tavily",
    )
    kept = exam_candidates([commentary, collection, paper, duplicate])
    assert kept == [paper, collection, commentary]


def test_exam_original_query_reuses_only_explicit_year_and_region() -> None:
    assert exam_original_query("2025年贵州高考物理真题") == "2025年贵州高考物理真题试卷"
    assert exam_original_query("查找一道山东2024年高考物理真题") == "2024年山东高考物理真题试卷"
    assert exam_original_query("贵州物理高考大题") == "贵州高考物理真题试卷"
    # A typed problem is an authorized public search, not the narrow exam lookup.
    assert exam_original_query(PROBLEM_QUESTION) == ""
    assert exam_original_query("搜索一道高考物理题") == ""


def test_exam_needs_paper_query_distinguishes_collections_and_empty_calls() -> None:
    paper = _hit("2024年贵州高考物理试题", EXAM_STEM)
    collection = _hit("2024年贵州高考物理真题及答案汇总")
    commentary = _hit("2024年贵州高考物理备考攻略", EXAM_STEM)
    assert not exam_needs_paper_query([])
    assert not exam_needs_paper_query([paper])
    assert exam_needs_paper_query([collection])
    assert exam_needs_paper_query([commentary])


def test_results_seen_in_guizhou_lookup_do_not_suppress_original_paper_discovery() -> None:
    hits = [
        _hit("2025年贵州高考物理试卷真题及答案解析（考后更新）", path="recall"),
        _hit("2012贵州高考物理试题知识覆盖面广 注重考查实验操作能力", path="review"),
        WebCitation(url="https://www.scribd.com/document/1", title="1992年贵州高考物理真题及答案 | PDF", engine="tavily"),
        _hit("2025年贵州高考物理真题及答案解析（收集中）", path="collecting"),
    ]
    assert exam_needs_paper_query(exam_candidates(hits))


class _RecordingSearch:
    enabled = True

    def __init__(self, *batches: list[WebCitation]) -> None:
        self._batches = list(batches)
        self.queries: list[str] = []

    async def search(self, query: str, *, limit: int = 6) -> tuple[WebCitation, ...]:
        self.queries.append(query)
        return tuple(self._batches.pop(0)) if self._batches else ()


def _exam_tutor(question: str, *, slash_command: str | None = None) -> Any:
    state = {"search_enabled": True, "slash_command": slash_command}
    return SimpleNamespace(
        question=question, claim=SimpleNamespace(state=state), protected=False, ids=[],
    )


async def _no_recheck(_tutor: Any) -> None:
    return None


@pytest.mark.parametrize("question", [
    EXAM_QUESTION,
    "搜索一道贵州物理高考大题",
    "贵州物理高考大题",
])
async def test_exam_discovery_retries_once_from_a_collection_only_first(
    question: str, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pi_teaching, "_reauthorize", _no_recheck)
    collection = WebCitation(
        url="https://example.org/list", title="2024年贵州高考物理真题及答案汇总", engine="tavily",
    )
    commentary = WebCitation(
        url="https://example.org/guide", title="贵州高考物理备考攻略", snippet=EXAM_STEM, engine="tavily",
    )
    paper = WebCitation(
        url="https://example.org/paper", title="2024年贵州高考物理试题", snippet=EXAM_STEM, engine="tavily",
    )
    search = _RecordingSearch([collection, commentary], [paper, collection])
    hits = await pi_teaching.search_public(_exam_tutor(question), search)  # type: ignore[arg-type]
    assert search.queries == ["贵州高考物理计算题", "贵州高考物理真题试卷"]
    assert [hit.url for hit in hits] == [paper.url, collection.url, commentary.url]


async def test_exam_discovery_does_not_pay_for_a_second_call_after_a_paper(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pi_teaching, "_reauthorize", _no_recheck)
    paper = WebCitation(
        url="https://example.org/paper", title="2024年贵州高考物理试题", snippet=EXAM_STEM, engine="tavily",
    )
    search = _RecordingSearch([paper])
    hits = await pi_teaching.search_public(_exam_tutor(EXAM_QUESTION), search)  # type: ignore[arg-type]
    assert search.queries == ["贵州高考物理计算题"]
    assert hits == [paper]


async def test_exam_discovery_does_not_retry_an_empty_first_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pi_teaching, "_reauthorize", _no_recheck)
    search = _RecordingSearch([])
    hits = await pi_teaching.search_public(_exam_tutor(EXAM_QUESTION), search)  # type: ignore[arg-type]
    assert search.queries == ["贵州高考物理计算题"] and hits == []


async def test_exam_discovery_keeps_provenance_when_the_second_call_misses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pi_teaching, "_reauthorize", _no_recheck)
    commentary = WebCitation(
        url="https://example.org/guide", title="贵州高考物理备考攻略", snippet=EXAM_STEM, engine="tavily",
    )
    search = _RecordingSearch([commentary], [])
    hits = await pi_teaching.search_public(_exam_tutor(EXAM_QUESTION), search)  # type: ignore[arg-type]
    assert search.queries == ["贵州高考物理计算题", "贵州高考物理真题试卷"]
    assert hits == [commentary]


@pytest.mark.parametrize("question, slash", [
    (PROBLEM_QUESTION, None),
    ("高考物理力学练习题", "/search"),
])
async def test_exam_discovery_never_retries_a_non_narrow_intent(
    question: str, slash: str | None, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pi_teaching, "_reauthorize", _no_recheck)
    commentary = WebCitation(
        url="https://example.org/guide", title="贵州高考物理备考攻略", snippet=EXAM_STEM, engine="tavily",
    )
    search = _RecordingSearch([commentary])
    hits = await pi_teaching.search_public(_exam_tutor(question, slash_command=slash), search)  # type: ignore[arg-type]
    assert len(search.queries) == 1 and hits == [commentary]


async def test_exam_discovery_blocked_consent_sends_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pi_teaching, "_reauthorize", _no_recheck)
    search = _RecordingSearch([])
    hits = await pi_teaching.search_public(
        _exam_tutor("搜索一道贵州高考大题，只用本地题库。"), search,  # type: ignore[arg-type]
    )
    assert search.queries == [] and hits == []
