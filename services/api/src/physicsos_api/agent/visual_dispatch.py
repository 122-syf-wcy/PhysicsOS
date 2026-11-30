from __future__ import annotations

import re
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from physicsos_api.core.errors import ApiError
from physicsos_api.schemas import Actor, OpaqueId

MCP_NAME = "physicsos.visualization"
ROLE = "visualization_author"
AUTHOR_ROLES = {"TEACHER", "SCHOOL_ADMIN", "SUPER_ADMIN"}
ACCEPTED_TEXT = "已交给可视化助手。你可以继续提问，演示就绪后我会在这里告诉你。"
Mode = Literal["auto", "3d", "animation", "experiment"]


class ToolInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Submit(ToolInput):
    brief: str = Field(min_length=1, max_length=8000)
    mode: Mode = "auto"
    pages: list[Annotated[int, Field(ge=1, le=60)]] | None = Field(default=None, min_length=1, max_length=6)
    baseVersionId: OpaqueId | None = None


class Lookup(ToolInput):
    jobId: OpaqueId | None = None


class Target(ToolInput):
    jobId: OpaqueId


class Supplement(Target):
    text: str = Field(min_length=1, max_length=4000)


_TOOLS: dict[str, tuple[type[Submit | Lookup | Target | Supplement], str]] = {
    "viz_submit": (Submit, "按教师本次要求委派后台作者。附件、身份与会话由服务端绑定。接单即结束当轮。"),
    "viz_get": (Lookup, "按教师要求查本对话的任务；不知道 jobId 时可留空以列出近期作品。不要轮询。"),
    "viz_cancel": (Target, "仅在教师明确要求取消这件作品时执行。"),
    "viz_supplement": (Supplement, "为本对话中等待补充条件的任务提供本轮教师的回复。"),
}


def mcp_tool_specs() -> list[dict[str, Any]]:
    return [
        {"name": name, "description": description, "inputSchema": schema.model_json_schema()}
        for name, (schema, description) in _TOOLS.items()
    ]


_VISUAL = re.compile(
    r"可视化|动画|演示|仿真|三维|3[ -]?d|实验|visuali[sz]|animat|simulation|experiment", re.I
)
_CREATE = re.compile(
    r"做(?:成|一|个|份|出)|制作|生成|创建|设计|搭建|画(?:出|一)|变成|自制|可视化(?:这|一下)"
    r"|用.{0,12}(?:动画|三维|3d).{0,6}(?:展示|演示)|\b(?:build|make|create|animate|visuali[sz]e)\b",
    re.I,
)
_DISCUSS = re.compile(
    r"不要|不用|先别|别再|无需|不需要|停止|取消|如何|怎么(?:才能|制作|生成)|能否介绍|是否支持"
    r"|(?:实验|演示)(?:报告|讲稿|文案|方案|教案|题库|试卷)|文字(?:版|方案)"
    r"|(?:你能不能|可以)生成.*(?:吗|[？?])$|\b(?:don['’]?t|do not|how (?:can|to|do)|cancel)\b",
    re.I,
)
_KEEP_TASK = re.compile(r"不要|不用|不需要|别|不能|如何|怎么|是否|\b(?:do not|don['’]?t|how to)\b", re.I)
_REVISION = re.compile(
    r"改一下|修改|改为|改成|改一版|重做|更新|重新生成|加(?:上|入)|换成|\brev[ia]se\b", re.I
)
_REFERENCE = re.compile(r"刚才|上一版|上一个|这个|这件|这段|这版|本作品|vwork_[a-f0-9]{32}", re.I)


def refers_to_problem(text: str) -> bool:
    """No bound run + an anaphoric request is not authority to invent a lookalike problem."""
    return bool(
        re.search(
            r"按(?:此|本|原)?题|根据.{0,12}(?:题[图干面]|题目)|(?:这[一道个张]*|该|本|原|上[一道]*)题"
            r"|题[图干面]|上(?:一)?步.{0,8}(?:动画|演示)|\b(?:this|the original|that) (?:problem|question)\b",
            text,
            re.I,
        )
        and not re.search(r"(?:不(?:要)?用|不参考|脱离|无关).{0,3}(?:原题|题目)", text)
    )


def revising(text: str) -> bool:
    return bool(
        _REVISION.search(text) and _REFERENCE.search(text) and (_VISUAL.search(text) or "作品" in text)
    )


def code_requested(slash: Any) -> bool:
    return isinstance(slash, str) and slash.lower().lstrip("/") == "visualize-code"


def author_requested(text: str, slash: str | None) -> bool:
    if code_requested(slash) or (slash or "").lower().lstrip("/") == "visualize":
        return True
    # Only the teacher's actual message grants authority to send a problem to the dedicated channel.
    return bool(
        (_CREATE.search(text) and _VISUAL.search(text) or revising(text)) and not _DISCUSS.search(text)
    )


def infer_mode(text: str) -> Mode:
    if re.search(r"三维|3[ -]?d", text, re.I):
        return "3d"
    if re.search(r"动画|animat", text, re.I):
        return "animation"
    return "experiment" if "实验" in text else "auto"


async def call_visual_tool(context: dict[str, Any], tool: str, arguments: dict[str, Any]) -> dict[str, Any]:
    from physicsos_api.generation import visual_code, visual_jobs as jobs

    actor: Actor = context["actor"]
    if actor.role not in AUTHOR_ROLES or not await context["owner_guard"].is_owner_active(actor):
        raise ApiError("VISUAL_FORBIDDEN", 403, "只有有权限的教师可以操作生成任务。")
    if tool not in _TOOLS:
        raise ApiError("VISUAL_TOOL_UNKNOWN", 400, "未知可视化工具。")
    try:
        args = _TOOLS[tool][0].model_validate(arguments)
    except ValidationError as exc:
        raise ApiError("VISUAL_TOOL_INPUT", 422, "可视化工具参数无效。") from exc
    db, session_id = context["database"], context["session_id"]
    text = context.get("teacher_text", "")
    if isinstance(args, Submit):
        if not author_requested(text, context.get("slash_command")):
            raise ApiError("VISUAL_CONFIRM_REQUIRED", 409, "请明确要求生成演示，或使用「生成演示」。")
        code = code_requested(context.get("slash_command"))
        if code and not visual_code.enabled(context["settings"]):
            raise ApiError("VISUAL_CODE_DISABLED", 503, "Three.js 作品服务暂不可用。")
        job = await jobs.submit_visual_job(
            db,
            actor,
            session_id=session_id,
            parent_run_id=context["run_id"],
            call_key="visual-author",
            brief=args.brief,
            mode=args.mode,
            attachment_ids=context.get("attachment_ids", []),
            pages=args.pages,
            base_version_id=args.baseVersionId,
            renderer="threejs" if code else "lesson",
        )
    else:
        job_id = args.jobId
        if job_id is None:
            recent = await jobs.list_visual_jobs(db, actor, session_id=session_id, limit=8)
            return {
                "ok": True,
                "tool": tool,
                "jobs": [
                    {k: item[k] for k in ("id", "title", "status", "stage", "versionId") if k in item}
                    for item in recent
                ],
            }
        job = await jobs.get_visual_job(db, actor, job_id, session_id=session_id)
        if job["sessionId"] != session_id:
            raise ApiError("VISUAL_JOB_NOT_FOUND", 404, "未找到本会话的任务。")
        if tool == "viz_cancel":
            if not re.search(r"(?:取消|停止生成|\bcancel\b)", text, re.I) or _KEEP_TASK.search(text):
                raise ApiError("VISUAL_CONFIRM_REQUIRED", 409, "请先确认取消生成。")
            job = await jobs.cancel_visual_job(db, actor, job_id)
        elif isinstance(args, Supplement):
            job = await jobs.supplement_visual_job(
                db, actor, args.jobId, text=text, attachment_ids=context.get("attachment_ids", [])
            )
    return {"ok": True, "tool": tool, "job": job}


async def explicit_handoff(context: dict[str, Any]) -> dict[str, Any] | None:
    text, slash = context.get("teacher_text", ""), context.get("slash_command")
    if not author_requested(text, slash):
        return None
    if context["actor"].role not in AUTHOR_ROLES:
        return {
            "content": "目前只有教师可以生成课堂演示。",
            "evidenceStatus": "not_submitted",
            "code": "VISUAL_FORBIDDEN",
        }
    if not text.strip() or len(text) > 8000:
        return {
            "content": "请提供不超过 8000 字的演示要求，较长题目可用附件。",
            "evidenceStatus": "not_submitted",
        }
    try:
        from physicsos_api.generation.visual_jobs import list_visual_jobs, requested_pages

        args: dict[str, Any] = {"brief": text, "mode": infer_mode(text), "pages": requested_pages(text)}
        if revising(text) or code_requested(slash) and "vwork_" in text:
            rows = await list_visual_jobs(
                context["database"],
                context["actor"],
                session_id=context["session_id"],
                for_run=context["run_id"],
                limit=20,
            )
            ready = [
                r for r in rows if r["status"] == "ready" and r.get("versionId") and not r.get("superseded")
            ]
            specified = [r for r in ready if r["versionId"] in text or r["title"] in text]
            targets = specified or (ready[:1] if re.search(r"刚才|上一版|上一个", text) else ready)
            if len(targets) != 1 or ("vwork_" in text and not specified):
                return {
                    "content": "请说明要修改的作品名称，或附上它的私有链接。",
                    "evidenceStatus": "needs_input",
                }
            args["baseVersionId"] = targets[0]["versionId"]
        result = await call_visual_tool(context, "viz_submit", args)
    except ApiError as exc:
        return {
            "content": exc.message,
            "evidenceStatus": "needs_input" if exc.code.startswith("VISUAL_PROBLEM_") else "not_submitted",
            "code": exc.code,
        }
    if result["job"]["status"] == "needs_input":
        return {
            "content": result["job"]["message"],
            "evidenceStatus": "needs_input",
            "jobId": result["job"]["id"],
            "code": result["job"].get("code"),
        }
    return {
        "content": ACCEPTED_TEXT,
        "evidenceStatus": "delegated",
        "jobId": result["job"]["id"],
        "toolTrace": [{"name": "viz_submit", "label": "委派可视化作者", "status": "done"}],
    }
