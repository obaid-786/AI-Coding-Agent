"""Runs a real uvicorn server, because the in-process test client cannot simulate a disconnect."""

from __future__ import annotations

import asyncio
import socket
import threading
import time
from collections.abc import Iterator

import httpx
import pytest
import uvicorn

from app.config import Settings
from app.main import create_app
from tests.conftest import CHAT_BODY, headers


class _EndlessStream(httpx.AsyncByteStream):
    def __init__(self) -> None:
        self.closed = False

    async def __aiter__(self):
        while True:
            yield b'data: {"choices":[{"delta":{"content":"x"}}]}\n\n'
            await asyncio.sleep(0.01)

    async def aclose(self) -> None:
        self.closed = True


@pytest.fixture
def live_server() -> Iterator[tuple[str, _EndlessStream]]:
    stream = _EndlessStream()
    settings = Settings(_env_file=None, rate_limit_per_minute=0)
    app = create_app(
        settings, transport=httpx.MockTransport(lambda request: httpx.Response(200, stream=stream))
    )
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 5
    while not server.started and time.monotonic() < deadline:
        time.sleep(0.02)
    assert server.started, "test server did not start"
    try:
        yield f"http://127.0.0.1:{port}", stream
    finally:
        server.should_exit = True
        thread.join(timeout=5)


def test_upstream_is_closed_when_the_client_disconnects(live_server):
    url, stream = live_server

    with httpx.Client(trust_env=False) as client:
        with client.stream("POST", f"{url}/api/chat", json=CHAT_BODY, headers=headers()) as r:
            assert next(r.iter_bytes()).startswith(b"data:")
            assert not stream.closed

    deadline = time.monotonic() + 3
    while not stream.closed and time.monotonic() < deadline:
        time.sleep(0.02)
    assert stream.closed
