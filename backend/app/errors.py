from __future__ import annotations

import json
import logging
import math
import re
from collections.abc import Mapping
from typing import Any, Literal

from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger("codepilot")

ErrorCode = Literal["bad_request", "auth", "rate_limit", "too_large", "upstream"]

DEFAULT_STATUS: dict[str, int] = {
    "bad_request": 400,
    "auth": 401,
    "rate_limit": 429,
    "too_large": 413,
    "upstream": 502,
}

_MAX_MESSAGE = 300
_RETRY_DELAY_JSON = re.compile(r'"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"')
_TRY_AGAIN_IN = re.compile(r"try again in (?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s", re.IGNORECASE)


class ApiError(Exception):
    """An error that is returned to the client as { "error": { code, message, retry_after? } }."""

    def __init__(
        self,
        code: ErrorCode,
        message: str,
        *,
        status: int | None = None,
        retry_after: int | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status or DEFAULT_STATUS[code]
        self.retry_after = retry_after

    def payload(self) -> dict[str, Any]:
        error: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.retry_after is not None:
            error["retry_after"] = self.retry_after
        return {"error": error}


def error_response(exc: ApiError) -> JSONResponse:
    headers = {"Retry-After": str(exc.retry_after)} if exc.retry_after is not None else None
    return JSONResponse(exc.payload(), status_code=exc.status, headers=headers)


def redact(text: str, secret: str) -> str:
    """Remove the caller's API key from text that came from a provider."""
    if len(secret) >= 8:
        return text.replace(secret, "[redacted]")
    return text


def parse_retry_after(headers: Mapping[str, str], text: str) -> int | None:
    """Seconds to wait, from the Retry-After header or from provider-specific text."""
    value = headers.get("retry-after")
    if value:
        try:
            return _clamp_seconds(float(value))
        except ValueError:
            pass
    match = _RETRY_DELAY_JSON.search(text)
    if match:
        return _clamp_seconds(float(match.group(1)))
    match = _TRY_AGAIN_IN.search(text)
    if match:
        hours, minutes, seconds = match.groups()
        total = int(hours or 0) * 3600 + int(minutes or 0) * 60 + float(seconds)
        return _clamp_seconds(total)
    return None


def _clamp_seconds(value: float) -> int:
    return max(1, min(86_400, math.ceil(value)))


def _extract_message(text: str) -> str:
    try:
        data = json.loads(text)
    except ValueError:
        return text.strip()
    if isinstance(data, list) and data:
        data = data[0]
    if isinstance(data, dict):
        err = data.get("error", data)
        message = err.get("message") if isinstance(err, dict) else err
        if isinstance(message, str) and message.strip():
            return message.strip()
    return text.strip()


def upstream_error(
    label: str, status: int, text: str, headers: Mapping[str, str], api_key: str
) -> ApiError:
    """Translate a provider's HTTP error into the gateway's error contract."""
    detail = redact(_extract_message(text), api_key)
    detail = detail[:_MAX_MESSAGE] or f"returned HTTP {status}."
    message = f"{label}: {detail}"
    lowered = detail.lower()

    if status in (401, 403):
        return ApiError("auth", message)
    if status == 400 and "api key" in lowered and ("not valid" in lowered or "invalid" in lowered):
        return ApiError("auth", message)  # Gemini reports a bad key as HTTP 400
    if status == 429:
        return ApiError("rate_limit", message, retry_after=parse_retry_after(headers, text))
    if status == 413:
        return ApiError("too_large", message)
    if status in (400, 404, 422):
        return ApiError("bad_request", message)
    if status in (408, 504):
        return ApiError("upstream", message, status=504)
    return ApiError("upstream", message)


async def _api_error_handler(_: Request, exc: ApiError) -> JSONResponse:
    return error_response(exc)


async def _validation_error_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
    # Only field paths and messages are reported, never the submitted values.
    parts = []
    for err in exc.errors()[:5]:
        path = ".".join(str(p) for p in err.get("loc", ()) if p != "body")
        parts.append(f"{path or 'body'}: {err.get('msg', 'invalid')}")
    return error_response(ApiError("bad_request", "Invalid request. " + "; ".join(parts)))


async def _http_error_handler(_: Request, exc: StarletteHTTPException) -> JSONResponse:
    if exc.status_code == 413:
        return error_response(ApiError("too_large", "Request body is too large."))
    message = "Not found." if exc.status_code == 404 else str(exc.detail)
    return error_response(ApiError("bad_request", message, status=exc.status_code))


async def _unhandled_error_handler(_: Request, exc: Exception) -> JSONResponse:
    # Log only the exception type: messages or tracebacks could contain request data.
    logger.error("Unhandled error: %s", type(exc).__name__)
    return error_response(ApiError("upstream", "Unexpected server error.", status=500))


def register_error_handlers(app: Any) -> None:
    app.add_exception_handler(ApiError, _api_error_handler)
    app.add_exception_handler(RequestValidationError, _validation_error_handler)
    app.add_exception_handler(StarletteHTTPException, _http_error_handler)
    app.add_exception_handler(Exception, _unhandled_error_handler)
