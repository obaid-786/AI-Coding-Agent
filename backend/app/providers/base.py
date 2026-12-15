from __future__ import annotations

import asyncio
from typing import Any

import httpx

from app.errors import ApiError, upstream_error
from app.schemas import ModelInfo

_RETRYABLE_STATUS = {500, 502, 503, 504}
_MODELS_TIMEOUT = httpx.Timeout(20.0)


def as_int(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float) and value > 0:
        return int(value)
    return None


class Provider:
    """One LLM provider reached through its OpenAI-compatible API.

    The base URL is a constant in code. Nothing from the client can change where we connect.
    """

    name: str = ""
    label: str = ""
    base_url: str = ""
    extra_headers: dict[str, str] = {}
    max_retries: int = 1  # one retry, and only before any bytes are streamed to the client

    @property
    def chat_url(self) -> str:
        return f"{self.base_url}/chat/completions"

    @property
    def models_url(self) -> str:
        return f"{self.base_url}/models"

    # ---- hooks for subclasses -------------------------------------------------------------

    def prepare_chat_body(self, body: dict[str, Any]) -> dict[str, Any]:
        return body

    def parse_models(self, payload: Any) -> list[ModelInfo]:
        raise NotImplementedError

    # ---- shared HTTP logic ----------------------------------------------------------------

    def _headers(self, api_key: str, *, stream: bool) -> dict[str, str]:
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Accept": "text/event-stream" if stream else "application/json",
            "User-Agent": "codepilot-gateway/1.0",
        }
        if stream:
            headers["Accept-Encoding"] = "identity"  # keep SSE chunks small and immediate
        headers.update(self.extra_headers)
        return headers

    async def _send(
        self,
        client: httpx.AsyncClient,
        request: httpx.Request,
        *,
        stream: bool,
        retry_delay: float,
    ) -> httpx.Response:
        attempt = 0
        while True:
            try:
                response = await client.send(request, stream=stream)
            except httpx.TimeoutException:
                if attempt < self.max_retries:
                    attempt += 1
                    await asyncio.sleep(retry_delay)
                    continue
                raise ApiError(
                    "upstream", f"{self.label} did not respond in time.", status=504
                ) from None
            except httpx.HTTPError:
                if attempt < self.max_retries:
                    attempt += 1
                    await asyncio.sleep(retry_delay)
                    continue
                raise ApiError("upstream", f"Could not reach {self.label}.") from None

            if response.status_code in _RETRYABLE_STATUS and attempt < self.max_retries:
                await response.aclose()
                attempt += 1
                await asyncio.sleep(retry_delay)
                continue
            return response

    async def _checked(
        self,
        client: httpx.AsyncClient,
        request: httpx.Request,
        *,
        stream: bool,
        api_key: str,
        retry_delay: float,
    ) -> httpx.Response:
        response = await self._send(client, request, stream=stream, retry_delay=retry_delay)
        if not response.is_success:
            try:
                raw = await response.aread()
            finally:
                await response.aclose()
            raise upstream_error(
                self.label,
                response.status_code,
                raw.decode("utf-8", errors="replace"),
                response.headers,
                api_key,
            )
        return response

    async def open_chat_stream(
        self,
        client: httpx.AsyncClient,
        api_key: str,
        body: dict[str, Any],
        *,
        retry_delay: float = 0.4,
    ) -> httpx.Response:
        """Send the chat request and return the open, unread streaming response.

        The caller owns the response and must close it.
        """
        request = client.build_request(
            "POST",
            self.chat_url,
            headers=self._headers(api_key, stream=True),
            json=self.prepare_chat_body(body),
        )
        return await self._checked(
            client, request, stream=True, api_key=api_key, retry_delay=retry_delay
        )

    async def list_models(
        self, client: httpx.AsyncClient, api_key: str, *, retry_delay: float = 0.4
    ) -> list[ModelInfo]:
        request = client.build_request(
            "GET",
            self.models_url,
            headers=self._headers(api_key, stream=False),
            timeout=_MODELS_TIMEOUT,
        )
        response = await self._checked(
            client, request, stream=False, api_key=api_key, retry_delay=retry_delay
        )
        try:
            payload = response.json()
        except ValueError:
            raise ApiError("upstream", f"{self.label} returned an invalid models list.") from None
        models = self.parse_models(payload)
        return sorted(models, key=lambda m: m.id.lower())
