"""Run-bound teaching capabilities. The caller owns tool receipts and the final chat commit."""

from __future__ import annotations

import math
import re
import unicodedata
from collections.abc import Sequence
from decimal import Decimal
from typing import Any

from physicsos_api.agent.answer_citations import strip_markers
from physicsos_api.agent.answer_verification import (
    _numeric,
    _plain,
    _unit,
    assess_answer,
    final_after_check,
    is_collision_velocity_question,
    public_verification,
    question_digest,
    question_text,
)
from physicsos_api.agent.collision_verification import is_collision_candidate, verify_collision
from physicsos_api.agent.pi_contract import PI_TEACHING_POLICY, Draft
from physicsos_api.agent.problem_context import RunInputError, TutorInput
from physicsos_api.agent.search import SearxngSearchClient, sanitize_public_query
from physicsos_api.agent.visual_dispatch import (
    ACCEPTED_TEXT,
    AUTHOR_ROLES,
    author_requested,
    infer_mode,
    revising,
)
from physicsos_api.conversations.problems import ProblemAccessDenied, _active_owner
from physicsos_api.core.errors import ApiError
from physicsos_api.db.repository import canonical_digest
from physicsos_api.generation.visual_jobs import requested_pages, submit_visual_job
from physicsos_api.generation.visual_problem_gate import VisualProblemGateError, _confirmed, _locked
from physicsos_api.physics.client import PhysicsRejected, PhysicsRuntimeClient, PhysicsUnavailable
from physicsos_api.schemas import WebCitation

_PUBLIC_SEARCH = re.compile(
    r"(?:联网|上网|网上|网络|互联网|网页)\s*(?:帮我)?\s*(?:搜索|搜|检索|查)|"
    r"(?:搜索|检索|查找|查询|查阅|搜一下).{0,12}(?:公开(?:的)?(?:资料|来源|网页|文献)|网上|互联网)|"
    r"\b(?:web search|search (?:the )?(?:web|internet)|browse (?:the )?web|"
    r"(?:search|look up)\b[^\n.!?]{0,60}\b(?:online|on the (?:web|internet)|public (?:sources|websites)))\b",
    re.I,
)
_SEARCH_COMMAND = re.compile(r"^/search(?:\s+|$)", re.I)
_PRIVATE_SEARCH = re.compile(
    r"不要|不用|无需|不必|禁止|先别|别(?:再|去|用|联网|上网|搜|查)|不(?:联网|上网|搜索|检索)|"
    r"隐私|保密|私密|私有|校内|内部|附件|笔记|记忆|聊天记录|历史对话|学生姓名|学号|成绩单|"
    r"身份证|手机号|密码|密钥|令牌|[^\s@]+@[^\s@]+|(?<!\d)\d{7,}(?!\d)|"
    r"\b(?:(?:no|not|never|without|don['’]?t)\s+(?:doing a )?(?:search|browse|look up|web search)|"
    r"private|confidential|internal|attached|attachment|"
    r"notes?|memory|chat history|student (?:name|id|record)|password|api[_ -]?key)\b|"
    r"https?://|www\.|(?:data|file|ftp):|%PDF-|<[^>]+>",
    re.I,
)
_PRIVATE_INPUT = (
    "attachment_ids",
    "problem_ref",
    "context_items",
    "selected_context",
    "active_skill_ids",
    "project_id",
    "workspace_id",
    "memory_refs",
    "session_summary",
)
_COLLISION_FOLLOWUP = re.compile(
    r"(?:(?:请|帮我|再|重新|独立|把本题)\s*)*(?:求解|求出|计算|复核|核验|验算|重算|算|求)\s*"
    r"(?:(?:本题|这道题|碰后|碰撞后|两球|两物体)(?:的)?\s*)*(?:共同速度)?[。？?！!]?\s*$"
)
_VERIFY = re.compile(r"^/verify(?:\s|$)", re.I)
_UNSAFE_DRAFT = re.compile(
    r"https?\s*:|www\.|\b(?:javascript|vbscript|data|file|ftp|blob|mailto)\s*:|\]\s*\(|"
    r"^\s*\[[^\]\n]+\]:|</?[A-Za-z][^>]*>|<!|<\s*[|｜]|%PDF-|```(?:physicsos-claims|tool)|"
    r"\b(?:PASS|(?:already |independently )verified|verified by|confirmed by (?:the )?teacher|"
    r"teacher (?:has )?confirmed)\b|"
    r"(?:已|已经|经)(?:独立|物理|引擎|仿真|工具|教师|老师|计算)*\s*(?:核验|校验|验证|验算|审校|确认)|"
    r"(?:核验|校验|验证|审校)\s*通过|(?:教师|老师)(?:已|已經|已经|刚刚)(?:核实|核对|确认)|"
    r"(?:已|已经|成功)(?:提交|派单|接单|委派|生成|制作|发布|检索|找到|查到)|"
    r"(?:已|已经|成功)(?:记住|保存)(?:了)?(?:长期记忆|学习偏好)?|"
    r"\[\s*(?:web|source)\s*:|(?:资料|引文|文献|参考)(?:来源|出处)\s*[:：]|\b(?:source|references?)\s*:|"
    r"\b(?:successfully (?:submitted|published|generated|saved)|job (?:accepted|queued|ready))\b",
    re.I | re.M,
)
_NUMERIC_CONCLUSION = re.compile(
    r"[=≈＝]\s*[+-]?[\d.]|(?:数值|答案|结果|速度|时间|距离|质量|电流|电压|加速度)"
    r"(?:为|是|等于|约为)\s*[负零一二三四五六七八九十百千万两\d]|"
    r"\b(?:equals|is approximately|(?:answer|result)\s*(?:is|:))\s*[+-]?[\d.]",
    re.I,
)
_VISUAL_NEEDS_INPUT = {
    "VISUAL_PROBLEM_NEEDS_INPUT",
    "VISUAL_PROBLEM_SELECTION_CONFLICT",
    "VISUAL_PROBLEM_CHANGED",
    "VISUAL_ATTACHMENT_NOT_FOUND",
    "VISUAL_INPUT_PAGES",
    "VISUAL_SOURCE_UNAVAILABLE",
}
_WORK_DECLINED = re.compile(
    r"(?:不要|不用|不必|无需|先别|别再?|停止|取消)\s*(?:再|实际|真的)?\s*(?:生成|制作|创建|提交|派单)|"
    r"\b(?:cancel|never|don['’]?t|do not)\s+(?:make|create|generate|submit|build)\b",
    re.I,
)


async def _reauthorize(tutor: TutorInput, *, check_blobs: bool = False) -> None:
    await tutor.recheck(check_blobs=check_blobs)
    if tutor.problem is None:  # A ledger-bound recheck already checks the owner.
        try:
            async with tutor.database.sessions() as db:
                await _active_owner(db, tutor.actor)
        except ProblemAccessDenied:
            raise RunInputError("OWNER_AUTHORIZATION_UNAVAILABLE") from None


def _public_query(tutor: TutorInput) -> str:
    state = tutor.claim.state
    policy = state.get(PI_TEACHING_POLICY)
    if (
        state.get("search_enabled") is not True
        or tutor.protected
        or tutor.ids
        or any(state.get(key) for key in _PRIVATE_INPUT)
        or state.get("scene_id") is not None
        or state.get("scene_revision") is not None
        or state.get("context_scope") == "full"
        or (isinstance(policy, dict) and policy.get("projectId") is not None)
    ):
        return ""
    text = re.sub(r"\s+", " ", tutor.question.strip())
    # Test the full text before truncation. Do not send partial private messages.
    check = unicodedata.normalize("NFKC", text)
    if _PRIVATE_SEARCH.search(check) or any(not ch.isprintable() for ch in text):
        return ""
    if not (
        _SEARCH_COMMAND.match(check)
        or str(state.get("slash_command") or "").strip().lower() == "/search"
        or _PUBLIC_SEARCH.search(check)
    ):
        return ""
    return sanitize_public_query(_SEARCH_COMMAND.sub("", text, count=1))


async def search_public(tutor: TutorInput, search: SearxngSearchClient) -> list[WebCitation]:
    """Use only explicit current-turn consent and the raw user text, never a page URL."""
    query = _public_query(tutor)
    if not query or not search.enabled:
        return []
    await _reauthorize(tutor)
    return list(await search.search(query, limit=6))


async def read_search_excerpt(
    tutor: TutorInput, search: SearxngSearchClient, hits: Sequence[WebCitation]
) -> dict[str, str] | None:
    if not hits or not _public_query(tutor):
        return None
    await _reauthorize(tutor)
    page = await search.fetch_public_page(hits[0].url, max_chars=800)
    if not (excerpt := page.get("content", "").strip()):
        return None
    return {"url": page["url"], "title": page["title"], "excerpt": excerpt[:800]}


def trusted_teaching_prose(text: str) -> bool:
    return _UNSAFE_DRAFT.search(unicodedata.normalize("NFKC", strip_markers(text))) is None


def is_collision_turn(tutor: TutorInput) -> bool:
    """The bound common-velocity check applies to this turn, not a conceptual follow-up."""
    problem = tutor.problem or {}
    stem = problem.get("stem")
    slash = tutor.claim.state.get("slash_command")
    if not isinstance(stem, str) or _scene(tutor) is not None or author_requested(tutor.question, slash):
        return False
    # This is only a dispatch hint. The independent verifier checks whether any
    # selected page or teacher transcription can actually supply the needed facts.
    materials = [
        stem,
        *(p.get("text") for p in problem.get("sourceTextPages", []) if not p.get("requiresTranscription")),
        *(p.get("text") for p in problem.get("transcriptions", []) if p.get("confirmedBy") == "teacher"),
    ]
    if not any(isinstance(text, str) and is_collision_candidate(text) for text in materials):
        return False
    text = question_text(tutor.question)
    return text == question_text(stem) or bool(
        _COLLISION_FOLLOWUP.fullmatch(text)
        or ((slash == "/verify" or _VERIFY.match(tutor.question.strip())) and not text)
    )


def _scene(tutor: TutorInput) -> dict[str, Any] | None:
    state = tutor.claim.state
    if state.get("scene_id") is None and state.get("scene_revision") is None:
        return None
    return {"id": state.get("scene_id"), "revision": state.get("scene_revision")}


def _proof_binding(tutor: TutorInput, question: str) -> dict[str, Any]:
    return {
        "runId": tutor.claim.run_id,
        "inputSha256": tutor.claim.input_sha256,
        "inputStamp": tutor.stamp,
        "questionSha256": question_digest(question),
    }


def _corrected_incline(tutor: TutorInput) -> tuple[str, float, float] | None:
    problem = tutor.problem
    slash = tutor.claim.state.get("slash_command")
    if (
        not problem
        or not problem.get("corrections")
        or tutor.needs_confirmation
        or not (slash == "/verify" or _VERIFY.match(tutor.question.strip()))
    ):
        return None
    try:
        facts, targets = _confirmed(_locked(problem))
    except VisualProblemGateError:
        return None
    if targets != {"acceleration"} or set(facts) - {
        "mass",
        "gravity",
        "incline_angle",
        "frictionless_surface",
        "surface_geometry",
        "at_rest",
        "initial_velocity",
    }:
        return None
    givens = {key: row["value"] for key, row in facts.items()}
    mass, gravity, angle = (givens.get(key) for key in ("mass", "gravity", "incline_angle"))
    if not (
        isinstance(mass, int | float)
        and 0 < mass <= 1_000_000
        and isinstance(gravity, int | float)
        and 0 < gravity <= 100
        and isinstance(angle, int | float)
        and 0 < angle < 90
        and givens.get("frictionless_surface") is True
        and givens.get("surface_geometry", "inclined") == "inclined"
        and givens.get("initial_velocity", 0) == 0
    ):
        return None
    # Rebuild only this supported stem from the verified fact lock. Never append a correction to old inputs.
    return (
        f"质量为 {mass} kg 的物体在倾角 {angle}° 的光滑斜面上从静止释放，"
        f"g = {gravity} m/s²。求沿斜面加速度。",
        gravity * math.sin(math.radians(angle)),
        angle,
    )


def proof_question(tutor: TutorInput) -> str | None:
    corrected = _corrected_incline(tutor)
    return corrected[0] if corrected else tutor.verification_question


async def physics_proof(
    tutor: TutorInput, physics: PhysicsRuntimeClient, operation_id: str
) -> dict[str, Any]:
    """Return a private receipt envelope. Only status, code, receiptId and quantities are tool output."""
    collision = is_collision_turn(tutor)
    original = tutor.question if collision else proof_question(tutor)
    proof: dict[str, Any] = {
        **_proof_binding(tutor, original or ""),
        "kind": "collision" if collision else "question",
        "status": "unverified",
        "code": "UNSUPPORTED_PROBLEM",
        "receiptId": None,
        "quantities": [],
    }
    if not collision and (not original or not question_text(original)):
        if tutor.needs_confirmation:
            proof.update(status="needs_input", code="CONDITIONS_UNCONFIRMED")
        return proof

    await _reauthorize(tutor, check_blobs=True)
    try:
        if collision:
            assert tutor.problem is not None
            return {**proof, **await verify_collision(tutor.problem, physics, operation_id=operation_id)}
        if not physics.enabled:
            return {**proof, "code": "ENGINE_UNAVAILABLE"}
        assert original is not None
        question = question_text(original)
        receipt = await physics.solve_question(question, operation_id)
    except (PhysicsUnavailable, TimeoutError):
        return {**proof, "code": "ENGINE_UNAVAILABLE"}
    except PhysicsRejected:
        return {**proof, "code": "ENGINE_REJECTED"}

    if corrected := _corrected_incline(tutor):
        snapshot = receipt.get("sceneSnapshot") or {}
        angles = [
            _numeric(parameters.get("angle"))
            for observable in snapshot.get("observableDefinitions", ())
            if isinstance(observable, dict)
            and isinstance(parameters := observable.get("parameters"), dict)
            and parameters.get("kind") == "incline"
        ]
        raw_answers = receipt.get("answers", [])
        answers = [
            row
            for row in raw_answers
            if isinstance(row, dict) and row.get("key") in {"incline_acceleration", "acceleration"}
        ]
        accelerations = [
            _numeric(row["value"])
            for row in answers
            if row.get("unit") in {"m/s²", "m/s^2"} and "value" in row
        ]
        if (
            angles != [corrected[2]]
            or len(accelerations) != 1
            or accelerations[0] is None
            or not math.isclose(
                accelerations[0],
                corrected[1],
                rel_tol=1e-6,
                abs_tol=0.005,  # The question receipt rounds its published numbers to two decimal places.
            )
        ):
            return {**proof, "status": "conflict", "code": "ENGINE_RESULT_MISMATCH"}
        receipt = {
            **receipt,
            "answers": answers,
            "knowns": [
                *receipt.get("knowns", ()),
                {"key": "incline_angle", "value": angles[0], "unit": "deg"},
            ],
        }
    _, usable = assess_answer("", receipt, _scene(tutor), question=question)
    if not usable:
        return {**proof, "code": "ENGINE_EVIDENCE_INCOMPLETE"}
    quantities = [
        {"quantity": row["key"], "value": str(row["value"]), "unit": row["unit"]}
        for row in receipt["answers"]
        if _numeric(row["value"]) is not None and _unit(_plain(row["unit"])) is not None
    ]
    if not quantities:
        return {**proof, "code": "ENGINE_EVIDENCE_INCOMPLETE"}
    receipt_id = canonical_digest([operation_id, proof, receipt["sceneId"], receipt["revision"], quantities])
    return {
        **proof,
        "status": "verified",
        "code": "OK",
        "receiptId": "verify_" + receipt_id[:32],
        "quantities": quantities,
        "receipt": receipt,
    }


def _message(tutor: TutorInput, content: str, evidence_status: str, **fields: Any) -> dict[str, Any]:
    return {
        "runId": tutor.claim.run_id,
        "stage": "done",
        "content": content,
        "evidenceStatus": evidence_status,
        **fields,
    }


def _collision_publication(tutor: TutorInput, proof: dict[str, Any]) -> dict[str, Any]:
    status = proof.get("status")
    evidence = proof.get("evidence")
    value = evidence.get("expected") if isinstance(evidence, dict) else None
    needs_input = status == "needs_input" or (
        status not in ("verified", "conflict") and tutor.needs_confirmation
    )
    claims: list[dict[str, Any]] = []
    if (
        status == "verified"
        and isinstance(value, str)
        and len(value) <= 128
        and re.fullmatch(r"-?[0-9]+(?:\.[0-9]+)?", value)
        and isinstance(evidence, dict)
        and evidence.get("schemaVersion") == "collision-evidence/1"
        and evidence.get("problemRef") == tutor.claim.state.get("problem_ref")
        and all(k in evidence for k in ("sceneId", "sceneRevision", "engineId", "engineVersion"))
        and proof.get("receiptId") == "verify_" + canonical_digest(evidence)[:32]
    ):
        # The verifier produced the value from locked inputs and cross-checked the private engine.
        speed = Decimal(value)
        direction = "两物体碰后静止" if not speed else f"两物体共同向{'右' if speed > 0 else '左'}运动"
        content = (
            f"以向右为正，碰后的共同速度为 {value} m/s，{direction}。这一数值已用动量守恒与独立仿真核对。"
        )
        note = "核验仅覆盖碰后共同速度及单位。"
        claims.append(
            {
                "status": "verified",
                "key": "common_velocity",
                "label": "共同速度",
                "symbol": "v",
                "expectedValue": value,
                "expectedUnit": "m/s",
                "source": "physics_collision_crosscheck",
                "sceneId": evidence["sceneId"],
                "sceneRevision": evidence["sceneRevision"],
                "engineId": evidence["engineId"],
                "engineVersion": evidence["engineVersion"],
                "verifierId": "physicsos-collision-verifier",
                "verificationLevel": "CONSERVATION_VERIFIED",
                "checkIds": ["collision_event", "momentum_conservation", "engine_velocity_agreement"],
            }
        )
    elif needs_input:
        content = note = "请确认两物体的质量、碰撞前带方向的速度（或明确静止）、正方向及碰后粘连的条件。"
    elif status == "conflict":
        content = note = "独立计算和仿真回执不一致，暂不能确认碰后的共同速度。"
    else:
        content = note = "未取得本题碰撞的独立核验回执，暂不发布碰后的共同速度。"
    verified = bool(claims)
    return _message(
        tutor,
        content,
        "needs_input" if needs_input else "unverified",
        requiresTeacherConfirmation=needs_input,
        verificationCoverage="collision_common_velocity" if verified else "none",
        verification={
            "status": "verified" if verified else "conflict" if status == "conflict" else "unverified",
            "passed": verified,
            "claims": claims,
            "note": note,
            "warnings": [] if verified else [note],
        },
    )


async def publish_physics(tutor: TutorInput, draft: Draft, proof: dict[str, Any] | None) -> dict[str, Any]:
    """Project the private receipt and a draft into one public assistant payload."""
    await _reauthorize(tutor, check_blobs=True)
    collision = is_collision_turn(tutor)
    question = tutor.question if collision else proof_question(tutor)
    kind = "collision" if collision else "question"
    if (
        not question
        or not proof
        or proof.get("kind") != kind
        or any(proof.get(key) != value for key, value in _proof_binding(tutor, question).items())
    ):
        proof = {}
    if collision:
        return _collision_publication(tutor, proof)
    if proof.get("code") == "ENGINE_RESULT_MISMATCH":
        note = "确认后的原题与仿真回执不一致，暂不发布数值结论。"
        return _message(
            tutor,
            note,
            "unverified",
            verificationCoverage="none",
            verification={
                "status": "conflict",
                "passed": False,
                "claims": [],
                "note": note,
                "warnings": [note],
            },
        )

    text = strip_markers(draft.text)
    normalized = unicodedata.normalize("NFKC", text)
    receipt = proof.get("receipt") if proof.get("status") == "verified" else None
    verification, _ = assess_answer(text, receipt, _scene(tutor), question=question or tutor.question)
    status = verification["status"]
    needs_input = tutor.needs_confirmation
    coverage = "none"
    if status == "verified":
        # Even with matched scalars, the draft's prose, links and attributions are not certified.
        lines = dict.fromkeys(
            f"- {c['label'] or c['symbol'] or c['key']} = {c['expectedValue']} {c['expectedUnit']}".rstrip()
            for c in verification["claims"]
        )
        content = "本题物理引擎核对的数值和单位：\n" + "\n".join(lines)
        coverage = "numerical_claims"
    elif status == "conflict":
        content = final_after_check(text, verification, strict=True)
        coverage = "numerical_claims"
    elif (
        draft.claims
        or verification["claims"]
        or _NUMERIC_CONCLUSION.search(normalized)
        or tutor.claim.state.get("slash_command") == "/verify"
        or _VERIFY.match(tutor.question.strip())
        or is_collision_velocity_question(tutor.question)
    ):
        content = final_after_check(text, verification, strict=True)
    elif _UNSAFE_DRAFT.search(normalized):
        content = "这轮没有可安全发布的解释。请明确要讨论的概念或需要核对的条件。"
    else:
        content = text or "暂未得到可用的解释。"
    if needs_input:
        content += "\n\n题面仍需教师确认；请核对或补充相关条件。"
    return _message(
        tutor,
        content,
        "needs_input" if needs_input else "unverified",
        requiresTeacherConfirmation=needs_input,
        verificationCoverage=coverage,
        verification=public_verification(verification),
    )


async def submit_work(tutor: TutorInput) -> dict[str, Any]:
    """Write only after the caller has accepted Pi final and its proposal; there are no model inputs."""
    text, claim = tutor.question, tutor.claim
    if tutor.actor.role not in AUTHOR_ROLES:
        return _message(tutor, "目前只有教师可以生成课堂演示。", "not_submitted", code="VISUAL_FORBIDDEN")
    if not author_requested(text, claim.state.get("slash_command")) or _WORK_DECLINED.search(text):
        return _message(tutor, "本轮没有提交演示任务，请明确要演示的物理过程。", "not_submitted")
    if revising(text):
        return _message(tutor, "本轮未提交新任务。修改演示需先指定原作品。", "needs_input")
    if not 0 < len(text.strip()) <= 8_000 or text.strip().lower() == "/visualize":
        return _message(tutor, "请提供不超过 8000 字的具体演示要求。", "needs_input")
    await tutor.recheck(check_blobs=True)
    try:
        pages = requested_pages(text)
        job = await submit_visual_job(
            tutor.database,
            tutor.actor,
            session_id=claim.session_id,
            parent_run_id=claim.run_id,
            call_key="visual-author",
            brief=text,
            mode=infer_mode(text),
            attachment_ids=tutor.ids,
            pages=pages,
            parent_lease=(claim.lease_owner, claim.lease_epoch),
        )
    except ApiError as exc:
        if exc.code == "VISUAL_PARENT_LEASE_LOST":
            raise RunInputError(exc.code) from None
        if exc.code in _VISUAL_NEEDS_INPUT:
            return _message(tutor, "请核对原题、附件及所选页后重试。", "needs_input", code=exc.code)
        return _message(tutor, "演示任务未接单，请核对生成要求或任务配额。", "not_submitted", code=exc.code)

    job_id, status = job.get("id"), job.get("status")
    if (
        not isinstance(job_id, str)
        or not re.fullmatch(r"vjob_[a-f0-9]{32}", job_id)
        or job.get("sessionId") != claim.session_id
        or job.get("parentRunId") != claim.run_id
        or job.get("problemRef") != claim.state.get("problem_ref")
    ):
        return _message(tutor, "未取得可确认的演示接单回执。", "not_submitted")
    if status == "needs_input":
        return _message(tutor, "演示任务需要补充材料，请查看任务卡。", "needs_input", jobId=job_id)
    if status in ("cancelled", "failed"):
        return _message(tutor, "这项演示任务未完成，请查看任务状态。", "not_submitted", jobId=job_id)
    if status not in ("queued", "running", "ready"):
        return _message(tutor, "未取得可确认的演示接单回执。", "not_submitted")
    return _message(
        tutor,
        ACCEPTED_TEXT,
        "delegated",
        jobId=job_id,
        toolTrace=[{"name": "viz_submit", "label": "委派可视化作者", "status": "done"}],
    )
