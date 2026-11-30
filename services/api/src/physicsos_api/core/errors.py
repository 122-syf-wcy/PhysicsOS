from __future__ import annotations

from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse


class ApiError(Exception):
    """Structured domain error serialized as {'error': {'code', 'message', 'details'}}."""

    def __init__(
        self,
        code: str,
        status: int,
        message: str,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.message = message
        self.details = details


async def handle_api_error(_request: Request, exc: ApiError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status,
        content={
            "error": {
                "code": exc.code,
                "message": exc.message,
                "details": exc.details,
            }
        },
    )


def register_error_handlers(application: FastAPI) -> None:
    """Attach ApiError handling without changing standard FastAPI HTTPException payloads."""
    application.add_exception_handler(ApiError, handle_api_error)  # type: ignore[arg-type]
