from __future__ import annotations

from fastapi import APIRouter, Request, Response, status

router = APIRouter()


@router.get("/healthz", include_in_schema=False)
async def liveness() -> dict[str, str]:
    return {"status": "alive"}


@router.get("/readyz", include_in_schema=False)
async def readiness(request: Request, response: Response) -> dict[str, object]:
    database = getattr(request.app.state, "database", None)
    auth_provider = getattr(request.app.state, "auth_provider", None)
    checks = {
        "database": await database.ping() if database is not None else False,
        "identity": auth_provider is not None,
    }
    ready = all(checks.values())
    if not ready:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    return {"status": "ready" if ready else "not_ready", "checks": checks}
