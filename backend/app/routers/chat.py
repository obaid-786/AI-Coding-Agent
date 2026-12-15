from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Annotated

import anyio
import httpx
from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask

from app.config import Settings
from app.deps import ProviderContext, get_app_settings, get_client, provider_context
from app.schemas import ChatRequest

router = APIRouter(prefix="/api")

_SSE_HEADERS = {
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",  # tell proxies not to buffer the stream
}


def _sse_error(code: str, message: str) -> bytes:
    data = json.dumps({"error": {"code": code, "message": message}})
    return f"event: error\ndata: {data}\n\n".encode()


async def _close(response: httpx.Response) -> None:
    # Shielded so the upstream connection is released even when the client cancels us.
    with anyio.CancelScope(shield=True):
        await response.aclose()


async def _relay(response: httpx.Response) -> AsyncIterator[bytes]:
    """Pass the provider's SSE bytes straight through, with no buffering or parsing."""
    try:
        async for chunk in response.aiter_bytes():
            yield chunk
    except httpx.TimeoutException:
        yield _sse_error("upstream", "The provider stopped responding.")
    except httpx.HTTPError:
        yield _sse_error("upstream", "The connection to the provider was interrupted.")
    finally:
        await _close(response)


@router.post("/chat")
async def chat(
    payload: ChatRequest,
    ctx: Annotated[ProviderContext, Depends(provider_context)],
    client: Annotated[httpx.AsyncClient, Depends(get_client)],
    settings: Annotated[Settings, Depends(get_app_settings)],
) -> StreamingResponse:
    response = await ctx.provider.open_chat_stream(
        client, ctx.api_key, payload.upstream_body(), retry_delay=settings.upstream_retry_delay
    )
    return StreamingResponse(
        _relay(response),
        media_type="text/event-stream",
        headers=_SSE_HEADERS,
        background=BackgroundTask(_close, response),  # safety net if streaming never starts
    )
