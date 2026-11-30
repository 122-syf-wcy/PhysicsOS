from __future__ import annotations

from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from physicsos_api.agent import visual_dispatch as dispatch
from physicsos_api.agent import visual_present as present
from physicsos_api.agent import visual_worker as executor
from physicsos_api.core.errors import ApiError
from physicsos_api.schemas import Actor


@pytest.mark.parametrize(
    ("text", "command", "expected"),
    [
        ("把这道题做成可以暂停的 3D 动画", None, True),
        ("制作一个可调参的电磁实验演示", None, True),
        ("请生成这张题图的可视化题解", None, True),
        ("用这张题图", "/visualize", True),
        ("支持力做功吗？", None, False),
        ("请分析我上传的附件内容。", None, False),
        ("请推荐一个已有的 3D 实验", None, False),
        ("不要生成动画，先解释", None, False),
        ("如何生成动画？", None, False),
        ("可以生成动画吗？", None, False),
    ],
)
def test_explicit_visual_intent(text, command, expected):
    assert dispatch.author_requested(text, command) is expected


actor = Actor(
    account_id="teacher-one",
    owner_key="school-a:teacher",
    school_id="school-a",
    username="teacher",
    role="TEACHER",
)


def context(text="请制作一个斜面动画"):
    return {
        "actor": actor,
        "owner_guard": SimpleNamespace(is_owner_active=AsyncMock(return_value=True)),
        "database": object(),
        "session_id": "s1",
        "run_id": "r1",
        "teacher_text": text,
        "attachment_ids": ["attached-to-this-question"],
    }


@pytest.mark.asyncio
async def test_handoff_returns_before_model_and_uses_only_trusted_refs(monkeypatch):
    from physicsos_api.generation import visual_jobs

    submit = AsyncMock(return_value={"id": "vjob1", "status": "queued"})
    monkeypatch.setattr(visual_jobs, "submit_visual_job", submit)
    ctx = context()
    assert (await dispatch.explicit_handoff(ctx))["jobId"] == "vjob1"
    assert submit.await_args.kwargs["attachment_ids"] == ctx["attachment_ids"]
    assert submit.await_args.kwargs["parent_run_id"] == "r1"
    for forbidden in ({"owner": "teacher-two"}, {"attachment_ids": ["other"]}, {"apiKey": "not-a-key"}):
        with pytest.raises(ApiError):
            await dispatch.call_visual_tool(ctx, "viz_submit", {"brief": "demo", **forbidden})
    assert await dispatch.explicit_handoff(context("先讲解受力")) is None
    assert submit.await_count == 1


@pytest.mark.asyncio
async def test_model_cannot_treat_a_negative_request_as_permission_to_cancel(monkeypatch):
    from physicsos_api.generation import visual_jobs

    cancel = AsyncMock()
    monkeypatch.setattr(visual_jobs, "get_visual_job", AsyncMock(return_value={"sessionId": "s1"}))
    monkeypatch.setattr(visual_jobs, "cancel_visual_job", cancel)
    with pytest.raises(ApiError, match="请先确认取消生成"):
        await dispatch.call_visual_tool(context("不要取消正在生成的实验"), "viz_cancel", {"jobId": "j1"})
    cancel.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("should_repair", [False, True])
async def test_validation_only_repairs_content_never_publishes_failure(monkeypatch, should_repair):
    claim = executor.jobs.VisualJobClaim(
        job_id="j",
        worker_id="worker",
        lease_epoch=2,
        actor=actor,
        session_id="s1",
        parent_run_id="r1",
        brief="斜面受力分析",
        mode="3d",
        attachment_ids=[],
        pages=None,
        base_version_id=None,
        base_lesson=None,
        checkpoints={},
        revision=1,
    )
    service = executor.VisualWorker(None, None, None, None)
    monkeypatch.setattr(service, "_check", AsyncMock())
    author = AsyncMock(return_value={"lesson": {"title": "斜面受力分析"}})
    monkeypatch.setattr(service, "_author", author)
    err = ValueError("invalid scene")
    err.repairable = should_repair
    monkeypatch.setattr(executor, "validate_lesson", AsyncMock(side_effect=err))
    monkeypatch.setattr(executor.jobs, "transition_visual_job", AsyncMock())
    publish = AsyncMock()
    monkeypatch.setattr(executor.jobs, "complete_visual_job", publish)
    with pytest.raises(ValueError):
        await service.execute(claim)
    assert author.await_count == (2 if should_repair else 1)
    publish.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("previous_outcome_unknown", [True, False])
async def test_completion_uses_validated_work_without_second_provider_call(
    monkeypatch, previous_outcome_unknown
):
    job = {"id": "j", "sessionId": "s", "status": "ready", "versionId": "v", "parentRunId": "r"}
    monkeypatch.setattr(present.visual_jobs, "get_visual_job", AsyncMock(return_value=job))
    monkeypatch.setattr(
        present.visual_jobs,
        "get_visual_work",
        AsyncMock(return_value={"title": "斜面", "lesson": {"steps": [{"title": "受力"}]}}),
    )
    repo = SimpleNamespace(begin_model_step=AsyncMock(), commit_step=AsyncMock())
    monkeypatch.setattr(present, "RunRepository", lambda _: repo)

    @asynccontextmanager
    async def sessions():
        yield object()

    gateway = Mock()
    gateway.get_chat_model.return_value.ainvoke = AsyncMock(side_effect=RuntimeError("offline"))
    worker = SimpleNamespace(
        database=SimpleNamespace(sessions=sessions),
        graphs=SimpleNamespace(models=gateway),
        worker_id="worker",
        _require_owner=AsyncMock(),
    )
    claim = SimpleNamespace(
        run_id="notice",
        session_id="s",
        step_index=0,
        cursor="accepted",
        lease_epoch=1,
        input_sha256="s",
        state={"jobId": "j", "versionId": "v", "model_id": "teacher-chat"},
    )
    if previous_outcome_unknown:
        claim.state["pending_model_step"] = "old-attempt"
    await present.present_visualization(worker, claim, actor)
    assert gateway.get_chat_model.call_count == int(not previous_outcome_unknown)
    event = repo.commit_step.await_args.kwargs["event_payload"]
    assert event["action"] == {"type": "present_visualization", "versionId": "v"}
    assert event["visualizationJobId"] == "j" and event["presentationSource"] == "validated_summary"
