from __future__ import annotations

import hashlib
import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Protocol, get_args
from urllib.parse import urlsplit, urlunsplit

import httpx
from langchain_openai import ChatOpenAI
from openai import APIStatusError
from pydantic import SecretStr, TypeAdapter, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from physicsos_api.agent.model_metering import MeteredChatOpenAI
from physicsos_api.core.config import Settings
from physicsos_api.core.crypto import CryptoError, derive_pool_cipher_key, open_pool_secret
from physicsos_api.ops.models import ModelPoolChannel, ModelPoolKey, ModelPoolSettings
from physicsos_api.schemas import (
    ModelCatalogResponse,
    ModelDescriptor,
    ModelExecutionProfile,
    ModelRouteRole,
    OpaqueId,
    ReasoningEffort,
)

logger = logging.getLogger("physicsos.agent.models")
_UPSTREAM_USER_AGENT = "OpenAI/Node 5.0.0"
_EFFORTS = get_args(ReasoningEffort)
_ROLES = get_args(ModelRouteRole)
_TASKS = {"general", "concept", "quantitative", "complex", "retrieval", "action"}
_MODEL_IDS = TypeAdapter(list[OpaqueId])
_STATIC_CATALOG = TypeAdapter(list[ModelDescriptor])
_UNKNOWN = ModelExecutionProfile()
_METADATA_FIELDS = (
    "modelId",
    "provider",
    "routeVersion",
    "tariffVersion",
    "requestedEffort",
    "effectiveEffort",
    "effortStatus",
    "contextWindowTokens",
    "maxOutputTokens",
)


def normalize_openai_base_url(base_url: str) -> str:
    """Origin-only URLs default to /v1; credentials never belong in this setting."""
    parsed = urlsplit(base_url.strip())
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("invalid credential-free model endpoint")
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path.rstrip("/") or "/v1", "", ""))


def is_explicit_provider_rejection(error: BaseException) -> bool:
    """Only an actual auth/rate-limit HTTP rejection permits trying another authorized binding."""
    return isinstance(error, (APIStatusError, httpx.HTTPStatusError)) and error.response.status_code in {
        401,
        403,
        429,
    }


def candidate_metadata(base_model: Any) -> dict[str, Any]:
    """Read before bind_tools; never serialize a LangChain client, headers or its arbitrary metadata."""
    meta = getattr(base_model, "metadata", None)
    profile = meta.get("physicsos_route") if isinstance(meta, dict) else None
    return {key: profile.get(key) for key in _METADATA_FIELDS} if isinstance(profile, dict) else {}


def _digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


@dataclass(frozen=True, slots=True)
class PoolRoute:
    channel_id: str
    channel_name: str
    base_url: str = field(repr=False)
    api_key: str = field(repr=False)
    models: tuple[str, ...]
    context_windows: dict[str, int]
    priority: int
    weight: int
    key_id: str = ""
    key_version: int = 1
    revision: int | str = 1
    role: str = "main"
    profiles: dict[str, ModelExecutionProfile] = field(default_factory=dict)
    health_epoch: str | None = None

    def version(self, model: str) -> str:
        # No plaintext, ciphertext, key tail, Authorization headers, or endpoint is used as key identity.
        return _digest([self.role, self.channel_id, self.revision, self.key_id, self.key_version, model])

    def health_key(self, model: str) -> str:
        version = self.version(model)
        # Admin edits and reset invalidate local cooldowns across API/worker refreshes without
        # changing the metered binding version. An in-flight attempt keeps its old health key.
        return _digest([version, self.health_epoch]) if self.health_epoch is not None else version


class ChatModels(Protocol):
    def get_chat_model(self, model_id: str | None = None) -> Any: ...

    def list_models(self) -> ModelCatalogResponse: ...


class NoEligibleChatRoute(ValueError):
    """Valid requirements did not match an authorized binding; nothing was sent."""


class ModelGateway:
    def __init__(self, settings: Settings, *, http_async_client: httpx.AsyncClient | None = None) -> None:
        self._settings = settings
        self._models: dict[tuple[str, str | None], ChatOpenAI] = {}
        self._pool_routes: list[PoolRoute] = []
        self._native = False
        self._retry_count = 2
        self._route_cooldown_until: dict[str, float] = {}
        self._route_fail_streak: dict[str, int] = {}
        self._route_last_ok: dict[str, float] = {}
        self._static_catalog = self._parse_catalog(settings)
        self._catalog = self._static_main_catalog()
        if http_async_client is not None and http_async_client.follow_redirects:
            raise ValueError("model POST redirects must be disabled")
        self._http_async_client = http_async_client
        self._owns_async_client = http_async_client is None
        self._http_client: httpx.Client | None = None

    async def aclose(self) -> None:
        if self._owns_async_client and self._http_async_client is not None:
            await self._http_async_client.aclose()
            self._http_async_client = None
        if self._http_client is not None:
            self._http_client.close()
            self._http_client = None
        self._models.clear()

    @staticmethod
    def _parse_catalog(settings: Settings) -> ModelCatalogResponse:
        if settings.model_catalog_json is None:
            items = [ModelDescriptor(id=settings.model_name, name=settings.model_name)]
        else:
            try:
                items = _STATIC_CATALOG.validate_json(settings.model_catalog_json, strict=True)
                if len({item.id for item in items}) != len(items):
                    raise ValueError
            except (ValueError, ValidationError):
                # Do not log the config (or a validation exception containing the config).
                raise ValueError("invalid or duplicate entry in MODEL_CATALOG_JSON") from None
        default = next((item.id for item in items if item.id == settings.model_name), None)
        return ModelCatalogResponse(models=items, default_model=default or (items[0].id if items else None))

    def _static_main_catalog(self) -> ModelCatalogResponse:
        if self._settings.model_route_role != "main":
            return ModelCatalogResponse(models=[])
        return self._static_catalog

    def _static_routes(self) -> list[PoolRoute]:
        base = self._settings.model_base_url
        if not base or not self._static_catalog.models:
            return []
        key = self._settings.resolved_model_api_key()
        if not key:
            return []
        items = self._static_catalog.models
        profiles = {
            i.id: ModelExecutionProfile.model_validate(
                i.model_dump(
                    exclude_unset=True,
                    exclude={"id", "name", "context_window_tokens"},
                )
            )
            for i in items
        }
        windows = {i.id: i.context_window_tokens for i in items if i.context_window_tokens is not None}
        # A static operator bumps MODEL_KEY_VERSION when rotating a key. Public route declarations also
        # have their own revision; we never fingerprint the secret (even when a file is mounted).
        revision = _digest(
            [normalize_openai_base_url(base), self._static_catalog.model_dump(exclude_unset=True)]
        )
        return [
            PoolRoute(
                "static",
                "static",
                normalize_openai_base_url(base),
                key,
                tuple(profiles),
                windows,
                100,
                1,
                self._settings.model_key_id,
                self._settings.model_key_version,
                revision,
                self._settings.model_route_role,
                profiles,
            )
        ]

    @staticmethod
    def _native_route(
        chan: ModelPoolChannel, key: ModelPoolKey, material: bytes, now_ms: int
    ) -> PoolRoute | None:
        if (
            not chan.enabled
            or chan.route_role not in _ROLES
            or not key.enabled
            or key.channel_id != chan.id
            or key.status not in {"active", "cooldown"}
            or key.key_version < 1
            or chan.revision < 1
            or (key.status == "cooldown" and (key.cooldown_until is None or key.cooldown_until > now_ms))
        ):
            return None
        try:
            models = _MODEL_IDS.validate_python(chan.models_json, strict=True)
            if not models or len(models) != len(set(models)):
                return None
            if not isinstance(chan.model_profiles_json, dict) or chan.model_profiles_json.keys() - set(
                models
            ):
                return None
            profiles = {
                m: ModelExecutionProfile.model_validate(p, strict=True)
                for m, p in chan.model_profiles_json.items()
            }
            windows = chan.context_windows_json
            if not isinstance(windows, dict) or any(
                m not in models or type(n) is not int or not 8_192 <= n <= 4_000_000
                for m, n in windows.items()
            ):
                return None
            return PoolRoute(
                chan.id,
                chan.name,
                normalize_openai_base_url(chan.base_url),
                open_pool_secret(material, key.sealed_secret_json),
                tuple(models),
                windows,
                chan.priority,
                key.weight,
                key.id,
                key.key_version,
                chan.revision,
                chan.route_role,
                profiles,
                health_epoch=key.updated_at.isoformat() if key.updated_at is not None else None,
            )
        except (ValueError, TypeError):
            # An invalid, undecryptable or corrupt binding is never an invitation to use a different key.
            return None

    def _native_catalog(self) -> ModelCatalogResponse:
        groups: dict[str, list[PoolRoute]] = {}
        for route in self._pool_routes:
            if route.role == "main":
                for mid in route.models:
                    groups.setdefault(mid, []).append(route)
        items: list[ModelDescriptor] = []
        for mid, routes in groups.items():
            profiles = [r.profiles.get(mid, _UNKNOWN) for r in routes]
            first = profiles[0]
            # Tool/vision availability is independent; selection must check all required capabilities
            # on the same binding. Window and execution grade remain conservative across bindings.
            maps = [p.reasoning_effort_map for p in profiles]
            shared_map = (
                None
                if any(m is None for m in maps)
                else {k: v for k, v in (maps[0] or {}).items() if all(m and m.get(k) == v for m in maps)}
            )
            items.append(
                ModelDescriptor(
                    id=mid,
                    name=mid,
                    provider=first.provider
                    if first.provider and all(p.provider == first.provider for p in profiles)
                    else "physicsos",
                    supports_vision=any(p.supports_vision for p in profiles),
                    supports_tools=any(p.supports_tools for p in profiles),
                    stream_usage=all(p.stream_usage for p in profiles),
                    reasoning_effort_map=shared_map,
                    quality_tier=first.quality_tier
                    if all(p.quality_tier == first.quality_tier for p in profiles)
                    else None,
                    latency_tier=first.latency_tier
                    if all(p.latency_tier == first.latency_tier for p in profiles)
                    else None,
                    tariff_version=first.tariff_version
                    if all(p.tariff_version == first.tariff_version for p in profiles)
                    else None,
                    context_window_tokens=min(r.context_windows[mid] for r in routes)
                    if all(mid in r.context_windows for r in routes)
                    else None,
                )
            )
        default = (
            self._settings.model_name if self._settings.model_name in groups else next(iter(groups), None)
        )
        return ModelCatalogResponse(models=items, default_model=default)

    async def refresh_from_pool(self, database: Any = None) -> int:
        """A configured native pool stays authoritative even if every key is disabled or cooling."""
        if database is None and not (self._settings.database_url or self._settings.database_url_file):
            return 0
        owned_engine = None
        native, routes, retries = True, [], 2
        try:
            if database is None:
                owned_engine = create_async_engine(self._settings.resolved_database_url(), pool_pre_ping=True)
                sessions = async_sessionmaker(owned_engine, expire_on_commit=False)
            else:
                sessions = database.sessions
            async with sessions() as session:
                rows = (
                    await session.execute(
                        select(ModelPoolChannel, ModelPoolKey).outerjoin(
                            ModelPoolKey,
                            ModelPoolKey.channel_id == ModelPoolChannel.id,
                        )
                    )
                ).all()
                native = bool(rows)
                policy = await session.get(ModelPoolSettings, "settings")
                if policy is not None:
                    retries = max(0, min(10, policy.retry_count))
            secret = self._settings.resolved_model_pool_secret() if native else None
            if secret:
                material = derive_pool_cipher_key(secret)
                now = int(time.time() * 1000)
                for chan, key in rows:
                    if key and (route := self._native_route(chan, key, material, now)):
                        routes.append(route)
        except (CryptoError, ValueError) as error:
            logger.warning("Native model credentials unavailable (%s)", type(error).__name__)
        except Exception as error:
            native, routes = True, []  # An unreadable allowlist is not an empty allowlist.
            logger.warning("Native model pool unavailable (%s)", type(error).__name__)
        finally:
            if owned_engine is not None:
                await owned_engine.dispose()
        self._native = native
        self._pool_routes = sorted(routes, key=lambda r: (r.priority, -r.weight, r.channel_id, r.key_id))
        self._retry_count = retries
        self._catalog = self._native_catalog() if native else self._static_main_catalog()
        self._models.clear()
        return len(routes)

    @property
    def configured(self) -> bool:
        if self._native or self._pool_routes:
            return any(r.role == "main" for r in self._pool_routes)
        return bool(
            self._catalog.models and self._settings.model_base_url and self._settings.resolved_model_api_key()
        )

    def list_models(self) -> ModelCatalogResponse:
        return self._catalog

    @property
    def retry_count(self) -> int:
        return self._retry_count

    def context_window_tokens(self, model_id: str | None) -> int | None:
        target = self.resolve_model_id(model_id)
        return next((m.context_window_tokens for m in self._catalog.models if m.id == target), None)

    @staticmethod
    def _public_search_routes(
        routes: list[PoolRoute], target: str, effort: ReasoningEffort | None,
    ) -> list[PoolRoute]:
        # A text-only sibling must neither supply nor invalidate a tool binding's capacity.
        eligible = []
        for route in routes:
            profile = route.profiles.get(target, _UNKNOWN)
            if (
                route.role == "main"
                and route.key_id
                and target in route.models
                and route.context_windows.get(target, 0) >= 8_192
                and profile.supports_tools
                and (effort is None or (profile.reasoning_effort_map or {}).get(effort))
            ):
                eligible.append(route)
        return eligible

    def public_search_context_window(
        self, model_id: str | None, *, reasoning_effort: ReasoningEffort | None,
        requested_window: int | None = None,
    ) -> int | None:
        target = self.resolve_model_id(model_id)
        if target is None:
            return None
        routes = self._pool_routes if self._native or self._pool_routes else self._static_routes()
        return min(
            (
                route.context_windows[target] for route in self._public_search_routes(routes, target, reasoning_effort)
                if requested_window is None or route.context_windows[target] >= requested_window
            ),
            default=None,
        )

    def resolve_model_id(self, requested: str | None) -> str | None:
        # Never replace an explicit (including stale) choice. Admission/selection can reject it.
        return self._catalog.default_model if requested is None else requested

    def mark_route_failed(self, route_key: str, cooldown_seconds: float = 300.0) -> None:
        streak = min(8, self._route_fail_streak.get(route_key, 0) + 1)
        self._route_fail_streak[route_key] = streak
        self._route_last_ok.pop(route_key, None)
        self._route_cooldown_until[route_key] = time.monotonic() + min(
            1800, cooldown_seconds * 3 ** (streak - 1)
        )

    def mark_route_succeeded(self, route_key: str) -> None:
        self._route_cooldown_until.pop(route_key, None)
        self._route_fail_streak.pop(route_key, None)
        self._route_last_ok[route_key] = time.monotonic()

    def _route_health_rank(self, route_key: str, now: float) -> int:
        if self._route_cooldown_until.get(route_key, 0.0) > now:
            return 2
        return 0 if now - self._route_last_ok.get(route_key, float("-inf")) < 600.0 else 1

    def _ordered_routes_for_model(
        self,
        target: str,
        context_window_tokens: int | None = None,
        *,
        role: str = "main",
        routes: list[PoolRoute] | None = None,
        check_catalog_window: bool = True,
    ) -> list[tuple[str, PoolRoute]]:
        # First item identifies the channel/model group, NOT the actual per-key attempt version.
        if check_catalog_window and role == "main" and context_window_tokens is not None:
            capacity = self.context_window_tokens(target)
            if capacity is None or context_window_tokens > capacity:
                return []
        if routes is None:
            routes = self._pool_routes if self._native or self._pool_routes else self._static_routes()
        return [
            (f"{r.channel_id}:{target}", r)
            for r in routes
            if r.role == role
            and target in r.models
            and (context_window_tokens is None or r.context_windows.get(target, 0) >= context_window_tokens)
        ]

    def _build_client(
        self,
        route: PoolRoute,
        target: str,
        reasoning_effort: ReasoningEffort | None,
    ) -> ChatOpenAI:
        version = route.version(target)
        cache_key = (version, reasoning_effort)
        if cached := self._models.get(cache_key):
            return cached
        p = route.profiles.get(target, _UNKNOWN)
        wire = (p.reasoning_effort_map or {}).get(reasoning_effort) if reasoning_effort else None
        status = (
            "not_requested"
            if reasoning_effort is None
            else "applied"
            if wire
            else "unknown"
            if p.reasoning_effort_map is None
            else "unsupported"
        )
        if self._http_async_client is None:
            self._http_async_client = httpx.AsyncClient(follow_redirects=False, trust_env=False)
        if self._http_client is None:
            self._http_client = httpx.Client(follow_redirects=False, trust_env=False)
        route_window = route.context_windows.get(target)
        max_output = self._settings.agent_max_output_tokens
        if isinstance(route_window, int) and route_window >= 32_768 and reasoning_effort is not None:
            max_output = max(
                max_output,
                16_384 if reasoning_effort in {"high", "extra_high"} else 8_192,
            )
        client = MeteredChatOpenAI.model_validate(
            {
                "base_url": route.base_url,
                "api_key": SecretStr(route.api_key),
                "model": target,
                "http_client": self._http_client,
                "http_async_client": self._http_async_client,
                "timeout": httpx.Timeout(
                    connect=min(8.0, self._settings.request_timeout_seconds),
                    # Wait for a reasoning stream without extending the deadline of the run.
                    read=max(45 if route.role == "main" else 25, self._settings.request_timeout_seconds),
                    write=10.0,
                    pool=8.0,
                ),
                "max_retries": 0,
                "max_completion_tokens": max_output,
                "streaming": True,
                "stream_usage": p.stream_usage,
                "use_responses_api": False,
                **({"reasoning_effort": wire} if wire is not None else {}),
                "default_headers": {"User-Agent": _UPSTREAM_USER_AGENT},
                "metadata": {
                    "physicsos_route": {
                        "modelId": target,
                        "provider": p.provider,
                        "routeVersion": version,
                        "tariffVersion": p.tariff_version,
                        "requestedEffort": reasoning_effort,
                        "effectiveEffort": wire,
                        "effortStatus": status,
                        "contextWindowTokens": route.context_windows.get(target),
                    }
                },
            }
        )
        self._models[cache_key] = client
        return client

    def get_candidate_models(
        self,
        model_id: str | None = None,
        context_window_tokens: int | None = None,
        *,
        reasoning_effort: ReasoningEffort | None = None,
        requires_vision: bool = False,
        requires_tools: bool = False,
        task_class: str = "general",
        latency_preference: str = "balanced",
        role: str = "main",
        public_search: bool = False,
    ) -> list[tuple[str, str, ChatOpenAI]]:
        if (
            role not in _ROLES
            or task_class not in _TASKS
            or latency_preference not in {"fast", "balanced", "quality"}
            or (reasoning_effort is not None and reasoning_effort not in _EFFORTS)
            or type(requires_vision) is not bool
            or type(requires_tools) is not bool
            or (public_search and role != "main")
            or (
                context_window_tokens is not None
                and (type(context_window_tokens) is not int or not 1 <= context_window_tokens <= 4_000_000)
            )
        ):
            raise ValueError("invalid chat route requirements")
        routes = self._pool_routes if self._native or self._pool_routes else self._static_routes()
        targets = (
            [model_id]
            if model_id is not None
            else list(dict.fromkeys(m for r in routes if r.role == role for m in r.models))
        )
        options: list[tuple[tuple[Any, ...], str, PoolRoute, ModelExecutionProfile]] = []
        now = time.monotonic()
        for target in targets:
            allowed = self._public_search_routes(routes, target, reasoning_effort) if public_search else routes
            for _, route in self._ordered_routes_for_model(
                target, context_window_tokens, role=role, routes=allowed, check_catalog_window=not public_search,
            ):
                profile = route.profiles.get(target, _UNKNOWN)
                if (
                    not route.key_id
                    or (requires_vision and not profile.supports_vision)
                    or (requires_tools and not profile.supports_tools)
                ):
                    continue
                fast = latency_preference == "fast" or (
                    latency_preference == "balanced" and task_class == "concept"
                )
                quality = latency_preference == "quality" or task_class in {"complex", "quantitative"}
                health = self._route_health_rank(route.health_key(target), now)
                rank = (
                    health == 2,  # Local cooldown demotes a route, unlike a persisted pool cooldown.
                    fast and profile.latency_tier != "fast",
                    quality and profile.quality_tier != "high",
                    reasoning_effort is not None
                    and reasoning_effort not in (profile.reasoning_effort_map or {}),
                    target != self._settings.model_name,
                    health,
                    route.priority,
                    -route.weight,
                    route.channel_id,
                    route.key_id,
                    target,
                )
                options.append((rank, target, route, profile))
        if not options:
            raise NoEligibleChatRoute(
                "no eligible chat route for the selected model, role, capabilities and context"
            )
        options.sort(key=lambda o: o[0])
        _, selected, _, first = options[0]

        # A rejection can switch authorized bindings, not models or execution grades. A different grade
        # requires a new selection; it must never be hidden in a retry of this attempt.
        def compatible(p: ModelExecutionProfile) -> bool:
            if p.quality_tier != first.quality_tier or p.latency_tier != first.latency_tier:
                return False
            if reasoning_effort is None:
                return True
            return (p.reasoning_effort_map is None) == (first.reasoning_effort_map is None) and (
                p.reasoning_effort_map or {}
            ).get(reasoning_effort) == (first.reasoning_effort_map or {}).get(reasoning_effort)

        eligible = [route for _, target, route, p in options if target == selected and compatible(p)]
        return [
            (r.health_key(selected), r.channel_id, self._build_client(r, selected, reasoning_effort))
            for r in eligible[: 1 + self._retry_count]
        ]

    def get_chat_model(self, model_id: str | None = None) -> ChatOpenAI:
        return self.get_candidate_models(model_id)[0][2]
