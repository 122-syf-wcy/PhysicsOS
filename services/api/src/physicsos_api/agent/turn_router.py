from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.agent.exam_intent import ExamIntent, request_exam_intent
from physicsos_api.agent.pi_contract import PI_GRAPH, PI_GRAPH_AUTHOR, PI_GRAPH_V2, PI_GRAPH_V4
from physicsos_api.agent.search import (
    public_query,
    requests_exam_lookup,
    requests_generic_lookup,
    requests_public_search,
)
from physicsos_api.agent.turn_policy import classify_turn
from physicsos_api.agent.visual_dispatch import AUTHOR_ROLES, author_requested, revising
from physicsos_api.core.errors import ApiError

if TYPE_CHECKING:
    from physicsos_api.conversations.problems import Admission
    from physicsos_api.core.config import Settings
    from physicsos_api.schemas import Actor, AgentRequest


STUDY_COMMANDS = frozenset({"/quiz", "/review"})


@dataclass(frozen=True)
class TeachingFeatures:
    enabled: bool = False
    memory: bool = False
    research: bool = False
    problem: bool = False
    work: bool = False
    public_search: bool = False
    exam_originals: bool = False

    @classmethod
    def from_settings(cls, settings: Settings) -> TeachingFeatures:
        return cls(
            settings.pi_tutor_enabled,
            settings.pi_tutor_memory_enabled,
            settings.pi_tutor_research_enabled,
            settings.pi_tutor_problem_enabled,
            settings.pi_tutor_work_enabled,
            settings.pi_tutor_public_search_enabled,
            settings.pi_tutor_originals_enabled,
        )


@dataclass(frozen=True)
class TurnRoute:
    graph: str
    text_only: bool = False
    snapshot: bool = False
    teaching: dict[str, Any] | None = None


async def requires_legacy_tools(db: AsyncSession, actor: Actor, text: str, project_id: str | None) -> bool:
    from physicsos_api.agent_os.models import AgentCustomization, AgentMcpServer

    row = AgentCustomization
    options = (
        await db.execute(
            select(row.kind, row.triggers_json).where(
                row.account_id == actor.account_id,
                row.owner_key == actor.owner_key,
                row.school_id == actor.school_id,
                row.enabled.is_(True),
                or_(row.project_id.is_(None), row.project_id == project_id),
                row.kind.in_(("rule", "skill")),
            )
        )
    ).all()
    text = text.lower()
    if any(kind == "rule" or any(t.lower() in text for t in triggers if t) for kind, triggers in options):
        return True
    server = AgentMcpServer
    return (
        await db.scalar(
            select(server.id)
            .where(
                server.account_id == actor.account_id,
                server.owner_key == actor.owner_key,
                server.school_id == actor.school_id,
                server.enabled.is_(True),
            )
            .limit(1)
        )
        is not None
    )


def _is_protected(request: AgentRequest, *, workspace: str | None, bound: bool) -> bool:
    return (
        bound or workspace is not None or request.problem_ref is not None or request.project_id is not None
        or request.scene_id is not None or bool(request.attachments or request.context_items or request.active_skill_ids)
    )


def explicit_public_search_intent(request: AgentRequest, features: TeachingFeatures) -> bool:
    return (
        features.enabled and features.public_search and request.mode == "tutor"
        and (
            requests_public_search(request.content, request.slash_command)
            or (request.search_enabled and requests_exam_lookup(request.content, request.slash_command))
        )
    )


def _generic_public_search(request: AgentRequest, *, workspace: str | None, bound: bool) -> bool:
    return (
        request.search_enabled
        and request.context_scope != "full"
        and not _is_protected(request, workspace=workspace, bound=bound)
        and requests_generic_lookup(request.content, request.slash_command)
    )


def public_search_intent(
    request: AgentRequest,
    features: TeachingFeatures,
    *,
    workspace: str | None = None,
    bound: bool = False,
) -> bool:
    return explicit_public_search_intent(request, features) or (
        features.enabled and features.public_search and request.mode == "tutor"
        and _generic_public_search(request, workspace=workspace, bound=bound)
    )


def select_public_search(request: AgentRequest, *, workspace: str | None, bound: bool) -> TurnRoute:
    if not request.search_enabled:
        raise ApiError("PUBLIC_SEARCH_DISABLED", 422, "请开启联网后再检索公开资料。")
    protected = _is_protected(request, workspace=workspace, bound=bound)
    if not public_query(
        request.content,
        {
            "search_enabled": request.search_enabled,
            "slash_command": request.slash_command,
            "context_scope": request.context_scope,
        },
        protected=protected, generic=True,
    ):
        raise ApiError(
            "PUBLIC_SEARCH_NOT_ALLOWED", 422,
            "本轮没有可发送的公开查询。请在独立对话中只输入要检索的公开资料，不附带题源、链接或私有内容。",
        )
    return TurnRoute(PI_GRAPH_V4, snapshot=True, teaching={
        "version": 1, "projectId": None, "memory": False,
        "lookup": False, "publicSearch": True, "physics": False, "work": False,
    })


def original_intent(request: AgentRequest, features: TeachingFeatures) -> ExamIntent | None:
    intent = request_exam_intent(request) if features.enabled and features.exam_originals else None
    if request.exam_source_event_id is not None and (intent is None or not intent.followup):
        raise ApiError("EXAM_SOURCE_NOT_ALLOWED", 422, "请从当前对话的来源继续找题。")
    return intent


def select_exam_original(
    request: AgentRequest, intent: ExamIntent, *, workspace: str | None, bound: bool, web_enabled: bool,
) -> TurnRoute:
    if (
        bound or workspace is not None or request.problem_ref is not None or request.project_id is not None
        or request.scene_id is not None or request.context_scope == "full"
        or request.attachments or request.context_items or request.active_skill_ids
        or (intent.followup and request.context_scope == "single")
    ):
        raise ApiError("EXAM_SOURCE_NOT_ALLOWED", 422, "请在未绑定原题或工作区的独立对话中查看原题。")
    web = web_enabled and not intent.followup and bool(public_query(request.content, {
        "search_enabled": request.search_enabled,
        "slash_command": request.slash_command,
        "context_scope": request.context_scope,
    }, protected=False))
    return TurnRoute(PI_GRAPH_V4, snapshot=True, teaching={
        "version": 1, "projectId": None, "memory": False, "lookup": False,
        "publicSearch": web, "physics": False, "work": False, "examOriginal": True,
    })


def _teaching_policy(
    request: AgentRequest, role: str, bound: bool, workspace: str | None, features: TeachingFeatures
) -> dict[str, Any] | None:
    if not features.enabled or request.mode != "tutor" or request.scene_id is not None:
        return None
    if (
        request.active_skill_ids
        or any(item.kind != "memory" for item in request.context_items)
        or (request.context_items and not features.memory)
        or (request.project_id is not None and request.project_id != workspace)
        or (request.attachments and not bound)
    ):
        return None

    slash = (request.slash_command or "").lower().lstrip("/")
    wants_work = author_requested(request.content, request.slash_command)
    policy = classify_turn(request.content, {"slash_command": request.slash_command}, 4)
    from physicsos_api.agent.memory_turn import memory_command
    from physicsos_api.agent.pi_dialogue import eligible_dialogue

    command = memory_command(request.content, request.slash_command)
    lookup = "retrieval" in policy.requires or bool(request.search_enabled and slash == "search")
    public_request = request.search_enabled and lookup
    wants_physics = slash == "verify" or "physics" in policy.requires
    if command is not None:
        if not features.memory:
            return None
    elif wants_work:
        if not features.work or revising(request.content) or role not in AUTHOR_ROLES:
            return None
    elif slash and slash not in {"verify", "search"}:
        return None
    elif (bound or wants_physics) and not features.problem:
        return None
    elif lookup and not features.research:
        return None
    elif not (
        bound
        or wants_physics
        or public_request
        or request.context_items
        or eligible_dialogue(request)
        or eligible_dialogue(request, text_only=True)
    ):
        return None

    return {
        "version": 1,
        "projectId": workspace,
        "memory": features.memory and request.memory_mode != "off",
        "lookup": features.research and lookup and command is None,
        "publicSearch": (
            features.research
            and public_request
            and not (bound or workspace or request.context_items)
            and command is None
        ),
        "physics": features.problem and wants_physics and not wants_work and command is None,
        "work": wants_work and command is None,
    }


def select_turn(
    request: AgentRequest,
    graph: str,
    *,
    role: str,
    workspace: str | None,
    admission: Admission | None,
    collision: bool,
    dialogue: bool,
    author: bool,
    history: bool,
    features: TeachingFeatures,
    scheduled_study: bool = False,
) -> TurnRoute:
    if (request.slash_command or "").strip().lower().lstrip("/") == "search" and not request.search_enabled:
        raise ApiError("PUBLIC_SEARCH_DISABLED", 422, "请开启联网后再检索公开资料。")
    if scheduled_study:
        if not (
            features.enabled and request.slash_command in STUDY_COMMANDS and request.mode == "tutor"
            and admission is None and request.problem_ref is None and request.scene_id is None
            and not (request.attachments or request.context_items or request.active_skill_ids or request.search_enabled)
            and request.project_id == workspace
        ):
            raise ApiError("AUTOMATION_STUDY_UNAVAILABLE", 409, "未能触发：练习任务的配置不受支持")
        # Scheduled practice is text generation, not a grant to search, verify, or submit work.
        return TurnRoute(PI_GRAPH_V4, snapshot=True, teaching={
            "version": 1, "projectId": workspace,
            "memory": features.memory and request.memory_mode != "off",
            "lookup": False, "publicSearch": False, "physics": False, "work": False,
        })
    policy = _teaching_policy(request, role, admission is not None, workspace, features)
    if policy is not None:
        return TurnRoute(PI_GRAPH_V4, snapshot=admission is None, teaching=policy)

    if collision and admission is not None and request.mode in {"tutor", "question"}:
        from physicsos_api.agent.pi_turn import eligible_collision

        if eligible_collision(request, admission.version):
            graph = PI_GRAPH
    unbound = (
        request.mode == "tutor"
        and admission is None
        and not request.attachments
        and not request.context_items
        and not request.active_skill_ids
        and request.scene_id is None
        and request.project_id is None
        and workspace is None
    )
    plain = unbound and not request.search_enabled
    no_command = not request.slash_command
    if author and plain:
        from physicsos_api.agent.pi_author import eligible_author

        if eligible_author(request, role):
            return TurnRoute(PI_GRAPH_AUTHOR)
    text_only = False
    if dialogue and unbound and no_command:
        from physicsos_api.agent.pi_dialogue import eligible_dialogue

        text_only = eligible_dialogue(request, text_only=True)
        if text_only or (plain and eligible_dialogue(request)):
            return TurnRoute(PI_GRAPH_V2, text_only, snapshot=True)
    return TurnRoute(graph, text_only, snapshot=bool(plain and no_command and history))
