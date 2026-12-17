# CodePilot gateway API

A thin, stateless proxy between the browser and an LLM provider. It stores nothing: no keys, no messages, no files.

Base URL: your Render URL (for example `https://codepilot-backend.onrender.com`). All routes are under `/api`.

## Headers (for `/api/models` and `/api/chat`)

| Header | Value |
| --- | --- |
| `X-Provider` | `gemini`, `groq` or `openrouter` |
| `X-API-Key` | The user's own key for that provider (printable ASCII, up to 512 characters) |
| `Content-Type` | `application/json` (for `POST`) |

The key is forwarded to the provider as a Bearer token and is never logged or stored.

## `GET /api/health`

```json
{ "status": "ok" }
```

Call it when the app loads. On Render's free plan the server sleeps after 15 minutes without traffic, and the first request can take about a minute while it wakes. Show "Waking server..." and retry.

## `GET /api/models`

```json
{
  "models": [
    { "id": "openai/gpt-oss-120b", "name": "openai/gpt-oss-120b", "context": 131072, "tools": null, "vision": null }
  ]
}
```

- Sorted by `id`. Non-chat models (embeddings, speech, image generation) are removed.
- `context` is the context window in tokens. `tools` means tool calling is supported. `vision` means images are accepted.
- Any field is `null` when the provider does not say.

| Provider | `context` | `tools` | `vision` |
| --- | --- | --- | --- |
| `openrouter` | from the list | from `supported_parameters` | from `input_modalities` |
| `groq` | from the list | always `null` | always `null` |
| `gemini` | from the list when present | `true` for `gemini-*` ids, otherwise `null` (naming heuristic) | same as `tools` |

When `tools` is `null` or `false`, the frontend should use its text-based tool format.

## `POST /api/chat`

Request body:

```json
{
  "model": "openai/gpt-oss-120b",
  "messages": [
    { "role": "system", "content": "You are a coding agent." },
    { "role": "user", "content": "Add a README." }
  ],
  "tools": [{ "type": "function", "function": { "name": "read_file", "description": "...", "parameters": { "type": "object", "properties": {} } } }],
  "tool_choice": "auto",
  "temperature": 0.2,
  "max_tokens": 2048
}
```

| Field | Rules |
| --- | --- |
| `model` | Required, 1 to 200 characters |
| `messages` | Required, 1 to 1000 items. `role` is `system`, `developer`, `user`, `assistant` or `tool`. `content` is a string, a list of content parts (for images) or `null`. Extra keys such as `tool_calls` and `tool_call_id` are passed through unchanged. |
| `tools` | Optional, up to 128 OpenAI-style tool definitions |
| `tool_choice` | Optional. Ignored when `tools` is empty. |
| `temperature` | Optional, 0 to 2 |
| `max_tokens` | Optional, 1 to 131072 |

Unknown top-level fields are rejected with `bad_request`. In particular, the client can never choose the provider URL.

The response is always a Server-Sent Events stream (`Content-Type: text/event-stream`), passed through from the provider byte for byte in the OpenAI chat format:

```
data: {"choices":[{"delta":{"content":"Hel"}}]}

data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{\"pa"}}]}}]}

data: [DONE]
```

Tool calls arrive as `delta.tool_calls` fragments. Concatenate `function.arguments` per `index`. To stop generation, abort the fetch: the gateway closes the provider connection too.

## Errors

Every error has this shape:

```json
{ "error": { "code": "rate_limit", "message": "Groq: Rate limit reached.", "retry_after": 17 } }
```

| `code` | HTTP status | Meaning |
| --- | --- | --- |
| `bad_request` | 400 (404 for unknown routes) | Invalid body or headers, unknown provider, or the provider rejected the request (for example an unknown model) |
| `auth` | 401 | Missing, malformed or rejected API key |
| `rate_limit` | 429 | The provider's limit or this gateway's per-IP limit. `retry_after` is in seconds when known, and is also sent as the `Retry-After` header. |
| `too_large` | 413 | Request body is over the size limit (`MAX_BODY_BYTES`, default 4 MB) |
| `upstream` | 502 (504 on timeout, 500 for unexpected gateway errors) | The provider failed, timed out or could not be reached |

Provider messages are prefixed with the provider name, shortened to 300 characters, and have the caller's API key removed.

### Errors after streaming has started

Once the first bytes have been sent, the HTTP status can no longer change. If the provider connection fails midway, the stream ends with an SSE event:

```
event: error
data: {"error":{"code":"upstream","message":"The connection to the provider was interrupted."}}
```

Clients should treat an `error` event as the end of the response. Text received so far is still valid.

## Retries and limits

- On a connection error, timeout or HTTP 500, 502, 503 or 504, the gateway retries once, and only before any bytes are streamed. It never retries 4xx errors.
- Per-IP rate limit on `/api/chat` and `/api/models`: `RATE_LIMIT_PER_MINUTE` (default 60). It is kept in memory and resets when the server restarts or sleeps, so it is best-effort.
- Provider timeouts: 10 seconds to connect, and up to 90 seconds of silence while streaming.
- CORS allows only the exact origins in `ALLOWED_ORIGINS`. `Retry-After` is exposed to the browser.
