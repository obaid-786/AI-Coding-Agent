# CodePilot frontend

A coding assistant that runs in your browser: a file explorer, Monaco editor, live preview, terminal and an AI agent that edits your project. It talks to the CodePilot backend (`../backend`), which forwards requests to Gemini, Groq or OpenRouter. Your API keys stay in your browser.

Stack: React, TypeScript, Vite, Tailwind, Zustand, Dexie (IndexedDB), Monaco, xterm.js, WebContainers.

## What it does

- **Layout:** resizable panels for files, editor tabs, chat, terminal and live preview. On phones it switches to one pane with a bottom tab bar.
- **Projects:** saved in this browser. Start from a template, import a ZIP or a GitHub repository, export as ZIP, push to GitHub.
- **Chat, Plan and Agent modes.** Plan reads the project and proposes steps, then waits for your approval. Agent can create, edit and delete files and run commands.
- **Review:** every AI change is held until you accept or reject it, with a diff. Commands and deletions ask for confirmation.
- **Checkpoints:** one is saved before each agent task. Restore with one click.
- **Auto-fix:** after an agent task the project is checked and the assistant gets up to 3 tries to fix errors.
- **Editing helpers:** `@file` mentions, `Ctrl/Cmd+K` inline edit, and `AGENTS.md` for project rules.
- **Token meter, command palette** (`Ctrl/Cmd+Shift+P`), quick open (`Ctrl/Cmd+P`), light and dark themes.

### How the agent stays light

One loop with at most 15 steps per task. Two model slots, FAST and SMART, picked by simple rules (with a manual override in the chat header). Each request carries a small context: project rules, file tree, the open file, `@mentions`, then keyword search hits, within a token budget you can change. Edits are SEARCH/REPLACE patches. Tool calls are validated and a failing call can be retried twice. Models without tool calling use a strict text format. Old messages are summarised and long terminal output is shortened.

## Run it locally

You need Node.js 20 or newer and the backend running on port 8000 (see `../backend/README.md`).

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. In development the Vite server proxies `/api` to `http://localhost:8000`, so you do not need to set `VITE_API_URL`. The backend's `ALLOWED_ORIGINS` must include `http://localhost:5173` only if you set `VITE_API_URL` to call it directly.

Then open **Settings**, paste a free API key, and choose a model for FAST and/or SMART.

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Type-check and build to `dist/` |
| `npm run preview` | Serve the build (with the same isolation headers) |
| `npm test` | Run the unit tests (`npx vitest run`) |
| `npm run lint` | Lint |

## Deploy on Cloudflare Pages (free)

Deploy the backend first (see `../backend/README.md`) and note its URL, for example `https://codepilot-api.onrender.com`.

1. Push this repository to GitHub.
2. In Cloudflare: **Workers & Pages > Create > Pages > Connect to Git**, and choose the repository.
3. Build settings:
   - **Root directory:** `frontend`
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
   - **Environment variable:** `VITE_API_URL` = your backend URL, with `https://` and no trailing slash. It is read at build time, so changing it needs a new deployment.
   - Optionally set `NODE_VERSION` to `22`.
4. Deploy. You get a URL such as `https://codepilot.pages.dev`.
5. **Allow your site on the backend.** In Render, open the backend service, go to **Environment**, and set `ALLOWED_ORIGINS` to the exact Pages URL, for example `https://codepilot.pages.dev` (no trailing slash). Add `,http://localhost:5173` to keep local development working. Save, and Render redeploys. If you use a custom domain or preview deployments, add those exact URLs too.

If the browser console shows a CORS error, the address in `ALLOWED_ORIGINS` does not match the page address exactly.

### Why `public/_headers` matters

WebContainers (the in-browser Node.js) need the page to be cross-origin isolated. `public/_headers` sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on every page, and Cloudflare Pages applies the file automatically. It also sets `nosniff`, no referrer, a `frame-ancestors 'none'` policy and long caching for hashed assets. Do not remove these headers. Without them the editor still works, but the terminal, npm and dev-server preview are disabled and the app falls back to a static preview.

`public/_redirects` sends every path to `index.html`.

## Free plan facts and tips

- **First request is slow.** Render's free plan puts the backend to sleep after about 15 minutes. The app calls `/api/health` on load, shows "Waking server..." and retries for up to about 100 seconds.
- **Rate limits.** When a provider says to wait, the app shows the wait time and offers to retry with another provider you have configured. Waits of 20 seconds or less are handled automatically once.
- **Groq's free plan has a low tokens-per-minute limit.** Keep the context budget small (Settings > Agent) and prefer Gemini for the SMART slot and long tasks.
- **OpenRouter `:free` models** have a small daily request cap.
- Token numbers in the header are estimates unless a provider reports them.

## Privacy and safety

- API keys and the GitHub token are stored in this browser (IndexedDB) and sent only with your requests: provider keys to your own backend, the GitHub token only to `api.github.com`. They are never put into project files, the terminal or the preview. Anyone with access to your browser profile can read them, so use keys you can revoke. Settings > Data deletes everything.
- Markdown from the model is sanitised before display. The static preview runs in a sandboxed iframe without access to the app's storage. The dev-server preview runs on WebContainer's separate origin.
- File contents are given to the model as data. The system prompt tells it not to follow instructions found inside files or command output.
- Commands and deletions need your confirmation. Commands run in the browser sandbox, not on your computer.

## Limits to know about

- **Node.js runtime (terminal, npm, dev servers):** needs a desktop browser with cross-origin isolation (current Chrome, Edge, Firefox or Safari). It is not available on most phones. The runtime is downloaded on first use. `node_modules` is not saved, so run `npm install` again after reloading.
- **WebContainers licence:** free for non-commercial use. Commercial production use needs a licence from StackBlitz.
- **Static preview:** inlines CSS, scripts and images. It cannot resolve ES-module `import` between project files. Use the Vite template with the runtime for module projects.
- **GitHub import** takes up to 300 text files of up to 2 MB each and skips binaries and generated folders. Push creates one commit through the Git Data API and never force-updates a branch. Large repositories are not supported.
- Projects live only in this browser. Export a ZIP or push to GitHub to keep a copy.

## Project layout

```
src/
  App.tsx            app shell, layout, startup wiring
  components/        UI: chat, editor, explorer, preview, terminal, dialogs, palette
  store/             Zustand stores: settings, project, chat, ui, backend, usage, models
  lib/               api client, patching, search, zip, github, runtime, preview
  lib/agent/         loop, tools, text tool format, router, context, prompts
public/_headers      isolation and security headers
public/_redirects    single-page-app fallback
```

The backend contract is in `../backend/API.md`.
