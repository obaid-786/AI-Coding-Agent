from __future__ import annotations

import pytest

from tests.conftest import KEY, Recorder, headers, json_response


def test_groq_models(make_client):
    payload = {
        "data": [
            {"id": "openai/gpt-oss-120b", "context_window": 131072, "active": True},
            {"id": "whisper-large-v3", "context_window": 448, "active": True},
            {"id": "old-model", "context_window": 8192, "active": False},
            {"id": "llama-guard-4", "context_window": 8192, "active": True},
        ]
    }
    upstream = Recorder(lambda request: json_response(payload))
    client = make_client(upstream)

    response = client.get("/api/models", headers=headers("groq"))

    assert response.status_code == 200
    assert response.json() == {
        "models": [
            {
                "id": "openai/gpt-oss-120b",
                "name": "openai/gpt-oss-120b",
                "context": 131072,
                "tools": None,
                "vision": None,
            }
        ]
    }
    sent = upstream.requests[0]
    assert str(sent.url) == "https://api.groq.com/openai/v1/models"
    assert sent.headers["authorization"] == f"Bearer {KEY}"


def test_openrouter_models_report_capabilities(make_client):
    payload = {
        "data": [
            {
                "id": "vendor/vision-tools",
                "name": "Vendor: Vision Tools",
                "context_length": 200000,
                "architecture": {
                    "input_modalities": ["text", "image"],
                    "output_modalities": ["text"],
                },
                "supported_parameters": ["tools", "temperature"],
            },
            {
                "id": "vendor/plain:free",
                "name": "Vendor: Plain",
                "context_length": 32768,
                "architecture": {"input_modalities": ["text"], "output_modalities": ["text"]},
                "supported_parameters": ["temperature"],
            },
            {
                "id": "vendor/image-gen",
                "architecture": {"input_modalities": ["text"], "output_modalities": ["image"]},
            },
            {"id": "vendor/unknown"},
        ]
    }
    client = make_client(lambda request: json_response(payload))

    models = client.get("/api/models", headers=headers("openrouter")).json()["models"]

    by_id = {m["id"]: m for m in models}
    assert set(by_id) == {"vendor/vision-tools", "vendor/plain:free", "vendor/unknown"}
    assert by_id["vendor/vision-tools"] == {
        "id": "vendor/vision-tools",
        "name": "Vendor: Vision Tools",
        "context": 200000,
        "tools": True,
        "vision": True,
    }
    assert by_id["vendor/plain:free"]["tools"] is False
    assert by_id["vendor/plain:free"]["vision"] is False
    assert by_id["vendor/unknown"] == {
        "id": "vendor/unknown",
        "name": "vendor/unknown",
        "context": None,
        "tools": None,
        "vision": None,
    }


def test_gemini_models_strip_prefix_and_skip_non_chat(make_client):
    payload = {
        "data": [
            {"id": "models/gemini-3.6-flash"},
            {"id": "models/gemini-embedding-001"},
            {"id": "models/gemma-4-31b-it"},
        ]
    }
    upstream = Recorder(lambda request: json_response(payload))
    client = make_client(upstream)

    models = client.get("/api/models", headers=headers("gemini")).json()["models"]

    assert [m["id"] for m in models] == ["gemini-3.6-flash", "gemma-4-31b-it"]
    assert models[0]["tools"] is True and models[0]["vision"] is True
    assert models[1]["tools"] is None and models[1]["vision"] is None
    assert str(upstream.requests[0].url) == (
        "https://generativelanguage.googleapis.com/v1beta/openai/models"
    )


def test_models_upstream_auth_error(make_client):
    client = make_client(lambda request: json_response({"error": {"message": "bad key"}}, 401))

    response = client.get("/api/models", headers=headers())

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "auth"


@pytest.mark.parametrize("payload", [["not", "an", "object"], {"unexpected": True}, {"data": [1]}])
def test_unexpected_models_payload_gives_empty_list(make_client, payload):
    client = make_client(lambda request: json_response(payload))
    response = client.get("/api/models", headers=headers("groq"))
    assert response.status_code == 200
    assert response.json() == {"models": []}


def test_invalid_json_from_provider(make_client):
    from httpx import Response

    client = make_client(lambda request: Response(200, content=b"<html>oops</html>"))
    response = client.get("/api/models", headers=headers("groq"))
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "upstream"


def test_models_requires_headers(make_client):
    client = make_client(lambda request: json_response({"data": []}))
    assert client.get("/api/models").status_code == 400
    assert client.get("/api/models", headers={"X-Provider": "groq"}).status_code == 401
