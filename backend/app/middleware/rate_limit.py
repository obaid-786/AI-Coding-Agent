from __future__ import annotations

import math
import time
from collections import deque

from starlette.types import ASGIApp, Receive, Scope, Send

from app.errors import ApiError, error_response

_LIMITED_PATHS = {"/api/chat", "/api/models"}


def client_ip(scope: Scope, *, trust_proxy: bool) -> str:
    if trust_proxy:
        for name, value in scope["headers"]:
            if name == b"x-forwarded-for":
                # The proxy appends the real client address last; earlier entries can be forged.
                last = value.decode("latin-1").split(",")[-1].strip()
                if last:
                    return last
    client = scope.get("client")
    return client[0] if client else "unknown"


class RateLimitMiddleware:
    """Best-effort sliding-window limit per client IP, kept in this process's memory.

    State is lost on restart and is not shared between instances, so treat it as protection
    against accidents and casual abuse, not as a security boundary.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        limit_per_minute: int,
        trust_proxy: bool = True,
        window_seconds: float = 60.0,
        max_tracked_ips: int = 10_000,
    ) -> None:
        self.app = app
        self.limit = limit_per_minute
        self.trust_proxy = trust_proxy
        self.window = window_seconds
        self.max_tracked = max_tracked_ips
        self._hits: dict[str, deque[float]] = {}
        self._calls = 0

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] != "http"
            or self.limit <= 0
            or scope["method"] == "OPTIONS"
            or scope["path"] not in _LIMITED_PATHS
        ):
            await self.app(scope, receive, send)
            return

        wait = self._check(client_ip(scope, trust_proxy=self.trust_proxy))
        if wait is not None:
            error = ApiError("rate_limit", "Too many requests. Please slow down.", retry_after=wait)
            await error_response(error)(scope, receive, send)
            return
        await self.app(scope, receive, send)

    def _check(self, ip: str) -> int | None:
        now = time.monotonic()
        hits = self._hits.setdefault(ip, deque())
        self._trim(hits, now)
        if len(hits) >= self.limit:
            return max(1, math.ceil(hits[0] + self.window - now))
        hits.append(now)
        self._housekeeping(now)
        return None

    def _trim(self, hits: deque[float], now: float) -> None:
        while hits and hits[0] <= now - self.window:
            hits.popleft()

    def _housekeeping(self, now: float) -> None:
        self._calls += 1
        if self._calls % 500 and len(self._hits) <= self.max_tracked:
            return
        for ip in list(self._hits):
            self._trim(self._hits[ip], now)
            if not self._hits[ip]:
                del self._hits[ip]
        while len(self._hits) > self.max_tracked:
            self._hits.pop(next(iter(self._hits)))  # drop the oldest-seen address
