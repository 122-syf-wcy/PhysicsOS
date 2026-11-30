from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
import time
from datetime import UTC, datetime
from typing import Annotated, Any
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent.models import normalize_openai_base_url
from physicsos_api.core.crypto import (
    CryptoError,
    derive_pool_cipher_key,
    open_pool_secret,
    seal_pool_secret,
)
from physicsos_api.core.db import Database
from physicsos_api.core.errors import ApiError
from physicsos_api.experiments.models import (
    GenerationChannel,
    GenerationChannelKey,
    GenerationChannelSettings,
)
from physicsos_api.identity.provider import current_actor
from physicsos_api.schemas import Actor

VISUAL_PURPOSE = "visualization"
VISUAL_APIS = {"openai-responses", "openai-completions"}
_VALID_PURPOSES = {"text", "image", VISUAL_PURPOSE}
_VALID_APIS = {"openai-responses", "openai-completions", "openai-images"}
_MODEL_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/@+\-]{0,119}")


def _integer(value: Any, lo: int, hi: int) -> int:
    if type(value) is not int or not lo <= value <= hi:
        raise ApiError("GENERATION_BAD_REQUEST", 400, "数值不在允许范围内")
    return value


def _boolean(value: Any) -> bool:
    if type(value) is not bool:
        raise ApiError("GENERATION_BAD_REQUEST", 400, "启用状态必须为布尔值")
    return value


def _db_from(request: Request) -> Database:
    db: Database | None = getattr(request.app.state, "database", None)
    if db is None:
        raise HTTPException(status_code=503, detail="database unavailable")
    return db


def _require_super_admin(actor: Actor) -> None:
    if actor.role != "SUPER_ADMIN":
        raise ApiError("FORBIDDEN", 403, "仅平台管理员可管理生成通道")


def _cipher_key(request: Request) -> bytes:
    secret = request.app.state.settings.resolved_model_pool_secret()
    if not secret:
        raise ApiError("ENCRYPTION_NOT_READY", 503, "未配置 PHYSICSOS_MODEL_POOL_SECRET")
    try:
        return derive_pool_cipher_key(secret)
    except CryptoError as exc:
        raise ApiError(exc.code, 503, str(exc)) from exc


def _encryption_ready(request: Request) -> bool:
    try:
        _cipher_key(request)
        return True
    except ApiError:
        return False


def _validate_base_url(raw: str, *, https_only: bool = False) -> str:
    try:
        parsed = urlsplit(raw.strip())
        httpx.URL(raw)  # Reject malformed IDNA/ports before a credential is bound to this destination.
        if (parsed.scheme not in ({"https"} if https_only else {"http", "https"})
                or not parsed.hostname or parsed.port == 0 or parsed.username is not None
                or parsed.password is not None or "?" in raw or "#" in raw or "\\" in raw
                or len(raw) > 500 or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in raw)):
            raise ValueError
    except (ValueError, httpx.InvalidURL):
        raise ApiError("GENERATION_BAD_REQUEST", 400, "上游地址不合规，禁止凭据、查询及片段") from None
    return raw.strip().rstrip("/")


def visual_model_config(chan: GenerationChannel) -> tuple[str, int, int]:
    """Validate persisted configuration again at use; never infer a model from another pool."""
    _validate_base_url(chan.base_url, https_only=True)
    models = chan.models_json
    if (chan.purpose != VISUAL_PURPOSE or chan.api not in VISUAL_APIS
            or not isinstance(models, list) or not 1 <= len(models) <= 50):
        raise ApiError("GENERATION_BAD_REQUEST", 400, "作者通道需要视觉对话协议和明确选用的模型")
    declared: dict[str, tuple[int, int]] = {}
    for model in models:
        if not isinstance(model, dict) or not isinstance(mid := model.get("id"), str):
            raise ApiError("GENERATION_BAD_REQUEST", 400, "作者模型声明无效")
        if not _MODEL_ID.fullmatch(mid) or mid in declared or mid.startswith(("dall-e", "gpt-image-")):
            raise ApiError("GENERATION_BAD_REQUEST", 400, "作者须使用可读图的对话模型，而非生图模型")
        context = _integer(model.get("contextWindow", 65_536), 1_024, 4_000_000)
        output = _integer(model.get("maxTokens", min(8_192, context // 2)), 256, min(context - 1, 32_768))
        declared[mid] = (context, output)
    if not chan.selected_model or chan.selected_model not in declared:
        raise ApiError("GENERATION_BAD_REQUEST", 400, "请选择已经声明的作者模型")
    return chan.selected_model, *declared[chan.selected_model]


def _seal_key(
    material: bytes, chan: GenerationChannel, key_id: str, version: int, raw: str,
) -> dict[str, Any]:
    if not re.fullmatch(r"[\x21-\x7e]{8,4096}", raw):
        raise ApiError("GENERATION_BAD_REQUEST", 400, "密钥格式无效")
    if chan.purpose != VISUAL_PURPOSE:
        return seal_pool_secret(material, raw)
    # Authenticate the binding inside the encrypted payload, not just in editable DB metadata.
    payload = json.dumps([VISUAL_PURPOSE, chan.id, chan.base_url, key_id, version, raw])
    subkey = hmac.digest(material, b"physicsos.generation.visualization.v1", "sha256")
    return {**seal_pool_secret(subkey, payload), "tail": raw[-4:], "version": version}


def key_version(row: GenerationChannelKey) -> int:
    version = row.sealed_secret_json.get("version")
    return version if type(version) is int and version > 0 else 0


def open_channel_key(material: bytes, chan: GenerationChannel, row: GenerationChannelKey) -> str:
    if row.channel_id != chan.id or row.purpose != chan.purpose:
        raise CryptoError("KEY_BINDING_INVALID", "密钥绑定无效")
    if chan.purpose != VISUAL_PURPOSE:
        return open_pool_secret(material, row.sealed_secret_json)
    subkey = hmac.digest(material, b"physicsos.generation.visualization.v1", "sha256")
    plaintext = open_pool_secret(subkey, row.sealed_secret_json)
    try:
        payload = json.loads(plaintext)
        if (not isinstance(payload, list) or len(payload) != 6 or not key_version(row)
                or payload[:5] != [VISUAL_PURPOSE, chan.id, chan.base_url, row.id, key_version(row)]
                or not isinstance(payload[5], str) or not re.fullmatch(r"[\x21-\x7e]{8,4096}", payload[5])):
            raise ValueError
        return str(payload[5])
    except ValueError:
        raise CryptoError("KEY_BINDING_INVALID", "密钥绑定已变更，请重新录入密钥") from None


def _iso(dt: datetime | None) -> str | None:
    return dt.astimezone(UTC).isoformat().replace("+00:00", "Z") if dt is not None else None


def _key_view(row: GenerationChannelKey) -> dict[str, Any]:
    req_count = int(row.request_count)
    fail_count = int(row.failure_count)
    return {
        "id": row.id,
        "channelId": row.channel_id,
        "purpose": row.purpose,
        "label": row.label,
        "keyTail": row.key_tail,
        **({"keyVersion": key_version(row)} if row.purpose == VISUAL_PURPOSE else {}),
        "enabled": row.enabled,
        "weight": row.weight,
        "status": row.status,
        "cooldownUntil": row.cooldown_until,
        "cooldownReason": row.cooldown_reason,
        "lastHttpStatus": row.last_http_status,
        "lastUsedAt": _iso(row.last_used_at),
        "requestCount": req_count,
        "failureCount": fail_count,
        "failureRate": round(fail_count / req_count, 4) if req_count > 0 else 0.0,
    }


def _channel_view(chan: GenerationChannel, keys: list[GenerationChannelKey]) -> dict[str, Any]:
    return {
        "id": chan.id,
        "purpose": chan.purpose,
        "api": chan.api,
        "name": chan.name,
        "baseURL": chan.base_url,
        "models": list(chan.models_json or []),
        "selectedModel": chan.selected_model,
        "priority": chan.priority,
        "enabled": chan.enabled,
        "revision": chan.revision,
        "keys": [_key_view(k) for k in keys],
    }


def _default_settings(purpose: str) -> dict[str, Any]:
    return {
        "id": purpose,
        "retryCount": 2,
        "failureThreshold": 3,
        "cooldownBaseMs": 30_000,
        "cooldownMaxMs": 600_000,
        "autoRecover": True,
        "requestBudgetMs": 120_000,
        "attemptTimeoutMs": 45_000,
        "headersTimeoutMs": 15_000,
        "revision": "1",
    }


def _settings_view(purpose: str, row: GenerationChannelSettings | None) -> dict[str, Any]:
    if row is None:
        return _default_settings(purpose)
    return {
        "id": purpose,
        "retryCount": row.retry_count,
        "failureThreshold": row.failure_threshold,
        "cooldownBaseMs": row.cooldown_base_ms,
        "cooldownMaxMs": row.cooldown_max_ms,
        "autoRecover": row.auto_recover,
        "requestBudgetMs": row.request_budget_ms,
        "attemptTimeoutMs": row.attempt_timeout_ms,
        "headersTimeoutMs": row.headers_timeout_ms,
        "revision": row.revision,
    }


async def _purpose_state(session: AsyncSession, purpose: str) -> dict[str, Any]:
    channels = list(
        (
            await session.scalars(
                select(GenerationChannel)
                .where(GenerationChannel.purpose == purpose)
                .order_by(GenerationChannel.priority.asc(), GenerationChannel.created_at.asc())
            )
        ).all()
    )
    keys = list(
        (
            await session.scalars(
                select(GenerationChannelKey)
                .where(GenerationChannelKey.purpose == purpose)
                .order_by(GenerationChannelKey.weight.desc(), GenerationChannelKey.created_at.asc())
            )
        ).all()
    )
    settings_row = await session.get(GenerationChannelSettings, purpose)
    by_chan: dict[str, list[GenerationChannelKey]] = {}
    for k in keys:
        by_chan.setdefault(k.channel_id, []).append(k)

    now_ms = int(time.time() * 1000)
    settings_dto = _settings_view(purpose, settings_row)
    if purpose == VISUAL_PURPOSE:
        active_keys = sum(1 for k in keys if key_available(k, settings_dto, now_ms))
        cooldown_keys = sum(1 for k in keys if k.enabled and not key_available(k, settings_dto, now_ms))
    else:
        # Keep the legacy text/image admin counters; dispatch uses its own stricter checks.
        cooldown_keys = sum(
            1 for k in keys if k.enabled and k.status == "cooldown" and (k.cooldown_until or 0) > now_ms
        )
        active_keys = sum(1 for k in keys if k.enabled) - cooldown_keys
    disabled_keys = sum(1 for k in keys if not k.enabled)
    revision = ":".join([settings_dto["revision"], *(c.revision for c in channels)])
    if purpose == VISUAL_PURPOSE:
        config = [revision, [(c.id, c.revision) for c in channels],
                  [(k.id, key_version(k), k.enabled, k.weight) for k in keys]]
        revision = hashlib.sha256(json.dumps(config, separators=(",", ":")).encode()).hexdigest()
    return {
        "configRevision": revision,
        "channels": [_channel_view(c, by_chan.get(c.id, [])) for c in channels],
        "settings": settings_dto,
        "stats": {
            "channels": len(channels),
            "keys": len(keys),
            "activeKeys": active_keys,
            "cooldownKeys": cooldown_keys,
            "disabledKeys": disabled_keys,
        },
    }


router = APIRouter(prefix="/physicsos/model-pool/generation", tags=["generation-channels"])


def key_available(key: GenerationChannelKey, policy: dict[str, Any], now_ms: int) -> bool:
    return key.enabled and (key.status == "active" or (
        key.status == "cooldown" and policy["autoRecover"] and key.cooldown_until is not None
        and key.cooldown_until <= now_ms
    ))


@router.get("/state")
async def get_generation_state(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    async with _db_from(request).sessions() as session:
        text_state = await _purpose_state(session, "text")
        image_state = await _purpose_state(session, "image")
        visual_state = await _purpose_state(session, VISUAL_PURPOSE)
    return {
        "domain": "physicsos_generation_channels",
        "version": 0,
        "encryptionReady": _encryption_ready(request),
        "text": text_state,
        "image": image_state,
        VISUAL_PURPOSE: visual_state,
    }


@router.post("/channels", status_code=201)
async def create_generation_channel(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("GENERATION_BAD_REQUEST", 400, "请求体必须是 JSON 对象")
    purpose = str(body.get("purpose") or "")
    api_kind = str(body.get("api") or "")
    name = str(body.get("name") or "").strip()
    if purpose not in _VALID_PURPOSES or api_kind not in _VALID_APIS or not 1 <= len(name) <= 120:
        raise ApiError("GENERATION_BAD_REQUEST", 400, "通道参数无效")
    base_url = _validate_base_url(str(body.get("baseURL") or ""))
    models = body.get("models") if isinstance(body.get("models"), list) else []
    now = datetime.now(UTC)
    chan = GenerationChannel(
        id=f"gch_{secrets.token_hex(12)}",
        purpose=purpose,
        api=api_kind,
        name=name,
        base_url=base_url,
        models_json=models,
        selected_model=str(body["selectedModel"]) if body.get("selectedModel") else None,
        priority=_integer(body.get("priority", 100), 0, 1000),
        enabled=_boolean(body.get("enabled", True)),
        revision="1",
        created_at=now,
        updated_at=now,
    )
    if purpose == VISUAL_PURPOSE:
        visual_model_config(chan)
    async with _db_from(request).sessions() as session:
        async with session.begin():
            session.add(chan)
            await session.flush()
    return {"channel": _channel_view(chan, [])}


@router.patch("/channels/{channel_id}")
async def update_generation_channel(
    channel_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("GENERATION_BAD_REQUEST", 400, "请求体必须是 JSON 对象")
    async with _db_from(request).sessions() as session:
        async with session.begin():
            chan = await session.get(GenerationChannel, channel_id, with_for_update=True)
            if chan is None:
                raise ApiError("NOT_FOUND", 404, "通道不存在")
            if "purpose" in body and body["purpose"] != chan.purpose:
                raise ApiError("GENERATION_BAD_REQUEST", 400, "不能变更通道用途")
            if "api" in body:
                if body["api"] not in _VALID_APIS:
                    raise ApiError("GENERATION_BAD_REQUEST", 400, "不支持的接口类型")
                chan.api = str(body["api"])
            if "name" in body:
                name = str(body["name"]).strip()
                if not 1 <= len(name) <= 120:
                    raise ApiError("GENERATION_BAD_REQUEST", 400, "通道名称无效")
                chan.name = name
            if "baseURL" in body:
                chan.base_url = _validate_base_url(str(body["baseURL"]))
            if "models" in body and isinstance(body["models"], list):
                chan.models_json = body["models"]
            if "selectedModel" in body:
                chan.selected_model = str(body["selectedModel"]) if body["selectedModel"] else None
            if "priority" in body:
                chan.priority = _integer(body["priority"], 0, 1000)
            if "enabled" in body:
                chan.enabled = _boolean(body["enabled"])
            if chan.purpose == VISUAL_PURPOSE:
                visual_model_config(chan)
            chan.revision = str(int(chan.revision) + 1) if chan.revision.isdigit() else secrets.token_hex(4)
            chan.updated_at = datetime.now(UTC)
            keys = list(
                (
                    await session.scalars(
                        select(GenerationChannelKey).where(GenerationChannelKey.channel_id == chan.id)
                    )
                ).all()
            )
            await session.flush()
            return {"channel": _channel_view(chan, keys)}


@router.delete("/channels/{channel_id}")
async def delete_generation_channel(
    channel_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    async with _db_from(request).sessions() as session:
        async with session.begin():
            chan = await session.get(GenerationChannel, channel_id)
            if chan is None:
                raise ApiError("NOT_FOUND", 404, "通道不存在")
            await session.delete(chan)
    return {"ok": True}


@router.post("/channels/{channel_id}/keys", status_code=201)
async def add_generation_key(
    channel_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    key_bytes = _cipher_key(request)
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("key"), str) or not body["key"].strip():
        raise ApiError("GENERATION_BAD_REQUEST", 400, "缺少有效密钥")
    raw_key = body["key"].strip()
    now = datetime.now(UTC)
    async with _db_from(request).sessions() as session:
        async with session.begin():
            chan = await session.get(GenerationChannel, channel_id)
            if chan is None:
                raise ApiError("NOT_FOUND", 404, "通道不存在")
            key_id = f"gkey_{secrets.token_hex(12)}"
            sealed = _seal_key(key_bytes, chan, key_id, 1, raw_key)
            row = GenerationChannelKey(
                id=key_id,
                channel_id=chan.id,
                purpose=chan.purpose,
                label=str(body.get("label") or "default").strip()[:120] or "default",
                key_tail=sealed["tail"],
                sealed_secret_json=sealed,
                enabled=_boolean(body.get("enabled", True)),
                weight=_integer(body.get("weight", 100), 1, 1000),
                status="active",
                created_at=now,
                updated_at=now,
            )
            session.add(row)
            await session.flush()
            return {"key": _key_view(row)}


@router.patch("/keys/{key_id}")
async def update_generation_key(
    key_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("GENERATION_BAD_REQUEST", 400, "请求体无效")
    async with _db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(GenerationChannelKey, key_id, with_for_update=True)
            if row is None:
                raise ApiError("NOT_FOUND", 404, "密钥不存在")
            if "key" in body:
                chan = await session.get(GenerationChannel, row.channel_id)
                if chan is None or row.purpose != chan.purpose or not isinstance(body["key"], str):
                    raise ApiError("GENERATION_BAD_REQUEST", 400, "密钥绑定无效")
                sealed = _seal_key(
                    _cipher_key(request), chan, row.id, key_version(row) + 1, body["key"].strip(),
                )
                row.sealed_secret_json = sealed
                row.key_tail = sealed["tail"]
                if row.purpose == VISUAL_PURPOSE:
                    row.status, row.cooldown_until, row.cooldown_reason = "active", None, None
            if "label" in body:
                row.label = str(body["label"]).strip()[:120] or row.label
            if "weight" in body:
                row.weight = _integer(body["weight"], 1, 1000)
            if "enabled" in body:
                row.enabled = _boolean(body["enabled"])
            row.updated_at = datetime.now(UTC)
            await session.flush()
            return {"key": _key_view(row)}


@router.delete("/keys/{key_id}")
async def delete_generation_key(
    key_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    async with _db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(GenerationChannelKey, key_id)
            if row is None:
                raise ApiError("NOT_FOUND", 404, "密钥不存在")
            await session.delete(row)
    return {"ok": True}


@router.post("/keys/{key_id}/reset")
async def reset_generation_key(
    key_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    async with _db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(GenerationChannelKey, key_id, with_for_update=True)
            if row is None:
                raise ApiError("NOT_FOUND", 404, "密钥不存在")
            row.status = "active"
            row.cooldown_until = None
            row.cooldown_reason = None
            if row.purpose == VISUAL_PURPOSE:
                row.sealed_secret_json = {**row.sealed_secret_json, "strikes": 0}
            row.updated_at = datetime.now(UTC)
            await session.flush()
            return {"key": _key_view(row)}


@router.post("/channels/{channel_id}/models")
async def discover_generation_models(
    channel_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    key_bytes = _cipher_key(request)
    body = await request.json() if (await request.body()) else {}
    requested_key_id = body.get("keyId") if isinstance(body, dict) else None

    async with _db_from(request).sessions() as session:
        chan = await session.get(GenerationChannel, channel_id)
        if chan is None:
            raise ApiError("NOT_FOUND", 404, "通道不存在")
        if chan.purpose == VISUAL_PURPOSE:
            visual_model_config(chan)
        else:
            # Persisted legacy URLs were accepted under weaker validation.
            _validate_base_url(chan.base_url)
        keys = list(
            (
                await session.scalars(
                    select(GenerationChannelKey).where(
                        GenerationChannelKey.channel_id == chan.id,
                        GenerationChannelKey.purpose == chan.purpose,
                        GenerationChannelKey.enabled.is_(True),
                    ).order_by(GenerationChannelKey.weight.desc(), GenerationChannelKey.id)
                )
            ).all()
        )
    chosen = (
        next((k for k in keys if k.id == requested_key_id), None)
        if requested_key_id
        else next(iter(keys), None)
    )
    if chosen is None:
        raise ApiError("NO_ACTIVE_KEY", 400, "该通道尚未配置可用密钥")
    try:
        plaintext = open_channel_key(key_bytes, chan, chosen)
    except CryptoError as exc:
        raise ApiError(exc.code, 503, str(exc)) from exc

    url = f"{normalize_openai_base_url(chan.base_url)}/models"
    try:
        async with httpx.AsyncClient(timeout=15.0, trust_env=False) as client:
            resp = await client.get(
                url,
                headers={"Authorization": f"Bearer {plaintext}", "User-Agent": "OpenAI/Node 5.0.0"},
            )
    except httpx.HTTPError as exc:
        raise ApiError("UPSTREAM_UNREACHABLE", 502, "无法连接上游模型目录") from exc
    if resp.status_code != 200:
        raise ApiError("UPSTREAM_ERROR", 502, f"上游返回 HTTP {resp.status_code}")
    payload = resp.json()
    raw_items = payload.get("data") if isinstance(payload, dict) else []
    models = sorted(
        {
            str(item["id"]).strip()
            for item in (raw_items if isinstance(raw_items, list) else [])
            if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip()
        }
    )
    return {
        "channelId": chan.id,
        "purpose": chan.purpose,
        "keyId": chosen.id,
        "models": models,
        "suggestedModels": models[:12],
    }


@router.post("/channels/{channel_id}/probe")
async def probe_visual_channel(
    channel_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    from physicsos_api.generation.visual_author import probe_author

    _require_super_admin(actor)
    body = await request.json() if await request.body() else {}
    if (not isinstance(body, dict) or set(body) - {"keyId"} or ("keyId" in body
            and (not isinstance(body["keyId"], str) or not 1 <= len(body["keyId"]) <= 100))):
        raise ApiError("GENERATION_BAD_REQUEST", 400, "探针仅接受可选的本通道密钥 ID")
    return await probe_author(
        _db_from(request), request.app.state.settings, channel_id, body.get("keyId"), actor
    )


@router.patch("/settings/{purpose}")
async def update_generation_settings(
    purpose: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    if purpose not in _VALID_PURPOSES:
        raise ApiError("GENERATION_BAD_REQUEST", 400, "未知通道用途")
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("GENERATION_BAD_REQUEST", 400, "请求体无效")
    async with _db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(GenerationChannelSettings, purpose, with_for_update=True)
            if row is None:
                row = GenerationChannelSettings(purpose=purpose, revision="1")
                session.add(row)
                await session.flush()
            int_fields = {
                "retryCount": ("retry_count", 0, 5),
                "failureThreshold": ("failure_threshold", 1, 20),
                "cooldownBaseMs": ("cooldown_base_ms", 1_000, 3_600_000),
                "cooldownMaxMs": ("cooldown_max_ms", 1_000, 86_400_000),
                "requestBudgetMs": ("request_budget_ms", 5_000, 600_000),
                "attemptTimeoutMs": ("attempt_timeout_ms", 2_000, 300_000),
                "headersTimeoutMs": ("headers_timeout_ms", 1_000, 120_000),
            }
            for wire, (attr, lo, hi) in int_fields.items():
                if wire in body:
                    setattr(row, attr, _integer(body[wire], lo, hi))
            if "autoRecover" in body:
                row.auto_recover = _boolean(body["autoRecover"])
            if (row.cooldown_base_ms > row.cooldown_max_ms or row.headers_timeout_ms > row.attempt_timeout_ms
                    or row.attempt_timeout_ms > row.request_budget_ms):
                raise ApiError("GENERATION_BAD_REQUEST", 400, "请检查超时预算与冷却上限")
            row.revision = str(int(row.revision) + 1) if row.revision.isdigit() else secrets.token_hex(4)
            row.updated_at = datetime.now(UTC)
            await session.flush()
            return {"settings": _settings_view(purpose, row)}
