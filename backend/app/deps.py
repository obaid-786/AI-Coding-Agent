from __future__ import annotations

import re
from typing import Annotated, NamedTuple

import httpx
from fastapi import Header, Request

from app.config import Settings
from app.errors import ApiError
from app.providers import PROVIDERS, Provider, get_provider

_KEY_PATTERN = re.compile(r"[\x21-\x7e]{1,512}")  # printable ASCII, no spaces


class ProviderContext(NamedTuple):
    provider: Provider
    api_key: str


def get_client(request: Request) -> httpx.AsyncClient:
    return request.app.state.http_client


def get_app_settings(request: Request) -> Settings:
    return request.app.state.settings


def provider_context(
    x_provider: Annotated[str | None, Header()] = None,
    x_api_key: Annotated[str | None, Header()] = None,
) -> ProviderContext:
    """Validate the X-Provider and X-API-Key headers."""
    if not x_provider:
        raise ApiError("bad_request", "Missing X-Provider header.")
    provider = get_provider(x_provider)
    if provider is None:
        allowed = ", ".join(sorted(PROVIDERS))
        raise ApiError("bad_request", f"Unknown provider. Use one of: {allowed}.")
    key = (x_api_key or "").strip()
    if not key:
        raise ApiError("auth", "Missing X-API-Key header.")
    if not _KEY_PATTERN.fullmatch(key):
        raise ApiError("auth", "The API key contains invalid characters.")
    return ProviderContext(provider, key)
