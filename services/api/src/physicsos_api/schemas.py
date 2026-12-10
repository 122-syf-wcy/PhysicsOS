from __future__ import annotations

import json
import math
from datetime import datetime
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    StrictBool,
    StringConstraints,
    field_validator,
    model_validator,
)
from pydantic.alias_generators import to_camel

OpaqueId = Annotated[
    str, StringConstraints(min_length=1, max_length=200, pattern=r"^[A-Za-z0-9_][A-Za-z0-9._:-]*$")
]
Digest = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
NonEmptyText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32_000)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, alias_generator=to_camel, populate_by_name=True)


class Actor(StrictModel):
    """Authenticated principal; never construct from caller-supplied JSON."""

    account_id: OpaqueId
    owner_key: OpaqueId
    school_id: OpaqueId
    username: OpaqueId
    role: Literal["STUDENT", "TEACHER", "SCHOOL_ADMIN", "SUPER_ADMIN"]


class Citation(StrictModel):
    document_id: OpaqueId
    document_revision: int = Field(ge=1)
    chunk_id: OpaqueId
    content_sha256: Digest
    anchor: str = Field(min_length=1, max_length=512)
    quote: str = Field(min_length=1, max_length=2_000)
    kind: Literal["knowledge"] = "knowledge"
    heading_path: str | None = Field(default=None, max_length=512)


class WebCitation(StrictModel):
    kind: Literal["web"] = "web"
    url: str = Field(min_length=1, max_length=2_048)
    title: str = Field(min_length=1, max_length=512)
    snippet: str = Field(default="", max_length=1_200)
    engine: str | None = Field(default=None, max_length=120)


class ContextItem(StrictModel):
    kind: Literal["experiment", "session", "project", "topic", "scene", "memory", "skill"]
    id: OpaqueId
    title: str = Field(min_length=1, max_length=200)
    summary: str | None = Field(default=None, max_length=1_500)
    memory_version: int | None = Field(default=None, ge=1, le=2_147_483_647)


ProblemRevisionNumber = Annotated[int, Field(strict=True, ge=1, le=2_147_483_647)]
ProblemPage = Annotated[int, Field(strict=True, ge=1, le=60)]


class ExistingProblemRef(StrictModel):
    problem_id: OpaqueId
    revision: ProblemRevisionNumber | None = None


class NewProblemRef(StrictModel):
    new: Literal[True]
    pages: dict[OpaqueId, Annotated[tuple[ProblemPage, ...], Field(min_length=1, max_length=60)]] = Field(
        default_factory=dict, max_length=16
    )


class AgentRequest(StrictModel):
    request_id: OpaqueId
    session_id: OpaqueId
    content: NonEmptyText
    mode: Literal["tutor", "question", "experiment"] = "tutor"
    scene_id: OpaqueId | None = None
    scene_revision: int | None = Field(default=None, ge=0)
    attachments: tuple[OpaqueId, ...] = Field(default=(), max_length=16)
    problem_ref: ExistingProblemRef | NewProblemRef | None = None
    interrupt: bool = False
    model_id: OpaqueId | None = None
    search_enabled: bool = False
    context_scope: Literal["auto", "full", "single"] = "auto"
    memory_mode: Literal["auto", "off"] = "auto"
    context_window_tokens: int | None = Field(default=None, ge=8_192, le=4_000_000)
    timeline_revision: int | None = Field(default=None, ge=0, le=2_147_483_647)
    context_items: tuple[ContextItem, ...] = Field(default=(), max_length=8)
    autonomy_mode: Literal["auto", "plan", "turbo", "fast"] = "auto"
    reasoning_effort: Literal["low", "medium", "high", "extra_high"] = "medium"
    slash_command: str | None = Field(default=None, max_length=64)
    active_skill_ids: tuple[str, ...] = Field(default=(), max_length=8)
    project_id: OpaqueId | None = None
    exam_source_event_id: OpaqueId | None = None

    @model_validator(mode="after")
    def bind_scene_revision(self) -> AgentRequest:
        if (self.scene_id is None) != (self.scene_revision is None):
            raise ValueError("scene_id and scene_revision must be supplied together")
        if len(set(self.attachments)) != len(self.attachments):
            raise ValueError("duplicate attachment ID")
        if self.memory_mode == "off" and any(item.kind == "memory" for item in self.context_items):
            raise ValueError("memory references require memory mode to be enabled")
        if any(item.kind != "memory" and item.memory_version is not None for item in self.context_items):
            raise ValueError("memory version requires a memory reference")
        if isinstance(self.problem_ref, NewProblemRef) and not self.problem_ref.pages.keys() <= set(
            self.attachments
        ):
            raise ValueError("page selection must refer to a supplied attachment")
        return self


class RunStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    WAITING = "waiting"
    COMPLETED = "completed"
    CANCELLED = "cancelled"
    FAILED = "failed"
    INTERRUPTED = "interrupted"


class SessionCreate(StrictModel):
    title: str = Field(default="新对话", min_length=1, max_length=512)
    mode: str = Field(default="tutor", min_length=1, max_length=32)
    workspace_id: OpaqueId | None = None
    model_id: OpaqueId | None = None
    parent_session_id: OpaqueId | None = None


class SessionUpdate(StrictModel):
    title: str | None = Field(default=None, min_length=1, max_length=512)
    archived: bool | None = None
    workspace_id: OpaqueId | None = None
    mode: str | None = Field(default=None, min_length=1, max_length=32)
    model_id: OpaqueId | None = None


class SessionModelSelect(StrictModel):
    model: OpaqueId


class ForkSessionInput(StrictModel):
    title: str | None = Field(default=None, min_length=1, max_length=512)
    workspace_id: OpaqueId | None = None
    mode: str | None = Field(default=None, min_length=1, max_length=32)


class SessionRewindInput(StrictModel):
    request_id: OpaqueId
    event_id: OpaqueId
    expected_seq: int = Field(ge=1, le=9_223_372_036_854_775_806)
    timeline_revision: int = Field(ge=0, le=2_147_483_646)


class SessionSummary(StrictModel):
    id: OpaqueId
    title: str
    created_at: datetime
    updated_at: datetime
    seq: int = Field(ge=0)
    timeline_revision: int = Field(default=0, ge=0)
    rewind_enabled: bool | None = None
    status: Literal["active", "archived"]
    archived: bool = False
    workspace_id: str | None = None
    mode: str = "tutor"
    model_id: str | None = None
    parent_session_id: str | None = None
    is_legacy_archive: bool = False
    legacy_summary: str | None = None
    active_run_id: str | None = None


ReasoningEffort = Literal["low", "medium", "high", "extra_high"]
WireEffort = Literal["none", "minimal", "low", "medium", "high", "xhigh"]
ModelRouteRole = Literal["main", "specialist"]
ModelTag = Annotated[str, StringConstraints(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.:-]*$")]


class ModelExecutionProfile(StrictModel):
    """Only operator declarations, shared by native channels and the static catalog."""

    provider: ModelTag | None = None
    supports_vision: StrictBool = False
    supports_tools: StrictBool = False
    # None = not declared; {} = explicitly does not accept an effort parameter.
    reasoning_effort_map: dict[ReasoningEffort, WireEffort] | None = None
    stream_usage: StrictBool = False
    quality_tier: Literal["standard", "high"] | None = None
    latency_tier: Literal["standard", "fast"] | None = None
    tariff_version: ModelTag | None = None


class ModelDescriptor(ModelExecutionProfile):
    id: OpaqueId
    name: str = Field(min_length=1, max_length=200)
    provider: ModelTag = "physicsos"  # Catalog display fallback, not evidence of the upstream provider.
    context_window_tokens: int | None = Field(default=None, strict=True, ge=8_192, le=4_000_000)


class ModelCatalogResponse(StrictModel):
    models: list[ModelDescriptor]
    default_model: OpaqueId | None = None


class ProjectCreate(StrictModel):
    title: str = Field(min_length=1, max_length=200)


class ProjectUpdate(StrictModel):
    title: str = Field(min_length=1, max_length=200)


class ProjectSummary(StrictModel):
    id: OpaqueId
    title: str
    created_at: datetime
    updated_at: datetime


class AttachmentSummary(StrictModel):
    id: OpaqueId
    name: str
    mime_type: str
    size: int = Field(ge=0)
    sha256: Digest
    url: str
    has_extracted_text: bool = False
    created_at: datetime


class MessageFeedbackInput(StrictModel):
    message_id: OpaqueId
    rating: Literal["up", "down"]
    note: str | None = Field(default=None, max_length=2_000)


class MessageFeedbackItem(StrictModel):
    id: OpaqueId
    session_id: OpaqueId
    message_id: OpaqueId
    rating: Literal["up", "down"]
    note: str | None = None
    created_at: datetime
    updated_at: datetime


class SceneRegenerateRequest(StrictModel):
    request_id: OpaqueId | None = None
    instructions: str | None = Field(default=None, max_length=4_000)


class SessionEvent(StrictModel):
    session_id: OpaqueId
    seq: int = Field(ge=1)
    event_id: OpaqueId
    run_id: OpaqueId | None = None
    event_type: OpaqueId
    at: datetime
    data: dict[str, JsonValue]


class RunReceipt(StrictModel):
    run_id: OpaqueId
    session_id: OpaqueId
    request_id: OpaqueId
    status: RunStatus
    queued: bool
    created_at: datetime


class ToolIntent(StrictModel):
    call_id: OpaqueId
    tool_name: Literal[
        "physics.describe_scene",
        "physics.solve_question",
        "physics.simulate_scene",
        "physics.apply_scene_command",
        "knowledge.retrieve",
        "research.search_public",
        "experiment.propose",
    ]
    operation_id: OpaqueId
    input: dict[str, JsonValue]
    scene_id: OpaqueId | None = None
    expected_revision: int | None = Field(default=None, ge=0)

    @field_validator("input")
    @classmethod
    def bound_tool_input(cls, value: dict[str, JsonValue]) -> dict[str, JsonValue]:
        if len(value) > 64 or len(json.dumps(value, ensure_ascii=False)) > 32_000:
            raise ValueError("tool input exceeds the allowed size")
        return value


class ExperimentPrimitive(StrictModel):
    id: OpaqueId
    kind: Literal["box", "sphere", "cylinder", "plane", "line", "arrow", "label"]
    semantic_role: Literal["body", "apparatus", "trajectory", "force", "field", "measurement", "neutral"]
    dimensions: tuple[float, ...] = Field(min_length=1, max_length=3)
    binding_id: OpaqueId | None = None
    asset_sha256: Digest | None = None

    @field_validator("dimensions")
    @classmethod
    def finite_positive_dimensions(cls, value: tuple[float, ...]) -> tuple[float, ...]:
        if not all(math.isfinite(item) and item > 0 for item in value):
            raise ValueError("primitive dimensions must be finite and positive")
        return value


class ExperimentDefinition(StrictModel):
    schema_version: Literal[1]
    domain: OpaqueId
    template_id: OpaqueId
    scene_id: OpaqueId
    scene_revision: int = Field(ge=0)
    scene_sha256: Digest
    renderer: Literal["2d", "three-webgl"]
    units: Literal["SI", "scene-units"]
    coordinate_system: Literal["2d-y-up", "right-handed-y-up"]
    primitives: tuple[ExperimentPrimitive, ...] = Field(min_length=1, max_length=256)
    controls: tuple[OpaqueId, ...] = Field(default=(), max_length=32)
    camera_preset: Literal["fit", "front", "isometric"] = "fit"

    @model_validator(mode="after")
    def renderer_contract_matches_coordinates(self) -> ExperimentDefinition:
        expected = "2d-y-up" if self.renderer == "2d" else "right-handed-y-up"
        if self.coordinate_system != expected:
            raise ValueError("renderer and coordinate system do not match")
        return self

    @field_validator("primitives")
    @classmethod
    def unique_primitive_ids(cls, value: tuple[ExperimentPrimitive, ...]) -> tuple[ExperimentPrimitive, ...]:
        ids = [item.id for item in value]
        if len(ids) != len(set(ids)):
            raise ValueError("primitive IDs must be unique")
        return value


class ValidationCheck(StrictModel):
    name: OpaqueId
    passed: bool
    evidence_sha256: Digest | None = None
    detail_code: OpaqueId | None = None


class ValidationReport(StrictModel):
    schema_version: Literal[1]
    run_id: OpaqueId
    attempt_id: OpaqueId
    lease_epoch: int = Field(ge=1)
    owner_id: OpaqueId
    scene_id: OpaqueId
    scene_revision: int = Field(ge=0)
    scene_sha256: Digest
    definition_sha256: Digest
    renderer_build_id: OpaqueId
    engine_build_id: OpaqueId
    worker_build_id: OpaqueId
    validation_profile: OpaqueId
    checks: tuple[ValidationCheck, ...] = Field(min_length=1)

    @property
    def passed(self) -> bool:
        return bool(self.checks) and all(check.passed for check in self.checks)
