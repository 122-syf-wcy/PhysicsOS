from types import SimpleNamespace

import pytest

from physicsos_api.agent import pi_teaching, pi_tutor
from physicsos_api.agent.pi_contract import PI_GRAPH_V4, PI_TEACHING_POLICY
from physicsos_api.agent.search import public_query, requests_exam_lookup
from physicsos_api.agent.turn_router import (
    TeachingFeatures,
    original_intent,
    public_search_intent,
    select_public_search,
)
from physicsos_api.core.errors import ApiError
from physicsos_api.schemas import AgentRequest, WebCitation

QUESTION = "搜索一道物理大题"
FEATURES = TeachingFeatures(enabled=True, public_search=True, exam_originals=True)
PUBLIC = {"search_enabled": True}
URL = "https://example.org/physics"
TITLE = "高中物理计算题练习"
STEM = "第 15 题：质量为 2 kg 的物块从光滑斜面由静止下滑，斜面距地面高 2 m。求离开斜面时的速度。"


def _request(question: str, **overrides: object) -> AgentRequest:
    return AgentRequest.model_validate({
        "sessionId": "fixture-session", "requestId": "fixture-request",
        "content": question, "searchEnabled": True, **overrides,
    })


@pytest.mark.parametrize(("question", "query"), [
    (QUESTION, "物理大题"),
    ("请帮我搜一下 １ 道物理大题！", "物理大题"),
    ("查找一道物理计算题", "物理计算题"),
    ("搜索一道带图的物理大题", "物理大题"),
    ("找一道电磁学物理压轴大题", "物理大题"),
])
def test_generic_lookup_is_public_search_only(question: str, query: str) -> None:
    request = _request(question)
    assert public_search_intent(request, FEATURES)
    assert not public_search_intent(request, TeachingFeatures(enabled=True))
    assert original_intent(request, FEATURES) is None
    assert not requests_exam_lookup(question, None)
    route = select_public_search(request, workspace=None, bound=False)
    assert route.graph == PI_GRAPH_V4 and route.snapshot
    assert route.teaching == {
        "version": 1, "projectId": None, "memory": False, "lookup": False,
        "publicSearch": True, "physics": False, "work": False,
    }
    assert public_query(question, PUBLIC, protected=False, generic=True) == query
    assert public_query(question, PUBLIC, protected=False) == ""


@pytest.mark.parametrize("question", [
    "物理大题一般考什么？", "帮我出一道物理大题",
    "搜索一道物理大题，只用本地题库。", "搜索一道物理大题。带上我的笔记",
])
def test_generic_lookup_does_not_extend_to_appended_or_other_intents(question: str) -> None:
    assert not public_search_intent(_request(question), FEATURES)
    assert public_query(question, PUBLIC, protected=False, generic=True) == ""


@pytest.mark.parametrize("question", [
    "搜索一道物理大题并解答",
    "帮我找一下2023年全国甲卷第25题",
    "搜一下2022湖南卷压轴题",
    "找一道带电粒子在复合场中运动的真题",
    "查一下最近几年的电磁感应计算题",
])
def test_natural_web_search_routes_to_pi_v4_when_search_enabled(question: str) -> None:
    request = _request(question)
    assert public_search_intent(request, FEATURES)
    assert not public_search_intent(_request(question, searchEnabled=False), FEATURES)
    route = select_public_search(request, workspace=None, bound=False)
    assert route.graph == PI_GRAPH_V4 and route.teaching["publicSearch"] is True


def test_exam_lookup_with_inline_figure_modifier_is_allowed() -> None:
    request = _request("搜索一道物理高考大题带题图的")
    assert public_search_intent(request, FEATURES)
    route = select_public_search(request, workspace=None, bound=False)
    assert route.graph == PI_GRAPH_V4 and route.teaching["publicSearch"] is True


@pytest.mark.parametrize(("overrides", "workspace", "bound", "code"), [
    ({"searchEnabled": False}, None, False, "PUBLIC_SEARCH_DISABLED"),
    ({"contextScope": "full"}, None, False, "PUBLIC_SEARCH_NOT_ALLOWED"),
    ({"attachments": ["private-attachment"]}, None, False, "PUBLIC_SEARCH_NOT_ALLOWED"),
    ({}, "workspace-1", False, "PUBLIC_SEARCH_NOT_ALLOWED"),
    ({}, None, True, "PUBLIC_SEARCH_NOT_ALLOWED"),
    ({"projectId": "project-1"}, None, False, "PUBLIC_SEARCH_NOT_ALLOWED"),
])
def test_generic_lookup_falls_back_when_protected_or_search_disabled(
    overrides: dict, workspace: str | None, bound: bool, code: str,
) -> None:
    request = _request(QUESTION, **overrides)
    assert not public_search_intent(request, FEATURES, workspace=workspace, bound=bound)
    with pytest.raises(ApiError) as error:
        select_public_search(request, workspace=workspace, bound=bound)
    assert error.value.code == code


@pytest.mark.parametrize(("body", "expected"), [
    (None, pi_tutor._PUBLIC_SEARCH_NO_RESULTS),
    ("", pi_tutor._PUBLIC_SEARCH_GENERIC_SOURCES),
    (STEM.replace("质量", "如图，质量", 1), pi_tutor._PUBLIC_SEARCH_GENERIC_SOURCES),
    (STEM, f"下方第 1 条网页的题面摘录（可能不完整）：\n\n> {STEM}\n\n完整题面请以来源网页为准。"),
])
async def test_generic_discovery_uses_single_search_and_page_evidence(body, expected, monkeypatch) -> None:
    async def no_recheck(_tutor):
        pass

    monkeypatch.setattr(pi_teaching, "_reauthorize", no_recheck)
    route = select_public_search(_request(QUESTION), workspace=None, bound=False)
    tutor = SimpleNamespace(
        question=QUESTION, protected=False, ids=[],
        claim=SimpleNamespace(graph_name=route.graph, state={**PUBLIC, PI_TEACHING_POLICY: route.teaching}),
    )
    queries, reads = [], []

    class Search:
        enabled = True

        async def search(self, query, *, limit, allow_fallback):
            assert not allow_fallback
            queries.append(query)
            return [] if body is None else [WebCitation(url=URL, title=TITLE, snippet=STEM)]

        async def fetch_public_page(self, url, *, max_chars, follow_redirects):
            reads.append(url)
            assert not follow_redirects
            return {"url": url, "title": TITLE, "content": body}

    search = Search()
    hits = await pi_teaching.search_public(tutor, search)
    pages = await pi_teaching.read_exam_pages(tutor, search, hits)
    read_url = next(iter(pages), None)
    sources = [{"url": hit.url, "snippet": pages.get(hit.url, hit.snippet)} for hit in hits]
    assert pi_tutor._generic_discovery_reply(sources, read_url) == expected
    assert queries == ["物理大题"]
    assert reads == ([] if body is None else [URL])


def test_generic_page_excerpt_rejects_secondary_or_recollection_pages() -> None:
    assert pi_teaching._generic_page_excerpt("2025物理试题点评", STEM) == ""
    assert pi_teaching._generic_page_excerpt(TITLE, f"考生回忆版：{STEM}") == ""
    assert pi_teaching._generic_page_excerpt(TITLE, STEM) == STEM


async def test_pi_model_query_drives_public_search_with_guardrails(monkeypatch) -> None:
    from physicsos_api.agent.pi_contract import PiFault
    from physicsos_api.agent.search import validate_model_public_query

    assert validate_model_public_query("高中物理 力学 计算大题 原题及解析") == "高中物理 力学 计算大题 原题及解析"
    assert validate_model_public_query("https://evil.example/secret") == ""
    assert validate_model_public_query("只用本地题库 物理题") == ""

    assert pi_tutor._arguments("research_search_public", {}, {"research_search_public"}) == {}
    assert pi_tutor._arguments(
        "research_search_public", {"query": "高中物理电磁学计算题 原题"}, {"research_search_public"},
    ) == {"query": "高中物理电磁学计算题 原题"}
    with pytest.raises(PiFault):
        pi_tutor._arguments("research_search_public", {"query": "   "}, {"research_search_public"})
    with pytest.raises(PiFault):
        pi_tutor._arguments("research_search_public", {"url": "https://example.org"}, {"research_search_public"})

    async def no_recheck(_tutor):
        pass

    monkeypatch.setattr(pi_teaching, "_reauthorize", no_recheck)
    route = select_public_search(_request(QUESTION), workspace=None, bound=False)
    tutor = SimpleNamespace(
        question=QUESTION, protected=False, ids=[],
        claim=SimpleNamespace(graph_name=route.graph, state={**PUBLIC, PI_TEACHING_POLICY: route.teaching}),
    )
    queries = []

    class Search:
        enabled = True

        async def search(self, query, *, limit, allow_fallback=True):
            queries.append((query, allow_fallback))
            return [WebCitation(url=URL, title=TITLE, snippet=STEM)]

    hits = await pi_teaching.search_public(tutor, Search(), requested_query="高中物理 力学计算大题 原题")
    assert len(hits) == 1
    assert queries == [("高中物理 力学计算大题 原题", True)]

    # Disallowed model query falls back to authorized query instead of sending URLs outbound.
    queries.clear()
    await pi_teaching.search_public(tutor, Search(), requested_query="https://evil.example/leak")
    assert queries == [("物理大题", False)]


def test_extract_page_images_and_select_web_figures() -> None:
    from physicsos_api.agent.search import _extract_page_images

    html_doc = (
        '<img src="/static/logo.png" alt="logo">'
        '<img src="https://img.example.org/bubble-chamber.png" alt="气泡室径迹">'
        '<img src="/tiny.png" width="16" height="16">'
        '<p>如图，曲线 a、b、c、d 是气泡室中粒子的径迹。</p>'
    )
    marked, images = _extract_page_images(html_doc, "https://exam.example.org/p/1")
    assert "[题图 img-1]" in marked
    assert len(images) == 1
    assert images[0] == {
        "id": "img-1",
        "url": "https://img.example.org/bubble-chamber.png",
        "alt": "气泡室径迹",
    }
    digest = "a" * 64
    tools = [{
        "sourcePage": {
            "url": "https://exam.example.org/p/1",
            "figures": [{
                "id": "img-1",
                "url": f"/physicsos/v1/web-figures/{digest}",
                "alt": "气泡室径迹",
                "sourceUrl": "https://exam.example.org/p/1",
            }],
        }
    }]
    cleaned, figs = pi_tutor._select_web_figures("原题：[题图 img-1] 如图所示。", tools)
    assert "（见下方题图 1）" in cleaned and "[题图 img-1]" not in cleaned
    assert len(figs) == 1 and figs[0]["url"] == f"/physicsos/v1/web-figures/{digest}"

    # Fallback when model omits marker but mentions 如图
    cleaned2, figs2 = pi_tutor._select_web_figures("如图所示，粒子向右运动。", tools)
    assert cleaned2 == "如图所示，粒子向右运动。" and len(figs2) == 1
