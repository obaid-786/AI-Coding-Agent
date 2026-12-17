from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class ChatMessage(BaseModel):
    """An OpenAI-style message. Extra keys (tool_calls, tool_call_id, name) pass through."""

    model_config = ConfigDict(extra="allow")

    role: Literal["system", "developer", "user", "assistant", "tool"]
    content: str | list[dict[str, Any]] | None = None


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: str = Field(min_length=1, max_length=200)
    messages: list[ChatMessage] = Field(min_length=1, max_length=1000)
    tools: list[dict[str, Any]] | None = Field(default=None, max_length=128)
    tool_choice: str | dict[str, Any] | None = None
    temperature: float | None = Field(default=None, ge=0, le=2)
    max_tokens: int | None = Field(default=None, ge=1, le=131_072)

    def upstream_body(self) -> dict[str, Any]:
        """Build the JSON sent to the provider. Streaming is always on."""
        body: dict[str, Any] = {
            "model": self.model,
            "messages": [m.model_dump(mode="json", exclude_unset=True) for m in self.messages],
            "stream": True,
        }
        if self.tools:
            body["tools"] = self.tools
            if self.tool_choice is not None:
                body["tool_choice"] = self.tool_choice
        if self.temperature is not None:
            body["temperature"] = self.temperature
        if self.max_tokens is not None:
            body["max_tokens"] = self.max_tokens
        return body


class ModelInfo(BaseModel):
    id: str
    name: str
    context: int | None = None  # context window in tokens, null when unknown
    tools: bool | None = None  # supports tool calling, null when unknown
    vision: bool | None = None  # accepts images, null when unknown


class ModelsResponse(BaseModel):
    models: list[ModelInfo]


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
