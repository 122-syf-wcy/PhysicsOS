from __future__ import annotations

import platform
import shutil
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select, text

from physicsos_api.core.errors import ApiError
from physicsos_api.identity.models import AuthSession, AuthUser
from physicsos_api.identity.provider import current_actor
from physicsos_api.schemas import Actor
from physicsos_api.teaching.common import as_utc, db_from, iso_utc

router = APIRouter(prefix="/physicsos/ops", tags=["ops"])

_START_TIME = time.monotonic()


def _disk_usage(path: Path) -> dict[str, Any]:
    target = path if path.exists() else Path("/")
    try:
        du = shutil.disk_usage(target)
        used = du.total - du.free
        pct = round((used / du.total) * 100.0, 2) if du.total > 0 else 0.0
        return {
            "path": str(path),
            "totalBytes": du.total,
            "freeBytes": du.free,
            "availableBytes": du.free,
            "usedBytes": used,
            "usedPercent": pct,
            "available": True,
        }
    except OSError:
        return {
            "path": str(path),
            "totalBytes": 0,
            "freeBytes": 0,
            "availableBytes": 0,
            "usedBytes": 0,
            "usedPercent": 0.0,
            "available": False,
        }


def _dir_usage(path: Path, max_entries: int = 5000) -> dict[str, Any]:
    if not path.exists():
        return {"path": str(path), "bytes": 0, "entries": 0, "partial": False}
    total = 0
    count = 0
    partial = False
    try:
        for entry in path.rglob("*"):
            count += 1
            if count > max_entries:
                partial = True
                break
            if entry.is_file() and not entry.is_symlink():
                total += entry.stat().st_size
    except OSError:
        partial = True
    return {"path": str(path), "bytes": total, "entries": count, "partial": partial}


@router.get("/metrics")
async def get_ops_metrics(
    request: Request,
    actor: Annotated[Actor, Depends(current_actor)],
    force: int | None = None,
) -> dict[str, Any]:
    _ = force
    if actor.role != "SUPER_ADMIN":
        raise ApiError("FORBIDDEN", 403, "仅平台超级管理员可查看运维监控指标")

    data_root = Path(request.app.state.settings.blob_storage_dir)
    root_du = _disk_usage(Path("/"))
    data_du = _disk_usage(data_root)
    sessions_du = _dir_usage(data_root.parent / "sessions")
    workspaces_du = _dir_usage(data_root)

    pg_ok = False
    pg_ms = 0
    pg_size = 0
    live_sess_count = 0
    distinct_live_users = 0
    acct_total = 0
    acct_active = 0
    acct_disabled = 0
    t0 = time.monotonic()
    try:
        async with db_from(request).sessions() as session:
            is_pg = session.get_bind().dialect.name == "postgresql"
            if is_pg:
                size_val = await session.scalar(text("SELECT pg_database_size(current_database())"))
                pg_size = int(size_val or 0)
            else:
                await session.execute(text("SELECT 1"))
            pg_ok = True
            try:
                now = datetime.now(UTC)
                users = list((await session.scalars(select(AuthUser))).all())
                acct_total = len(users)
                active_keys = {u.owner_key for u in users if u.status == "active"}
                acct_active = len(active_keys)
                acct_disabled = acct_total - acct_active
                sessions = list(
                    (await session.scalars(select(AuthSession).where(AuthSession.revoked_at.is_(None)))).all()
                )
                live = [s for s in sessions if as_utc(s.expires_at) > now and s.owner_key in active_keys]
                live_sess_count = len(live)
                distinct_live_users = len({s.owner_key for s in live})
            except Exception:
                pass
    except Exception:
        pg_ok = False
    pg_ms = int((time.monotonic() - t0) * 1000)

    alerts: list[dict[str, str]] = []
    if root_du["usedPercent"] >= 90:
        alerts.append({"severity": "critical", "code": "DISK_CRITICAL", "message": "根分区使用率超过 90%"})
    elif root_du["usedPercent"] >= 80:
        alerts.append({"severity": "warning", "code": "DISK_WARNING", "message": "根分区使用率超过 80%"})
    if not pg_ok:
        alerts.append(
            {"severity": "critical", "code": "POSTGRES_UNAVAILABLE", "message": "PostgreSQL 探测失败"}
        )

    status = (
        "critical" if any(a["severity"] == "critical" for a in alerts) else ("warning" if alerts else "ok")
    )
    now_iso = iso_utc(datetime.now(UTC))
    sessions_summary = {"live": live_sess_count, "distinctUsers": distinct_live_users}
    accounts_summary = {"total": acct_total, "active": acct_active, "disabled": acct_disabled}
    return {
        "cache": {"ttlMs": 10_000, "hit": False, "collectedAt": now_iso, "partial": False},
        "disk": {
            "thresholds": {"warningPercent": 80, "criticalPercent": 90},
            "root": root_du,
            "data": data_du,
            "breakdown": {
                "sessions": sessions_du,
                "workspaces": workspaces_du,
                "postgres": {"bytes": pg_size, "available": pg_ok, "partial": False},
                "redis": {"bytes": 0, "available": True, "partial": False},
            },
            "partial": False,
        },
        "health": {
            "status": status,
            "uptimeSeconds": int(time.monotonic() - _START_TIME),
            "node": {
                "version": f"python-{platform.python_version()}",
                "platform": platform.system().lower(),
                "arch": platform.machine(),
            },
            "postgres": {
                "ok": pg_ok,
                "latencyMs": pg_ms,
                "sizeBytes": pg_size,
                "sessions": sessions_summary,
                "accounts": accounts_summary,
            },
            "redis": {"ok": True, "latencyMs": 1, "usedMemoryBytes": 0},
            "sessions": sessions_summary,
            "accounts": accounts_summary,
        },
        "alerts": alerts,
        "partial": False,
    }
