from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from pydantic.alias_generators import to_camel
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent_os.builtins import CURATED_EXPERIMENTS
from physicsos_api.agent_os.evals import list_eval_runs, run_golden_eval_suite
from physicsos_api.agent_os.service import AgentOsService
from physicsos_api.api.deps import get_db_session, require_cookie_writer
from physicsos_api.identity.provider import current_actor
from physicsos_api.schemas import Actor, OpaqueId

router = APIRouter(prefix="/physicsos/v1/agent", tags=["agent-os"])
DbSession = Annotated[AsyncSession, Depends(get_db_session)]
ReadActor = Annotated[Actor, Depends(current_actor)]
WriteActor = Annotated[Actor, Depends(require_cookie_writer)]


class _CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="ignore")


class MemoryCreateInput(_CamelModel):
    title: str = Field(min_length=1, max_length=200)
    content: str = Field(min_length=1, max_length=4000)
    category: Literal["profile", "weak_point", "mastery", "preference", "error_pattern", "note"] = "note"
    project_id: str | None = Field(default=None, max_length=200)
    pinned: bool = False
    operation_id: OpaqueId | None = None


class MemoryUpdateInput(_CamelModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    content: str | None = Field(default=None, min_length=1, max_length=4000)
    category: Literal["profile", "weak_point", "mastery", "preference", "error_pattern", "note"] | None = None
    project_id: str | None = Field(default=None, max_length=200)
    pinned: bool | None = None
    operation_id: OpaqueId | None = None
    expected_version: int | None = Field(default=None, ge=1, strict=True)


class MemorySettingsInput(_CamelModel):
    enabled: StrictBool


class MemoryItem(_CamelModel):
    id: OpaqueId
    project_id: str | None
    title: str
    content: str
    category: str
    pinned: bool
    source: str
    confidence: float
    version: int = Field(ge=1)
    usage_count: int
    last_used_at: str | None
    created_at: str
    updated_at: str


class MemoryList(_CamelModel):
    items: list[MemoryItem]


class MemoryResult(_CamelModel):
    item: MemoryItem


class CustomizationUpsertInput(_CamelModel):
    kind: Literal["skill", "rule", "prompt", "subagent"]
    slug: str = Field(min_length=1, max_length=120, pattern=r"^[A-Za-z0-9_][A-Za-z0-9._-]*$")
    name: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=600)
    content: str = Field(min_length=1, max_length=12000)
    triggers: list[str] = Field(default_factory=list, max_length=16)
    enabled: bool = True
    project_id: str | None = None


class McpServerCreateInput(_CamelModel):
    name: str = Field(min_length=1, max_length=120)
    endpoint_url: str = Field(min_length=1, max_length=1024)
    description: str = Field(default="", max_length=600)
    headers: dict[str, str] = Field(default_factory=dict)
    enabled: bool = True


class McpServerUpdateInput(_CamelModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    endpoint_url: str | None = Field(default=None, min_length=1, max_length=1024)
    description: str | None = Field(default=None, max_length=600)
    headers: dict[str, str] | None = None
    enabled: bool | None = None


class McpToolCallInput(_CamelModel):
    server_name: str = Field(min_length=1, max_length=120)
    tool_name: str = Field(min_length=1, max_length=120)
    arguments: dict[str, Any] = Field(default_factory=dict)


class AutomationCreateInput(_CamelModel):
    name: str = Field(min_length=1, max_length=200)
    prompt: str = Field(min_length=1, max_length=8000)
    cron_expr: str = Field(default="0 20 * * *", min_length=5, max_length=120)
    description: str = Field(default="", max_length=600)
    project_id: str | None = None
    autonomy_mode: Literal["auto", "plan", "turbo", "fast"] = "auto"
    model_id: str | None = None
    enabled: bool = True


class AutomationUpdateInput(_CamelModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    prompt: str | None = Field(default=None, min_length=1, max_length=8000)
    cron_expr: str | None = Field(default=None, min_length=5, max_length=120)
    description: str | None = Field(default=None, max_length=600)
    project_id: str | None = None
    autonomy_mode: Literal["auto", "plan", "turbo", "fast"] | None = None
    model_id: str | None = None
    enabled: bool | None = None


class EvalTriggerInput(_CamelModel):
    suite_name: str = Field(default="physicsos-core-v1", max_length=120)
    model_id: str | None = None


# ---- Overview & Curated Experiments ----
@router.get("/overview")
async def agent_overview(actor: ReadActor, session: DbSession) -> dict[str, Any]:
    return await AgentOsService(session).get_overview(actor)


@router.get("/experiments")
async def agent_curated_experiments(_actor: ReadActor) -> dict[str, Any]:
    return {"items": list(CURATED_EXPERIMENTS)}


# ---- Long-Term Memories ----
@router.get("/memory-settings", response_model=MemorySettingsInput)
async def get_memory_settings(actor: ReadActor, session: DbSession) -> dict[str, bool]:
    return {"enabled": await AgentOsService(session).memory_enabled(actor)}


@router.patch("/memory-settings", response_model=MemorySettingsInput)
async def update_memory_settings(
    body: MemorySettingsInput, actor: WriteActor, session: DbSession
) -> dict[str, bool]:
    return {"enabled": await AgentOsService(session).set_memory_enabled(actor, body.enabled)}


@router.get("/memories", response_model=MemoryList)
async def list_memories(
    actor: ReadActor,
    session: DbSession,
    project_id: Annotated[str | None, Query(alias="projectId", max_length=200)] = None,
    q: str = "",
) -> dict[str, Any]:
    items = await AgentOsService(session).list_memories(actor, project_id=project_id, query=q)
    return {"items": items}


@router.post("/memories", status_code=status.HTTP_201_CREATED, response_model=MemoryResult)
async def create_memory(body: MemoryCreateInput, actor: WriteActor, session: DbSession) -> dict[str, Any]:
    item = await AgentOsService(session).create_memory(
        actor,
        title=body.title,
        content=body.content,
        category=body.category,
        project_id=body.project_id,
        pinned=body.pinned,
        source="user",
        operation_id=body.operation_id,
    )
    return {"item": item}


@router.patch("/memories/{memory_id}", response_model=MemoryResult)
async def update_memory(
    memory_id: str, body: MemoryUpdateInput, actor: WriteActor, session: DbSession
) -> dict[str, Any]:
    updated = await AgentOsService(session).update_memory(
        actor,
        memory_id,
        body.model_dump(exclude_unset=True, exclude={"operation_id", "expected_version"}),
        operation_id=body.operation_id,
        expected_version=body.expected_version,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="memory not found")
    return {"item": updated}


@router.delete("/memories/{memory_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_memory(
    memory_id: str,
    actor: WriteActor,
    session: DbSession,
    operation_id: Annotated[OpaqueId | None, Query(alias="operationId")] = None,
    expected_version: Annotated[int | None, Query(alias="expectedVersion", ge=1)] = None,
) -> None:
    ok = await AgentOsService(session).delete_memory(
        actor, memory_id, operation_id=operation_id, expected_version=expected_version
    )
    if not ok:
        raise HTTPException(status_code=404, detail="memory not found")


# ---- Customizations (Skills / Rules / Prompts / Subagents) ----
@router.get("/customizations")
async def list_customizations(
    actor: ReadActor,
    session: DbSession,
    kind: Literal["skill", "rule", "prompt", "subagent"] | None = None,
) -> dict[str, Any]:
    items = await AgentOsService(session).list_customizations(actor, kind=kind)
    return {"items": items}


@router.put("/customizations")
async def upsert_customization(
    body: CustomizationUpsertInput, actor: WriteActor, session: DbSession
) -> dict[str, Any]:
    item = await AgentOsService(session).upsert_customization(
        actor,
        kind=body.kind,
        slug=body.slug,
        name=body.name,
        description=body.description,
        content=body.content,
        triggers=body.triggers,
        enabled=body.enabled,
        project_id=body.project_id,
    )
    return {"item": item}


@router.delete("/customizations/{cust_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_customization(cust_id: str, actor: WriteActor, session: DbSession) -> None:
    ok = await AgentOsService(session).delete_customization(actor, cust_id)
    if not ok:
        raise HTTPException(status_code=404, detail="customization not found")


# ---- MCP Servers ----
@router.get("/mcp-servers")
async def list_mcp_servers(actor: ReadActor, session: DbSession) -> dict[str, Any]:
    items = await AgentOsService(session).list_mcp_servers(actor)
    return {"items": items}


@router.post("/mcp-servers", status_code=status.HTTP_201_CREATED)
async def create_mcp_server(
    body: McpServerCreateInput, actor: WriteActor, session: DbSession
) -> dict[str, Any]:
    try:
        item = await AgentOsService(session).create_mcp_server(
            actor,
            name=body.name,
            endpoint_url=body.endpoint_url,
            description=body.description,
            headers=body.headers,
            enabled=body.enabled,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"item": item}


@router.patch("/mcp-servers/{server_id}")
async def update_mcp_server(
    server_id: str, body: McpServerUpdateInput, actor: WriteActor, session: DbSession
) -> dict[str, Any]:
    try:
        updated = await AgentOsService(session).update_mcp_server(
            actor, server_id, body.model_dump(exclude_unset=True)
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="mcp server not found")
    return {"item": updated}


@router.delete("/mcp-servers/{server_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_mcp_server(server_id: str, actor: WriteActor, session: DbSession) -> None:
    ok = await AgentOsService(session).delete_mcp_server(actor, server_id)
    if not ok:
        raise HTTPException(status_code=404, detail="mcp server not found")


@router.post("/mcp-servers/{server_id}/sync")
async def sync_mcp_server(server_id: str, actor: WriteActor, session: DbSession) -> dict[str, Any]:
    synced = await AgentOsService(session).sync_mcp_server(actor, server_id)
    if synced is None:
        raise HTTPException(status_code=404, detail="mcp server not found")
    return {"item": synced}


@router.post("/mcp-tools/call")
async def call_mcp_tool(body: McpToolCallInput, actor: WriteActor, session: DbSession) -> dict[str, Any]:
    result = await AgentOsService(session).invoke_mcp_tool(
        actor, body.server_name, body.tool_name, body.arguments
    )
    return result


# ---- Automations ----
@router.get("/automations")
async def list_automations(actor: ReadActor, session: DbSession) -> dict[str, Any]:
    items = await AgentOsService(session).list_automations(actor)
    return {"items": items}


@router.post("/automations", status_code=status.HTTP_201_CREATED)
async def create_automation(
    body: AutomationCreateInput, actor: WriteActor, session: DbSession
) -> dict[str, Any]:
    try:
        item = await AgentOsService(session).create_automation(
            actor,
            name=body.name,
            prompt=body.prompt,
            cron_expr=body.cron_expr,
            description=body.description,
            project_id=body.project_id,
            autonomy_mode=body.autonomy_mode,
            model_id=body.model_id,
            enabled=body.enabled,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"item": item}


@router.patch("/automations/{automation_id}")
async def update_automation(
    automation_id: str, body: AutomationUpdateInput, actor: WriteActor, session: DbSession
) -> dict[str, Any]:
    try:
        updated = await AgentOsService(session).update_automation(
            actor, automation_id, body.model_dump(exclude_unset=True)
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="automation not found")
    return {"item": updated}


@router.delete("/automations/{automation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_automation(automation_id: str, actor: WriteActor, session: DbSession) -> None:
    ok = await AgentOsService(session).delete_automation(actor, automation_id)
    if not ok:
        raise HTTPException(status_code=404, detail="automation not found")


@router.post("/automations/{automation_id}/run")
async def run_automation_now(
    automation_id: str, request: Request, actor: WriteActor
) -> dict[str, Any]:
    scheduler = getattr(request.app.state, "automation_scheduler", None)
    if scheduler is None:
        raise HTTPException(status_code=503, detail="automation scheduler unavailable")
    result = await scheduler.trigger_now(actor, automation_id)
    if result is None:
        raise HTTPException(status_code=404, detail="automation not found")
    return result


# ---- Observability Traces ----
@router.get("/traces")
async def list_traces(
    actor: ReadActor,
    session: DbSession,
    session_id: Annotated[str | None, Query(alias="sessionId")] = None,
    limit: Annotated[int, Query(ge=1, le=60)] = 30,
) -> dict[str, Any]:
    items = await AgentOsService(session).list_traces(actor, session_id=session_id, limit=limit)
    return {"items": items}


@router.get("/traces/{run_id}")
async def get_trace(run_id: str, actor: ReadActor, session: DbSession) -> dict[str, Any]:
    item = await AgentOsService(session).get_trace(actor, run_id)
    if item is None:
        raise HTTPException(status_code=404, detail="trace not found")
    return {"item": item}


# ---- Evaluation ----
@router.get("/evals")
async def get_eval_runs(actor: ReadActor, session: DbSession) -> dict[str, Any]:
    items = await list_eval_runs(session, actor)
    return {"items": items}


@router.post("/evals/run", status_code=status.HTTP_201_CREATED)
async def trigger_eval_run(
    body: EvalTriggerInput, request: Request, actor: WriteActor, session: DbSession
) -> dict[str, Any]:
    models = getattr(request.app.state, "model_gateway", None)
    result = await run_golden_eval_suite(
        session,
        actor,
        models=models,
        model_id=body.model_id,
        suite_name=body.suite_name,
    )
    return {"item": result}
