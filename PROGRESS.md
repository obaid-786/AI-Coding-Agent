# CodePilot progress

## Backend (FastAPI): complete

Location: `backend/`. Contract: `backend/API.md`. Setup and Render deployment: `backend/README.md`.

Done:
- [x] `GET /api/health`, `GET /api/models`, `POST /api/chat` (SSE passthrough, including tool-call deltas)
- [x] Adapters for Gemini, Groq and OpenRouter with fixed provider URLs
- [x] One shared async `httpx` client, created in the app lifespan
- [x] Error contract `{ error: { code, message, retry_after? } }` with provider error translation
- [x] Mid-stream failures become an SSE `error` event
- [x] Upstream connection closed when the client disconnects (verified against a real uvicorn server)
- [x] Single retry on temporary errors, only before streaming starts
- [x] CORS from `ALLOWED_ORIGINS` only (wildcard rejected), request size limit, in-memory per-IP rate limit
- [x] No logging of keys or message contents (tested). The caller's key is redacted from provider errors.
- [x] 60 tests with mocked providers, `ruff` clean, pinned `requirements.txt`, `.env.example`, `render.yaml`

Verified in this environment: tests, lint, and starting the app with the Render start command.
Not verified: calls to the real providers (no API keys here) and an actual Render deployment.

Notes for the frontend:
- Call `/api/health` on load and show "Waking server..." (Render free plan sleeps after 15 minutes idle, about a minute to wake).
- Send `X-Provider` and `X-API-Key` on `/api/models` and `/api/chat`.
- `tools: null` or `false` on a model means use the text-based tool format. Groq always reports `null`.
- Set `ALLOWED_ORIGINS` on Render to the exact frontend URL.

## Frontend: not started
