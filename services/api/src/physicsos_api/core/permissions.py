from __future__ import annotations

from collections.abc import AsyncIterator
from urllib.parse import urlsplit

from fastapi import HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.identity.provider import current_actor
from physicsos_api.schemas import Actor


async def get_db_session(request: Request) -> AsyncIterator[AsyncSession]:
    database = getattr(request.app.state, "database", None)
    if database is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="database unavailable")
    async with database.sessions() as session:
        yield session


async def require_cookie_writer(request: Request) -> Actor:
    """Fail closed until the Python API can resolve write-scoped API-token grants."""
    if "authorization" in request.headers:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="bearer write scopes are not enabled on the Python API yet",
        )
    cookie = request.headers.get("cookie")
    if not cookie:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="authentication required")
    origin = request.headers.get("origin")
    host = request.headers.get("host")
    fetch_site = request.headers.get("sec-fetch-site")
    if origin is None or host is None or fetch_site not in {None, "same-origin", "none"}:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="same-origin request required")
    try:
        parsed = urlsplit(origin)
    except ValueError as error:
        raise HTTPException(status_code=403, detail="invalid request origin") from error
    forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",", 1)[0].strip().lower()
    expected_scheme = forwarded_proto if forwarded_proto in {"http", "https"} else request.url.scheme
    if (
        parsed.scheme != expected_scheme
        or parsed.netloc.lower() != host.lower()
        or parsed.path
        or parsed.query
        or parsed.fragment
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="same-origin request required")
    return await current_actor(request)
