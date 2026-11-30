from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

from fastapi import HTTPException, Request

# Allow invoking as `python services/api/scripts/export_openapi.py` from repo root.
SERVICE_ROOT = Path(__file__).resolve().parents[1]
SRC_ROOT = SERVICE_ROOT / "src"
if str(SRC_ROOT) not in sys.path:
    sys.path.insert(0, str(SRC_ROOT))

from physicsos_api.app import create_app  # noqa: E402
from physicsos_api.core.config import Settings  # noqa: E402
from physicsos_api.schemas import Actor  # noqa: E402


class _StubDatabase:
    async def close(self) -> None:
        return None


class _StubAuth:
    async def resolve(self, request: Request) -> Actor:
        raise HTTPException(status_code=401, detail="authentication required")

    async def close(self) -> None:
        return None


class _StubPhysics:
    enabled = False

    async def capabilities(self) -> dict[str, Any]:
        return {"apiVersion": "physics/v1", "stateless": True, "engines": []}

    async def close(self) -> None:
        return None


def main() -> int:
    repo_root = SERVICE_ROOT.parents[1]
    default_out = repo_root / "packages" / "product-contracts" / "openapi" / "physicsos-v1.json"
    out_path = Path(sys.argv[1]) if len(sys.argv) > 1 else default_out
    out_path.parent.mkdir(parents=True, exist_ok=True)

    settings = Settings(environment="test")
    application = create_app(
        settings,
        database=_StubDatabase(),  # type: ignore[arg-type]
        auth_provider=_StubAuth(),
        physics_runtime=_StubPhysics(),
    )
    spec = application.openapi()
    out_path.write_text(
        json.dumps(spec, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
