from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from html.parser import HTMLParser
from io import BytesIO

import jieba
from pypdf import PdfReader

_PHYSICS_TERMS = (
    "匀变速直线运动",
    "匀速圆周运动",
    "自由落体",
    "平抛运动",
    "斜抛运动",
    "牛顿第一定律",
    "牛顿第二定律",
    "牛顿第三定律",
    "万有引力定律",
    "开普勒定律",
    "动能定理",
    "动量定理",
    "动量守恒",
    "机械能守恒",
    "能量守恒",
    "弹性碰撞",
    "完全非弹性碰撞",
    "简谐运动",
    "单摆",
    "弹簧振子",
    "胡克定律",
    "库仑定律",
    "电场强度",
    "电势差",
    "电容",
    "欧姆定律",
    "闭合电路欧姆定律",
    "焦耳定律",
    "洛伦兹力",
    "安培力",
    "磁感应强度",
    "磁通量",
    "法拉第电磁感应定律",
    "楞次定律",
    "自感",
    "变压器",
    "交流电",
    "折射定律",
    "斯涅尔定律",
    "全反射",
    "薄透镜成像",
    "凸透镜",
    "凹透镜",
    "双缝干涉",
    "单缝衍射",
    "多普勒效应",
    "光电效应",
    "德布罗意波",
    "玻尔模型",
    "质能方程",
    "理想气体状态方程",
    "热力学第一定律",
    "热力学第二定律",
    "向心力",
    "向心加速度",
    "角速度",
    "线速度",
    "摩擦因数",
    "动摩擦因数",
    "静摩擦力",
    "滑动摩擦力",
    "重力加速度",
    "第一宇宙速度",
    "逃逸速度",
    "比热容",
    "热机效率",
    "阿基米德原理",
    "伯努利方程",
    "杠杆平衡",
)

_JIEBA_READY = False


def _ensure_jieba() -> None:
    global _JIEBA_READY
    if _JIEBA_READY:
        return
    for term in _PHYSICS_TERMS:
        jieba.add_word(term, freq=50000)
    _JIEBA_READY = True


@dataclass(frozen=True, slots=True)
class ExtractedSection:
    anchor: str
    text: str
    page_number: int | None = None
    heading_path: str | None = None


@dataclass(frozen=True, slots=True)
class KnowledgeChunkDraft:
    anchor: str
    text: str
    lexical_text: str
    content_sha256: str
    character_count: int
    page_number: int | None
    heading_path: str | None = None


class _VisibleHtmlText(HTMLParser):
    _SKIP = {"script", "style", "svg", "iframe", "object", "template", "noscript"}
    _BLOCK = {
        "address",
        "article",
        "blockquote",
        "br",
        "dd",
        "div",
        "dl",
        "dt",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "li",
        "ol",
        "p",
        "pre",
        "section",
        "table",
        "td",
        "th",
        "tr",
        "ul",
    }

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, _attrs: list[tuple[str, str | None]]) -> None:
        lowered = tag.lower()
        if lowered in self._SKIP:
            self._skip_depth += 1
        elif self._skip_depth == 0 and lowered in self._BLOCK:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        lowered = tag.lower()
        if lowered in self._SKIP and self._skip_depth:
            self._skip_depth -= 1
        elif self._skip_depth == 0 and lowered in self._BLOCK:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self.parts.append(data)


_MD_HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_FENCE = re.compile(r"^\s*(?:```|~~~)")


def split_markdown_headings(text: str) -> tuple[ExtractedSection, ...]:
    """Split Markdown by heading hierarchy while preserving fenced code blocks and heading paths."""
    lines = text.split("\n")
    stack: list[tuple[int, str]] = []
    sections: list[ExtractedSection] = []
    buf: list[str] = []
    current_path: str | None = None
    in_fence = False
    section_index = 0

    def flush() -> None:
        nonlocal section_index
        body = "\n".join(buf).strip()
        if not body:
            return
        anchor = "document" if section_index == 0 and current_path is None else f"section:{section_index}"
        sections.append(ExtractedSection(anchor=anchor, text=body, heading_path=current_path))
        section_index += 1

    for line in lines:
        if _FENCE.match(line):
            in_fence = not in_fence
            buf.append(line)
            continue
        if not in_fence:
            match = _MD_HEADING.match(line)
            if match:
                flush()
                buf = [line]
                level = len(match.group(1))
                title = match.group(2).strip()[:120]
                while stack and stack[-1][0] >= level:
                    stack.pop()
                stack.append((level, title))
                current_path = " > ".join(item[1] for item in stack)[:500]
                continue
        buf.append(line)

    flush()
    if not sections:
        return (ExtractedSection(anchor="document", text=text),)
    return tuple(sections)


def _extract_question_bank_sections(raw: bytes) -> tuple[ExtractedSection, ...]:
    parsed = json.loads(raw.decode("utf-8-sig"))
    items = (
        parsed
        if isinstance(parsed, list)
        else parsed.get("questions", [])
        if isinstance(parsed, dict)
        else []
    )
    if not isinstance(items, list) or not items:
        raise ValueError("question bank payload contains no questions")
    sections: list[ExtractedSection] = []
    for idx, item in enumerate(items, start=1):
        if not isinstance(item, dict):
            continue
        stem = str(item.get("stem") or item.get("text") or item.get("prompt") or "").strip()
        if not stem:
            continue
        topic = str(item.get("topic") or item.get("domain") or "题库").strip()[:120]
        analysis = str(item.get("analysis") or item.get("explanation") or "").strip()
        parts = [f"题目 {idx}：{stem}"]
        options = item.get("options")
        if isinstance(options, list) and options:
            parts.append("选项：" + "；".join(str(opt) for opt in options[:8]))
        if analysis:
            parts.append(f"解析：{analysis}")
        qid = str(item.get("id") or f"q{idx}")[:80]
        sections.append(
            ExtractedSection(
                anchor=f"question:{qid}",
                text="\n".join(parts),
                heading_path=f"题库 > {topic}",
            )
        )
    if not sections:
        raise ValueError("question bank payload contains no extractable stems")
    return tuple(sections)


def extract_sections(
    content: bytes, media_type: str, *, max_bytes: int = 12_000_000, max_pdf_pages: int = 300
) -> tuple[ExtractedSection, ...]:
    if not content or len(content) > max_bytes:
        raise ValueError("document is empty or exceeds the extraction size limit")
    normalized_type = media_type.split(";", 1)[0].strip().lower()
    sections: tuple[ExtractedSection, ...]
    if normalized_type == "text/plain":
        text = content.decode("utf-8-sig", errors="strict")
        sections = (ExtractedSection(anchor="document", text=text),)
    elif normalized_type in {"text/markdown", "text/x-markdown"}:
        text = content.decode("utf-8-sig", errors="strict")
        sections = split_markdown_headings(_clean_text(text))
    elif normalized_type in {
        "text/html",
        "application/xhtml+xml",
        "application/vnd.physicsos.courseware+html",
    }:
        parser = _VisibleHtmlText()
        parser.feed(content.decode("utf-8-sig", errors="strict"))
        parser.close()
        sections = (ExtractedSection(anchor="document", text="".join(parser.parts)),)
    elif normalized_type == "application/pdf":
        reader = PdfReader(BytesIO(content), strict=False)
        if len(reader.pages) > max_pdf_pages:
            raise ValueError("PDF exceeds the page limit")
        sections = tuple(
            ExtractedSection(
                anchor=f"page:{index + 1}",
                page_number=index + 1,
                text=page.extract_text() or "",
                heading_path=f"第 {index + 1} 页",
            )
            for index, page in enumerate(reader.pages)
        )
    elif normalized_type == "application/vnd.physicsos.question-bank+json":
        sections = _extract_question_bank_sections(content)
    else:
        raise ValueError("unsupported knowledge document media type")

    cleaned = tuple(
        ExtractedSection(
            anchor=section.anchor,
            page_number=section.page_number,
            text=_clean_text(section.text),
            heading_path=section.heading_path,
        )
        for section in sections
    )
    if not any(section.text.strip() for section in cleaned):
        raise ValueError("no extractable text was found; OCR must be an explicit, separately validated path")
    return cleaned


def _clean_text(value: str) -> str:
    value = value.replace("\r\n", "\n").replace("\r", "\n")
    value = "".join(char for char in value if char in "\n\t" or unicodedata.category(char) != "Cc")
    return unicodedata.normalize("NFC", value).strip("\n")


_TOKEN = re.compile(r"[^\W_]+")
_PHYSICS_UNIT_OR_SYMBOL = re.compile(
    r"(?:[A-Za-z]+_[A-Za-z0-9]+|[A-Za-z]+\^[0-9+-]+|"
    r"(?:m|cm|mm|km|kg|g|N|J|W|V|A|C|T|Hz|Pa|mol|rad)(?:/(?:s\^?2|s|m\^?2|m\^?3|kg|mol|K|h))+)"
)
_PROTECTED_SPAN = re.compile(
    r"\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\$[^$\n]{1,400}\$|\\\([^)\n]{1,400}\\\)|"
    r"[A-Za-z]+_[A-Za-z0-9]+|"
    r"(?:m|cm|mm|km|kg|g|N|J|W|V|A|C|T|Hz|Pa|mol|rad)(?:[·*/](?:s\^?2|s|m\^?2|m\^?3|kg|mol|K|h|m|N|A|V|C))+"
)
_QUERY_STOP_WORDS = frozenset(
    "的 了 是 这 那 和 与 在 什么 怎么 如何 为什么 请 请问 问 解释 介绍 一下 能 可以 吗 呢 我 你 "
    "an and the to or is of for how what why please explain".split()
)


def _normalize_symbol_token(raw: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", raw.lower())


def lexical_tokens(value: str) -> Iterator[str]:
    normalized = unicodedata.normalize("NFKC", value)
    # Emit compact physics symbol/unit tokens first (e.g. v_0 -> v0, m/s^2 -> ms2)
    for match in _PHYSICS_UNIT_OR_SYMBOL.findall(normalized):
        compact = _normalize_symbol_token(match)
        if 2 <= len(compact) <= 32:
            yield compact
    _ensure_jieba()
    lowered = normalized.casefold()
    for part in jieba.cut_for_search(lowered):
        yield from (token for token in _TOKEN.findall(part) if len(token) <= 64)


def lexical_query_terms(value: str) -> tuple[str, ...]:
    terms = dict.fromkeys(token for token in lexical_tokens(value) if token not in _QUERY_STOP_WORDS)
    return tuple(sorted(terms, key=len, reverse=True)[:24])


_BREAKS = (("\n\n",), ("\n",), tuple("。！？；!?;"), (" ", "\t"))


def _protected_ranges(text: str) -> list[tuple[int, int]]:
    return [(match.start(), match.end()) for match in _PROTECTED_SPAN.finditer(text)]


def _adjust_out_of_protected(pos: int, start: int, text_len: int, ranges: list[tuple[int, int]]) -> int:
    for lo, hi in ranges:
        if lo < pos < hi:
            if hi <= text_len and hi - start <= 2_400:
                return hi
            if lo > start + 80:
                return lo
            return hi
    return pos


def _chunk_end(text: str, start: int, chunk_chars: int, ranges: list[tuple[int, int]]) -> int:
    end = min(start + chunk_chars, len(text))
    if end == len(text):
        return end
    earliest = start + chunk_chars // 2
    candidate = end
    for separators in _BREAKS:
        boundary = max(text.rfind(separator, earliest, end) + len(separator) for separator in separators)
        if boundary > earliest:
            candidate = boundary
            break
    adjusted = _adjust_out_of_protected(candidate, start, len(text), ranges)
    return min(max(adjusted, start + 1), len(text))


def chunk_sections(
    sections: Iterable[ExtractedSection],
    *,
    chunk_chars: int = 900,
    overlap_chars: int = 120,
    max_chunks: int | None = None,
) -> tuple[KnowledgeChunkDraft, ...]:
    if not 200 <= chunk_chars <= 2_000 or not 0 <= overlap_chars < chunk_chars // 2:
        raise ValueError("invalid chunking limits")
    out: list[KnowledgeChunkDraft] = []
    for section in sections:
        if not section.text.strip():
            continue
        ranges = _protected_ranges(section.text)
        start = 0
        index = 0
        while start < len(section.text):
            end = _chunk_end(section.text, start, chunk_chars, ranges)
            span = section.text[start:end]
            text = span.strip()
            if text:
                if max_chunks is not None and len(out) >= max_chunks:
                    raise ValueError("document exceeds the chunk limit")
                quote_start = start + len(span) - len(span.lstrip())
                quote_end = quote_start + len(text)
                lexical_source = f"{section.heading_path}\n{text}" if section.heading_path else text
                out.append(
                    KnowledgeChunkDraft(
                        anchor=f"{section.anchor}:char:{quote_start}-{quote_end}:chunk:{index}",
                        text=text,
                        lexical_text=" ".join(lexical_tokens(lexical_source)),
                        content_sha256=hashlib.sha256(text.encode("utf-8")).hexdigest(),
                        character_count=len(text),
                        page_number=section.page_number,
                        heading_path=section.heading_path,
                    )
                )
                index += 1
            if end >= len(section.text):
                break
            next_start = max(end - overlap_chars, start + 1)
            # Do not start the next chunk inside a protected LaTeX formula or unit.
            for lo, hi in ranges:
                if lo < next_start < hi:
                    next_start = lo if lo > start else hi
                    break
            start = max(next_start, start + 1)
    if not out:
        raise ValueError("document produced no indexable chunks")
    return tuple(out)
