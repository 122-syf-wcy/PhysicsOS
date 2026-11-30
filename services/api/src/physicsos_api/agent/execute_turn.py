from collections.abc import Callable
from typing import Any

from physicsos_api.agent.pi_author import run_author_and_commit
from physicsos_api.agent.pi_contract import PI_GRAPH, PI_GRAPH_AUTHOR, PI_GRAPH_V2, PI_GRAPH_V4
from physicsos_api.agent.pi_dialogue import run_dialogue_and_commit
from physicsos_api.agent.pi_turn import run_pi_and_commit
from physicsos_api.agent.problem_context import RunInputError, TutorInput, attachment_ids
from physicsos_api.agent.visual_dispatch import code_requested
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.db.repository import ClaimedRun
from physicsos_api.knowledge.retrieval import KnowledgeRetriever
from physicsos_api.physics.client import PhysicsRuntimeClient
from physicsos_api.schemas import Actor


async def prepare_turn(
    database: Database, settings: Settings, actor: Actor, claim: ClaimedRun, row: dict[str, Any]
) -> TutorInput:
    content = row.get("content")
    if not isinstance(content, str):
        raise RunInputError("UNSUPPORTED_RUN_INPUT")
    return await TutorInput.load(database, settings, actor, claim, content, attachment_ids(row, claim))


async def execute_pi(
    tutor: TutorInput,
    models: Any,
    retriever: KnowledgeRetriever,
    physics: PhysicsRuntimeClient,
    emit_status: Callable[[str, str], None] | None = None,
) -> bool:
    # An explicit renderer choice is a direct handoff, not an instruction to the tutor model.
    if tutor.claim.cursor == "accepted" and code_requested(tutor.claim.state.get("slash_command")):
        return False
    match tutor.claim.graph_name:
        case graph if graph == PI_GRAPH:
            await run_pi_and_commit(tutor, models, physics, emit_status)
        case graph if graph == PI_GRAPH_V2:
            await run_dialogue_and_commit(tutor, models, retriever, emit_status)
        case graph if graph == PI_GRAPH_AUTHOR:
            await run_author_and_commit(tutor, models, emit_status)
        case graph if graph == PI_GRAPH_V4:
            from physicsos_api.agent.pi_tutor import run_teaching_and_commit

            await run_teaching_and_commit(tutor, models, retriever, physics, emit_status)
        case graph if graph.startswith("physicsos.tutor.pi."):
            raise RunInputError("PI_VERSION_UNSUPPORTED")
        case _:
            return False
    return True
