from __future__ import annotations

from typing import Any

from app.providers.base import Provider, as_int
from app.schemas import ModelInfo

_SKIP = ("whisper", "tts", "guard", "orpheus", "embed")


class GroqProvider(Provider):
    name = "groq"
    label = "Groq"
    base_url = "https://api.groq.com/openai/v1"

    def parse_models(self, payload: Any) -> list[ModelInfo]:
        items = payload.get("data") if isinstance(payload, dict) else None
        models: list[ModelInfo] = []
        for item in items or []:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                continue
            model_id = item["id"]
            if item.get("active") is False or any(w in model_id.lower() for w in _SKIP):
                continue
            # Groq's list reports the context window but not tool or vision support.
            models.append(
                ModelInfo(id=model_id, name=model_id, context=as_int(item.get("context_window")))
            )
        return models
