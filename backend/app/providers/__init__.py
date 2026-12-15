from __future__ import annotations

from app.providers.base import Provider
from app.providers.gemini import GeminiProvider
from app.providers.groq import GroqProvider
from app.providers.openrouter import OpenRouterProvider

PROVIDERS: dict[str, Provider] = {
    p.name: p for p in (GeminiProvider(), GroqProvider(), OpenRouterProvider())
}


def get_provider(name: str) -> Provider | None:
    return PROVIDERS.get(name.strip().lower())


__all__ = ["PROVIDERS", "Provider", "get_provider"]
