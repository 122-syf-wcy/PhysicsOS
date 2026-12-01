from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Protocol

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.exc import SQLAlchemyError
from starlette.middleware.trustedhost import TrustedHostMiddleware

from physicsos_api.agent.models import ChatModels, ModelGateway
from physicsos_api.agent.pi_routes import router as pi_router
from physicsos_api.agent.runner import InProcessRunCoordinator
from physicsos_api.agent.search import SearxngSearchClient
from physicsos_api.agent.turn_router import TeachingFeatures
from physicsos_api.agent_os.models import ensure_agent_os_tables
from physicsos_api.agent_os.observability import ObservationRetentionLoop, ObservationWriter
from physicsos_api.agent_os.routes import router as agent_os_router
from physicsos_api.agent_os.scheduler import AutomationScheduler
from physicsos_api.api import health, knowledge
from physicsos_api.api import routes as product_routes
from physicsos_api.conversations import problem_routes
from physicsos_api.conversations.problems import configure_problem_owner_guard
from physicsos_api.conversations.pubsub import SessionEventHub
from physicsos_api.core.config import Settings, get_settings
from physicsos_api.core.db import Database
from physicsos_api.core.errors import register_error_handlers
from physicsos_api.db.repository import RunRepository
from physicsos_api.experiments import packages as experiments_packages
from physicsos_api.experiments import prompts as experiments_prompts
from physicsos_api.experiments import visual_materials as experiments_visual_materials
from physicsos_api.generation import channels as generation_channels
from physicsos_api.generation import question_code as generation_question_code
from physicsos_api.generation import visual_routes
from physicsos_api.identity import routes as identity_routes
from physicsos_api.identity.provider import NativeIdentityProvider
from physicsos_api.knowledge.retrieval import KnowledgeRetriever
from physicsos_api.ops import metrics as ops_metrics
from physicsos_api.ops import model_pool as ops_model_pool
from physicsos_api.ops import notice_website as ops_notice_website
from physicsos_api.ops import observability as ops_observability
from physicsos_api.papers import routes as papers_routes
from physicsos_api.physics.client import PhysicsRuntimeClient
from physicsos_api.schemas import Actor
from physicsos_api.teaching import canvas as teaching_canvas
from physicsos_api.teaching import courseware as teaching_courseware
from physicsos_api.teaching import learning as teaching_learning
from physicsos_api.teaching import whiteboard as teaching_whiteboard

logger = logging.getLogger("physicsos.api")


class AuthProvider(Protocol):
    async def resolve(self, request: Request) -> Actor: ...

    async def close(self) -> None: ...


class PhysicsRuntime(Protocol):
    @property
    def enabled(self) -> bool: ...

    async def capabilities(self) -> dict[str, object]: ...

    async def close(self) -> None: ...


def create_app(
    settings: Settings | None = None,
    *,
    database: Database | None = None,
    auth_provider: AuthProvider | None = None,
    physics_runtime: PhysicsRuntime | None = None,
    model_gateway: ChatModels | None = None,
    search_client: SearxngSearchClient | None = None,
) -> FastAPI:
    effective_settings = settings or get_settings()
    if database is not None and auth_provider is not None:
        configure_problem_owner_guard(database, auth_provider)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        owned: list[object] = []
        try:
            if database is None:
                app.state.database = Database(effective_settings)
                owned.append(app.state.database)
            if auth_provider is None:
                app.state.auth_provider = NativeIdentityProvider(app.state.database)
                owned.append(app.state.auth_provider)
            if physics_runtime is None:
                app.state.physics_runtime = PhysicsRuntimeClient(effective_settings)
                owned.append(app.state.physics_runtime)
            if search_client is None:
                app.state.search_client = SearxngSearchClient(effective_settings)
                owned.append(app.state.search_client)
            else:
                app.state.search_client = search_client
            gateway = model_gateway or ModelGateway(effective_settings)
            if isinstance(gateway, ModelGateway):
                await gateway.refresh_from_pool(database=app.state.database)
                if model_gateway is None:
                    owned.append(gateway)
            app.state.model_gateway = gateway
            pg_dsn: str | None = None
            try:
                pg_dsn = effective_settings.resolved_database_url()
            except ValueError:
                pg_dsn = None
            observation_writer = ObservationWriter(app.state.database)
            observation_writer.start()
            owned.append(observation_writer)
            hub = SessionEventHub(pg_dsn=pg_dsn if database is None else None)
            hub.start()
            app.state.event_hub = hub
            owned.append(hub)

            coordinator = InProcessRunCoordinator(
                settings=effective_settings,
                database=app.state.database,
                auth_provider=app.state.auth_provider,
                retriever=app.state.knowledge_retriever,
                physics=app.state.physics_runtime,
                models=app.state.model_gateway,
                hub=hub,
                search_client=app.state.search_client,
            )
            app.state.run_coordinator = coordinator
            owned.append(coordinator)

            await ensure_agent_os_tables(app.state.database)
            observability_retention = ObservationRetentionLoop(app.state.database, effective_settings)
            observability_retention.start()
            owned.append(observability_retention)
            scheduler = AutomationScheduler(
                database=app.state.database,
                coordinator=coordinator,
                hub=hub,
                teaching_features=TeachingFeatures.from_settings(effective_settings),
            )
            app.state.automation_scheduler = scheduler
            owned.append(scheduler)

            app.state.settings = effective_settings
            if effective_settings.require_physics_runtime:
                await app.state.physics_runtime.capabilities()
            try:
                async with app.state.database.sessions() as db_session:
                    recovered = await RunRepository(db_session).recover_interrupted_in_process_runs()
                    if recovered:
                        logger.info("Recovered %d interrupted in-process runs on startup", recovered)
            except (SQLAlchemyError, AttributeError):
                pass
            if database is None:
                scheduler.start()
            yield
        finally:
            for resource in reversed(owned):
                close = getattr(resource, "aclose", None) or getattr(resource, "close", None)
                if close is not None:
                    result = close()
                    if hasattr(result, "__await__"):
                        await result

    application = FastAPI(
        title="PhysicsOS API",
        version="1.0.0",
        docs_url=None if effective_settings.environment == "production" else "/docs",
        redoc_url=None,
        openapi_url=None if effective_settings.environment == "production" else "/openapi.json",
        lifespan=lifespan,
    )
    application.state.settings = effective_settings
    application.state.knowledge_retriever = KnowledgeRetriever(effective_settings)
    application.state.model_gateway = model_gateway or ModelGateway(effective_settings)
    application.state.event_hub = SessionEventHub()
    if database is not None:
        application.state.database = database
    if auth_provider is not None:
        application.state.auth_provider = auth_provider
    if physics_runtime is not None:
        application.state.physics_runtime = physics_runtime
    if search_client is not None:
        application.state.search_client = search_client

    application.add_middleware(
        TrustedHostMiddleware,
        allowed_hosts=list(effective_settings.trusted_hosts),
    )
    if effective_settings.cors_origins:
        application.add_middleware(
            CORSMiddleware,
            allow_origins=list(effective_settings.cors_origins),
            allow_credentials=True,
            allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE"],
            allow_headers=["Content-Type", "X-Request-ID", "Last-Event-ID"],
            expose_headers=["X-Request-ID"],
            max_age=300,
        )

    @application.middleware("http")
    async def private_response_headers(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        response = await call_next(request)
        if request.url.path.startswith("/physicsos/"):
            response.headers.setdefault("cache-control", "private, no-store")
            response.headers.setdefault("x-content-type-options", "nosniff")
            response.headers.setdefault("referrer-policy", "same-origin")
        return response

    register_error_handlers(application)
    application.include_router(health.router)
    application.include_router(product_routes.router)
    application.include_router(pi_router)
    application.include_router(product_routes.projects_router)
    application.include_router(problem_routes.router)
    application.include_router(agent_os_router)
    application.include_router(knowledge.router)
    application.include_router(experiments_packages.router)
    application.include_router(experiments_prompts.router)
    application.include_router(experiments_visual_materials.router)
    application.include_router(generation_channels.router)
    application.include_router(generation_question_code.router)
    application.include_router(visual_routes.router)
    application.include_router(teaching_learning.router)
    application.include_router(teaching_canvas.router)
    application.include_router(teaching_whiteboard.router)
    application.include_router(teaching_courseware.router)
    application.include_router(papers_routes.router)
    application.include_router(ops_model_pool.router)
    application.include_router(ops_notice_website.router)
    application.include_router(ops_metrics.router)
    application.include_router(ops_observability.router)
    application.include_router(identity_routes.auth_router)
    application.include_router(identity_routes.admin_router)
    return application


app = create_app()
