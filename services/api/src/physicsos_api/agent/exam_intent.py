from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import Literal

from physicsos_api.schemas import AgentRequest

OriginalKind = Literal["question", "paper"]
_ACTION = re.compile(
    r"^(?:请\s*)?(?:帮我\s*)?(?:联网\s*|上网\s*)?"
    r"(?:找|搜|检索|查找|展示|打开|给我看|看(?:看|一下)|选)"
)
_REFERRING = re.compile(r"其中|上轮|上一轮|刚才|刚刚|上述|上面|这份|那份|这个来源|那个来源|该卷")
_EXAM = re.compile(r"高考|中考|真题|原卷|试卷|考卷|原题")
_PAPER = re.compile(r"整[份套张卷]|原卷|试卷|考卷|卷面|PDF", re.I)
_QUESTION_NO = re.compile(r"第\s*([1-9]\d{0,2})\s*题")
_ONE_QUESTION = re.compile(r"[一两三1-3]\s*道|题面")
_YEAR = re.compile(r"(?<!\d)(20\d{2})\s*年")
_EDITION = re.compile(
    r"新课标[ⅠⅡⅢIV1-3一二三]+卷?|新高考[ⅠⅡⅢIV1-3一二三]+卷?"
    r"|全国[甲乙丙卷]|北京卷|上海卷|天津卷"
)
_TOPICS = (
    "牛顿第二定律", "受力分析", "斜面", "力学", "电磁感应", "电路", "电场", "磁场", "光学", "动量", "碰撞",
    "运动学", "实验", "天体", "机械能", "热学", "波动",
)


@dataclass(frozen=True)
class ExamIntent:
    kind: OriginalKind
    followup: bool
    year: int | None
    edition: str | None
    question_no: int | None
    level: str | None
    terms: tuple[str, ...]


def exam_intent(question: str, slash_command: str | None = None) -> ExamIntent | None:
    normalized = unicodedata.normalize("NFKC", " ".join(question.split()))
    slash = (slash_command or "").strip().lower()
    if slash not in ("", "/search"):
        return None
    if normalized.startswith("/"):
        command, _, normalized = normalized.partition(" ")
        if command.lower() != "/search":
            return None
        slash = command.lower()
    if not (_ACTION.match(normalized) or slash == "/search"):
        return None
    followup = bool(_REFERRING.search(normalized))
    paper = bool(_PAPER.search(normalized))
    number = _QUESTION_NO.search(normalized)
    question_match = number or _ONE_QUESTION.search(normalized)
    if not _EXAM.search(normalized) and not (followup and (paper or question_match or "题" in normalized)):
        return None
    year = _YEAR.search(normalized)
    edition = _EDITION.search(normalized)
    return ExamIntent(
        "paper" if paper and not question_match else "question",
        followup,
        int(year[1]) if year else None,
        edition[0] if edition else None,
        int(number[1]) if number else None,
        "gaokao" if "高考" in normalized else "zhongkao" if "中考" in normalized else None,
        tuple(topic for topic in _TOPICS if topic in normalized)[:4],
    )


def request_exam_intent(request: AgentRequest) -> ExamIntent | None:
    if request.mode != "tutor":
        return None
    return exam_intent(request.content, request.slash_command)
