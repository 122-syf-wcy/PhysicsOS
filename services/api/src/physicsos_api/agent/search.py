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
from collections.abc import Mapping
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


async def _page_bytes(client: httpx.AsyncClient, url: str) -> tuple[str, bytes]:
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


def requests_public_search(question: str, slash_command: str | None) -> bool:
    if slash_command and (command := slash_command.strip().lower()):
        return command == "/search"
    text = unicodedata.normalize("NFKC", " ".join(question.split()))
    if text.startswith("/"):
        return bool(_SEARCH_COMMAND.match(text))
    return bool(_PUBLIC_SEARCH.search(text))


def public_query(question: str, state: Mapping[str, Any], *, protected: bool) -> str:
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
    if not requests_public_search(check, state.get("slash_command")):
        return ""
    marker = _SEARCH_COMMAND.match(check)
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

    async def search(self, query: str, *, limit: int = 6) -> tuple[WebCitation, ...]:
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
        if self._client is None and time.monotonic() < self._searxng_empty_until:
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
        if self._client is None:
            self._searxng_empty_until = time.monotonic() + 300.0
            return await self._search_so360(clean_query, bounded)
        return ()

    async def fetch_public_page(self, url: str, *, max_chars: int = 4_000) -> dict[str, str]:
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
                final_url, buf = await _page_bytes(client, clean_url)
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
        candidate_body = _clean_html_text(m_main.group(1)) if m_main else ""
        body = (candidate_body if len(candidate_body) >= 220 else _clean_html_text(stripped))[:bounded_chars]
        result: dict[str, str] = {"url": final_url, "title": title, "content": body}
        if len(body) < 180:
            result["note"] = "该网页正文信息极少（可能为登录墙、付费下载或脚本动态渲染页），请勿继续连续打开同类下载页，直接结合已获取的搜索摘要与专业知识给出完整回答。"
        return result
