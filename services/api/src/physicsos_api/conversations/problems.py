"""Problem authority. Selection and revision writers share the session's event-sequence lock."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import stat
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import Any
from uuid import uuid4

from pydantic import model_validator
from pypdf import PdfReader
from sqlalchemy import Select, String, and_, cast, exists, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from physicsos_api.conversations.attachments import (
    MAX_ATTACHMENT_BYTES,
    MAX_EXTRACTED_TEXT_CHARS,
    MAX_PDF_PAGES,
)
from physicsos_api.conversations.problem_models import ConversationProblem as Problem
from physicsos_api.conversations.problem_models import ConversationProblemVersion as Version
from physicsos_api.conversations.problem_models import ProblemSceneSource
from physicsos_api.conversations.problem_models import RunProblemBinding as Binding
from physicsos_api.conversations.pubsub import SESSION_EVENTS_CHANNEL, emit_pg_notify
from physicsos_api.conversations.timeline import published_run, visible_event
from physicsos_api.core.db import Database
from physicsos_api.db.models import AgentAttachment, AgentEvent, AgentOutbox, AgentRun, AgentSession
from physicsos_api.identity.models import AuthAccountDeletion, AuthSchool, AuthUser
from physicsos_api.identity.provider import NativeIdentityProvider
from physicsos_api.schemas import (
    Actor,
    AgentRequest,
    ExistingProblemRef,
    NewProblemRef,
    NonEmptyText,
    OpaqueId,
    ProblemPage,
    ProblemRevisionNumber,
    StrictModel,
)


class ProblemError(Exception):
    def __init__(self, code: str, status: int, message: str) -> None:
        self.code, self.status = code, status
        super().__init__(message)


class ProblemAccessDenied(ProblemError):
    def __init__(self) -> None:
        super().__init__("PROBLEM_SOURCE_CHANGED", 404, "题目或来源不可访问，请重新选择。")


class ConfirmedTranscription(StrictModel):
    attachment_id: OpaqueId
    page: ProblemPage | None = None
    text: NonEmptyText


class ProblemPatch(StrictModel):
    expected_revision: ProblemRevisionNumber
    request_id: OpaqueId | None = None
    stem: NonEmptyText | None = None
    correction: NonEmptyText | None = None
    transcription: ConfirmedTranscription | None = None

    @model_validator(mode="after")
    def has_change(self) -> ProblemPatch:
        if not any((self.stem, self.correction, self.transcription)):
            raise ValueError("supply a replacement stem, correction or confirmed transcription")
        return self


def _digest(data: Any) -> str:
    return hashlib.sha256(
        json.dumps(data, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()
    ).hexdigest()


def configure_problem_owner_guard(database: Database, provider: object) -> None:
    factory = getattr(database, "sessions", None)
    if (
        isinstance(factory, async_sessionmaker)
        and not isinstance(provider, NativeIdentityProvider)
        and callable(getattr(provider, "is_owner_active", None))
    ):
        factory.configure(info={**factory.kw.get("info", {}), "problem_owner_guard": provider})


async def _active_owner(db: AsyncSession, actor: Actor, *, lock: bool = False) -> None:
    guard = db.info.get("problem_owner_guard")
    if guard is not None:
        if await guard.is_owner_active(actor):
            return
    else:
        stmt = (
            select(AuthUser.id)
            .join(AuthSchool, AuthSchool.id == AuthUser.school_id)
            .where(
                AuthUser.id == actor.account_id,
                AuthUser.owner_key == actor.owner_key,
                AuthUser.school_id == actor.school_id,
                AuthUser.role == actor.role,
                AuthUser.status == "active",
                AuthSchool.status == "active",
                ~exists().where(AuthAccountDeletion.owner_key == actor.owner_key),
            )
        )
        if await db.scalar(stmt.with_for_update(read=True) if lock else stmt) is not None:
            return
    raise ProblemAccessDenied()


def _owned(cls: Any, actor: Actor) -> Any:
    return and_(
        cls.account_id == actor.account_id, cls.owner_key == actor.owner_key, cls.school_id == actor.school_id
    )


async def lock_problem_session(db: AsyncSession, actor: Actor, sid: str) -> AgentSession | None:
    criteria = (
        AgentSession.id == sid,
        _owned(AgentSession, actor),
        AgentSession.status == "active",
        AgentSession.archived.is_(False),
    )
    if db.get_bind().dialect.name == "sqlite":
        # SQLite ignores FOR UPDATE. Obtain its write lock before taking a snapshot of the head/receipt.
        await db.execute(
            update(AgentSession)
            .where(*criteria)
            .values(next_seq=AgentSession.next_seq, updated_at=AgentSession.updated_at)
        )
    return await db.scalar(
        select(AgentSession).where(*criteria).with_for_update().execution_options(populate_existing=True)
    )


async def _session(db: AsyncSession, actor: Actor, sid: str, *, lock: bool = False) -> AgentSession:
    stmt = select(AgentSession).where(AgentSession.id == sid, _owned(AgentSession, actor))
    row = await db.scalar(stmt.with_for_update(read=True) if lock else stmt)
    if row is None:
        raise ProblemAccessDenied()
    return row


async def _attachments(
    db: AsyncSession, actor: Actor, sid: str, ids: list[str], *, claim: bool = False, lock: bool = False
) -> dict[str, AgentAttachment]:
    if not ids:
        return {}
    stmt = (
        select(AgentAttachment)
        .where(
            AgentAttachment.id.in_(ids),
            _owned(AgentAttachment, actor),
            AgentAttachment.revoked_at.is_(None),
            or_(AgentAttachment.session_id == sid, AgentAttachment.session_id.is_(None))
            if claim
            else AgentAttachment.session_id == sid,
        )
        .order_by(AgentAttachment.id)
        .execution_options(populate_existing=True)
    )
    if lock or claim:
        stmt = stmt.with_for_update(read=not claim)
    rows = {a.id: a for a in await db.scalars(stmt)}
    if len(rows) != len(set(ids)) or any(not re.fullmatch(r"[0-9a-f]{64}", a.sha256) for a in rows.values()):
        raise ProblemAccessDenied()
    if claim:
        for row in rows.values():
            if row.session_id is None:
                row.session_id = sid
        await db.flush()
    return rows


def _version_digest(v: Version) -> str:
    return _digest(
        {
            "sessionId": v.session_id,
            "problemId": v.problem_id,
            "revision": v.revision,
            "title": v.title,
            "stem": v.stem,
            "sourceRefs": v.source_refs,
            "corrections": v.corrections,
            "transcriptions": v.transcriptions,
            "provenance": v.provenance,
        }
    )


def _ref(v: Version) -> dict[str, Any]:
    return {"problemId": v.problem_id, "revision": v.revision, "digest": v.digest}


async def _authorize_version(
    db: AsyncSession, actor: Actor, v: Version, *, lock: bool = False
) -> dict[str, AgentAttachment]:
    if v.digest != _version_digest(v):
        raise ProblemAccessDenied()
    rows = await _attachments(db, actor, v.session_id, [r["attachmentId"] for r in v.source_refs], lock=lock)
    if any(
        (r["sha256"], r["mediaType"]) != (rows[r["attachmentId"]].sha256, rows[r["attachmentId"]].media_type)
        for r in v.source_refs
    ):
        raise ProblemAccessDenied()
    for a in rows.values():
        await asyncio.to_thread(_blob, a, db.info.setdefault("problem_verified_files", set()))
    return rows


def _problem_selections(sid: str, account_id: str) -> Select[tuple[int, str, int]]:
    # Presentation bindings do not select a problem. Only admission or a teacher edit does.
    ref = AgentEvent.payload["problemRef"]
    return (
        select(AgentEvent.seq, Version.problem_id, Version.revision)
        .select_from(AgentEvent)
        .join(
            Version,
            and_(
                Version.session_id == AgentEvent.session_id,
                Version.problem_id == ref["problemId"].as_string(),
                # Do not cast arbitrary historical event payloads to integers.
                cast(Version.revision, String) == cast(ref["revision"].as_string(), String),
                Version.digest == ref["digest"].as_string(),
            ),
        )
        .outerjoin(
            Binding,
            and_(
                Binding.run_id == AgentEvent.run_id,
                Binding.session_id == Version.session_id,
                Binding.problem_id == Version.problem_id,
                Binding.revision == Version.revision,
                Binding.digest == Version.digest,
            ),
        )
        .where(
            AgentEvent.session_id == sid,
            AgentEvent.account_id == account_id,
            or_(
                AgentEvent.event_type == "problem.revised",
                and_(AgentEvent.event_type == "user.message", Binding.run_id.is_not(None)),
            ),
            visible_event(),
        )
    )


async def rewind_problem_heads(db: AsyncSession, sess: AgentSession, actor: Actor) -> None:
    """Rebuild the mutable heads after the caller flushes the ranges under the session lock."""
    heads = list(await db.scalars(select(Problem).where(Problem.session_id == sess.id)))
    if not heads:
        return
    latest: dict[str, tuple[int, int]] = {}
    for seq, pid, revision in await db.execute(
        _problem_selections(sess.id, actor.account_id).order_by(AgentEvent.seq.desc())
    ):
        latest.setdefault(pid, (seq, revision))
    for head in heads:
        if head.id in latest:
            head.selected_seq, head.current_revision = latest[head.id]
        else:
            head.selected_seq = 0  # Preserve immutable versions and bindings without exposing a current head.
    await db.flush()


async def _retained_version(db: AsyncSession, account_id: str, v: Version) -> bool:
    kind, origin = v.provenance.get("kind"), v.provenance.get("runId")
    if kind == "teacher.revision":
        # A chat correction is already authoritative at its user event, before the revision notice.
        event_types = ("problem.revised", "user.message") if isinstance(origin, str) else ("problem.revised",)
    elif kind == "user.message" and isinstance(origin, str):
        event_types = ("user.message",)
    else:
        return False
    return await db.scalar(
        _problem_selections(v.session_id, account_id)
        .where(
            Version.problem_id == v.problem_id,
            Version.revision == v.revision,
            AgentEvent.event_type.in_(event_types),
            AgentEvent.run_id == origin,
        )
        .limit(1)
    ) is not None


async def _head_rows(db: AsyncSession, sid: str) -> list[tuple[Problem, Version]]:
    return list(
        (
            await db.execute(
                select(Problem, Version)
                .join(
                    Version,
                    and_(
                        Version.session_id == Problem.session_id,
                        Version.problem_id == Problem.id,
                        Version.revision == Problem.current_revision,
                    ),
                )
                .where(Problem.session_id == sid, Problem.selected_seq > 0)
                .order_by(Problem.selected_seq.desc(), Problem.id)
                .execution_options(populate_existing=True)
            )
        ).all()
    )


def _select_error() -> ProblemError:
    return ProblemError("PROBLEM_SELECTION_REQUIRED", 409, "请从本对话的题目列表明确选择原题。")


def _revision_error() -> ProblemError:
    return ProblemError("PROBLEM_REVISION_CONFLICT", 409, "原题版本已更新，请核对当前版本后再提交。")


_NEW = re.compile(
    r"^(?:再来一[道个]?|下[一一个道]*|换一?[道个]?|(?:一[道个])?新|另一[道个]?|第\s*[一二三四五六七八九十\d]+\s*道?)题"
    r"(?:\s*[：:，,。\s]|$)|^(?:原题|题目|题干|新题|新问题|换题)\s*[：:]|"
    r"^(?:换一[道个]|另一[道个])[^，。？\n]{0,24}题[：:]|^(?:new (?:problem|question)|problem)\s*:",
    re.I,
)
_CORRECT = re.compile(
    r"^(?:老师[：:]\s*)?(?:我(?:来|要|想)?\s*)?(?:更正(?:一下)?(?:原题|题干|题目|条件)|"
    r"(?:原题|题干|题目|条件)?抄错了?|(?:原题|题干|题目)(?:有误|写错了?)|"
    r"[^。！？?\n]{0,50}不是[^。！？?\n]{1,80}[，,、\s]*(?:而是|应是|应该是|应为|是)[^。！？?\n]+)"
)
_FOLLOW = re.compile(
    r"这(?:一|道)?题|该题|本题|原题|上(?:一)?题|刚才|刚刚|上面|前面|前一[步问]|第[一二三四五六七八九十\d]+[问步]|"
    r"^(?:为什么|为何|why)[呢吗啊?？。！\s]*$|为什么(?:这样|这么|这里|要用)|怎么(?:算|做|推)|如何(?:计算|推导)|"
    r"(?:重|再|继续|重新)(?:算|解|做|讲|说|解释|分析|推导)|(?:请)?继续|解法|推导|受力|题中|这个(?:量|式|数|条件)|"
    r"换个(?:解法|思路)|(?:这个|那个|该)(?:方向|箭头|速度|角度?|加速度|图形?|力)|(?:做|制作|生成)成(?:动画|演示)|"
    r"follow.?up|recalculate|explain (?:that|this|the last)|^what if\b",
    re.I,
)
_OTHER = re.compile(
    r"另[一个道]+题|另外(?:一)?[个道]题|其它题|其他题|前[一面]道题|上上题|之前(?:的|那道)题|"
    r"第[一二三四五六七八九十\d]+道题|the other (?:one|problem)",
    re.I,
)
_STATEMENT = re.compile(
    r"已知.{2,}|(?:质量|速度|电压|电流|加速度|高度|半径|角度|m\d?|v\d?|g)\s*(?:[=:：]|为)\s*[+-]?\d|\d\s*(?:千克|米每秒|厘米|牛顿|kg|m/s|km/h).{0,300}?(?:求|计算|多[少大])",
    re.I | re.S,
)
_FILENAME = re.compile(r"[\w.()（）\-]+\.(?:pdf|png|jpe?g|webp|gif|txt|md|csv)", re.I)


def _correction_text(text: str) -> str | None:
    text = text.strip()
    # A question about the consequences does not undo the preceding explicit correction.
    declaration = re.split(
        r"[，,。；;？！?!\n]\s*(?=(?:那(?:么)?|请问|原来(?:的)?解|原(?:来)?答案|原解|旧解|旧答案|旧结论|以前|之前|这时|重新|请重新|还(?:能|要|成立)))",
        text,
        maxsplit=1,
    )[0].strip()
    if re.search(
        r"假设|假如|如果|假定|倘若|(?:先|暂时)?(?:别|不要|不用|不能|不想|并非|不是要)更正|会不会|是不是|是否",
        declaration,
    ):
        return None
    if not _CORRECT.search(declaration) or re.search(r"[?？]|[吗么呢][。！!]?\s*$", declaration):
        return None
    if re.match(r"^(?:你(?:说|的|给)|(?:旧|你的)?(?:答案|解法)|解释|如果|设想)", declaration):
        return None
    if not re.search(r"更正|抄错|题干|题面|原题|题中|条件|题目", declaration) and not re.search(
        r"\d|质量|速度|方向|加速度|力|时间|距离|角|球|车|电|光|波|圆|水平|竖直|向[左右上下]|静止|运动|摩擦|弹簧|斜面|轨道",
        declaration,
    ):
        return None  # A contrast in unrelated conversation is not a teacher correction.
    return declaration


MAX_PROBLEM_PAGES = 6
_NUM = r"[0-9零〇一二三四五六七八九十两]+"
_PAGE_MATCH = re.compile(
    rf"第\s*({_NUM}(?:\s*(?:[,，、和及到至–—-])\s*(?:第\s*)?{_NUM})*)\s*页|\bpages?\s+([0-9]+(?:\s*(?:[,–—-]|to|and)\s*[0-9]+)*)",
    re.I,
)


def _page_number(s: str) -> int:
    if s.isascii():
        return int(s) if len(s) <= 2 else 0
    digits = "零一二三四五六七八九"
    s = s.replace("两", "二").replace("〇", "零")
    if "十" in s:
        a, _, b = s.partition("十")
        if (not a or a in digits) and (not b or b in digits):
            return (digits.index(a) if a else 1) * 10 + (digits.index(b) if b else 0)
    return digits.index(s) if len(s) == 1 and s in digits else 0


def _invalid_pages() -> ProblemError:
    return ProblemError("PROBLEM_INVALID_PAGES", 422, "请明确选择该 PDF 内的 1 至 6 页。")


def requested_problem_pages(text: str) -> list[int]:
    """Extract an explicit bounded page selection; an empty result means no page hint was supplied."""
    result: set[int] = set()
    remainder = _PAGE_MATCH.sub("", text)
    if re.search(
        r"第\s*[一二三四五六七八九十0-9][^。；！？\n]{0,12}页|\bpages?\s*[:#]?\s*\d", remainder, re.I
    ):
        raise _invalid_pages()
    for match in _PAGE_MATCH.finditer(text):
        for group in re.split(r"[,，、和及]|and", match[1] or match[2], flags=re.I):
            bounds = [
                _page_number(n.strip().removeprefix("第").strip())
                for n in re.split(r"[至到–—-]|to", group, flags=re.I)
            ]
            if len(bounds) > 2 or not 1 <= bounds[0] <= bounds[-1] <= MAX_PDF_PAGES:
                raise _invalid_pages()
            result.update(range(bounds[0], bounds[-1] + 1))
    if len(result) > MAX_PROBLEM_PAGES:
        raise _invalid_pages()
    return sorted(result)


def _blob(a: AgentAttachment, cache: set[tuple[Any, ...]] | None = None) -> bytes:
    try:
        with Path(a.storage_path).open("rb") as f:
            info = os.fstat(f.fileno())
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size == a.byte_size <= MAX_ATTACHMENT_BYTES:
                raise ProblemAccessDenied()
            fingerprint = (
                a.sha256,
                info.st_dev,
                info.st_ino,
                info.st_ctime_ns,
                info.st_mtime_ns,
                info.st_size,
            )
            if cache is not None and fingerprint in cache:
                return b""
            raw = f.read(info.st_size + 1)
            if len(raw) != a.byte_size or hashlib.sha256(raw).hexdigest() != a.sha256:
                raise ProblemAccessDenied()
            if cache is not None:
                if len(cache) >= 64:
                    cache.clear()
                cache.add(fingerprint)
            return raw
    except OSError as exc:
        raise ProblemAccessDenied() from exc


def _page_count(a: AgentAttachment) -> int:
    try:
        n = len(PdfReader(BytesIO(_blob(a)), strict=False).pages)
    except ProblemError:
        raise
    except Exception as exc:
        raise ProblemAccessDenied() from exc
    if not 1 <= n <= MAX_PDF_PAGES:
        raise _invalid_pages()
    return n


async def verified_attachment_bytes(a: AgentAttachment) -> bytes:
    return await asyncio.to_thread(_blob, a)


async def _new_sources(db: AsyncSession, actor: Actor, sid: str, req: AgentRequest) -> list[dict[str, Any]]:
    rows = await _attachments(db, actor, sid, list(req.attachments), claim=True)
    pages = req.problem_ref.pages if isinstance(req.problem_ref, NewProblemRef) else {}
    pdf_count = sum(a.media_type == "application/pdf" for a in rows.values())
    requested = requested_problem_pages(req.content) if pdf_count else []
    if requested and pdf_count != 1:
        raise _invalid_pages()
    refs = []
    for aid in req.attachments:
        a = rows[aid]
        ref: dict[str, Any] = {
            "attachmentId": aid,
            "sha256": a.sha256,
            "mediaType": a.media_type,
            "filename": a.filename,
        }
        if a.media_type == "application/pdf":
            count = await asyncio.to_thread(_page_count, a)
            chosen = pages.get(aid) or requested or range(1, count + 1)
            if (
                len(chosen) > MAX_PROBLEM_PAGES
                or max(chosen) > count
                or len(set(chosen)) != len(chosen)
                or (requested and set(chosen) != set(requested))
            ):
                raise _invalid_pages()
            ref["pages"] = sorted(chosen)
        elif aid in pages:
            raise _invalid_pages()
        else:
            await asyncio.to_thread(_blob, a, db.info.setdefault("problem_verified_files", set()))
        refs.append(ref)
    return refs


def _author(actor: Actor, kind: str, *, run_id: str | None = None) -> dict[str, Any]:
    return {
        "kind": kind,
        "role": actor.role,
        "accountId": actor.account_id,
        **({"runId": run_id} if run_id else {}),
    }


@dataclass(frozen=True)
class Admission:
    version: Version
    previous_revision: int | None = None


async def prepare_problem(
    db: AsyncSession, actor: Actor, sess: AgentSession, req: AgentRequest, run_id: str
) -> Admission | None:
    """Called only after locking the session and resolving an idempotent run hit."""
    text, explicit = req.content, req.problem_ref
    correction = _correction_text(text)
    explicit_new = isinstance(explicit, NewProblemRef) or bool(_NEW.search(text))
    heads = await _head_rows(db, sess.id)
    target: tuple[Problem, Version] | None = None
    if isinstance(explicit, ExistingProblemRef):
        target = next((row for row in heads if row[0].id == explicit.problem_id), None)
        if not target:
            raise ProblemAccessDenied()
    elif explicit_new:
        pass
    elif req.attachments:
        repeated = [
            pair for pair in heads if set(req.attachments) == {r["attachmentId"] for r in pair[1].source_refs}
        ]
        if req.context_scope != "single" and len(repeated) == 1:
            target = repeated[0]
        elif len(repeated) > 1 and req.context_scope != "single":
            raise _select_error()
    elif req.context_scope == "single":
        if not _standalone(req):
            return None
    elif heads:
        named = [
            row
            for row in heads
            if (row[1].title in text or any(r["filename"] in text for r in row[1].source_refs))
        ]
        if len(named) > 1:
            # An inaccessible same-name problem must not make an accessible reference ambiguous.
            accessible = []
            for candidate in named:
                try:
                    await _authorize_version(db, actor, candidate[1])
                except ProblemAccessDenied:
                    continue
                accessible.append(candidate)
            if not accessible:
                raise ProblemAccessDenied()
            named = accessible
        if len(named) > 1 or (
            not named
            and (
                _FILENAME.search(text)
                or _OTHER.search(text)
                or (len(heads) > 1 and re.search(r"上一题|上道题|那(?:道|一)题", text))
            )
        ):
            raise _select_error()
        if named:
            target = named[0]
        elif correction or _FOLLOW.search(text) or re.match(r"^(?:如果|假设|假如|假定|倘若|先别更正)", text):
            target = heads[0]
        elif re.match(r"^(?:那(?:个|么|道)?|这(?:个|一步|一问)|上次|前次|它|该[量式])", text):
            if len(heads) > 1:
                raise _select_error()
            target = heads[0]
        elif not _standalone(req):
            return None
    elif correction:
        raise _select_error()
    elif not _standalone(req):
        return None

    await _active_owner(db, actor, lock=True)
    if target is None:
        refs = await _new_sources(db, actor, sess.id, req)
        title = (
            refs[0]["filename"]
            if refs
            else (_NEW.sub("", text, count=1).strip() or text).splitlines()[0][:100]
        )
        problem = Problem(
            session_id=sess.id, id=f"prob_{uuid4().hex}", current_revision=1, selected_seq=sess.next_seq + 1
        )
        db.add(problem)
        await db.flush()
        version = Version(
            session_id=sess.id,
            problem_id=problem.id,
            revision=1,
            stem=text,
            title=title,
            source_refs=refs,
            corrections=[],
            transcriptions=[],
            provenance=_author(actor, "user.message", run_id=run_id),
        )
        version.digest = _version_digest(version)
        db.add(version)
        await db.flush()
        return Admission(version)

    problem, prior = target
    await _authorize_version(db, actor, prior, lock=True)
    if isinstance(explicit, ExistingProblemRef) and explicit.revision not in (None, problem.current_revision):
        raise _revision_error()
    # Explicit selection never upgrades an existing immutable source list or its page scope.
    if not set(req.attachments) <= {r["attachmentId"] for r in prior.source_refs}:
        raise ProblemError("PROBLEM_SOURCE_CONFLICT", 409, "新增附件须作为新题提交，不能替换已绑定来源。")
    problem.selected_seq = sess.next_seq + 1
    if correction:
        _teacher(actor)
        version = await _revise(
            db,
            actor,
            problem,
            prior,
            ProblemPatch(expected_revision=prior.revision, correction=correction),
            run_id=run_id,
        )
        return Admission(version, prior.revision)
    return Admission(prior)


def _standalone(req: AgentRequest) -> bool:
    if re.search(
        r"(?:创作|制作|生成|绘制|设计|画)(?:一个|一段|一幅|一张)?.{0,30}(?:动画|演示|图像|插图|仿真|实验)",
        req.content,
    ):
        return False
    return req.mode == "question" or bool(_STATEMENT.search(req.content))


def _teacher(actor: Actor) -> None:
    if actor.role not in {"TEACHER", "SCHOOL_ADMIN", "SUPER_ADMIN"}:
        raise ProblemError("PROBLEM_TEACHER_REQUIRED", 403, "只有教师可确认或更正原题。")


async def _revise(
    db: AsyncSession,
    actor: Actor,
    problem: Problem,
    prior: Version,
    body: ProblemPatch,
    *,
    run_id: str | None = None,
) -> Version:
    if prior.revision != body.expected_revision:
        raise _revision_error()
    # A rewind can point the head at an older revision; never reuse a retired revision number.
    highest = await db.scalar(
        select(func.max(Version.revision)).where(
            Version.session_id == prior.session_id, Version.problem_id == prior.problem_id
        )
    )
    n = (highest or prior.revision) + 1
    # An explicit full replacement supersedes old textual amendments; the prior version remains retrievable.
    corrections = [] if body.stem is not None else list(prior.corrections)
    if body.correction:
        corrections.append({"revision": n, "text": body.correction})
    transcriptions = list(prior.transcriptions)
    if t := body.transcription:
        r = next((r for r in prior.source_refs if r["attachmentId"] == t.attachment_id), None)
        if r is None:
            raise ProblemAccessDenied()
        if not (
            (r["mediaType"].startswith("image/") and t.page is None)
            or (
                r["mediaType"] == "application/pdf"
                and t.page is not None
                and t.page in r.get("pages", range(1, MAX_PDF_PAGES + 1))
            )
        ):
            raise ProblemError("PROBLEM_INVALID_PAGES", 422, "转写必须关联原图或所选 PDF 页。")
        transcriptions = [
            entry
            for entry in transcriptions
            if (entry["attachmentId"], entry.get("page")) != (t.attachment_id, t.page)
        ]
        transcriptions.append(
            {
                **t.model_dump(by_alias=True, exclude_none=True),
                "sha256": r["sha256"],
                "confirmedBy": "teacher",
            }
        )
    if sum(len(row["text"]) for row in [*corrections, *transcriptions]) > 96_000:
        raise ProblemError("PROBLEM_REVISION_TOO_LARGE", 422, "更正记录过长，请提交完整替换题干。")
    v = Version(
        session_id=prior.session_id,
        problem_id=prior.problem_id,
        revision=n,
        title=prior.title,
        stem=body.stem or prior.stem,
        source_refs=prior.source_refs,
        corrections=corrections,
        transcriptions=transcriptions,
        provenance=_author(actor, "teacher.revision", run_id=run_id),
        mutation_id=body.request_id,
        mutation_sha256=_digest(body.model_dump(mode="json")) if body.request_id else None,
    )
    v.digest = _version_digest(v)
    problem.current_revision = n
    db.add(v)
    await db.flush()
    return v


async def bind_admission(db: AsyncSession, run: AgentRun, admission: Admission, scope: str) -> dict[str, Any]:
    v = admission.version
    ref = _ref(v)
    db.add(
        Binding(
            run_id=run.id,
            session_id=v.session_id,
            problem_id=v.problem_id,
            revision=v.revision,
            digest=v.digest,
            scope=scope,
        )
    )
    run.state_json = {**run.state_json, "problem_ref": ref}
    return {"problemRef": ref, "superseded": False}


async def record_revision(
    db: AsyncSession, sess: AgentSession, v: Version, previous: int, *, run_id: str | None = None
) -> None:
    sess.next_seq += 1
    sess.updated_at = func.now()
    eid = str(uuid4())
    db.add(
        AgentEvent(
            id=eid,
            session_id=sess.id,
            account_id=sess.account_id,
            run_id=run_id,
            seq=sess.next_seq,
            event_type="problem.revised",
            payload={"problemRef": _ref(v), "previousRevision": previous, "superseded": False},
        )
    )
    # PATCH has no model run. Its outbox FK refers to the originating run for lifetime only.
    origin = run_id or await db.scalar(
        select(Binding.run_id)
        .where(Binding.session_id == sess.id, Binding.problem_id == v.problem_id, Binding.revision == 1)
        .order_by(Binding.run_id)
        .limit(1)
    )
    if origin is None:
        raise ProblemAccessDenied()
    db.add(
        AgentOutbox(
            id=str(uuid4()),
            event_id=eid,
            run_id=origin,
            message_type="agent.event.committed",
            payload={"session_id": sess.id, "seq": sess.next_seq, "event_id": eid},
        )
    )
    await db.flush()
    await emit_pg_notify(db, SESSION_EVENTS_CHANNEL, {"session_id": sess.id, "seq": sess.next_seq})


@dataclass
class Bound:
    version: Version
    problem: Problem
    scope: str
    files: dict[str, AgentAttachment]

    @property
    def stale(self) -> bool:
        return self.problem.selected_seq == 0 or self.version.revision != self.problem.current_revision

    def stamp(self) -> dict[str, Any]:
        return {"problemRef": _ref(self.version), "superseded": self.stale}


async def authorized_run_problem(
    db: AsyncSession,
    actor: Actor,
    sid: str,
    rid: str,
    *,
    lock: bool = False,
    allow_retired_origin: bool = False,
) -> Bound | None:
    # No caller-provided problem ID, digest, scope, or mutable model checkpoint is used as authority.
    if lock:
        await _session(db, actor, sid, lock=True)
    user_event = select(1).where(
        AgentEvent.session_id == sid,
        AgentEvent.account_id == actor.account_id,
        AgentEvent.run_id == rid,
        AgentEvent.event_type == "user.message",
        visible_event(),
    ).exists()
    row = (
        await db.execute(
            select(
                AgentRun.state_json["problem_ref"],
                AgentRun.state_json["attachment_ids"],
                AgentSession.timeline_revision,
                Binding,
                Version,
                Problem,
            )
            .select_from(AgentRun)
            .join(AgentSession, AgentSession.id == AgentRun.session_id)
            .outerjoin(
                Binding, and_(Binding.run_id == AgentRun.id, Binding.session_id == AgentRun.session_id)
            )
            .outerjoin(
                Version,
                and_(
                    Version.session_id == Binding.session_id,
                    Version.problem_id == Binding.problem_id,
                    Version.revision == Binding.revision,
                ),
            )
            .outerjoin(
                Problem, and_(Problem.session_id == Binding.session_id, Problem.id == Binding.problem_id)
            )
            .where(
                AgentRun.id == rid,
                AgentRun.session_id == sid,
                _owned(AgentRun, actor),
                _owned(AgentSession, actor),
                or_(
                    allow_retired_origin,
                    AgentSession.timeline_revision == 0,
                    user_event,
                    and_(
                        AgentRun.graph_name == "visualization.present",
                        or_(AgentRun.status.in_(("queued", "running", "waiting")), published_run()),
                    ),
                ),
            )
            .execution_options(populate_existing=True)
        )
    ).one_or_none()
    if row is None:
        raise ProblemAccessDenied()
    marker, legacy_attachments, timeline_revision, binding, v, problem = row
    if binding is None:
        # Pre-ledger uploads have no stable digest/page receipt. Never treat their answers as authorized.
        if marker or legacy_attachments:
            raise ProblemAccessDenied()
        return None
    if (
        not isinstance(v, Version)
        or not isinstance(problem, Problem)
        or not isinstance(binding, Binding)
        or marker != _ref(v)
        or binding.digest != v.digest
    ):
        raise ProblemAccessDenied()
    if (
        timeline_revision
        and not allow_retired_origin
        and (problem.selected_seq == 0 or not await _retained_version(db, actor.account_id, v))
    ):
        raise ProblemAccessDenied()
    await _active_owner(db, actor, lock=lock)
    return Bound(v, problem, binding.scope, await _authorize_version(db, actor, v, lock=lock))


def _read_material(
    ref: dict[str, Any], row: AgentAttachment
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Use the actual page tree, never parse page delimiters out of attacker-controlled extracted text."""
    base = {k: ref[k] for k in ("attachmentId", "sha256")}
    if row.media_type.startswith("image/"):
        return [], [base], []
    is_pdf = row.media_type == "application/pdf"
    raw = _blob(row)
    if not is_pdf:
        try:
            return [], [], [{**base, "text": raw.decode("utf-8-sig")[:MAX_EXTRACTED_TEXT_CHARS]}]
        except UnicodeDecodeError as exc:
            raise ProblemAccessDenied() from exc
    try:
        reader = PdfReader(BytesIO(raw), strict=False)
        count = len(reader.pages)
        if not 1 <= count <= MAX_PDF_PAGES:
            raise ProblemAccessDenied()
        selected = ref.get("pages", range(1, count + 1))
        if any(not 1 <= n <= count for n in selected):
            raise ProblemError("PROBLEM_INVALID_PAGES", 422, "所选页不在原 PDF 中。")
        material = []
        budget = MAX_EXTRACTED_TEXT_CHARS
        for n in selected:
            page = reader.pages[n - 1]
            text = (page.extract_text() or "").strip()
            contents = page.get_contents()
            drawing = contents is not None and any(
                op in (b"Do", b"INLINE IMAGE", b"S", b"s", b"f", b"f*", b"B", b"B*", b"sh")
                for _, op in contents.operations
            )
            material.append(
                {
                    **base,
                    "page": n,
                    "text": text[:budget],
                    "requiresTranscription": not text or drawing or len(text) > budget,
                }
            )
            budget -= min(len(text), budget)
        return material, [], []
    except ProblemError:
        raise
    except Exception as exc:
        raise ProblemAccessDenied() from exc


def _summary(v: Version, active: bool) -> dict[str, Any]:
    return {
        **_ref(v),
        "sessionId": v.session_id,
        "title": v.title,
        "active": active,
        "sourceRefs": v.source_refs,
    }


async def _context(
    v: Version, files: dict[str, AgentAttachment], *, active: bool, stale: bool, scope: str
) -> dict[str, Any]:
    from physicsos_api.conversations.problem_facts import build_problem_facts

    pdf, images, texts = [], [], []
    for r in v.source_refs:
        doc, image, text = await asyncio.to_thread(_read_material, r, files[r["attachmentId"]])
        pdf.extend(doc)
        images.extend(image)
        texts.extend(text)
    facts = build_problem_facts(
        v.stem,
        pdf_pages=pdf,
        image_refs=images,
        transcriptions=v.transcriptions,
        corrections=v.corrections,
        text_sources=texts,
    )
    return {
        **_summary(v, active),
        "stem": v.stem,
        "scope": scope,
        "corrections": v.corrections,
        "transcriptions": v.transcriptions,
        "provenance": v.provenance,
        "facts": facts["facts"],
        "factBundle": facts,
        "stale": stale,
        "sourceTextPages": [*pdf, *texts],
    }


async def load_problem_context(
    database: Database, actor: Actor, *, session_id: str, run_id: str
) -> dict[str, Any] | None:
    async with database.sessions() as db:
        bound = await authorized_run_problem(db, actor, session_id, run_id, lock=True)
        if bound is None:
            return None
        return await bound_problem_context(db, bound)


async def _active_problem(db: AsyncSession, sid: str) -> str | None:
    return await db.scalar(
        select(Problem.id)
        .where(Problem.session_id == sid, Problem.selected_seq > 0)
        .order_by(Problem.selected_seq.desc(), Problem.id)
        .limit(1)
    )


async def bound_problem_context(db: AsyncSession, bound: Bound) -> dict[str, Any]:
    """Build from authorized_run_problem(..., lock=True) in the caller's still-open transaction."""
    active = await _active_problem(db, bound.version.session_id)
    return await _context(
        bound.version, bound.files, active=bound.problem.id == active, stale=bound.stale, scope=bound.scope
    )


async def list_problems(db: AsyncSession, actor: Actor, sid: str) -> list[dict[str, Any]]:
    await _session(db, actor, sid, lock=True)
    await _active_owner(db, actor, lock=True)
    result = []
    for index, (_, v) in enumerate(await _head_rows(db, sid)):
        try:
            await _authorize_version(db, actor, v, lock=True)
        except ProblemAccessDenied:
            continue
        result.append(_summary(v, index == 0))
    return result


async def _version(
    db: AsyncSession, sess: AgentSession, pid: str, revision: int | None
) -> tuple[Problem, Version]:
    p = await db.get(Problem, (sess.id, pid), populate_existing=True)
    v = (
        await db.get(Version, (sess.id, pid, revision or p.current_revision), populate_existing=True)
        if p and p.selected_seq > 0
        else None
    )
    if p is None or v is None or (
        sess.timeline_revision and not await _retained_version(db, sess.account_id, v)
    ):
        raise ProblemAccessDenied()
    return p, v


async def get_problem(
    db: AsyncSession, actor: Actor, sid: str, pid: str, revision: int | None = None
) -> dict[str, Any]:
    sess = await _session(db, actor, sid, lock=True)
    await _active_owner(db, actor, lock=True)
    p, v = await _version(db, sess, pid, revision)
    files = await _authorize_version(db, actor, v, lock=True)
    active = await _active_problem(db, sid)
    return await _context(
        v, files, active=active == pid, stale=v.revision != p.current_revision, scope="auto"
    )


async def patch_problem(
    db: AsyncSession, actor: Actor, sid: str, pid: str, body: ProblemPatch
) -> dict[str, Any]:
    async with db.begin():
        sess = await lock_problem_session(db, actor, sid)
        if sess is None:
            raise ProblemAccessDenied()
        await _active_owner(db, actor, lock=True)
        p, prior = await _version(db, sess, pid, None)
        await _authorize_version(db, actor, prior, lock=True)
        _teacher(actor)
        if body.request_id:
            hit = await db.scalar(
                select(Version).where(
                    Version.session_id == sid,
                    Version.problem_id == pid,
                    Version.mutation_id == body.request_id,
                )
            )
            if hit:
                if hit.mutation_sha256 != _digest(body.model_dump(mode="json")):
                    raise ProblemError("PROBLEM_REQUEST_CONFLICT", 409, "同一个请求编号不能用于不同的更正。")
                return await get_problem(db, actor, sid, pid, hit.revision)
        v = await _revise(db, actor, p, prior, body)
        p.selected_seq = sess.next_seq + 1
        await record_revision(db, sess, v, prior.revision)
        return await get_problem(db, actor, sid, pid, v.revision)


async def replay_stamp(
    db: AsyncSession, actor: Actor, sid: str, rid: str | None, event_type: str, data: dict[str, Any]
) -> dict[str, Any]:
    if rid is not None:
        b = await authorized_run_problem(db, actor, sid, rid, lock=True)
        if b:
            return b.stamp()
    if rid is None and event_type == "problem.revised":
        ref = data.get("problemRef")
        if (
            not isinstance(ref, dict)
            or not isinstance(ref.get("problemId"), str)
            or type(ref.get("revision")) is not int
        ):
            raise ProblemAccessDenied()
        sess = await _session(db, actor, sid, lock=True)
        await _active_owner(db, actor, lock=True)
        p, v = await _version(db, sess, ref["problemId"], ref["revision"])
        if ref != _ref(v):
            raise ProblemAccessDenied()
        await _authorize_version(db, actor, v, lock=True)
        return {"problemRef": ref, "superseded": v.revision != p.current_revision}
    if "problemRef" in data:
        raise ProblemAccessDenied()
    return {}


async def scene_problem_stamp(
    db: AsyncSession, actor: Actor, sid: str, scene_id: str, revision: int
) -> dict[str, Any]:
    origins = await db.scalars(
        select(ProblemSceneSource.run_id).where(
            ProblemSceneSource.session_id == sid,
            ProblemSceneSource.scene_id == scene_id,
            ProblemSceneSource.scene_revision == revision,
        )
    )
    stamp: dict[str, Any] = {}
    for rid in origins:
        bound = await authorized_run_problem(db, actor, sid, rid, lock=True)
        if bound is None or (stamp and stamp != bound.stamp()):
            raise ProblemAccessDenied()
        stamp = bound.stamp()
    return stamp
