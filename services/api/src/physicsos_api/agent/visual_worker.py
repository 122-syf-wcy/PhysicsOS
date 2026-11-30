from __future__ import annotations

import asyncio
import logging
import signal
from contextlib import AsyncExitStack, suppress
from typing import Any
from uuid import uuid4

from sqlalchemy.exc import SQLAlchemyError

from physicsos_api.core.config import Settings, get_settings
from physicsos_api.core.db import Database
from physicsos_api.core.errors import ApiError
from physicsos_api.db.repository import LeaseLost
from physicsos_api.generation import visual_code
from physicsos_api.generation import visual_jobs as jobs
from physicsos_api.generation.visual_author import VisualAuthorError, author_code, author_lesson
from physicsos_api.generation.visual_lesson import validate_lesson
from physicsos_api.identity.provider import NativeIdentityProvider
from physicsos_api.physics.client import PhysicsRuntimeClient

logger = logging.getLogger(__name__)
LEASE_SECONDS = 120


class VisualWorker:
    """Owns a generation slot; never owns a chat session's active-run slot."""

    def __init__(self, settings: Settings, database: Database, auth: Any, physics: Any) -> None:
        self.settings, self.database, self.auth, self.physics = settings, database, auth, physics
        self.worker_id = f"viz-{uuid4()}"

    async def _check(self, claim: jobs.VisualJobClaim) -> None:
        if not await self.auth.is_owner_active(claim.actor):
            raise ApiError("VISUAL_OWNER_CHANGED", 403, "教师或学校的权限已变更。")
        if not await jobs.renew_visual_lease(self.database, claim, lease_seconds=LEASE_SECONDS):
            raise LeaseLost("visualization job is no longer owned by this worker")

    async def _heartbeat(self, claim: jobs.VisualJobClaim) -> None:
        while True:
            await asyncio.sleep(LEASE_SECONDS / 4)
            await self._check(claim)

    async def _author(
        self, claim: jobs.VisualJobClaim, step: str, base: dict[str, Any] | None, feedback: str | None
    ) -> dict[str, Any]:
        if step in claim.checkpoints:
            return claim.checkpoints[step]
        await self._check(claim)
        attempt = await jobs.begin_visual_attempt(self.database, claim, step=step)
        try:
            output = await author_lesson(
                self.database,
                self.settings,
                claim.actor,
                brief=claim.brief,
                mode=claim.mode,
                attachment_ids=list(claim.attachment_ids),
                pages=claim.pages,
                base_lesson=base,
                feedback=feedback,
                claim=claim,
                attempt_key=f"{step}:{attempt}",
            )
        except VisualAuthorError as exc:
            await jobs.finish_visual_attempt(
                self.database,
                claim,
                attempt,
                outcome="unknown" if exc.outcome_unknown else "rejected",
                code=exc.code,
            )
            raise
        except jobs.VisualLeaseLost:
            raise
        except ApiError as exc:
            await jobs.finish_visual_attempt(self.database, claim, attempt, outcome="rejected", code=exc.code)
            raise
        await jobs.finish_visual_attempt(
            self.database, claim, attempt, outcome="completed", checkpoint=output
        )
        return output

    async def _code_author(
        self,
        claim: jobs.VisualJobClaim,
        step: str,
        lesson: dict[str, Any],
        files: dict[str, str] | None,
        feedback: str | None,
    ) -> dict[str, str]:
        if step in claim.checkpoints:
            return claim.checkpoints[step]["files"]
        await self._check(claim)
        attempt = await jobs.begin_visual_attempt(self.database, claim, step=step)
        try:
            output = await author_code(
                self.database,
                self.settings,
                claim,
                lesson,
                attempt_key=f"{step}:{attempt}",
                base_files=files,
                feedback=feedback,
            )
        except jobs.VisualLeaseLost:
            raise
        except ApiError as exc:
            await jobs.finish_visual_attempt(
                self.database,
                claim,
                attempt,
                outcome="unknown" if getattr(exc, "outcome_unknown", False) else "rejected",
                code=exc.code,
            )
            raise
        files = output["files"]
        visual_code.source_hash(files)
        await jobs.finish_visual_attempt(self.database, claim, attempt, checkpoint={"files": files})
        return files

    async def _code_pipeline(
        self,
        claim: jobs.VisualJobClaim,
        lesson: dict[str, Any],
        report: dict[str, Any],
        *,
        allow_repair: bool,
    ) -> dict[str, Any]:
        steps = ("code-repair",) if "code-repair" in claim.checkpoints else ("code-author", "code-repair")
        files, feedback = claim.base_files, None
        continuing = any(step in claim.checkpoints for step in steps)
        for index, step in enumerate(steps):
            await jobs.transition_visual_job(self.database, claim, stage="authoring", code_handoff=index == 0)
            files = await self._code_author(claim, step, lesson, files, feedback)
            await jobs.transition_visual_job(self.database, claim, stage="building")
            try:
                saved = claim.built_code
                sha = visual_code.source_hash(files)
                bundle = (
                    visual_code.checked_bundle(saved, sha)
                    if saved and saved.get("sourceSha256") == sha
                    else await visual_code.build_source(self.settings, files)
                )
                await jobs.save_code_build(self.database, claim, bundle)
                await jobs.transition_visual_job(self.database, claim, stage="validating")
                return await visual_code.verify_code(self.settings, lesson, report, bundle)
            except ApiError as exc:
                # Resuming a completed source snapshot is a zero-model operation, even on content rejection.
                if (
                    step != "code-author"
                    or continuing
                    or not allow_repair
                    or not getattr(exc, "repairable", False)
                ):
                    raise
                feedback = (
                    exc.author_feedback if isinstance(exc, visual_code.VisualCodeError) else None
                ) or exc.message
        raise RuntimeError("visual code pipeline ended without a receipt")

    async def execute(self, claim: jobs.VisualJobClaim) -> None:
        await self._check(claim)
        if claim.renderer == "threejs" and not visual_code.enabled(self.settings):
            raise ApiError("VISUAL_CODE_DISABLED", 503, "Three.js 作品服务暂不可用。")
        await jobs.transition_visual_job(self.database, claim, stage="authoring")
        base, feedback = claim.base_lesson, None
        for step in ("repair",) if "repair" in claim.checkpoints else ("author", "repair"):
            result = await self._author(claim, step, base, feedback)
            question = result.get("question")
            if isinstance(question, str) and question.strip():
                await jobs.transition_visual_job(
                    self.database, claim, stage="needs_input", message=question[:1000]
                )
                return
            raw = result.get("lesson")
            if not isinstance(raw, dict):
                raise ApiError("VISUAL_AUTHOR_FORMAT", 422, "作者未返回可解析的场景。")
            if raw.get("status") in {"needs_material", "unsupported"}:
                await jobs.transition_visual_job(
                    self.database,
                    claim,
                    stage="needs_input" if raw["status"] == "needs_material" else "failed",
                    message=str(raw.get("reason") or "目前无法在给定条件下核验这件演示。")[:1000],
                )
                return
            await self._check(claim)
            await jobs.transition_visual_job(self.database, claim, stage="candidate")
            await jobs.transition_visual_job(self.database, claim, stage="validating")
            try:
                alignment = None
                if getattr(claim, "problem_binding", None) is not None:
                    from physicsos_api.generation.visual_problem_gate import verify_problem_lesson

                    context = await jobs.load_author_context(self.database, claim)
                    if context is None:
                        raise ApiError("VISUAL_SOURCE_UNAVAILABLE", 404, "原题不可用。")
                    alignment = verify_problem_lesson(context, raw)
                verified = await validate_lesson(
                    raw,
                    settings=self.settings,
                    physics=self.physics,
                    job_id=claim.job_id,
                    attempt_id=f"{claim.job_id}:{claim.lease_epoch}:{step}",
                    lease_epoch=claim.lease_epoch,
                    owner_key=claim.actor.owner_key,
                )
            except Exception as exc:
                if getattr(exc, "code", None) == "VISUAL_PROBLEM_NEEDS_INPUT":
                    await jobs.transition_visual_job(self.database, claim, stage="needs_input")
                    return
                # A second paid call can repair content, not infrastructure or an unknown outcome.
                if (
                    step == "author"
                    and getattr(exc, "repairable", False)
                    and not any(key.startswith("code-") for key in claim.checkpoints)
                ):
                    base, feedback = raw, str(exc)[:600]
                    await jobs.transition_visual_job(
                        self.database, claim, stage="authoring", message="按校验结果修正场景"
                    )
                    continue
                raise
            report = verified["report"]
            if claim.renderer == "threejs":
                report = {
                    **report,
                    "codeArtifact": await self._code_pipeline(
                        claim, verified["lesson"], report, allow_repair=step == "author"
                    ),
                }
            await self._check(claim)
            await jobs.complete_visual_job(
                self.database,
                claim,
                lesson=verified["lesson"],
                validation={
                    **report,
                    **({"problemAlignment": alignment} if alignment is not None else {}),
                },
            )
            return

    async def run_once(self) -> bool:
        claim = await jobs.claim_visual_job(self.database, self.worker_id, lease_seconds=LEASE_SECONDS)
        if claim is None:
            return False
        task = asyncio.create_task(self.execute(claim))
        heart = asyncio.create_task(self._heartbeat(claim))
        try:
            completed, _ = await asyncio.wait((task, heart), return_when=asyncio.FIRST_COMPLETED)
            for item in completed:
                item.result()
        except VisualAuthorError:
            # finish_visual_attempt already recorded failed or needs_input in a fenced transaction.
            pass
        except (LeaseLost, jobs.VisualLeaseLost, SQLAlchemyError):
            logger.info("Visual task lost lease or database connection: %s", claim.job_id)
        except Exception as exc:
            code = getattr(exc, "code", "VISUAL_PROCESSING_FAILED")
            logger.warning("Visual task %s: %s", claim.job_id, code)
            with suppress(LeaseLost, ApiError):
                await jobs.transition_visual_job(self.database, claim, stage="failed", code=code)
        finally:
            task.cancel()
            heart.cancel()
            await asyncio.gather(task, heart, return_exceptions=True)
        return True


async def _consume(operation: Any, stop: asyncio.Event, delay: float) -> None:
    while not stop.is_set():
        try:
            if await operation():
                continue
        except Exception as exc:
            logger.warning("Visual queue temporarily unavailable (%s)", type(exc).__name__)
        with suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), delay)


async def serve(settings: Settings) -> None:
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for signum in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(signum, stop.set)
    async with AsyncExitStack() as stack:
        db = Database(settings)
        stack.push_async_callback(db.close)
        auth = NativeIdentityProvider(db)
        stack.push_async_callback(auth.close)
        physics = PhysicsRuntimeClient(settings)
        stack.push_async_callback(physics.close)
        worker = VisualWorker(settings, db, auth, physics)
        tasks = [
            asyncio.create_task(_consume(worker.run_once, stop, 1.5)),
            asyncio.create_task(_consume(lambda: jobs.claim_visual_delivery(db), stop, 2.0)),
        ]
        try:
            await stop.wait()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    asyncio.run(serve(get_settings()))
