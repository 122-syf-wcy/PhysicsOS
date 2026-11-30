from __future__ import annotations

import ipaddress
import logging
import socket
from typing import Any
from urllib.parse import urlsplit

import httpx

from physicsos_api.agent_os.builtins import CURATED_EXPERIMENTS, match_curated_experiments
from physicsos_api.agent_os.physics_sandbox import check_dimensional_equivalence, solve_equation_1d

logger = logging.getLogger("physicsos.agent_os.mcp")

_MCP_TIMEOUT = 12.0


def validate_mcp_endpoint(url: str) -> str:
    """Validate external MCP HTTP(S) endpoint with basic SSRF guard against metadata/loopback targets."""
    cleaned = url.strip()
    if cleaned.startswith("builtin://"):
        return cleaned
    parsed = urlsplit(cleaned)
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.hostname:
        raise ValueError("MCP 服务端地址必须是合法的 http:// 或 https:// URL")
    if parsed.username or parsed.password:
        raise ValueError("MCP URL 不允许包含明文账号密码，请使用请求头配置认证")
    host = parsed.hostname.lower()
    if host in {"localhost", "127.0.0.1", "::1", "0.0.0.0", "169.254.169.254"}:
        raise ValueError("出于安全策略，MCP 端点不允许指向本机回环或云元数据地址")
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
        for info in infos:
            ip = ipaddress.ip_address(info[4][0])
            if ip.is_loopback or ip.is_link_local or ip.is_multicast:
                raise ValueError("MCP 端点解析到受限内网/回环地址")
    except ValueError:
        raise
    except OSError:
        # Allow offline/DNS-deferred registration; sync will report connection error cleanly.
        pass
    return cleaned


async def execute_builtin_mcp_tool(tool_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    """Execute one of PhysicsOS's built-in virtual MCP tools deterministically."""
    if tool_name == "sim_search_experiments":
        query = str(arguments.get("query") or "")
        matches = match_curated_experiments(query, limit=5)
        return {"ok": True, "tool": tool_name, "count": len(matches), "experiments": matches}

    if tool_name == "sim_recommend_lab_plan":
        tid = str(arguments.get("template_id") or "")
        found = next((e for e in CURATED_EXPERIMENTS if e["id"] == tid), None)
        if found is None:
            found = match_curated_experiments(tid, limit=1)[0]
        return {
            "ok": True,
            "tool": tool_name,
            "experiment": found,
            "inquirySteps": [
                f"保持无关变量恒定，观察《{found['title']}》中核心物理量随控制参数的变化趋势。",
                f"在临界点/极值点暂停并记录数据，核对理论公式 {found['formula']}。",
                "改变一组辅助参数重复实验，归纳普遍物理规律并与实验误差来源对照。",
            ],
        }

    if tool_name == "math_solve_equation":
        eq = str(arguments.get("equation") or "")
        unknown = str(arguments.get("unknown") or "x")
        guess = float(arguments.get("guess", 1.0))
        return {"ok": True, "tool": tool_name, **solve_equation_1d(eq, unknown=unknown, guess=guess)}

    if tool_name == "math_check_dimensions":
        lhs = str(arguments.get("lhs_unit") or "")
        rhs = str(arguments.get("rhs_unit") or "")
        return {"ok": True, "tool": tool_name, **check_dimensional_equivalence(lhs, rhs)}

    if tool_name == "curriculum_lookup_topic":
        topic = str(arguments.get("topic") or "").strip()
        matches = match_curated_experiments(topic, limit=4)
        return {
            "ok": True,
            "tool": tool_name,
            "topic": topic,
            "curriculumChapter": "人教版高中物理（必修/选择性必修）",
            "relatedModels": matches,
        }

    return {"ok": False, "error": f"未知内置 MCP 工具：{tool_name}"}


async def sync_remote_mcp_tools(
    endpoint_url: str, headers: dict[str, str] | None = None
) -> list[dict[str, Any]]:
    """Perform real JSON-RPC 2.0 MCP `initialize` + `tools/list` against an HTTP MCP server."""
    url = validate_mcp_endpoint(endpoint_url)
    req_headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        **(headers or {}),
    }
    async with httpx.AsyncClient(timeout=_MCP_TIMEOUT, follow_redirects=False) as client:
        init_payload = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "PhysicsOS-AgentOS", "version": "1.0.0"},
            },
        }
        # Some lightweight MCP endpoints accept tools/list directly; tolerate initialize error softly.
        try:
            init_resp = await client.post(url, json=init_payload, headers=req_headers)
            session_header = init_resp.headers.get("mcp-session-id")
            if session_header:
                req_headers["mcp-session-id"] = session_header
        except httpx.HTTPError as exc:
            raise RuntimeError(f"无法连接 MCP 服务：{exc}") from exc

        list_payload = {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}
        resp = await client.post(url, json=list_payload, headers=req_headers)
        resp.raise_for_status()
        data = resp.json()
        if isinstance(data, dict) and data.get("error"):
            raise RuntimeError(f"MCP tools/list 返回错误：{data['error']}")
        raw_tools = (data.get("result") or {}).get("tools") if isinstance(data, dict) else None
        if not isinstance(raw_tools, list):
            raise RuntimeError("MCP 服务响应中未包含 tools 列表")
        normalized: list[dict[str, Any]] = []
        for item in raw_tools[:64]:
            if not isinstance(item, dict) or not isinstance(item.get("name"), str):
                continue
            normalized.append(
                {
                    "name": item["name"][:120],
                    "description": str(item.get("description") or "")[:400],
                    "inputSchema": item.get("inputSchema")
                    if isinstance(item.get("inputSchema"), dict)
                    else {"type": "object", "properties": {}},
                }
            )
        return normalized


async def call_remote_mcp_tool(
    endpoint_url: str,
    tool_name: str,
    arguments: dict[str, Any],
    headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Call a remote MCP tool via JSON-RPC 2.0 `tools/call`."""
    url = validate_mcp_endpoint(endpoint_url)
    req_headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        **(headers or {}),
    }
    payload = {
        "jsonrpc": "2.0",
        "id": 3,
        "method": "tools/call",
        "params": {"name": tool_name, "arguments": arguments},
    }
    async with httpx.AsyncClient(timeout=_MCP_TIMEOUT, follow_redirects=False) as client:
        resp = await client.post(url, json=payload, headers=req_headers)
        resp.raise_for_status()
        data = resp.json()
        if isinstance(data, dict) and data.get("error"):
            return {"ok": False, "error": str(data["error"])}
        result = data.get("result") if isinstance(data, dict) else data
        return {"ok": True, "tool": tool_name, "result": result}
