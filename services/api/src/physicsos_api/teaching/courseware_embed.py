from __future__ import annotations

import base64
import hashlib
import json
import re
from dataclasses import dataclass
from functools import lru_cache
from html import escape
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from fastapi import Request

from physicsos_api.core.errors import ApiError

MAX_HTML_BYTES = 16 * 1024 * 1024
DIGEST = re.compile(r"[0-9a-f]{64}")
SLIDE_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
SCRIPT_HASH = re.compile(r"sha256-[A-Za-z0-9+/]{43}=")
NONCE = re.compile(r"[A-Za-z0-9_-]{32,80}")
TICKET_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
_DECKS = frozenset({"crystal-melting", "convex-lens", "buoyancy", "series-parallel"})
_PRIVATE_HEADERS = {
    "cache-control": "private, no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
}


@dataclass(frozen=True)
class Playback:
    slide_ids: tuple[str, ...]
    width: int = 1280
    height: int = 720
    script_hashes: tuple[str, ...] = ()

    def presentation(self) -> dict[str, Any]:
        return {
            "mode": "slides" if self.script_hashes else "document",
            "adapterVersion": "physicsos-inquiry-v1" if self.script_hashes else "python-document-v1",
            "slideIds": list(self.slide_ids),
            "width": self.width,
            "height": self.height,
        }


@lru_cache(maxsize=1)
def approved_catalog() -> dict[tuple[str, int], Playback]:
    # Only release-owned, whole-file identities can authorize scripts. Upload metadata cannot.
    path = Path(__file__).with_name("courseware_approved.json")
    index = json.loads(path.read_text(encoding="utf-8"))
    if index["schemaVersion"] != 1 or not isinstance(index["decks"], list):
        raise ValueError("Invalid approved courseware catalog")
    names: set[str] = set()
    catalog = {}
    for item in index["decks"]:
        name = item["file"].removesuffix(".html")
        ids, scripts, digest, size = item["slideIds"], item["scriptHashes"], item["sha256"], item["bytes"]
        if (
            name not in _DECKS or name in names or item["file"] != f"{name}.html"
            or item["width"] != 1280 or item["height"] != 720
            or not isinstance(size, int) or not 0 < size <= MAX_HTML_BYTES or not DIGEST.fullmatch(digest)
            or not isinstance(ids, list) or len(ids) != 9 or len(set(ids)) != 9
            or not all(isinstance(slide, str) and SLIDE_ID.fullmatch(slide) for slide in ids)
            or not isinstance(scripts, list) or not 0 < len(scripts) <= 4
            or not all(isinstance(script, str) and SCRIPT_HASH.fullmatch(script) for script in scripts)
            or (digest, size) in catalog
        ):
            raise ValueError("Invalid approved courseware identity")
        names.add(name)
        catalog[digest, size] = Playback(tuple(ids), script_hashes=tuple(scripts))
    if names and names != _DECKS:
        raise ValueError("Incomplete approved courseware catalog")
    return catalog


def playback_for(version: dict[str, Any]) -> Playback:
    source, content = version.get("source") or {}, version.get("content") or {}
    key = (source.get("digest"), source.get("bytes"))
    if key == (content.get("digest"), content.get("bytes")):
        approved = approved_catalog().get(key)
        if approved is not None:
            return approved
    old_ids = version.get("slideIds") or ()
    first = old_ids[0] if old_ids else "slide-1"
    return Playback((first if isinstance(first, str) and SLIDE_ID.fullmatch(first) else "slide-1",))


def request_origin(request: Request) -> str:
    # The ingress supplies one protocol value and the application validates Host.
    forwarded = request.headers.get("x-forwarded-proto")
    scheme = forwarded if forwarded in {"http", "https"} else request.url.scheme
    host = request.headers.get("host", "")
    if scheme not in {"http", "https"} or not re.fullmatch(r"[A-Za-z0-9.\-:\[\]]+", host):
        raise ApiError("EMBED_ORIGIN", 400, "课件播放器地址无效")
    try:
        parsed = urlsplit(f"{scheme}://{host}")
        hostname, port = parsed.hostname, parsed.port
    except ValueError as error:
        raise ApiError("EMBED_ORIGIN", 400, "课件播放器地址无效") from error
    if not hostname:
        raise ApiError("EMBED_ORIGIN", 400, "课件播放器地址无效")
    authority = f"[{hostname}]" if ":" in hostname else hostname
    if port is not None and port != (443 if scheme == "https" else 80):
        authority += f":{port}"
    return f"{scheme}://{authority}"


def private_headers() -> dict[str, str]:
    return dict(_PRIVATE_HEADERS)


def _script_hash(text: str) -> str:
    encoded = base64.b64encode(hashlib.sha256(text.encode("utf-8")).digest()).decode("ascii")
    return f"sha256-{encoded}"


_ISOLATION = (
    "default-src 'none'", "script-src-attr 'none'", "connect-src 'none'",
    "worker-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
    "frame-ancestors 'self'",
)
_PERMISSIONS = "camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=(), clipboard-write=()"


def content_csp(playback: Playback) -> str:
    scripts = " ".join(f"'{h}'" for h in playback.script_hashes) or "'none'"
    sandbox = "sandbox allow-scripts" if playback.script_hashes else "sandbox"
    return "; ".join((sandbox, *_ISOLATION, f"script-src {scripts}", "style-src 'unsafe-inline'",
                      "img-src data:", "font-src data:", "frame-src 'none'"))


def iframe_headers(csp: str) -> dict[str, str]:
    return {**private_headers(), "content-security-policy": csp, "x-frame-options": "SAMEORIGIN",
            "permissions-policy": _PERMISSIONS}


_STYLE = "html,body,iframe{margin:0;width:100%;height:100%;border:0;overflow:hidden}iframe{display:block}"
# This trusted relay travels with the API, never with an uploaded file. The child remains opaque.
_WRAPPER = """(()=>{'use strict';
const child=document.getElementById('courseware'),{content,nonce,documentId,title}=child.dataset;
const origin=location.origin,url=new URL(content,origin),staticView=Boolean(documentId);
url.searchParams.set('cwNonce',nonce);url.searchParams.set('parentOrigin',origin);
let ready=false;
const signal=()=>{if(!ready){ready=true;parent.postMessage({type:'courseware/ready',protocol:1,nonce},origin)}};
const connect=e=>{
 const d=e.data;
 if(!d||d.protocol!==1||d.nonce!==nonce)return;
 if(!staticView&&e.source===child.contentWindow&&e.origin==='null'&&d.type==='courseware/ready'){
  signal();return;
 }
 if(!ready||e.source!==parent||e.origin!==origin||d.type!=='courseware/connect'||e.ports.length!==1)return;
 removeEventListener('message',connect);
 const port=e.ports[0];
 if(!staticView){child.contentWindow.postMessage({type:'courseware/connect',protocol:1,nonce},'*',[port]);return;}
 let seq=0,received=0;
 const report=()=>{
  const scale=Math.min(innerWidth/1280,innerHeight/720);
  if(scale<0.0001)return;
  port.postMessage({type:'courseware/state',protocol:1,seq:++seq,slideId:documentId,index:0,total:1,
   slides:[{id:documentId,title}],stage:{width:1280,height:720,rect:{x:(innerWidth-1280*scale)/2,
    y:(innerHeight-720*scale)/2,width:1280*scale,height:720*scale},scale},interactive:false});
 };
 port.onmessage=e=>{
  const d=e.data;
  if(!d||d.type!=='courseware/command'||d.protocol!==1||!Number.isSafeInteger(d.seq)||d.seq<=received||
     typeof d.requestId!=='string'||d.requestId.length>128)return;
  received=d.seq;
  const ok=d.command==='state'||d.command==='stop-audio'||d.command==='goto'&&d.slideId===documentId;
  port.postMessage({type:'courseware/ack',protocol:1,seq:++seq,requestId:d.requestId,ok});
  if(ok)report();
 };
 addEventListener('resize',report);addEventListener('pagehide',()=>port.close(),{once:true});report();
};
if(parent===window)return;
addEventListener('message',connect);if(staticView)signal();child.src=url.href;
})();"""


def wrapper_html(origin: str, token: str, nonce: str, playback: Playback, title: str) -> tuple[bytes, str]:
    if not TICKET_TOKEN.fullmatch(token) or not NONCE.fullmatch(nonce):
        raise ValueError("Invalid courseware wrapper identity")
    path = f"/physicsos/courseware/content/{token}"
    mode = "allow-scripts" if playback.script_hashes else ""
    static_id = "" if playback.script_hashes else playback.slide_ids[0]
    csp = "; ".join(("sandbox allow-scripts allow-same-origin", *_ISOLATION,
                    f"script-src '{_script_hash(_WRAPPER)}'", f"style-src '{_script_hash(_STYLE)}'",
                    f"frame-src {origin}{path}"))
    body = (
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        '<title>PhysicsOS 课件播放器</title>'
        f'<style>{_STYLE}</style></head><body><iframe id="courseware" title="课件内容" '
        f"sandbox='{mode}' referrerpolicy=\"no-referrer\" "
        f'data-content="{path}" data-nonce="{nonce}" data-document-id="{escape(static_id)}" '
        f'data-title="{escape(title[:200])}"></iframe><script>{_WRAPPER}</script></body></html>'
    ).encode("utf-8")
    return body, csp
