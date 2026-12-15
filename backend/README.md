# CodePilot backend

A small FastAPI service that sits between the CodePilot web app and an LLM provider (Gemini, Groq or OpenRouter). The agent loop, files and chat history all live in the browser. This service only forwards requests and streams the answer back.

- Stateless: no database, no files, no sessions
- Users bring their own provider key. It is forwarded and never stored or logged.
- Built to fit Render's free plan (512 MB RAM, 0.1 CPU)

The full contract is in [API.md](API.md).

## Run it on your computer

You need Python 3.12 or newer.

```bash
cd backend
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env               # Windows: copy .env.example .env
uvicorn app.main:app --reload --port 8000
```

Check it works: open http://localhost:8000/api/health. You should see `{"status":"ok"}`.

Try a real request with your own free key (for example from Groq):

```bash
curl -N http://localhost:8000/api/chat \
  -H "Content-Type: application/json" \
  -H "X-Provider: groq" -H "X-API-Key: YOUR_KEY" \
  -d '{"model":"openai/gpt-oss-120b","messages":[{"role":"user","content":"Say hi"}]}'
```

Use `GET /api/models` with the same two headers to see which models your key can use. Model names change often, so pick one from that list.

### Tests and checks

```bash
pytest          # 60 tests, no network or API key needed
ruff check .    # lint
ruff format .   # format
```

## Settings

Set these as environment variables (locally in `.env`, on Render in the dashboard).

| Name | Default | What it does |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | empty | Exact frontend URLs allowed to call this API, comma separated. Required for the browser app to work. `*` is rejected. |
| `MAX_BODY_BYTES` | `4000000` | Largest request body |
| `RATE_LIMIT_PER_MINUTE` | `60` | Per-IP limit on chat and models. `0` turns it off. |
| `TRUST_PROXY` | `true` | Use the proxy's `X-Forwarded-For` to find the client IP. Keep `true` on Render. |
| `UPSTREAM_CONNECT_TIMEOUT` | `10` | Seconds to connect to the provider |
| `UPSTREAM_READ_TIMEOUT` | `90` | Longest silence while streaming |
| `ENABLE_DOCS` | `false` | Interactive docs at `/docs` |
| `LOG_LEVEL` | `INFO` | Log detail |

## Deploy on Render (free)

### 1. Put the code on GitHub

Create a repository that contains the `backend` folder (and later the `frontend` folder). Do not commit `.env`.

### 2. Create the service

1. Sign in at [render.com](https://render.com) and choose **New > Web Service**.
2. Connect your GitHub repository.
3. Fill in:
   - **Root Directory:** `backend`
   - **Runtime:** Python 3
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
   - **Instance Type:** Free
4. Under **Advanced > Health Check Path**, enter `/api/health`.
5. Under **Environment Variables**, add:
   - `PYTHON_VERSION` = `3.12.11` (Render's default for new services is newer than the version these tests ran on, so pin it)
   - `ALLOWED_ORIGINS` = your frontend URL, for example `https://codepilot.pages.dev` (add `,http://localhost:5173` to also allow local development)
6. Click **Create Web Service**. The first build takes a few minutes.

When it finishes, open `https://YOUR-SERVICE.onrender.com/api/health`. You should see `{"status":"ok"}`. Use that address as `VITE_API_URL` in the frontend.

### Or deploy with the Blueprint file

`render.yaml` in this folder describes the same service. Render looks for it in the repository root, so either copy it there, or choose **New > Blueprint** and enter `backend/render.yaml` as the file path. Render will ask you for `ALLOWED_ORIGINS`.

### Things to know about the free plan

- **It sleeps.** After 15 minutes without traffic the service stops, and the next request takes about a minute while it wakes up. The frontend should call `/api/health` on load and show "Waking server...".
- **750 free hours a month** are shared by all free web services in your workspace. When they run out, free services are suspended until next month.
- **Nothing is saved on the server.** Local files are lost on restart, which is fine because this service does not use any.
- Free-plan terms change. Check [render.com/docs/free](https://render.com/docs/free) before relying on them.

### After you deploy the frontend

If the browser shows a CORS error, the frontend's exact address is missing from `ALLOWED_ORIGINS`. Add it (no trailing slash, `https://` included) and redeploy.

## Code layout

```
app/
  main.py          app factory, shared HTTP client, middleware order
  config.py        settings from environment variables
  schemas.py       request and response models
  errors.py        one error format, provider error translation
  deps.py          X-Provider and X-API-Key validation
  routers/         health, models, chat
  providers/       one small adapter per provider (fixed URL, model list parsing)
  middleware/      request size limit, per-IP rate limit
tests/             mocked providers, plus one live-server test for client disconnects
```

To add a provider, create a file in `app/providers/` with a class that sets `name`, `label`, `base_url` and `parse_models`, then register it in `app/providers/__init__.py`.

## Security notes

- Provider URLs are fixed in code, so the gateway cannot be used to reach other servers.
- API keys and message contents are never logged or stored, and the caller's key is removed from any provider error text.
- CORS only allows the origins you list. CORS protects browsers, not other clients: anyone can call the API directly with their own key.
- The rate limiter is in memory and per instance, so it is best-effort protection, not a security boundary.
