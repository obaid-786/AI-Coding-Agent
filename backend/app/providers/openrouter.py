from __future__ import annotations

from typing import Any

from app.providers.base import Provider, as_int
from app.schemas import ModelInfo


class OpenRouterProvider(Provider):
    name = "openrouter"
    label = "OpenRouter"
    base_url = "https://openrouter.ai/api/v1"
    extra_headers = {"X-Title": "CodePilot"}

    def parse_models(self, payload: Any) -> list[ModelInfo]:
        items = payload.get("data") if isinstance(payload, dict) else None
        models: list[ModelInfo] = []
        for item in items or []:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                continue
            architecture = item.get("architecture")
            architecture = architecture if isinstance(architecture, dict) else {}
            outputs = architecture.get("output_modalities")
            if isinstance(outputs, list) and "text" not in outputs:
                continue  # image-only or audio-only models
            inputs = architecture.get("input_modalities")
            params = item.get("supported_parameters")
            models.append(
                ModelInfo(
                    id=item["id"],
                    name=item.get("name") or item["id"],
                    context=as_int(item.get("context_length")),
                    tools=("tools" in params) if isinstance(params, list) else None,
                    vision=("image" in inputs) if isinstance(inputs, list) else None,
                )
            )
        return models
