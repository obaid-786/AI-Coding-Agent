from __future__ import annotations

from typing import Any

from app.providers.base import Provider, as_int
from app.schemas import ModelInfo

# Models that are not chat models and should not appear in the picker.
_SKIP = ("embedding", "imagen", "veo", "tts", "aqa", "image", "live", "robotics")


class GeminiProvider(Provider):
    name = "gemini"
    label = "Gemini"
    base_url = "https://generativelanguage.googleapis.com/v1beta/openai"

    def parse_models(self, payload: Any) -> list[ModelInfo]:
        items = (
            payload.get("data") or payload.get("models") or [] if isinstance(payload, dict) else []
        )
        models: list[ModelInfo] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            raw_id = item.get("id") or item.get("name")
            if not isinstance(raw_id, str):
                continue
            model_id = raw_id.removeprefix("models/")
            if any(word in model_id.lower() for word in _SKIP):
                continue
            methods = item.get("supportedGenerationMethods")
            if isinstance(methods, list) and "generateContent" not in methods:
                continue
            # Capability flags are a naming heuristic: Gemini chat models support tools and
            # images, while other families (for example Gemma) are reported as unknown.
            is_gemini = model_id.startswith("gemini-")
            models.append(
                ModelInfo(
                    id=model_id,
                    name=item.get("displayName") or model_id,
                    context=as_int(item.get("inputTokenLimit")),
                    tools=True if is_gemini else None,
                    vision=True if is_gemini else None,
                )
            )
        return models
