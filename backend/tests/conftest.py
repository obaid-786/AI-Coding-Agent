from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from contextlib import ExitStack

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

ORIGIN = "http://localhost:5173"
KEY = "test-key-1234567890"
CHAT_BODY = {"model": "m1", "messages": [{"role": "user", "content": "secret prompt text"}]}
SSE = b'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'

Handler = Callable[[httpx.Request], httpx.Response]


def headers(provider: str = "groq", key: str = KEY) -> dict[str, str]:
    return {"X-Provider": provider, "X-API-Key": key}


def sse_response(content: bytes = SSE, status: int = 200) -> httpx.Response:
    return httpx.Response(status, headers={"content-type": "text/event-stream"}, content=content)


def json_response(data: object, status: int = 200, **kw: object) -> httpx.Response:
    return httpx.Response(status, content=json.dumps(data).encode(), **kw)  # type: ignore[arg-type]


class Recorder:
    """Wraps a handler and records every request the app sends upstream."""

    def __init__(self, handler: Handler) -> None:
        self.handler = handler
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.handler(request)


@pytest.fixture
def make_client() -> Iterator[Callable[..., TestClient]]:
    stack = ExitStack()

    def factory(handler: Handler, **overrides: object) -> TestClient:
        values: dict[str, object] = {
            "allowed_origins": ORIGIN,
            "upstream_retry_delay": 0,
            "rate_limit_per_minute": 0,
        }
        values.update(overrides)
        settings = Settings(_env_file=None, **values)  # type: ignore[arg-type]
        app = create_app(settings, transport=httpx.MockTransport(handler))
        return stack.enter_context(TestClient(app, raise_server_exceptions=False))

    yield factory
    stack.close()
