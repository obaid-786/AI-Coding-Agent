from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.config import Settings
from app.main import create_app
from tests.conftest import CHAT_BODY, ORIGIN, headers, json_response, sse_response


def test_health(make_client):
    client = make_client(lambda request: json_response({}))
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_unknown_route_uses_error_contract(make_client):
    client = make_client(lambda request: json_response({}))
    response = client.get("/nope")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "bad_request"


def test_docs_are_off_by_default(make_client):
    client = make_client(lambda request: json_response({}))
    assert client.get("/docs").status_code == 404
    assert client.get("/openapi.json").status_code == 404


def test_unexpected_exception_returns_json_without_details(make_client):
    app = create_app(Settings(_env_file=None))

    @app.get("/api/boom")
    async def boom() -> None:
        raise RuntimeError("do not leak this")

    from fastapi.testclient import TestClient

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/api/boom")
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "upstream"
    assert "do not leak this" not in response.text


# ---- CORS ---------------------------------------------------------------------------------


def test_cors_allows_listed_origin(make_client):
    client = make_client(lambda request: json_response({}))
    response = client.get("/api/health", headers={"Origin": ORIGIN})
    assert response.headers["access-control-allow-origin"] == ORIGIN


def test_cors_ignores_unlisted_origin(make_client):
    client = make_client(lambda request: json_response({}))
    response = client.get("/api/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in response.headers


def test_cors_preflight(make_client):
    client = make_client(lambda request: json_response({}))
    response = client.options(
        "/api/chat",
        headers={
            "Origin": ORIGIN,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,x-provider,x-api-key",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == ORIGIN
    allowed = response.headers["access-control-allow-headers"].lower()
    assert "x-api-key" in allowed and "x-provider" in allowed


def test_cors_with_no_configured_origins_allows_nothing(make_client):
    client = make_client(lambda request: json_response({}), allowed_origins="")
    response = client.get("/api/health", headers={"Origin": ORIGIN})
    assert "access-control-allow-origin" not in response.headers


def test_wildcard_origin_is_rejected():
    with pytest.raises(ValidationError):
        Settings(_env_file=None, allowed_origins="*")


def test_origins_are_normalized():
    settings = Settings(_env_file=None, allowed_origins=" https://a.dev/ , http://localhost:5173 ,")
    assert settings.origins == ["https://a.dev", "http://localhost:5173"]


# ---- body size ----------------------------------------------------------------------------


def test_rejects_oversized_body_by_content_length(make_client):
    client = make_client(lambda request: sse_response(), max_body_bytes=2_000)
    payload = {**CHAT_BODY, "messages": [{"role": "user", "content": "x" * 5_000}]}

    response = client.post("/api/chat", json=payload, headers=headers())

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "too_large"


def test_rejects_oversized_chunked_body(make_client):
    client = make_client(lambda request: sse_response(), max_body_bytes=2_000)

    def chunks():
        yield b'{"model":"m","messages":[{"role":"user","content":"'
        yield b"x" * 1_500
        yield b"x" * 1_500
        yield b'"}]}'

    response = client.post(
        "/api/chat",
        content=chunks(),
        headers={**headers(), "Content-Type": "application/json"},
    )

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "too_large"


# ---- rate limiting ------------------------------------------------------------------------


def test_rate_limit_blocks_after_limit_and_sets_retry_after(make_client):
    client = make_client(lambda request: sse_response(), rate_limit_per_minute=2)

    assert client.post("/api/chat", json=CHAT_BODY, headers=headers()).status_code == 200
    assert client.post("/api/chat", json=CHAT_BODY, headers=headers()).status_code == 200
    blocked = client.post("/api/chat", json=CHAT_BODY, headers={**headers(), "Origin": ORIGIN})

    assert blocked.status_code == 429
    error = blocked.json()["error"]
    assert error["code"] == "rate_limit"
    assert 1 <= error["retry_after"] <= 60
    assert blocked.headers["retry-after"] == str(error["retry_after"])
    # The browser must be able to read this error, so CORS headers are still present.
    assert blocked.headers["access-control-allow-origin"] == ORIGIN


def test_rate_limit_does_not_apply_to_health(make_client):
    client = make_client(lambda request: json_response({}), rate_limit_per_minute=1)
    for _ in range(5):
        assert client.get("/api/health").status_code == 200


def test_rate_limit_is_per_ip_using_last_forwarded_address(make_client):
    client = make_client(lambda request: sse_response(), rate_limit_per_minute=1)

    def post(forwarded: str) -> int:
        return client.post(
            "/api/chat", json=CHAT_BODY, headers={**headers(), "X-Forwarded-For": forwarded}
        ).status_code

    assert post("203.0.113.1") == 200
    assert post("203.0.113.1") == 429
    assert post("203.0.113.2") == 200
    # A forged leading entry does not give a client a fresh allowance.
    assert post("198.51.100.9, 203.0.113.1") == 429


def test_rate_limit_ignores_forwarded_header_when_proxy_not_trusted(make_client):
    client = make_client(lambda request: sse_response(), rate_limit_per_minute=1, trust_proxy=False)

    def post(forwarded: str) -> int:
        return client.post(
            "/api/chat", json=CHAT_BODY, headers={**headers(), "X-Forwarded-For": forwarded}
        ).status_code

    assert post("203.0.113.1") == 200
    assert post("203.0.113.2") == 429
