from __future__ import annotations

import asyncio
import html
import ipaddress
import json
import logging
import re
import socket
import time
import unicodedata
from collections.abc import Mapping, Sequence
from threading import BoundedSemaphore
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpx

from physicsos_api.agent.pi_contract import PI_TEACHING_POLICY
from physicsos_api.core.config import Settings
from physicsos_api.schemas import WebCitation

logger = logging.getLogger("physicsos.agent.search")

_BLOCKED_HOST_SUFFIXES = (".local", ".internal", ".invalid", ".localhost", ".lan")
_SEARCH_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
_SCRIPT_STYLE_RE = re.compile(
    r"<(?:script|style|noscript|svg|header|footer|nav|aside|form)[^>]*>.*?</(?:script|style|noscript|svg|header|footer|nav|aside|form)>",
    re.I | re.S,
)
_INLINE_TAG_RE = re.compile(r"</?(?:em|b|strong|span|i|mark|font|small|sub|sup|u|a)\b[^>]*>", re.I)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_SKIP_URL_PARTS = (
    "ai.so.com/",
    "www.so.com/s?",
    "so.com/link?",
)
_LOW_YIELD_URL_PARTS = (
    "bilibili.com/video",
    "v.qq.com",
    "douyin.com",
    "kuaishou.com",
    "ixigua.com",
    "youtube.com/watch",
)
_DOC_PREVIEW_HOSTS = (
    "max.book118.com",
    "renrendoc.com",
    "doc88.com",
    "docin.com",
    "zxxk.com",
)
_UI_NOISE_TAIL_RE = re.compile(r"(?:\s+(?:反馈|举报|快照|广告))+$")
_DNS_SLOTS = BoundedSemaphore(4)
_PAGE_BYTES = 260_000
_TAVILY_SEARCH_URL = "https://api.tavily.com/search"
_TAVILY_RESPONSE_BYTES = 128 * 1024
_IPV6_UNICAST = ipaddress.ip_network("2000::/3")
_EXAM_REGION = (
    r"(?:北京|天津|上海|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|"
    r"河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|内蒙古|广西|西藏|宁夏|新疆)"
    r"(?:省|市|自治区)?\s*(?:的\s*)?"
)
_EXAM_YEAR = r"\d{4}\s*年\s*(?:的\s*)?"
_EXAM_LOOKUP = re.compile(
    r"^(?:请\s*)?(?:帮我\s*)?(?:搜索|搜一下|搜|检索|查找|找)\s*(?:[一两三1-3]\s*道\s*)?"
    rf"(?:{_EXAM_YEAR}(?:{_EXAM_REGION})?|{_EXAM_REGION}(?:{_EXAM_YEAR})?)?"
    r"(?:物理\s*高考\s*(?:计算大题|计算题|真题|试题|题目|大题|题)|高考\s*"
    r"(?:物理\s*(?:计算大题|计算题|真题|试题|题目|大题|题|(?=[。！!？?]?\s*$))|(?:计算)?大题))"
)
_EXAM_TOPIC = re.compile(
    rf"(?:{_EXAM_YEAR}(?:{_EXAM_REGION})?|{_EXAM_REGION}(?:{_EXAM_YEAR})?)?"
    r"(?:物理\s*高考|高考\s*物理)\s*(?:计算大题|计算题|真题|试题|题目|大题|题)[\s。.!！?？]*"
)
_EXAM_LOOKUP_LEGACY = re.compile(
    r"^(?:请\s*)?(?:帮我\s*)?(?:搜索|搜一下|检索|查找)\s*(?:[一两三1-3]\s*道\s*)?"
    rf"(?:{_EXAM_YEAR})?高考\s*物理(?:\s*(?:真题|试题|题目|题)|\s*[。！!？?]?\s*$)"
)
# A generic physics request is only the bare, tightly anchored discovery phrase. It is
# deliberately not an exam lookup: no year, region, or gaokao label is inferred from it.
_GENERIC_LOOKUP = re.compile(
    r"^(?:请\s*)?(?:帮我\s*)?(?:搜索|搜一下|搜|检索|查找|找)\s*(?:[一两三1-3]\s*道\s*)?"
    r"(?:[^\s，。！？,.;；:：\n]{0,20}?)物理\s*"
    r"([^\s，。！？,.;；:：\n]{0,8}?(?:计算大题|计算题|大题|真题|原题|题目|题))[\s。.!！?？]*\Z"
)
_EXAM_END = re.compile(r"[\s。.!！?？]*\Z")
_EXAM_REGION_RE = re.compile(_EXAM_REGION)
# Subject evidence for exam pages; generic "高考" is deliberately absent so unrelated subjects drop out.
_EXAM_PHYSICS = re.compile(
    r"物理|力学|热学|光学|电磁|电学|牛顿|动量|能量|速度|加速度|电场|磁场|电路|"
    r"机械波|原子|斜面|小球|物块|小车|弹簧|浮力|压强|功率|做功|受力|重力|"
    r"摩擦力|匀变速|自由落体"
)
# Text that reads like problem material rather than a title or an index of papers.
_EXAM_PROBLEM = re.compile(
    r"如图|已知|求|质量|速度|加速度|时间|高度|距离|长度|电荷|电阻|电压|"
    r"电流|小球|物块|小车|弹簧|不计|忽略|光滑|摩擦|取\s*g|多少|大小|方向"
)
# A page that actually carries a paper, as opposed to commentary or a directory of papers.
_EXAM_PAPER_TITLE = re.compile(r"真题|试题|试卷|原卷|题目|大题|计算题")
# Commentary, recollections and drill material are not the original paper.
_EXAM_COMMENTARY = re.compile(
    r"考生回忆|回忆版|回忆稿|点评|评析|试题分析|试卷分析|命题分析|知识覆盖面|注重考查|备考|复习|攻略|知识点|"
    r"讲义|课件|模拟|押题|预测|冲刺|仿真|适应性演练|解题技巧|名师"
)
# Collections, indexes and previews list papers but do not carry a readable paper body.
_EXAM_COLLECTION = re.compile(r"汇编|合集|汇总|大全|目录|索引|持续更新|考后更新|收集中|参考版|专题|题库")
_PUBLIC_SEARCH = re.compile(
    r"^(?:请\s*)?(?:帮我\s*)?(?:不要\s*|先别\s*|别\s*)?(?:"
    r"(?:联网|上网|网上|网络|互联网|网页)\s*(?:帮我\s*)?(?:搜索|搜|检索|查)|"
    r"(?:搜索|检索|查找|查询|查阅|搜一下).{0,12}(?:公开(?:的)?(?:资料|来源|网页|文献)|网上|互联网)|"
    r"(?:搜索|搜一下|检索|查找)\s*(?:[一两三1-3]\s*道\s*)?(?:\d{4}\s*年\s*(?:的\s*)?)?高考\s*物理"
    r"(?:\s*(?:真题|试题|题目|题)|\s*[。！!？?]?\s*$))|"
    r"^(?:please\s+|could you\s+|can you\s+)?(?:do not\s+|don['’]t\s+)?"
    r"(?:web search|search (?:the )?(?:web|internet)|browse (?:the )?web|"
    r"(?:search|look up)\b[^\n.!?]{0,60}\b(?:online|on the (?:web|internet)|public (?:sources|websites)))\b",
    re.I,
)
_SEARCH_COMMAND = re.compile(r"^/search(?:\s+|$)", re.I)
_PRIVATE_SEARCH = re.compile(
    r"不要|不用|无需|不必|禁止|先别|别(?:再|去|用|联网|上网|搜|查)|不(?:联网|上网|搜索|检索)|"
    r"(?:只|仅)(?:能\s*)?\s*(?:限制在|限于|限|从|在|用|使用|查找|查|搜索|检索)\s*"
    r"(?:本地|站内)\s*(?:的\s*)?(?:题库|资料|知识库)|"
    r"隐私|保密|私密|私有|校内|内部|附件|笔记|记忆|聊天记录|历史对话|学生姓名|学号|成绩单|"
    r"身份证|手机号|密码|密钥|令牌|[^\s@]+@[^\s@]+|(?<!\d)\d{7,}(?!\d)|\btvly-[a-z0-9_-]+|"
    r"\b(?:(?:no|not|never|without|don['’]?t)\s+(?:doing a )?(?:search|browse|look up|web search)|"
    r"private|confidential|internal|attached|attachment|"
    r"notes?|memory|chat history|student (?:name|id|record)|password|api[_ -]?key)\b|"
    r"https?://|www\.|(?:data|file|ftp):|%PDF-|<[^>]+>",
    re.I,
)
_PRIVATE_INPUT = (
    "attachment_ids", "problem_ref", "context_items", "selected_context", "active_skill_ids",
    "project_id", "workspace_id", "memory_refs", "session_summary",
)


def _public_ip(addr: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    return addr.is_global and not (addr.is_multicast or addr.is_reserved) and (
        isinstance(addr, ipaddress.IPv4Address)
        or addr in _IPV6_UNICAST and not (addr.scope_id or addr.sixtofour or addr.teredo)
    )


def _is_safe_public_url(url: str) -> bool:
    try:
        parsed = urlsplit(url)
        port = parsed.port
    except ValueError:
        return False
    if (
        parsed.scheme not in {"http", "https"} or not parsed.hostname
        or parsed.username is not None or parsed.password is not None
        or port not in (None, 443 if parsed.scheme == "https" else 80)
        or len(url) > 2_048 or "\\" in url or any(ch.isspace() for ch in url)
    ):
        return False
    host = parsed.hostname.lower().rstrip(".")
    if host in {"localhost", "ip6-localhost"} or host.endswith(_BLOCKED_HOST_SUFFIXES):
        return False
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return "." in host
    return _public_ip(addr)


def _page_address(host: str, port: int) -> str:
    if not _DNS_SLOTS.acquire(blocking=False):
        raise OSError("public page lookup busy")
    try:
        rows = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        addresses = [ipaddress.ip_address(row[4][0]) for row in rows]
        if not addresses or not all(_public_ip(address) for address in addresses):
            raise OSError("public page address unavailable")
        return str(addresses[0])
    finally:
        _DNS_SLOTS.release()


async def _page_bytes(client: httpx.AsyncClient, url: str, *, follow_redirects: bool = True) -> tuple[str, bytes]:
    for _ in range(4):
        if not _is_safe_public_url(url) or _is_low_yield_url(url):
            raise OSError("public page unavailable")
        parsed = httpx.URL(url)
        host = parsed.raw_host.decode("ascii")
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        address = await asyncio.to_thread(_page_address, host, port)
        # Connect to the checked DNS answer while retaining the original Host and TLS identity.
        target = parsed.copy_with(host=address, fragment=None)
        client.cookies.clear()
        async with client.stream(
            "GET", target, headers={"Host": parsed.netloc.decode("ascii")},
            extensions={"sni_hostname": host},
        ) as response:
            if response.is_redirect and (location := response.headers.get("location")):
                if not follow_redirects:
                    raise OSError("public page redirect is not allowed")
                url = urljoin(url, location)
                continue
            response.raise_for_status()
            ctype = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
            if ctype not in {"text/html", "text/plain", "application/xhtml+xml"}:
                raise OSError("public page is not text")
            if response.headers.get("content-encoding", "identity").lower() != "identity":
                raise OSError("compressed pages are not supported")
            data = bytearray()
            async for chunk in response.aiter_raw(chunk_size=8_192):
                data.extend(chunk[: _PAGE_BYTES - len(data)])
                if len(data) >= _PAGE_BYTES:
                    break
            return url, bytes(data)
    raise OSError("public page redirects exceeded")


def _is_low_yield_url(url: str) -> bool:
    lowered = url.lower()
    return any(part in lowered for part in _LOW_YIELD_URL_PARTS)


def _should_skip_url(url: str) -> bool:
    lowered = url.lower()
    return any(part in lowered for part in _SKIP_URL_PARTS)


def _is_doc_preview_url(url: str) -> bool:
    lowered = url.lower()
    return any(host in lowered for host in _DOC_PREVIEW_HOSTS)


def sanitize_public_query(query: str) -> str:
    cleaned = "".join(ch if ch.isprintable() else " " for ch in query.strip())
    return " ".join(cleaned.split())[:256]


def validate_model_public_query(raw: str) -> str:
    """Validate a model-proposed public search query before sending it outbound."""
    cleaned = sanitize_public_query(raw)[:160]
    if not cleaned:
        return ""
    check = unicodedata.normalize("NFKC", cleaned)
    if _PRIVATE_SEARCH.search(check) or re.search(r"https?\s*:|www\.", check, re.I):
        return ""
    return cleaned


def requests_public_search(question: str, slash_command: str | None) -> bool:
    if slash_command and (command := slash_command.strip().lower()):
        return command == "/search"
    text = unicodedata.normalize("NFKC", " ".join(question.split()))
    if text.startswith("/"):
        return bool(_SEARCH_COMMAND.match(text))
    return bool(_PUBLIC_SEARCH.search(text) or _EXAM_LOOKUP.match(text))


def requests_exam_lookup(question: str, slash_command: str | None) -> bool:
    text = unicodedata.normalize("NFKC", " ".join(question.split()))
    return not (slash_command or "").strip() and bool(_EXAM_LOOKUP.match(text) or _EXAM_TOPIC.fullmatch(text))


_NATURAL_WEB_SEARCH = re.compile(
    r"^(?:请\s*)?(?:帮我\s*)?(?:联网\s*|上网\s*|网上\s*)?"
    r"(?:搜索|搜一下|搜|检索|查找|查一下|查询|找一下|找\s*[一两三1-3]\s*道)[^\n]{1,140}\Z"
)
_NON_SEARCH_ASK = re.compile(r"一般考什么|考什么|怎么考|帮我出|帮我编|自编|命制")


def requests_generic_lookup(question: str, slash_command: str | None) -> bool:
    """A natural public search/discovery request (bare or with modifiers), not a private/local-only turn."""
    if (slash_command or "").strip():
        return False
    text = unicodedata.normalize("NFKC", " ".join(question.split()))
    if _PRIVATE_SEARCH.search(text) or _NON_SEARCH_ASK.search(text):
        return False
    return bool(_GENERIC_LOOKUP.fullmatch(text) or _NATURAL_WEB_SEARCH.fullmatch(text))


def _exam_kind(phrase: str) -> str:
    if re.search(r"选择", phrase):
        return "选择题"
    if re.search(r"计算", phrase):
        return "计算题"
    if re.search(r"真题|原卷|试卷", phrase):
        return "真题"
    if re.search(r"试题", phrase):
        return "试题"
    return "计算题"


def exam_public_query(text: str) -> str:
    """Deterministically reduce a bare exam request to bounded public search terms.

    Only the exam scope (year, region) and a fixed physics qualifier leave the server;
    the conversational wrapper and any other request text never become part of the query.
    """
    match = _EXAM_LOOKUP.match(text) or _EXAM_TOPIC.fullmatch(text)
    if match is None:
        return ""
    phrase = text[match.start():match.end()]
    year = re.search(r"\d{4}", phrase)
    region = _EXAM_REGION_RE.search(phrase)
    area = region.group(0).strip().removesuffix("的").strip() if region else ""
    return sanitize_public_query(f"{year.group(0) + '年' if year else ''}{area}高考物理{_exam_kind(phrase)}")


def generic_public_query(text: str) -> str:
    """Reduce a generic discovery request to a bounded public query fallback."""
    match = _GENERIC_LOOKUP.fullmatch(text)
    if match is None:
        if _NATURAL_WEB_SEARCH.fullmatch(text) and not _NON_SEARCH_ASK.search(text):
            return sanitize_public_query(text)[:160]
        return ""
    tail = match[1]
    for key, norm in (
        ("计算大题", "计算题"),
        ("计算题", "计算题"),
        ("大题", "大题"),
        ("真题", "真题"),
        ("原题", "原题"),
        ("题目", "题"),
        ("题", "题"),
    ):
        if tail.endswith(key):
            return "物理" + norm
    return "物理大题"


def exam_substantive(text: str, *, minimum: int = 16) -> bool:
    """Whether a snippet (or quoted excerpt) carries corroborable physics problem material."""
    normalized = " ".join(text.split())
    return (
        len(normalized) >= minimum
        and _EXAM_PHYSICS.search(normalized) is not None
        and _EXAM_PROBLEM.search(normalized) is not None
    )


def _exam_source_rank(hit: WebCitation) -> int:
    """Rank paper candidates ahead of collections and commentary; this is not provenance."""
    title = unicodedata.normalize("NFKC", hit.title)
    if _EXAM_COMMENTARY.search(title):
        return 2
    if _is_doc_preview_url(hit.url) or hit.url.lower().startswith(("https://www.scribd.com/", "https://scribd.com/")) or _EXAM_COLLECTION.search(title):
        return 1
    if _EXAM_PAPER_TITLE.search(title) and _EXAM_PHYSICS.search(title) and not _EXAM_COMMENTARY.search(hit.snippet[:160]):
        return 0
    return 2


def _exam_url_key(url: str) -> str:
    try:
        parsed = urlsplit(url)
    except ValueError:
        return url.strip().lower()
    key = f"{parsed.scheme.lower()}://{parsed.netloc.lower()}{parsed.path.rstrip('/')}"
    return f"{key}?{parsed.query}" if parsed.query else key


def exam_candidates(hits: Sequence[WebCitation]) -> list[WebCitation]:
    """Drop pages without physics evidence, dedupe, and rank papers above commentary.

    Title-only pages stay in the list so sourcing remains honest, but they rank below
    an actual paper page and above commentary.
    """
    seen: set[str] = set()
    kept: list[WebCitation] = []
    for hit in sorted(hits, key=_exam_source_rank):
        if _EXAM_PHYSICS.search(unicodedata.normalize("NFKC", f"{hit.title} {hit.snippet}")) is None:
            continue
        key = _exam_url_key(hit.url)
        if key in seen:
            continue
        seen.add(key)
        kept.append(hit)
    return kept


def exam_needs_paper_query(hits: Sequence[WebCitation]) -> bool:
    """Whether a successful first result set has no actual paper page to read.

    An empty first call is deliberately not retried: an outage and a genuinely empty
    result are indistinguishable, and a second paid call must not be risked.
    """
    return bool(hits) and not any(_exam_source_rank(hit) == 0 for hit in hits)


def exam_original_query(text: str) -> str:
    """Bounded original-paper query from the same recognized scope.

    Only an explicit year/region already present in the request is reused; no new
    metadata is invented and no request text beyond the scope leaves the server.
    """
    match = _EXAM_LOOKUP.match(text) or _EXAM_TOPIC.fullmatch(text)
    if match is None:
        return ""
    phrase = text[match.start():match.end()]
    year = re.search(r"\d{4}", phrase)
    region = _EXAM_REGION_RE.search(phrase)
    area = region.group(0).strip().removesuffix("的").strip() if region else ""
    scope = f"{year.group(0)}年" if year else ""
    scope += area
    if not scope:
        return ""
    return sanitize_public_query(f"{scope}高考物理真题试卷")


def public_query(question: str, state: Mapping[str, Any], *, protected: bool, generic: bool = False) -> str:
    """Authorize only the current human question for outbound search."""
    policy = state.get(PI_TEACHING_POLICY)
    if (
        state.get("search_enabled") is not True
        or protected
        or any(state.get(key) for key in _PRIVATE_INPUT)
        or state.get("scene_id") is not None
        or state.get("scene_revision") is not None
        or state.get("context_scope") == "full"
        or (isinstance(policy, dict) and policy.get("projectId") is not None)
    ):
        return ""
    text = " ".join(question.split())
    # Inspect the whole question before it can be truncated or turned into a search query.
    check = unicodedata.normalize("NFKC", text)
    if _PRIVATE_SEARCH.search(check) or any(not ch.isprintable() for ch in check):
        return ""
    command = (state.get("slash_command") or "").strip()
    if generic and not command and not requests_exam_lookup(check, command) and (query := generic_public_query(check)):
        return query
    if not (requests_public_search(check, command) or requests_exam_lookup(check, command)):
        return ""
    marker = _SEARCH_COMMAND.match(check)
    if not (marker or command):
        if (exam := _EXAM_LOOKUP.match(check)) is not None:
            tail = check[exam.end():]
            if not _EXAM_END.fullmatch(tail):
                # Allow short inline modifiers (e.g. 带题图的 / 带解析) without punctuation/clauses;
                # reject appended clauses like "，带上未授权的备注。"
                clean_tail = tail.strip(" 。.!！?？")
                if (
                    clean_tail
                    and len(clean_tail) <= 16
                    and not re.search(r"[\s，。；,;：:]", clean_tail)
                    and re.search(r"图|解析|解答|答案|讲解|步骤", clean_tail)
                ):
                    return sanitize_public_query(text)
                if not _EXAM_LOOKUP_LEGACY.match(check):
                    return ""
                return sanitize_public_query(text)
            return exam_public_query(check)
        if _EXAM_TOPIC.fullmatch(check):
            return exam_public_query(check)
    return sanitize_public_query(check[marker.end():] if marker else text)


def _clean_html_text(raw: str) -> str:
    # Strip inline highlight tags (e.g. <em>26</em>) without inserting artificial spaces inside Chinese words/years.
    no_inline = _INLINE_TAG_RE.sub("", raw)
    text = _HTML_TAG_RE.sub(" ", no_inline)
    cleaned = " ".join(html.unescape(text).split())
    return _UI_NOISE_TAIL_RE.sub("", cleaned).strip()


def _parse_so360_results(raw_html: str, bounded: int) -> tuple[WebCitation, ...]:
    blocks = re.findall(r'<li[^>]*class="res-list[^"]*"[^>]*>(.*?)</li>', raw_html, re.S)
    seen_urls: set[str] = set()
    articles: list[WebCitation] = []
    doc_previews: list[WebCitation] = []
    low_yield: list[WebCitation] = []
    for block in blocks:
        m_title = re.search(
            r'<h3[^>]*class="res-title[^"]*"[^>]*>.*?<a([^>]*)>(.*?)</a>',
            block,
            re.S,
        )
        if not m_title:
            continue
        attrs, raw_title = m_title.group(1), m_title.group(2)
        title = _clean_html_text(raw_title)[:512]
        if not title:
            continue

        m_md = re.search(r'data-mdurl="(https?://[^"]+)"', attrs)
        m_href = re.search(r'href="(https?://[^"]+)"', attrs)
        url = html.unescape(m_md.group(1)) if m_md else (html.unescape(m_href.group(1)) if m_href else "")
        if not url or url in seen_urls or _should_skip_url(url) or not _is_safe_public_url(url):
            continue

        # Prefer explicit description nodes, falling back to full block text minus title.
        m_desc = re.search(
            r'<(?:p|div)[^>]*class="[^"]*(?:res-desc|res-rich|res-comm-con)[^"]*"[^>]*>(.*?)</(?:p|div)>',
            block,
            re.S,
        )
        if m_desc:
            snippet = _clean_html_text(m_desc.group(1))[:1_200]
        else:
            body_without_title = re.sub(r"<h3[^>]*>.*?</h3>", " ", block, count=1, flags=re.S)
            body_without_title = _SCRIPT_STYLE_RE.sub(" ", body_without_title)
            snippet = _clean_html_text(body_without_title)[:600]

        seen_urls.add(url)
        item = WebCitation(kind="web", url=url, title=title, snippet=snippet, engine="360search")
        if _is_low_yield_url(url):
            low_yield.append(item)
        elif _is_doc_preview_url(url):
            doc_previews.append(item)
        else:
            articles.append(item)
    return tuple((articles + doc_previews + low_yield)[:bounded])


class SearxngSearchClient:
    """Bounded public web search and page reading, with SearXNG as the legacy default."""

    def __init__(self, settings: Settings, *, client: httpx.AsyncClient | None = None) -> None:
        self._provider = settings.web_search_provider
        self._base_url = settings.searxng_url
        self._timeout = settings.searxng_timeout_seconds
        self._tavily_timeout = settings.tavily_timeout_seconds
        self._tavily_key: str | None = None
        if self._provider == "tavily":
            try:
                key = settings.resolved_tavily_api_key()
            except (OSError, ValueError):
                key = None
            if key and re.fullmatch(r"[A-Za-z0-9._~-]{1,512}", key):
                self._tavily_key = key
            else:
                logger.warning("Tavily public search is disabled: no usable key file")
        self._client = client
        self._searxng_empty_until: float = 0.0

    @property
    def enabled(self) -> bool:
        return bool(self._tavily_key if self._provider == "tavily" else self._base_url)

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def _search_so360(self, clean_query: str, bounded: int) -> tuple[WebCitation, ...]:
        """Reliable public Chinese/physics search fallback via 360 Search when SearXNG returns empty."""
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(connect=3.0, read=5.0, write=4.0, pool=4.0),
                follow_redirects=False,
                trust_env=False,
                headers={
                    "User-Agent": _SEARCH_USER_AGENT,
                    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.5",
                },
            ) as client:
                response = await client.get("https://www.so.com/s", params={"q": clean_query})
                response.raise_for_status()
                raw_html = response.text
        except Exception as error:
            logger.warning("360 public search fallback failed (%s)", type(error).__name__)
            return ()
        return _parse_so360_results(raw_html, bounded)

    async def _search_tavily(self, query: str, limit: int) -> tuple[WebCitation, ...]:
        key = self._tavily_key
        if key is None:
            return ()
        http = self._client or httpx.AsyncClient(timeout=self._tavily_timeout, trust_env=False)
        try:
            async with asyncio.timeout(self._tavily_timeout), http.stream(
                "POST",
                _TAVILY_SEARCH_URL,
                follow_redirects=False,
                headers={"Authorization": f"Bearer {key}", "Accept": "application/json"},
                json={
                    "query": query,
                    "topic": "general",
                    "search_depth": "basic",
                    "auto_parameters": False,
                    "max_results": limit,
                    "include_answer": False,
                    "include_raw_content": False,
                    "include_images": False,
                },
            ) as response:
                if not response.is_success:
                    logger.warning("Tavily public search failed (http_status=%s)", response.status_code)
                    return ()
                body = bytearray()
                async for chunk in response.aiter_bytes(chunk_size=8_192):
                    if len(body) + len(chunk) > _TAVILY_RESPONSE_BYTES:
                        logger.warning("Tavily public search response exceeded size limit")
                        return ()
                    body.extend(chunk)
                payload = json.loads(body)
        except (httpx.HTTPError, TimeoutError, ValueError, RecursionError) as error:
            logger.warning("Tavily public search failed (%s)", type(error).__name__)
            return ()
        finally:
            if self._client is None:
                await http.aclose()

        results = payload.get("results") if isinstance(payload, dict) else None
        if not isinstance(results, list):
            logger.warning("Tavily public search returned an invalid result list")
            return ()
        citations: list[WebCitation] = []
        seen: set[str] = set()
        for result in results[:20]:  # Provider's maximum page size.
            if not isinstance(result, dict):
                continue
            url, title, snippet = (result.get(field) for field in ("url", "title", "content"))
            if not isinstance(url, str) or not isinstance(title, str):
                continue
            if any(isinstance(value, str) and key in value for value in (url, title, snippet)):
                continue
            url, title = url.strip(), " ".join(title.split())[:512]
            snippet = " ".join(snippet.split())[:1_200] if isinstance(snippet, str) else ""
            if not title or url in seen or _should_skip_url(url) or not _is_safe_public_url(url):
                continue
            seen.add(url)
            citations.append(WebCitation(url=url, title=title, snippet=snippet, engine="tavily"))
            if len(citations) == limit:
                break
        return tuple(citations)

    async def search(self, query: str, *, limit: int = 6, allow_fallback: bool = True) -> tuple[WebCitation, ...]:
        if self._provider == "tavily" and (
            not self._tavily_key
            or self._tavily_key in query
            or _PRIVATE_SEARCH.search(unicodedata.normalize("NFKC", query))
        ):
            return ()
        clean_query = sanitize_public_query(query)
        if not clean_query:
            return ()
        bounded = min(max(limit, 1), 8)
        if self._provider == "tavily":
            return await self._search_tavily(clean_query, bounded)
        if not self._base_url:
            return ()

        # Skip probing SearXNG during cooldown when its upstream engines recently returned empty/timed out.
        if allow_fallback and self._client is None and time.monotonic() < self._searxng_empty_until:
            return await self._search_so360(clean_query, bounded)

        # Normalize base_url so both http://searxng:8080 and http://searxng:8080/search hit /search cleanly.
        parsed_base = urlsplit(self._base_url)
        origin = f"{parsed_base.scheme}://{parsed_base.netloc}" if parsed_base.scheme and parsed_base.netloc else self._base_url
        search_path = parsed_base.path if parsed_base.path and parsed_base.path != "/" else "/search"

        http = self._client or httpx.AsyncClient(
            base_url=origin,
            timeout=httpx.Timeout(min(self._timeout, 1.5)),
            follow_redirects=False,
            trust_env=False,
        )
        own_client = self._client is None
        payload: Any = None
        try:
            response = await http.get(
                search_path if own_client else "/search",
                params={"q": clean_query, "format": "json", "language": "zh-CN", "safesearch": "1"},
                headers={
                    "Accept": "application/json",
                    "X-Forwarded-For": "127.0.0.1",
                    "X-Real-IP": "127.0.0.1",
                },
            )
            response.raise_for_status()
            payload = response.json()
        except Exception as error:
            logger.warning("SearXNG public search failed (%s)", type(error).__name__)
        finally:
            if own_client:
                await http.aclose()

        results = payload.get("results") if isinstance(payload, dict) else None
        seen_urls: set[str] = set()
        citations: list[WebCitation] = []
        if isinstance(results, list):
            for item in results:
                if not isinstance(item, dict):
                    continue
                url = str(item.get("url") or "").strip()
                title = " ".join(str(item.get("title") or "").split())[:512]
                snippet = " ".join(str(item.get("content") or item.get("snippet") or "").split())[:1_200]
                engine = str(item.get("engine") or "").strip()[:120] or None
                if not url or not title or url in seen_urls or not _is_safe_public_url(url):
                    continue
                seen_urls.add(url)
                citations.append(WebCitation(kind="web", url=url, title=title, snippet=snippet, engine=engine))
                if len(citations) >= bounded:
                    break
        if citations:
            return tuple(citations)
        # Only use live 360 Search fallback when no injected test client was passed.
        if allow_fallback and self._client is None:
            self._searxng_empty_until = time.monotonic() + 300.0
            return await self._search_so360(clean_query, bounded)
        return ()

    async def fetch_public_page(
        self, url: str, *, max_chars: int = 4_000, follow_redirects: bool = True, include_images: bool = False,
    ) -> dict[str, Any]:
        """Fetch and extract bounded plain text from a verified public HTTP(S) page."""
        clean_url = url.strip()
        if not _is_safe_public_url(clean_url):
            raise ValueError("url is not a safe public HTTP(S) address")
        if _is_low_yield_url(clean_url):
            return {
                "url": clean_url,
                "title": "视频或非正文页面",
                "content": "",
                "note": "该链接为视频播放页，不含可读文字题干；请不要再打开视频页，直接结合已检索摘要与其他文章页或物理专业知识作答。",
            }
        bounded_chars = min(max(max_chars, 400), 6_000)
        try:
            page_timeout = self._tavily_timeout if self._provider == "tavily" else self._timeout
            async with asyncio.timeout(min(page_timeout, 8)), httpx.AsyncClient(
                timeout=httpx.Timeout(connect=3.0, read=5.0, write=4.0, pool=4.0),
                follow_redirects=False,
                trust_env=False,
                limits=httpx.Limits(max_keepalive_connections=0),
                headers={
                    "User-Agent": _SEARCH_USER_AGENT,
                    "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9",
                    "Accept-Encoding": "identity",
                    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.5",
                },
            ) as client:
                final_url, buf = await _page_bytes(client, clean_url, follow_redirects=follow_redirects)
        except (httpx.HTTPError, OSError, ValueError) as error:
            return {
                "url": clean_url,
                "title": "网页访问受限",
                "content": "",
                "note": f"该网页暂时无法抓取正文（{type(error).__name__}，可能限制外链或超时）；请不要重试此站点，直接结合已有搜索摘要与物理知识作答。",
            }
        encoding = "utf-8"
        m_enc = re.search(rb"charset=[\"']?([a-zA-Z0-9_-]+)", buf[:2048], re.I)
        if m_enc:
            encoding = m_enc.group(1).decode("ascii", errors="ignore") or "utf-8"
        try:
            raw_text = buf.decode(encoding, errors="replace")
        except (LookupError, UnicodeError):
            raw_text = buf.decode("utf-8", errors="replace")
        m_title = re.search(r"<title[^>]*>(.*?)</title>", raw_text, re.I | re.S)
        title = _clean_html_text(m_title.group(1))[:300] if m_title else final_url
        stripped = _SCRIPT_STYLE_RE.sub(" ", raw_text)
        m_main = re.search(r"<(?:article|main)\b[^>]*>(.*?)</(?:article|main)>", stripped, re.I | re.S)
        main_html = m_main.group(1) if m_main else ""
        candidate_body = _clean_html_text(main_html) if main_html else ""
        chosen_html = main_html if len(candidate_body) >= 220 else stripped
        images: list[dict[str, str]] = []
        if include_images:
            marked_html, images = _extract_page_images(chosen_html, final_url)
            body = _clean_html_text(marked_html)[:bounded_chars]
        else:
            body = (candidate_body if len(candidate_body) >= 220 else _clean_html_text(stripped))[:bounded_chars]
        result: dict[str, Any] = {"url": final_url, "title": title, "content": body}
        if include_images:
            result["images"] = images
        if len(body) < 180:
            result["note"] = "该网页正文信息极少（可能为登录墙、付费下载或脚本动态渲染页），请勿继续连续打开同类下载页，直接结合已获取的搜索摘要与专业知识给出完整回答。"
        return result

    async def fetch_public_image(
        self, image_url: str, *, referer: str | None = None, max_bytes: int = 2_000_000,
    ) -> tuple[bytes, str] | None:
        """Fetch a validated public raster image (PNG/JPEG/WEBP/GIF) without redirects."""
        clean_url = image_url.strip()
        if not _is_safe_public_url(clean_url):
            return None
        headers = {
            "User-Agent": _SEARCH_USER_AGENT,
            "Accept": "image/png,image/jpeg,image/webp,image/gif,*/*;q=0.5",
        }
        if referer and _is_safe_public_url(referer):
            headers["Referer"] = referer
        try:
            async with asyncio.timeout(6), httpx.AsyncClient(
                timeout=httpx.Timeout(connect=3.0, read=5.0, write=4.0, pool=4.0),
                follow_redirects=False,
                trust_env=False,
                limits=httpx.Limits(max_keepalive_connections=0),
                headers=headers,
            ) as client, client.stream("GET", clean_url) as response:
                if response.status_code != 200:
                    return None
                buf = bytearray()
                async for piece in response.aiter_bytes():
                    buf.extend(piece)
                    if len(buf) > max_bytes:
                        return None
        except (TimeoutError, httpx.HTTPError, OSError, ValueError):
            return None
        data = bytes(buf)
        mime = _sniff_image_mime(data)
        if mime is None or len(data) < 64:
            return None
        return data, mime


_IMG_TAG_RE = re.compile(r"<img\b([^>]*)/?>", re.I | re.S)
_IMG_ATTR_RE = re.compile(r"([a-zA-Z0-9_-]+)\s*=\s*(?:\"([^\"]*)\"|'([^']*)'|([^\s\"'>]+))")
_IMG_NOISE_RE = re.compile(
    r"logo|avatar|icon|favicon|qrcode|erweima|weixin|wechat|banner|advert|emoji|"
    r"loading|placeholder|spacer|1x1|pixel|badge|button|arrow|close|search",
    re.I,
)


def _sniff_image_mime(data: bytes) -> str | None:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    return None


def _extract_page_images(
    html_fragment: str, base_url: str, *, limit: int = 8,
) -> tuple[str, list[dict[str, str]]]:
    images: list[dict[str, str]] = []
    seen: dict[str, str] = {}

    def _replace(match: re.Match[str]) -> str:
        attrs = {
            m.group(1).lower(): html.unescape(m.group(2) or m.group(3) or m.group(4) or "").strip()
            for m in _IMG_ATTR_RE.finditer(match.group(1))
        }
        raw_src = (
            attrs.get("data-original")
            or attrs.get("data-src")
            or attrs.get("data-actualsrc")
            or attrs.get("src")
            or ""
        )
        if not raw_src or raw_src.startswith("data:"):
            return " "
        for dim_key in ("width", "height"):
            dim_val = re.sub(r"[^0-9]", "", attrs.get(dim_key, ""))
            if dim_val.isdigit() and 0 < int(dim_val) < 40:
                return " "
        resolved = urljoin(base_url, raw_src)
        lowered = resolved.lower()
        alt = attrs.get("alt", "")[:80]
        if (
            not _is_safe_public_url(resolved)
            or lowered.split("?", 1)[0].endswith(".svg")
            or _IMG_NOISE_RE.search(f"{lowered} {alt}")
        ):
            return " "
        if resolved in seen:
            return f" [题图 {seen[resolved]}] "
        if len(images) >= limit:
            return " "
        img_id = f"img-{len(images) + 1}"
        seen[resolved] = img_id
        images.append({"id": img_id, "url": resolved, "alt": alt})
        return f" [题图 {img_id}] "

    marked = _IMG_TAG_RE.sub(_replace, html_fragment)
    return marked, images
