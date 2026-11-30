from __future__ import annotations

import secrets
import time
from datetime import UTC, datetime
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Depends, Request
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent.models import normalize_openai_base_url
from physicsos_api.core.crypto import (
    CryptoError,
    derive_pool_cipher_key,
    open_pool_secret,
    seal_pool_secret,
)
from physicsos_api.core.errors import ApiError
from physicsos_api.identity.provider import current_actor
from physicsos_api.ops.models import (
    ModelPoolAudit,
    ModelPoolChannel,
    ModelPoolKey,
    ModelPoolSettings,
)
from physicsos_api.schemas import Actor, ModelExecutionProfile, ModelRouteRole, OpaqueId
from physicsos_api.teaching.common import db_from, iso_opt, iso_utc

router = APIRouter(prefix="/physicsos/model-pool", tags=["model-pool"])


def _require_super_admin(actor: Actor) -> None:
    if actor.role != "SUPER_ADMIN":
        raise ApiError("FORBIDDEN", 403, "仅平台超级管理员可管理模型池")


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


def _validate_base_url(raw: str) -> str:
    try:
        normalize_openai_base_url(raw)
    except ValueError:
        raise ApiError("BAD_REQUEST", 400, "baseURL 必须是无凭据、无查询参数的 HTTP(S) 地址") from None
    return raw.strip().rstrip("/")


_CHANNEL_FIELDS = {"name", "baseURL", "models", "contextWindows", "modelProfiles", "routeRole", "priority", "enabled"}
_MODELS = TypeAdapter(list[OpaqueId])
_PROFILES = TypeAdapter(dict[OpaqueId, ModelExecutionProfile])
_ROLE = TypeAdapter(ModelRouteRole)


def _validate_models(raw: Any) -> list[str]:
    try:
        models = _MODELS.validate_python(raw, strict=True)
        if len(models) > 256 or len(set(models)) != len(models):
            raise ValueError
        return models
    except ValueError:
        raise ApiError("BAD_REQUEST", 400, "models 必须是已声明的、不重复的模型 ID 数组（最多 256 项）") from None


def _validate_profiles(raw: Any, models: list[str]) -> dict[str, Any]:
    if not isinstance(raw, dict) or raw.keys() - set(models):
        raise ApiError("BAD_REQUEST", 400, "modelProfiles 只能引用当前通道已声明的模型")
    try:
        profiles = _PROFILES.validate_python(raw, strict=True)
    except ValidationError as exc:
        # Do not echo an arbitrary submitted key/value into the API response or logs.
        raise ApiError("BAD_REQUEST", 400, "模型能力、effort 映射或路由配置无效，请检查字段和类型") from None
    return {m: p.model_dump(by_alias=True, exclude_unset=True) for m, p in profiles.items()}


def _channel_body(body: Any) -> dict[str, Any]:
    if not isinstance(body, dict) or body.keys() - _CHANNEL_FIELDS:
        raise ApiError("BAD_REQUEST", 400, "模型通道配置包含未知字段或不是 JSON 对象")
    if "routeRole" in body:
        try:
            _ROLE.validate_python(body["routeRole"], strict=True)
        except ValidationError:
            raise ApiError("BAD_REQUEST", 400, "聊天通道的 routeRole 只能是 main 或 specialist") from None
    if "priority" in body and (type(body["priority"]) is not int or not 1 <= body["priority"] <= 1000):
        raise ApiError("BAD_REQUEST", 400, "优先级必须是 1 到 1000 之间的整数")
    if "enabled" in body and type(body["enabled"]) is not bool:
        raise ApiError("BAD_REQUEST", 400, "enabled 必须为布尔值")
    if "name" in body and (not isinstance(body["name"], str) or not 1 <= len(body["name"].strip()) <= 120):
        raise ApiError("BAD_REQUEST", 400, "通道名称不能为空或超过 120 字符")
    return body


def _validate_context_windows(raw: Any, models: list[str]) -> dict[str, int]:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise ApiError("BAD_REQUEST", 400, "contextWindows 必须是模型 ID 到 token 上限的对象")
    result: dict[str, int] = {}
    for model_id, tokens in raw.items():
        if model_id not in models:
            raise ApiError("BAD_REQUEST", 400, "上下文配置只能引用当前通道已启用的模型")
        if isinstance(tokens, bool) or not isinstance(tokens, int) or not 8_192 <= tokens <= 4_000_000:
            raise ApiError("BAD_REQUEST", 400, "模型 context window 必须在 8192 到 4000000 tokens 之间")
        result[model_id] = tokens
    return result


def _key_view(row: ModelPoolKey) -> dict[str, Any]:
    req_c = int(row.request_count)
    fail_c = int(row.failure_count)
    return {
        "id": row.id,
        "channelId": row.channel_id,
        "label": row.label,
        "keyTail": row.key_tail,
        "enabled": row.enabled,
        "weight": row.weight,
        "keyVersion": row.key_version,
        "status": row.status,
        "failCount": row.fail_count,
        "cooldownUntil": row.cooldown_until,
        "lastError": row.last_error,
        "lastUsedAt": iso_opt(row.last_used_at),
        "requestCount": req_c,
        "failureCount": fail_c,
        "failureRate": round(fail_c / req_c, 4) if req_c > 0 else 0.0,
        "updatedAt": iso_utc(row.updated_at),
        "updatedBy": row.updated_by,
    }


def _channel_view(chan: ModelPoolChannel, keys: list[ModelPoolKey]) -> dict[str, Any]:
    return {
        "id": chan.id,
        "name": chan.name,
        "baseURL": chan.base_url,
        "models": list(chan.models_json or []),
        "contextWindows": dict(chan.context_windows_json or {}),
        "modelProfiles": dict(chan.model_profiles_json or {}),
        "routeRole": chan.route_role,
        "revision": chan.revision,
        "priority": chan.priority,
        "enabled": chan.enabled,
        "updatedAt": iso_utc(chan.updated_at),
        "updatedBy": chan.updated_by,
        "keys": [_key_view(k) for k in keys],
    }


def _settings_view(row: ModelPoolSettings | None) -> dict[str, Any]:
    if row is None:
        return {
            "id": "settings",
            "retryCount": 2,
            "failureThreshold": 3,
            "cooldownBaseMs": 30_000,
            "cooldownMaxMs": 600_000,
            "autoRecover": True,
            "updatedAt": iso_utc(datetime.now(UTC)),
            "updatedBy": "system",
        }
    return {
        "id": "settings",
        "retryCount": row.retry_count,
        "failureThreshold": row.failure_threshold,
        "cooldownBaseMs": row.cooldown_base_ms,
        "cooldownMaxMs": row.cooldown_max_ms,
        "autoRecover": row.auto_recover,
        "updatedAt": iso_utc(row.updated_at),
        "updatedBy": row.updated_by,
    }


async def _audit(session: AsyncSession, actor: Actor, action: str, target: str, detail: list[str]) -> None:
    session.add(
        ModelPoolAudit(
            id=f"mpaud_{secrets.token_hex(8)}",
            at=datetime.now(UTC),
            actor_key=actor.owner_key,
            action=action,
            target=target,
            detail_json=detail,
        )
    )


async def _refresh_gateway(request: Request) -> None:
    gw = getattr(request.app.state, "model_gateway", None)
    if gw is not None and hasattr(gw, "refresh_from_pool"):
        try:
            await gw.refresh_from_pool(database=db_from(request))
        except Exception:
            pass


@router.get("/state")
async def get_model_pool_state(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    async with db_from(request).sessions() as session:
        channels = list(
            (
                await session.scalars(
                    select(ModelPoolChannel).order_by(
                        ModelPoolChannel.priority.asc(), ModelPoolChannel.name.asc()
                    )
                )
            ).all()
        )
        keys = list((await session.scalars(select(ModelPoolKey).order_by(ModelPoolKey.weight.desc()))).all())
        settings_row = await session.get(ModelPoolSettings, "settings")
        audits = list(
            (
                await session.scalars(select(ModelPoolAudit).order_by(ModelPoolAudit.at.desc()).limit(100))
            ).all()
        )
    by_chan: dict[str, list[ModelPoolKey]] = {}
    for k in keys:
        by_chan.setdefault(k.channel_id, []).append(k)
    now_ms = int(time.time() * 1000)
    active_k = sum(
        1 for k in keys if k.enabled and (k.status != "cooldown" or (k.cooldown_until or 0) <= now_ms)
    )
    cool_k = sum(1 for k in keys if k.enabled and k.status == "cooldown" and (k.cooldown_until or 0) > now_ms)
    dis_k = sum(1 for k in keys if not k.enabled)
    return {
        "settings": _settings_view(settings_row),
        "channels": [_channel_view(c, by_chan.get(c.id, [])) for c in channels],
        "stats": {
            "channels": len(channels),
            "keys": len(keys),
            "activeKeys": active_k,
            "cooldownKeys": cool_k,
            "disabledKeys": dis_k,
        },
        "audit": [
            {
                "id": a.id,
                "at": iso_utc(a.at),
                "actorKey": a.actor_key,
                "action": a.action,
                "target": a.target,
                "detail": list(a.detail_json or []),
            }
            for a in audits
        ],
        "encryptionReady": _encryption_ready(request),
        "proxy": {"host": "python-api", "port": 8000},
    }


@router.post("/channels", status_code=201)
async def create_channel(request: Request, actor: Annotated[Actor, Depends(current_actor)]) -> dict[str, Any]:
    _require_super_admin(actor)
    body = _channel_body(await request.json())
    name = str(body.get("name") or "").strip()[:120]
    if not name:
        raise ApiError("BAD_REQUEST", 400, "通道名称不能为空")
    base_url = _validate_base_url(str(body.get("baseURL") or ""))
    models = _validate_models(body.get("models", []))
    context_windows = _validate_context_windows(body.get("contextWindows"), models)
    now = datetime.now(UTC)
    chan = ModelPoolChannel(
        id=f"ch_{secrets.token_hex(10)}",
        name=name,
        base_url=base_url,
        models_json=models,
        context_windows_json=context_windows,
        model_profiles_json=_validate_profiles(body.get("modelProfiles", {}), models),
        route_role=body.get("routeRole", "main"),
        priority=int(body.get("priority") or 100),
        enabled=bool(body.get("enabled", True)),
        updated_at=now,
        updated_by=actor.owner_key,
    )
    async with db_from(request).sessions() as session:
        async with session.begin():
            session.add(chan)
            await _audit(session, actor, "channel.create", chan.id, [f"name={name}"])
    await _refresh_gateway(request)
    return {"channel": _channel_view(chan, [])}


@router.patch("/channels/{channel_id}")
async def update_channel(
    channel_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    body = _channel_body(await request.json())
    async with db_from(request).sessions() as session:
        async with session.begin():
            chan = await session.get(ModelPoolChannel, channel_id, with_for_update=True)
            if chan is None:
                raise ApiError("NOT_FOUND", 404, "模型通道不存在")
            if body.get("routeRole", chan.route_role) != chan.route_role:
                raise ApiError("BAD_REQUEST", 400, "不能更换通道角色，请新建独立通道及凭据")
            keys = list((await session.scalars(select(ModelPoolKey).where(ModelPoolKey.channel_id == channel_id))).all())
            if "name" in body:
                chan.name = str(body["name"]).strip()[:120]
            if "baseURL" in body:
                base = _validate_base_url(str(body["baseURL"]))
                if keys and normalize_openai_base_url(base) != normalize_openai_base_url(chan.base_url):
                    raise ApiError("BAD_REQUEST", 400, "已有凭据不能转发到新地址，请新建通道或先移除旧密钥")
                chan.base_url = base
            if "models" in body:
                models = _validate_models(body["models"])
                chan.models_json = models
                chan.context_windows_json = {
                    key: value
                    for key, value in dict(chan.context_windows_json or {}).items()
                    if key in models
                }
                chan.model_profiles_json = {k: v for k, v in (chan.model_profiles_json or {}).items() if k in models}
            if "modelProfiles" in body:
                chan.model_profiles_json = _validate_profiles(body["modelProfiles"], list(chan.models_json or []))
            if "contextWindows" in body:
                chan.context_windows_json = _validate_context_windows(
                    body["contextWindows"], list(chan.models_json or [])
                )
            if "priority" in body:
                chan.priority = int(body["priority"])
            if "enabled" in body:
                chan.enabled = bool(body["enabled"])
            if session.is_modified(chan):
                chan.revision += 1
            chan.updated_at = datetime.now(UTC)
            chan.updated_by = actor.owner_key
            await _audit(session, actor, "channel.update", chan.id, list(body.keys()))
    await _refresh_gateway(request)
    return {"channel": _channel_view(chan, keys)}


@router.delete("/channels/{channel_id}")
async def delete_channel(
    channel_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, bool]:
    _require_super_admin(actor)
    async with db_from(request).sessions() as session:
        async with session.begin():
            chan = await session.get(ModelPoolChannel, channel_id)
            if chan is None:
                raise ApiError("NOT_FOUND", 404, "模型通道不存在")
            keys = list(
                (
                    await session.scalars(select(ModelPoolKey).where(ModelPoolKey.channel_id == channel_id))
                ).all()
            )
            for k in keys:
                await session.delete(k)
            await session.delete(chan)
            await _audit(session, actor, "channel.delete", channel_id, [])
    await _refresh_gateway(request)
    return {"ok": True}


@router.post("/channels/{channel_id}/keys", status_code=201)
async def add_channel_key(
    channel_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    raw_key = str(body.get("key") or "").strip()
    if len(raw_key) < 8:
        raise ApiError("BAD_REQUEST", 400, "API Key 长度过短")
    cipher_key = _cipher_key(request)
    sealed = seal_pool_secret(cipher_key, raw_key)
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            if await session.get(ModelPoolChannel, channel_id, with_for_update=True) is None:
                raise ApiError("NOT_FOUND", 404, "模型通道不存在")
            krow = ModelPoolKey(
                id=f"key_{secrets.token_hex(10)}",
                channel_id=channel_id,
                label=str(body.get("label") or "default").strip()[:120],
                key_tail=sealed["tail"],
                sealed_secret_json=sealed,
                enabled=bool(body.get("enabled", True)),
                weight=max(1, int(body.get("weight") or 100)),
                status="active",
                updated_at=now,
                updated_by=actor.owner_key,
            )
            session.add(krow)
            await _audit(
                session, actor, "key.add", krow.id, [f"channel={channel_id}", f"tail={sealed['tail']}"]
            )
    await _refresh_gateway(request)
    return {"key": _key_view(krow)}


@router.patch("/keys/{key_id}")
async def update_key(
    key_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    async with db_from(request).sessions() as session:
        async with session.begin():
            krow = await session.get(ModelPoolKey, key_id, with_for_update=True)
            if krow is None:
                raise ApiError("NOT_FOUND", 404, "API Key 不存在")
            if "label" in body:
                krow.label = str(body["label"]).strip()[:120]
            if "weight" in body:
                krow.weight = max(1, int(body["weight"]))
            if "enabled" in body:
                krow.enabled = bool(body["enabled"])
            if isinstance(body.get("key"), str) and body["key"].strip():
                if len(body["key"].strip()) < 8:
                    raise ApiError("BAD_REQUEST", 400, "API Key 长度过短")
                sealed = seal_pool_secret(_cipher_key(request), body["key"].strip())
                krow.sealed_secret_json = sealed
                krow.key_tail = sealed["tail"]
                krow.key_version += 1
                krow.status, krow.cooldown_until, krow.fail_count, krow.last_error = "active", None, 0, None
            krow.updated_at = datetime.now(UTC)
            krow.updated_by = actor.owner_key
            await _audit(session, actor, "key.update", key_id, [k for k in body if k != "key"])
    await _refresh_gateway(request)
    return {"key": _key_view(krow)}


@router.delete("/keys/{key_id}")
async def delete_key(
    key_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, bool]:
    _require_super_admin(actor)
    async with db_from(request).sessions() as session:
        async with session.begin():
            krow = await session.get(ModelPoolKey, key_id)
            if krow is None:
                raise ApiError("NOT_FOUND", 404, "API Key 不存在")
            await session.delete(krow)
            await _audit(session, actor, "key.delete", key_id, [])
    await _refresh_gateway(request)
    return {"ok": True}


@router.post("/keys/{key_id}/reset")
async def reset_key(
    key_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    async with db_from(request).sessions() as session:
        async with session.begin():
            krow = await session.get(ModelPoolKey, key_id, with_for_update=True)
            if krow is None:
                raise ApiError("NOT_FOUND", 404, "API Key 不存在")
            krow.status = "active"
            krow.fail_count = 0
            krow.cooldown_until = None
            krow.last_error = None
            # Workers use this timestamp to drop pre-reset health on their next pool refresh.
            krow.updated_at = datetime.now(UTC)
            krow.updated_by = actor.owner_key
            await _audit(session, actor, "key.reset", key_id, [])
    await _refresh_gateway(request)
    return {"key": _key_view(krow)}


@router.post("/keys/{key_id}/test")
async def test_key(
    key_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    cipher_key = _cipher_key(request)
    async with db_from(request).sessions() as session:
        krow = await session.get(ModelPoolKey, key_id)
        if krow is None:
            raise ApiError("NOT_FOUND", 404, "API Key 不存在")
        chan = await session.get(ModelPoolChannel, krow.channel_id)
        if chan is None:
            raise ApiError("NOT_FOUND", 404, "关联通道不存在")
    plaintext = open_pool_secret(cipher_key, krow.sealed_secret_json)
    url = f"{normalize_openai_base_url(chan.base_url)}/models"
    t0 = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=15.0, trust_env=False) as client:
            resp = await client.get(
                url,
                headers={"Authorization": f"Bearer {plaintext}", "User-Agent": "OpenAI/Node 5.0.0"},
            )
        ms = int((time.monotonic() - t0) * 1000)
        return {
            "ok": resp.status_code == 200,
            "status": resp.status_code,
            "latencyMs": ms,
            "message": "OK" if resp.status_code == 200 else f"HTTP {resp.status_code}",
        }
    except httpx.HTTPError as exc:
        ms = int((time.monotonic() - t0) * 1000)
        return {"ok": False, "status": 0, "latencyMs": ms, "message": str(exc)[:200]}


@router.post("/channels/{channel_id}/models")
async def list_channel_models(
    channel_id: str, request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    body = await request.json() if await request.body() else {}
    req_key_id = str(body.get("keyId") or "") if isinstance(body, dict) else ""
    cipher_key = _cipher_key(request)
    async with db_from(request).sessions() as session:
        chan = await session.get(ModelPoolChannel, channel_id)
        if chan is None:
            raise ApiError("NOT_FOUND", 404, "模型通道不存在")
        keys = list(
            (await session.scalars(select(ModelPoolKey).where(ModelPoolKey.channel_id == channel_id))).all()
        )
    chosen = next((k for k in keys if (not req_key_id or k.id == req_key_id) and k.enabled), None)
    if chosen is None:
        raise ApiError("NO_ACTIVE_KEY", 400, "通道没有可用 Key")
    plaintext = open_pool_secret(cipher_key, chosen.sealed_secret_json)
    url = f"{normalize_openai_base_url(chan.base_url)}/models"
    models: list[str] = list(chan.models_json or [])
    try:
        async with httpx.AsyncClient(timeout=15.0, trust_env=False) as client:
            resp = await client.get(
                url,
                headers={"Authorization": f"Bearer {plaintext}", "User-Agent": "OpenAI/Node 5.0.0"},
            )
        if resp.status_code == 200:
            data = resp.json()
            if isinstance(data, dict) and isinstance(data.get("data"), list):
                models = sorted({str(m["id"]) for m in data["data"] if isinstance(m, dict) and m.get("id")})
    except httpx.HTTPError:
        pass
    return {"models": models, "keyId": chosen.id}


@router.patch("/settings")
async def update_model_pool_settings(
    request: Request, actor: Annotated[Actor, Depends(current_actor)]
) -> dict[str, Any]:
    _require_super_admin(actor)
    body = await request.json()
    if not isinstance(body, dict):
        raise ApiError("BAD_REQUEST", 400, "请求必须是 JSON 对象")
    now = datetime.now(UTC)
    async with db_from(request).sessions() as session:
        async with session.begin():
            row = await session.get(ModelPoolSettings, "settings")
            if row is None:
                row = ModelPoolSettings(id="settings")
                session.add(row)
            if "retryCount" in body:
                row.retry_count = max(0, min(10, int(body["retryCount"])))
            if "failureThreshold" in body:
                row.failure_threshold = max(1, min(50, int(body["failureThreshold"])))
            if "cooldownBaseMs" in body:
                row.cooldown_base_ms = max(1000, int(body["cooldownBaseMs"]))
            if "cooldownMaxMs" in body:
                row.cooldown_max_ms = max(1000, int(body["cooldownMaxMs"]))
            if "autoRecover" in body:
                row.auto_recover = bool(body["autoRecover"])
            row.updated_at = now
            row.updated_by = actor.owner_key
            await _audit(session, actor, "settings.update", "settings", list(body.keys()))
    await _refresh_gateway(request)
    return {"settings": _settings_view(row)}
