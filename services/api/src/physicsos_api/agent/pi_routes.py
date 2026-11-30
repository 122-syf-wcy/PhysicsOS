from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import ValidationError
from sqlalchemy.exc import SQLAlchemyError

from physicsos_api.agent.pi_author import PiAuthorState, author_model
from physicsos_api.agent.pi_contract import (
    ERROR_CODE,
    MAX_RPC_BODY,
    DialogueRound,
    DialogueToolRequest,
    ModelRound,
    PiFault,
    TeachingRound,
    TeachingToolRequest,
    ToolRequest,
    authorize_ticket,
    frame,
    ticket_key,
)
from physicsos_api.agent.pi_dialogue import dialogue_model, dialogue_tool
from physicsos_api.agent.physics_goal_turn import GoalState, GoalToolRequest
from physicsos_api.agent.pi_state import PiState
from physicsos_api.agent.pi_state_v2 import PiStateV2, PiStateV4
from physicsos_api.agent.pi_turn import collision_round, model_round, tool_output
from physicsos_api.agent.problem_context import RunInputError
from physicsos_api.core.errors import ApiError
from physicsos_api.schemas import StrictModel

router = APIRouter(prefix="/internal/agent", include_in_schema=False)
_PRIVATE_HEADERS = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}


def _state[State: PiState](request: Request, run_id: str, state_type: type[State]) -> State:
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise ApiError("PI_TICKET_INVALID", 401, "A valid run ticket is required.")
    try:
        ticket = authorize_ticket(ticket_key(request.app.state.settings), token, run_id)
    except PiFault as exc:
        raise ApiError(exc.code, exc.status, "Pi callback is not authorized.") from None
    return state_type(request.app.state.database, ticket)


async def _body[Body: StrictModel](request: Request, kind: type[Body]) -> Body:
    body = bytearray()
    async for piece in request.stream():
        body.extend(piece)
        if len(body) > MAX_RPC_BODY:
            raise ApiError("PI_REQUEST_TOO_LARGE", 413, "Pi callback request is too large.")
    try:
        return kind.model_validate_json(body, strict=True, by_alias=True, by_name=False)
    except ValidationError:
        raise ApiError("PI_REQUEST_INVALID", 422, "Pi callback request is invalid.") from None


@router.post("/v5/runs/{run_id}/tools/{call_id}")
async def request_goal_tool(request: Request, run_id: str, call_id: str) -> JSONResponse:
    state = _state(request, run_id, GoalState)
    body = await _body(request, GoalToolRequest)
    try:
        result = await state.tool(call_id, body, request.app.state.physics_runtime)
    except PiFault as exc:
        raise ApiError(exc.code, exc.status, "The physics tool is not available.") from None
    except TimeoutError:
        raise ApiError("RUN_DEADLINE_EXCEEDED", 504, "The tool call exceeded its deadline.") from None
    return JSONResponse(result, headers=_PRIVATE_HEADERS)


def _round_stream(operation: Awaitable[dict[str, Any]]) -> StreamingResponse:
    async def events() -> AsyncIterator[bytes]:
        try:
            result = await operation
        except (PiFault, RunInputError) as exc:
            code = str(exc)
            yield frame(1, "error", code=code if ERROR_CODE.fullmatch(code) else "PI_MODEL_UNAVAILABLE")
        except (ValueError, SQLAlchemyError):
            yield frame(1, "error", code="PI_MODEL_UNAVAILABLE")
        else:
            yield frame(1, "message", **result)

    return StreamingResponse(events(), media_type="application/x-ndjson", headers=_PRIVATE_HEADERS)


@router.post("/v1/runs/{run_id}/model-rounds/{round_number}")
async def request_model_round(request: Request, run_id: str, round_number: int) -> StreamingResponse:
    state = _state(request, run_id, PiState)
    body = await _body(request, ModelRound)
    return _round_stream(
        model_round(
            state,
            request.app.state.settings,
            request.app.state.model_gateway,
            round_number,
            body.after_tool_call_id,
        )
    )


@router.post("/v2/runs/{run_id}/model-rounds/{round_number}")
async def request_dialogue_round(request: Request, run_id: str, round_number: int) -> StreamingResponse:
    state = _state(request, run_id, PiStateV2)
    body = await _body(request, DialogueRound)
    return _round_stream(
        dialogue_model(
            state,
            request.app.state.settings,
            request.app.state.model_gateway,
            request.app.state.knowledge_retriever,
            round_number,
            body,
        )
    )


@router.post("/v1/runs/{run_id}/tools/{tool_call_id}")
async def request_collision_check(request: Request, run_id: str, tool_call_id: str) -> dict[str, Any]:
    state = _state(request, run_id, PiState)
    body = await _body(request, ToolRequest)
    if body.arguments:
        raise ApiError("PI_TOOL_INVALID", 422, "The collision verification tool takes no arguments.")
    try:
        result = await collision_round(
            state, request.app.state.settings, request.app.state.physics_runtime, tool_call_id
        )
    except (PiFault, RunInputError) as exc:
        raise ApiError(
            str(exc), exc.status if isinstance(exc, PiFault) else 409, "The tool call is not available."
        ) from None
    return tool_output(result)


@router.post("/v3/runs/{run_id}/model-rounds/{round_number}")
async def request_author_round(request: Request, run_id: str, round_number: int) -> StreamingResponse:
    state = _state(request, run_id, PiAuthorState)
    body = await _body(request, ModelRound)
    return _round_stream(author_model(state, request.app.state.settings, request.app.state.model_gateway,
                                    round_number, body.after_tool_call_id))


@router.post("/v2/runs/{run_id}/tools/{tool_call_id}")
async def request_dialogue_tool(request: Request, run_id: str, tool_call_id: str) -> JSONResponse:
    state = _state(request, run_id, PiStateV2)
    body = await _body(request, DialogueToolRequest)
    try:
        result = await dialogue_tool(state, request.app.state.knowledge_retriever, tool_call_id, body)
    except (PiFault, RunInputError) as exc:
        raise ApiError(
            str(exc), exc.status if isinstance(exc, PiFault) else 409, "The tool call is not available."
        ) from None
    except TimeoutError:
        raise ApiError("RUN_DEADLINE_EXCEEDED", 504, "The tool call exceeded its deadline.") from None
    return JSONResponse(result, headers=_PRIVATE_HEADERS)


@router.post("/v4/runs/{run_id}/model-rounds/{round_number}")
async def request_teaching_round(request: Request, run_id: str, round_number: int) -> StreamingResponse:
    from physicsos_api.agent.pi_tutor import teaching_model

    state = _state(request, run_id, PiStateV4)
    body = await _body(request, TeachingRound)
    app = request.app.state
    return _round_stream(teaching_model(state, app.settings, app.model_gateway, app.knowledge_retriever, round_number, body))


@router.post("/v4/runs/{run_id}/tools/{tool_call_id}")
async def request_teaching_tool(request: Request, run_id: str, tool_call_id: str) -> JSONResponse:
    from physicsos_api.agent.pi_tutor import teaching_tool

    state = _state(request, run_id, PiStateV4)
    body = await _body(request, TeachingToolRequest)
    app = request.app.state
    try:
        result = await teaching_tool(
            state, app.settings, app.knowledge_retriever, app.physics_runtime, app.search_client, tool_call_id, body,
        )
    except (PiFault, RunInputError) as exc:
        raise ApiError(str(exc), exc.status if isinstance(exc, PiFault) else 409, "The tool call is not available.") from None
    except TimeoutError:
        raise ApiError("RUN_DEADLINE_EXCEEDED", 504, "The tool call exceeded its deadline.") from None
    return JSONResponse(result, headers=_PRIVATE_HEADERS)
