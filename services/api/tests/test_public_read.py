from __future__ import annotations

import socket

import httpx
import pytest

from physicsos_api.agent import search


class Body(httpx.AsyncByteStream):
    async def __aiter__(self):
        yield b"a" * 270_000


async def test_reader_uses_only_resolved_address_and_preserves_host(monkeypatch: pytest.MonkeyPatch) -> None:
    def resolve(host: str, port: int) -> str:
        assert (host, port) == ("example.org", 443)
        return "8.8.8.8"

    def respond(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://8.8.8.8/guide"
        assert request.headers["host"] == "example.org"
        assert request.extensions["sni_hostname"] == "example.org"
        return httpx.Response(200, headers={"content-type": "text/plain"}, stream=Body())

    monkeypatch.setattr(search, "_page_address", resolve)
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        url, body = await search._page_bytes(client, "https://example.org/guide#references")
    assert url.startswith("https://example.org/guide")
    assert len(body) == search._PAGE_BYTES


async def test_reader_rejects_redirect_without_requesting_the_target(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(search, "_page_address", lambda *_: "8.8.8.8")
    requested: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requested.append(request.headers["host"])
        return httpx.Response(302, headers={"location": "http://127.0.0.1/private"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with pytest.raises(OSError, match="public page unavailable"):
            await search._page_bytes(client, "https://example.org/guide")
    assert requested == ["example.org"]


def test_mixed_dns_results_never_select_an_address(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda *_args, **_kwargs: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 443)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443)),
        ],
    )
    with pytest.raises(OSError, match="public page address unavailable"):
        search._page_address("example.org", 443)
    assert search.sanitize_public_query(" 牛顿第二定律\n  SI unit ") == "牛顿第二定律 SI unit"
