from __future__ import annotations

import stat
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from physicsos_api.schemas import ModelRouteRole, ModelTag


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="PHYSICSOS_BACKEND_",
        extra="ignore",
        case_sensitive=False,
    )

    environment: str = "development"
    database_url: SecretStr | None = None
    database_url_file: Path | None = None
    legacy_database_url: SecretStr | None = None
    legacy_database_url_file: Path | None = None
    legacy_database_schema: str = "physicsos"
    legacy_auth_url: str | None = None
    legacy_auth_host: str = "physics.dongsiwei.com"
    owner_status_token_file: Path | None = None
    model_base_url: str | None = None
    model_api_key: SecretStr | None = None
    model_api_key_file: Path | None = None
    model_pool_secret: SecretStr | None = None
    model_pool_secret_file: Path | None = None
    model_name: str = "physicsos-assistant"
    model_catalog_json: str | None = None
    model_route_role: ModelRouteRole = "main"
    model_key_id: ModelTag = "static"
    model_key_version: int = Field(default=1, ge=1)
    physics_runtime_token: SecretStr | None = None
    physics_runtime_token_file: Path | None = None
    validation_worker_token: SecretStr | None = None
    validation_worker_token_file: Path | None = None
    embedding_base_url: str | None = None
    embedding_api_key: SecretStr | None = None
    embedding_api_key_file: Path | None = None
    embedding_model: str | None = None
    embedding_dimensions: int = Field(default=1024, ge=64, le=8192)
    vector_index_enabled: bool = False
    rerank_enabled: bool = False
    rerank_base_url: str | None = None
    rerank_api_key: SecretStr | None = None
    rerank_api_key_file: Path | None = None
    rerank_model: str | None = None
    web_search_provider: Literal["searxng", "tavily"] = "searxng"
    searxng_url: str | None = None
    searxng_timeout_seconds: float = Field(default=8.0, gt=0, le=30)
    tavily_api_key_file: Path | None = None
    tavily_timeout_seconds: float = Field(default=8.0, gt=0, le=30)
    blob_storage_dir: Path = Path("/var/lib/physicsos/blobs")
    legacy_sessions_dir: Path | None = None
    compaction_trigger_messages: int = Field(default=24, ge=6, le=200)
    compaction_keep_recent: int = Field(default=8, ge=2, le=50)
    physics_runtime_url: str | None = None
    validation_worker_url: str | None = None
    visual_code_enabled: bool = False
    visual_code_builder_socket: Path | None = None
    visual_code_host_suffix: str | None = None
    visual_code_playback_key_file: Path | None = None
    visual_code_validation_worker_url: str | None = None
    visual_code_validation_worker_token_file: Path | None = None
    trusted_hosts: tuple[str, ...] = ("localhost", "127.0.0.1", "testserver")
    require_physics_runtime: bool = False
    pi_collision_enabled: bool = False
    pi_dialogue_enabled: bool = False
    pi_author_enabled: bool = False
    pi_goals_enabled: bool = False
    pi_tutor_enabled: bool = False
    pi_tutor_memory_enabled: bool = False
    pi_tutor_research_enabled: bool = False
    pi_tutor_public_search_enabled: bool = False
    pi_tutor_originals_enabled: bool = False
    pi_tutor_problem_enabled: bool = False
    pi_tutor_work_enabled: bool = False
    pi_agent_url: str | None = None
    pi_agent_token_file: Path | None = None
    pi_ticket_key_file: Path | None = None
    context_history_enabled: bool = False
    session_rewind_enabled: bool = False
    observation_detail_retention_days: int = Field(default=14, ge=1, le=14)
    observation_aggregate_retention_days: int = Field(default=90, ge=1, le=90)
    request_timeout_seconds: float = Field(default=12.0, gt=0, le=120)
    agent_max_steps: int = Field(default=8, ge=1, le=24)
    agent_max_run_seconds: int = Field(default=600, ge=5, le=3600)
    agent_max_output_tokens: int = Field(default=4096, ge=256, le=16384)
    in_process_chat_streaming: bool = True
    cors_origins: tuple[str, ...] = ()
    smtp_host: str = "smtp.qq.com"
    smtp_port: int = Field(default=465, ge=1, le=65535)
    smtp_user: SecretStr | None = None
    smtp_user_file: Path | None = None
    smtp_password: SecretStr | None = None
    smtp_password_file: Path | None = None
    smtp_from_name: str = "PhysicsOS"
    public_url: str = "https://physics.dongsiwei.com"

    @model_validator(mode="after")
    def validate_observation_retention(self) -> Settings:
        if self.observation_aggregate_retention_days < self.observation_detail_retention_days:
            raise ValueError("observation aggregate retention must be at least the detail retention")
        return self

    @field_validator(
        "legacy_auth_url",
        "model_base_url",
        "embedding_base_url",
        "rerank_base_url",
        "searxng_url",
        "physics_runtime_url",
        "validation_worker_url",
        "visual_code_validation_worker_url",
        "pi_agent_url",
    )
    @classmethod
    def validate_internal_urls(cls, value: str | None) -> str | None:
        if value is None:
            return None
        parsed = urlsplit(value)
        if parsed.scheme not in {"http", "https"} or parsed.hostname is None:
            raise ValueError("service URLs must be absolute HTTP(S) URLs")
        if parsed.username is not None or parsed.password is not None or parsed.query or parsed.fragment:
            raise ValueError("service URLs must not contain credentials, queries, or fragments")
        return value.rstrip("/")

    def resolve_secret(
        self, direct: SecretStr | None, file_path: Path | None, setting_name: str
    ) -> str | None:
        if direct is not None and file_path is not None:
            raise ValueError(f"configure only one of {setting_name} or its _FILE variant")
        if direct is not None:
            return direct.get_secret_value()
        if file_path is None:
            return None
        try:
            info = file_path.stat()
        except OSError as error:
            raise ValueError(f"{setting_name}_FILE is not readable") from error
        if not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) & 0o077:
            raise ValueError(f"{setting_name}_FILE must be a private regular file")
        try:
            return file_path.read_text(encoding="utf-8").rstrip("\r\n")
        except OSError as error:
            raise ValueError(f"{setting_name}_FILE is not readable") from error

    def resolved_database_url(self) -> str:
        value = self.resolve_secret(self.database_url, self.database_url_file, "DATABASE_URL")
        if not value:
            raise ValueError("DATABASE_URL or DATABASE_URL_FILE is required")
        return value

    def resolved_legacy_database_url(self) -> str:
        value = self.resolve_secret(
            self.legacy_database_url,
            self.legacy_database_url_file,
            "LEGACY_DATABASE_URL",
        )
        if not value:
            raise ValueError("LEGACY_DATABASE_URL or LEGACY_DATABASE_URL_FILE is required")
        return value

    def resolved_model_api_key(self) -> str | None:
        return self.resolve_secret(self.model_api_key, self.model_api_key_file, "MODEL_API_KEY")

    def resolved_model_pool_secret(self) -> str | None:
        return self.resolve_secret(self.model_pool_secret, self.model_pool_secret_file, "MODEL_POOL_SECRET")

    def resolved_validation_worker_token(self) -> str | None:
        return self.resolve_secret(
            self.validation_worker_token, self.validation_worker_token_file, "VALIDATION_WORKER_TOKEN"
        )

    def resolved_embedding_api_key(self) -> str | None:
        return self.resolve_secret(self.embedding_api_key, self.embedding_api_key_file, "EMBEDDING_API_KEY")

    def resolved_rerank_api_key(self) -> str | None:
        return self.resolve_secret(self.rerank_api_key, self.rerank_api_key_file, "RERANK_API_KEY")

    def resolved_tavily_api_key(self) -> str | None:
        return self.resolve_secret(None, self.tavily_api_key_file, "TAVILY_API_KEY")

    def resolved_smtp_user(self) -> str | None:
        return self.resolve_secret(self.smtp_user, self.smtp_user_file, "SMTP_USER")

    def resolved_smtp_password(self) -> str | None:
        return self.resolve_secret(self.smtp_password, self.smtp_password_file, "SMTP_PASSWORD")


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()


def reset_settings_for_tests() -> None:
    get_settings.cache_clear()
