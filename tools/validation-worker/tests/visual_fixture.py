"""Offline test adapter: `lesson NAME` emits player JSON; `verify NAME` uses JSON lines for transports.

Only the two network transports are replaced. The functions at both ends, including the Python
aggregate receipt gate, run unchanged. No service, account, published port or database is used.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Any
from unittest.mock import patch

from physicsos_api.config import Settings
from physicsos_api.generation import visual_lesson as api
from physicsos_api.generation.visual_contract_validation import canonical, parse_author
from physicsos_api.generation.visual_physics_validation import compile_lesson
from pydantic import SecretStr

ROOT = Path(__file__).resolve().parents[3]
SAMPLES = ROOT / "services/api/tests/fixtures/visual-lessons.json"


def exchange(kind: str, payload: dict[str, Any]) -> Any:
    print(json.dumps({"type": kind, "payload": payload}), flush=True)
    return json.loads(sys.stdin.readline())


class OfflineCompute:
    enabled = True

    async def scene_operation(self, operation, scene, revision, operation_id):
        assert operation == "simulate"
        return exchange(
            "compute", {"scene": scene, "expectedRevision": revision, "operationId": operation_id}
        )


async def run(raw):
    async def browser(_url, _token, payload):
        return exchange("browser", payload)

    settings = Settings(
        validation_worker_url="http://unused.invalid",
        validation_worker_token=SecretStr("offline-synthetic-token-only"),
    )
    with patch.object(api, "_call_worker", browser):
        result = await api.validate_lesson(
            raw,
            settings=settings,
            physics=OfflineCompute(),
            job_id="offline-job",
            attempt_id="offline-attempt",
            lease_epoch=1,
            owner_key="offline-fixture",
        )
    print(json.dumps({"type": "complete", "payload": result["report"]}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=["lesson", "verify"])
    parser.add_argument("name", choices=["incline", "helix", "composition"])
    args = parser.parse_args()
    raw = json.loads(SAMPLES.read_text())[args.name]
    if args.operation == "lesson":
        print(canonical(compile_lesson(parse_author(raw), "visual-fixture", 1)[0]).decode())
    else:
        asyncio.run(run(raw))
