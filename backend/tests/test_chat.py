from __future__ import annotations

import json

import httpx
import pytest

from tests.conftest import CHAT_BODY, KEY, SSE, Recorder, headers, json_response, sse_response

PROVIDER_URLS = {
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    "groq": "https://api.groq.com/openai/v1/chat/completions",
    "openrouter": "https://openrouter.ai/api/v1/chat/completions",
}


@pytest.mark.parametrize("provider", sorted(PROVIDER_URLS))
def test_streams_upstream_bytes_unchanged(make_client, provider):
    upstream = Recorder(lambda request: sse_response())
    client = make_client(upstream)

    response = client.post("/api/chat", json=CHAT_BODY, headers=headers(provider))

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.content == SSE
    sent = upstream.requests[0]
    assert str(sent.url) == PROVIDER_URLS[provider]
    assert sent.headers["authorization"] == f"Bearer {KEY}"
    body = json.loads(sent.content)
    assert body["stream"] is True
    assert body["model"] == "m1"
    assert body["messages"] == CHAT_BODY["messages"]


def test_forwards_tools_and_options_and_tool_call_fields(make_client):
    upstream = Recorder(lambda request: sse_response())
    client = make_client(upstream)
    tools = [{"type": "function", "function": {"name": "read_file", "parameters": {}}}]
    payload = {
        "model": "m1",
        "messages": [
            {"role": "user", "content": "go"},
            {
                "role": "assistant",
                "content": None,
                "tool_calls": [
                    {"id": "c1", "type": "function", "function": {"name": "x", "arguments": "{}"}}
                ],
            },
            {"role": "tool", "tool_call_id": "c1", "content": "done"},
        ],
        "tools": tools,
        "tool_choice": "auto",
        "temperature": 0.2,
        "max_tokens": 512,
    }

    assert client.post("/api/chat", json=payload, headers=headers()).status_code == 200

    body = json.loads(upstream.requests[0].content)
    assert body["tools"] == tools
    assert body["tool_choice"] == "auto"
    assert body["temperature"] == 0.2
    assert body["max_tokens"] == 512
    assert body["messages"][1]["tool_calls"][0]["id"] == "c1"
    assert body["messages"][1]["content"] is None
    assert body["messages"][2]["tool_call_id"] == "c1"


def test_tool_choice_is_dropped_without_tools(make_client):
    upstream = Recorder(lambda request: sse_response())
    client = make_client(upstream)
    payload = {**CHAT_BODY, "tools": [], "tool_choice": "auto"}

    client.post("/api/chat", json=payload, headers=headers())

    body = json.loads(upstream.requests[0].content)
    assert "tools" not in body and "tool_choice" not in body


def test_client_cannot_choose_the_upstream_url(make_client):
    upstream = Recorder(lambda request: sse_response())
    client = make_client(upstream)
    payload = {**CHAT_BODY, "base_url": "https://evil.example"}

    response = client.post("/api/chat", json=payload, headers=headers())

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "bad_request"
    assert upstream.requests == []


@pytest.mark.parametrize(
    ("hdrs", "status", "code"),
    [
        ({}, 400, "bad_request"),
        ({"X-Provider": "openai", "X-API-Key": KEY}, 400, "bad_request"),
        ({"X-Provider": "groq"}, 401, "auth"),
        ({"X-Provider": "groq", "X-API-Key": "bad key with spaces"}, 401, "auth"),
    ],
)
def test_header_validation(make_client, hdrs, status, code):
    upstream = Recorder(lambda request: sse_response())
    client = make_client(upstream)

    response = client.post("/api/chat", json=CHAT_BODY, headers=hdrs)

    assert response.status_code == status
    assert response.json()["error"]["code"] == code
    assert upstream.requests == []


def test_validation_error_does_not_echo_content(make_client):
    client = make_client(lambda request: sse_response())
    payload = {"model": "m1", "messages": [{"role": "hacker", "content": "secret prompt text"}]}

    response = client.post("/api/chat", json=payload, headers=headers())

    assert response.status_code == 400
    error = response.json()["error"]
    assert error["code"] == "bad_request"
    assert "secret prompt text" not in error["message"]


@pytest.mark.parametrize(
    "payload",
    [
        {"model": "", "messages": [{"role": "user", "content": "x"}]},
        {"model": "m1", "messages": []},
        {"model": "m1", "messages": [{"role": "user", "content": "x"}], "temperature": 5},
        {"model": "m1", "messages": [{"role": "user", "content": "x"}], "max_tokens": 0},
    ],
)
def test_rejects_invalid_payloads(make_client, payload):
    client = make_client(lambda request: sse_response())
    response = client.post("/api/chat", json=payload, headers=headers())
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "bad_request"


def test_invalid_json_is_bad_request(make_client):
    client = make_client(lambda request: sse_response())
    response = client.post(
        "/api/chat",
        content=b"{not json",
        headers={**headers(), "Content-Type": "application/json"},
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "bad_request"


# ---- upstream errors ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("upstream_status", "upstream_body", "upstream_headers", "status", "code"),
    [
        (401, {"error": {"message": "Invalid API Key"}}, {}, 401, "auth"),
        (403, {"error": {"message": "forbidden"}}, {}, 401, "auth"),
        (
            400,
            [
                {
                    "error": {
                        "code": 400,
                        "message": "API key not valid. Please pass a valid API key.",
                    }
                }
            ],
            {},
            401,
            "auth",
        ),
        (404, {"error": {"message": "The model `nope` does not exist"}}, {}, 400, "bad_request"),
        (413, {"error": {"message": "too big"}}, {}, 413, "too_large"),
        (500, {"error": {"message": "boom"}}, {}, 502, "upstream"),
        (504, {"error": {"message": "gateway timeout"}}, {}, 504, "upstream"),
    ],
)
def test_maps_upstream_errors(
    make_client, upstream_status, upstream_body, upstream_headers, status, code
):
    client = make_client(
        lambda request: json_response(upstream_body, upstream_status, headers=upstream_headers)
    )

    response = client.post("/api/chat", json=CHAT_BODY, headers=headers())

    assert response.status_code == status
    error = response.json()["error"]
    assert error["code"] == code
    assert error["message"]


def test_rate_limit_error_uses_retry_after_header(make_client):
    client = make_client(
        lambda request: json_response(
            {"error": {"message": "slow down"}}, 429, headers={"Retry-After": "17"}
        )
    )

    response = client.post("/api/chat", json=CHAT_BODY, headers=headers())

    assert response.status_code == 429
    assert response.json()["error"] == {
        "code": "rate_limit",
        "message": "Groq: slow down",
        "retry_after": 17,
    }
    assert response.headers["retry-after"] == "17"


def test_rate_limit_retry_after_from_gemini_body(make_client):
    body = {
        "error": {
            "message": "Quota exceeded",
            "details": [{"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "34s"}],
        }
    }
    client = make_client(lambda request: json_response(body, 429))

    response = client.post("/api/chat", json=CHAT_BODY, headers=headers("gemini"))

    assert response.json()["error"]["retry_after"] == 34


def test_rate_limit_retry_after_from_groq_message(make_client):
    body = {"error": {"message": "Rate limit reached. Please try again in 7m12.5s."}}
    client = make_client(lambda request: json_response(body, 429))

    response = client.post("/api/chat", json=CHAT_BODY, headers=headers())

    assert response.json()["error"]["retry_after"] == 433


def test_api_key_is_redacted_from_upstream_messages(make_client):
    body = {"error": {"message": f"Incorrect API key provided: {KEY}"}}
    client = make_client(lambda request: json_response(body, 401))

    response = client.post("/api/chat", json=CHAT_BODY, headers=headers())

    assert KEY not in response.text
    assert "[redacted]" in response.json()["error"]["message"]


# ---- retries ------------------------------------------------------------------------------


def test_retries_once_on_temporary_error_before_streaming(make_client):
    responses = iter([json_response({"error": {"message": "busy"}}, 503), sse_response()])
    upstream = Recorder(lambda request: next(responses))
    client = make_client(upstream)

    response = client.post("/api/chat", json=CHAT_BODY, headers=headers())

    assert response.status_code == 200
    assert response.content == SSE
    assert len(upstream.requests) == 2


def test_gives_up_after_one_retry(make_client):
    upstream = Recorder(lambda request: json_response({"error": {"message": "down"}}, 503))
    client = make_client(upstream)

    response = client.post("/api/chat", json=CHAT_BODY, headers=headers())

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "upstream"
    assert len(upstream.requests) == 2


def test_does_not_retry_rate_limits_or_auth_errors(make_client):
    for status in (401, 429):
        upstream = Recorder(lambda request, s=status: json_response({"error": {}}, s))
        client = make_client(upstream)
        client.post("/api/chat", json=CHAT_BODY, headers=headers())
        assert len(upstream.requests) == 1


def test_timeout_is_retried_then_reported_as_504(make_client):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    upstream = Recorder(handler)
    client = make_client(upstream)

    response = client.post("/api/chat", json=CHAT_BODY, headers=headers())

    assert response.status_code == 504
    assert response.json()["error"]["code"] == "upstream"
    assert len(upstream.requests) == 2


def test_connection_failure_is_reported_as_upstream(make_client):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route", request=request)

    client = make_client(handler)

    response = client.post("/api/chat", json=CHAT_BODY, headers=headers())

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "upstream"


# ---- mid-stream failures and cleanup ------------------------------------------------------


class _FailingStream(httpx.AsyncByteStream):
    def __init__(self) -> None:
        self.closed = False

    async def __aiter__(self):
        yield b'data: {"choices":[{"delta":{"content":"par"}}]}\n\n'
        raise httpx.ReadError("connection dropped")

    async def aclose(self) -> None:
        self.closed = True


def test_error_after_streaming_starts_becomes_sse_error_event(make_client):
    stream = _FailingStream()
    client = make_client(lambda request: httpx.Response(200, stream=stream))

    response = client.post("/api/chat", json=CHAT_BODY, headers=headers())

    assert response.status_code == 200
    text = response.text
    assert 'data: {"choices":[{"delta":{"content":"par"}}]}' in text
    assert "event: error" in text
    error_line = next(
        line for line in text.splitlines() if line.startswith("data: ") and '"error"' in line
    )
    error = json.loads(error_line.removeprefix("data: "))["error"]
    assert error["code"] == "upstream"
    assert stream.closed


# ---- privacy ------------------------------------------------------------------------------


def test_keys_and_messages_are_never_logged(make_client, caplog):
    caplog.set_level("DEBUG")
    client = make_client(lambda request: json_response({"error": {"message": "nope"}}, 401))

    client.post("/api/chat", json=CHAT_BODY, headers=headers())

    assert KEY not in caplog.text
    assert "secret prompt text" not in caplog.text
