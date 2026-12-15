from __future__ import annotations

from functools import lru_cache

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime configuration, read from environment variables (or a local .env file)."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # Comma-separated list of exact origins allowed by CORS, e.g.
    # "https://codepilot.pages.dev,http://localhost:5173". Empty means no browser origin is allowed.
    allowed_origins: str = ""

    # Maximum size of a request body in bytes.
    max_body_bytes: int = Field(default=4_000_000, ge=1_000)

    # Best-effort, in-memory, per-IP limit for /api/chat and /api/models. 0 disables it.
    rate_limit_per_minute: int = Field(default=60, ge=0)

    # Behind Render's proxy the client IP is the last X-Forwarded-For entry.
    trust_proxy: bool = True

    upstream_connect_timeout: float = Field(default=10.0, gt=0)
    # Maximum silence between two chunks from the provider (reasoning models can be slow).
    upstream_read_timeout: float = Field(default=90.0, gt=0)
    upstream_retry_delay: float = Field(default=0.4, ge=0)

    # Interactive API docs at /docs. Off by default to keep the public surface small.
    enable_docs: bool = False
    log_level: str = "INFO"

    @field_validator("allowed_origins")
    @classmethod
    def _reject_wildcard(cls, value: str) -> str:
        if "*" in value:
            raise ValueError("ALLOWED_ORIGINS must list exact origins; '*' is not allowed.")
        return value

    @property
    def origins(self) -> list[str]:
        return [o.strip().rstrip("/") for o in self.allowed_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
