from __future__ import annotations

from uuid import uuid4

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.conversations.timeline import visible_event
from physicsos_api.core.errors import ApiError
from physicsos_api.db.models import AgentAttachment, AgentEvent, AgentMessageFeedback, AgentProject, AgentSession
from physicsos_api.schemas import (
    Actor,
    AttachmentSummary,
    MessageFeedbackInput,
    MessageFeedbackItem,
    ProjectSummary,
)


class ConversationExtrasRepository:
    """Repository for projects, attachments, and message feedback within conversations."""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def list_projects(self, actor: Actor) -> list[ProjectSummary]:
        rows = await self.session.scalars(
            select(AgentProject)
            .where(
                AgentProject.account_id == actor.account_id,
                AgentProject.owner_key == actor.owner_key,
            )
            .order_by(AgentProject.updated_at.desc(), AgentProject.id)
            .limit(200)
        )
        return [self._project(row) for row in rows]

    async def create_project(self, actor: Actor, title: str) -> ProjectSummary:
        project_id = f"prj_{uuid4().hex}"
        async with self.session.begin():
            row = AgentProject(
                id=project_id,
                account_id=actor.account_id,
                owner_key=actor.owner_key,
                school_id=actor.school_id,
                title=title.strip()[:200] or "学习项目",
            )
            self.session.add(row)
            await self.session.flush()
            await self.session.refresh(row)
            return self._project(row)

    async def rename_project(self, actor: Actor, project_id: str, title: str) -> ProjectSummary | None:
        async with self.session.begin():
            row = await self.session.scalar(
                select(AgentProject)
                .where(
                    AgentProject.id == project_id,
                    AgentProject.account_id == actor.account_id,
                    AgentProject.owner_key == actor.owner_key,
                )
                .with_for_update()
            )
            if row is None:
                return None
            row.title = title.strip()[:200] or row.title
            row.updated_at = func.now()
            await self.session.flush()
            await self.session.refresh(row)
            return self._project(row)

    async def delete_project(self, actor: Actor, project_id: str) -> bool:
        async with self.session.begin():
            row = await self.session.scalar(
                select(AgentProject)
                .where(
                    AgentProject.id == project_id,
                    AgentProject.account_id == actor.account_id,
                    AgentProject.owner_key == actor.owner_key,
                )
                .with_for_update()
            )
            if row is None:
                return False
            await self.session.delete(row)
            await self.session.flush()
            return True

    async def create_attachment(
        self,
        actor: Actor,
        *,
        filename: str,
        media_type: str,
        byte_size: int,
        sha256: str,
        storage_path: str,
        extracted_text: str | None,
        session_id: str | None = None,
    ) -> AttachmentSummary:
        attachment_id = f"att_{uuid4().hex}"
        async with self.session.begin():
            row = AgentAttachment(
                id=attachment_id,
                account_id=actor.account_id,
                owner_key=actor.owner_key,
                school_id=actor.school_id,
                session_id=session_id,
                filename=filename,
                media_type=media_type,
                byte_size=byte_size,
                sha256=sha256,
                storage_path=storage_path,
                extracted_text=extracted_text,
            )
            self.session.add(row)
            await self.session.flush()
            await self.session.refresh(row)
            return self._attachment(row)

    async def get_attachment(self, actor: Actor, attachment_id: str) -> AgentAttachment | None:
        return await self.session.scalar(
            select(AgentAttachment)
            .where(
                AgentAttachment.id == attachment_id,
                AgentAttachment.account_id == actor.account_id,
                AgentAttachment.owner_key == actor.owner_key,
                AgentAttachment.school_id == actor.school_id,
                AgentAttachment.revoked_at.is_(None),
            )
            .with_for_update(read=True)
        )

    async def list_feedback(self, actor: Actor, session_id: str) -> list[MessageFeedbackItem]:
        feedback = AgentMessageFeedback
        retained = select(1).where(
            AgentEvent.account_id == feedback.account_id,
            AgentEvent.session_id == feedback.session_id,
            AgentEvent.id == feedback.message_id, visible_event(),
        ).correlate(feedback).exists()
        rows = await self.session.scalars(
            select(AgentMessageFeedback)
            .join(AgentSession, AgentSession.id == feedback.session_id)
            .where(
                AgentMessageFeedback.account_id == actor.account_id,
                AgentMessageFeedback.owner_key == actor.owner_key,
                AgentMessageFeedback.session_id == session_id,
                or_(AgentSession.timeline_revision == 0, retained),
            )
            .order_by(AgentMessageFeedback.created_at)
        )
        return [self._feedback(row) for row in rows]

    async def put_feedback(
        self, actor: Actor, session_id: str, body: MessageFeedbackInput
    ) -> MessageFeedbackItem:
        async with self.session.begin():
            owner = await self.session.scalar(select(AgentSession).where(
                AgentSession.id == session_id, AgentSession.account_id == actor.account_id,
                AgentSession.owner_key == actor.owner_key, AgentSession.school_id == actor.school_id,
            ).with_for_update(read=True))
            if owner is None:
                raise ApiError("NOT_FOUND", 404, "对话不存在。")
            if owner.timeline_revision and await self.session.scalar(select(AgentEvent.id).where(
                AgentEvent.id == body.message_id, AgentEvent.session_id == session_id,
                AgentEvent.account_id == actor.account_id, visible_event(),
            )) is None:
                raise ApiError("NOT_FOUND", 404, "消息不在当前会话时间线中。")
            existing = await self.session.scalar(
                select(AgentMessageFeedback)
                .where(
                    AgentMessageFeedback.account_id == actor.account_id,
                    AgentMessageFeedback.session_id == session_id,
                    AgentMessageFeedback.message_id == body.message_id,
                )
                .with_for_update()
            )
            if existing is not None:
                existing.rating = body.rating
                existing.note = body.note
                existing.updated_at = func.now()
                await self.session.flush()
                await self.session.refresh(existing)
                return self._feedback(existing)
            row = AgentMessageFeedback(
                id=f"fb_{uuid4().hex}",
                account_id=actor.account_id,
                owner_key=actor.owner_key,
                session_id=session_id,
                message_id=body.message_id,
                rating=body.rating,
                note=body.note,
            )
            self.session.add(row)
            await self.session.flush()
            await self.session.refresh(row)
            return self._feedback(row)

    async def delete_feedback(self, actor: Actor, session_id: str, message_id: str) -> bool:
        async with self.session.begin():
            existing = await self.session.scalar(
                select(AgentMessageFeedback)
                .where(
                    AgentMessageFeedback.account_id == actor.account_id,
                    AgentMessageFeedback.session_id == session_id,
                    AgentMessageFeedback.message_id == message_id,
                )
                .with_for_update()
            )
            if existing is None:
                return False
            await self.session.delete(existing)
            await self.session.flush()
            return True

    @staticmethod
    def _project(row: AgentProject) -> ProjectSummary:
        return ProjectSummary(
            id=row.id,
            title=row.title,
            created_at=row.created_at,
            updated_at=row.updated_at,
        )

    @staticmethod
    def _attachment(row: AgentAttachment) -> AttachmentSummary:
        return AttachmentSummary(
            id=row.id,
            name=row.filename,
            mime_type=row.media_type,
            size=row.byte_size,
            sha256=row.sha256,
            url=f"/physicsos/v1/attachments/{row.id}",
            has_extracted_text=bool(row.extracted_text),
            created_at=row.created_at,
        )

    @staticmethod
    def _feedback(row: AgentMessageFeedback) -> MessageFeedbackItem:
        return MessageFeedbackItem(
            id=row.id,
            session_id=row.session_id,
            message_id=row.message_id,
            rating="up" if row.rating == "up" else "down",
            note=row.note,
            created_at=row.created_at,
            updated_at=row.updated_at,
        )
