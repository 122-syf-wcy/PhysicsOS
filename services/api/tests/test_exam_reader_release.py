from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from physicsos_api.agent import pi_teaching, search
from physicsos_api.agent.pi_teaching import _exam_page_excerpt
from physicsos_api.agent.pi_tutor import _PUBLIC_SEARCH_UNCONFIRMED_EXAM, _exam_excerpt
from physicsos_api.schemas import WebCitation

QUESTION = "搜索一道贵州物理高考大题"
TITLE = "2024年贵州高考物理试题"
CONDITIONS = "质量为 2 kg 的物块从光滑斜面由静止下滑，斜面距地面高 2 m。"
STEM = f"第 15 题：{CONDITIONS}求离开斜面时的速度。"
PAGE = "https://example.org/exam"


@pytest.mark.parametrize("reference", ["如图", "如甲图所示", "图 ２ 所示", "见下图"])
def test_html_reader_does_not_return_a_figure_dependent_question_without_its_figure(reference: str) -> None:
    assert _exam_page_excerpt(QUESTION, TITLE, STEM.replace("质量", f"{reference}，质量", 1)) == ""
    assert _exam_page_excerpt(QUESTION, TITLE, STEM) == STEM


def test_figure_and_lost_formulas_cannot_pass_as_a_complete_original() -> None:
    # A paywalled preview strips formulas and the figure; it must not become a verified original.
    for body in (
        "第 15 题：如图甲所示，质量为  的物块从高为  的斜面由静止下滑，求物块到达斜面底端时的速度。",
        "第 15 题：图略。质量为  的物块从斜面由静止下滑，求物块到达斜面底端时的速度。",
    ):
        assert _exam_page_excerpt(QUESTION, TITLE, body) == ""


@pytest.mark.parametrize("notice", ["据考生回忆整理", "本页为冲刺押题卷"])
def test_exam_excerpt_rejects_late_secondary_source_notice(notice: str) -> None:
    body = "说明文字" * 320 + f" {STEM} {notice}"
    assert _exam_page_excerpt(QUESTION, TITLE, body) == ""


def test_published_excerpt_preserves_number_and_question() -> None:
    citations = [{"url": PAGE, "snippet": STEM}]
    assert STEM in _exam_excerpt(json.dumps({"source": 1, "excerpt": STEM}), citations, PAGE)
    for excerpt in (CONDITIONS, f"第 15 题：{CONDITIONS}"):
        assert _exam_excerpt(json.dumps({"source": 1, "excerpt": excerpt}), citations, PAGE) == _PUBLIC_SEARCH_UNCONFIRMED_EXAM


async def test_exam_reader_does_not_follow_a_public_redirect(monkeypatch: pytest.MonkeyPatch) -> None:
    hosts: list[str] = []

    def redirect(request: httpx.Request) -> httpx.Response:
        hosts.append(request.headers["host"])
        return httpx.Response(302, headers={"location": "https://example.net/other"})

    monkeypatch.setattr(search, "_page_address", lambda *_: "8.8.8.8")
    async with httpx.AsyncClient(transport=httpx.MockTransport(redirect)) as client:
        with pytest.raises(OSError, match="public page redirect is not allowed"):
            await search._page_bytes(client, PAGE, follow_redirects=False)
    assert hosts == ["example.org"]


async def test_exam_reader_reads_at_most_two_authorized_result_pages(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def no_recheck(_tutor: Any) -> None:
        return None

    monkeypatch.setattr(pi_teaching, "_reauthorize", no_recheck)
    tutor = SimpleNamespace(
        question=QUESTION,
        claim=SimpleNamespace(state={"search_enabled": True, "slash_command": None}),
        protected=False,
        ids=[],
    )
    hits = [
        WebCitation(url=f"https://example.{suffix}/exam", title=TITLE, engine="tavily")
        for suffix in ("org", "net", "edu")
    ]
    fetched: list[tuple[str, bool]] = []

    class _Search:
        enabled = True

        async def fetch_public_page(
            self, url: str, *, max_chars: int = 4_000, follow_redirects: bool = True,
        ) -> dict[str, str]:
            assert max_chars == 6_000
            fetched.append((url, follow_redirects))
            return {"url": url, "title": TITLE, "content": STEM}

    pages = await pi_teaching.read_exam_pages(tutor, _Search(), hits)  # type: ignore[arg-type]
    assert len(fetched) == 2 and all(not follow for _, follow in fetched)
    assert len(pages) == 2 and set(pages.values()) == {STEM}
