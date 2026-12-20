# BolBhai

Voice + screen agent hub: **Freefall** is the brain (sees the screen, talks, moves mouse/keyboard), **REA** is the skills pack (reverse-engineering / analysis workflows), and a local dashboard ties providers, accounts, skills and run controls together.

Everything runs from this folder. Nothing is installed globally; Freefall (Python) and REA (Node) are vendored under `vendor/`.

## Quickstart

```powershell
# 1. Measured health report (files, keys, OAuth, providers, REA skills)
python -m bolbhai doctor
python -m bolbhai doctor --deep        # also runs `rea doctor`
python -m bolbhai doctor --ping        # also makes one live call per configured provider

# 2. Provider chain (free-first) + ACP agent readiness
python -m bolbhai providers
python -m bolbhai agents status
python -m bolbhai agents models --agent opencode
python -m bolbhai agents models --agent antigravity
python -m bolbhai agents run --agent opencode --model opencode/deepseek-v4.1-flash-free --text "summarize this repo"
python -m bolbhai agents run --agent opencode --with-freefall-mcp --text "inspect my screen state"
python -m bolbhai hotkey --combo ctrl+shift+space  # Windows global shortcut to open the dashboard

# 3. Offline demo: no key, no network, nothing injected (scripted dry run)
python -m bolbhai demo --text "scroll down"

# 4. Dashboard on http://127.0.0.1:8777/ (loopback only)
python -m bolbhai serve                # add --no-open to skip launching the browser

# 5. Real session: captures the screen and injects real input. Asks you to type `live`.
python -m bolbhai live --text "open notepad and type hello"
python -m bolbhai live --text "..." --provider gemini:gemini-3.1-flash-lite
# 6. Open-source Skydive tools: on-device voice, per-app notes, replay, capture benchmark
python -m bolbhai speech status                    # list SHA-256 verified ONNX STT models
python -m bolbhai speech install whisper:small     # optional: private local voice (no API key)
python -m bolbhai notes list                       # per-app instructions for Freefall
python -m bolbhai notes add Notepad "Prefer plain text"
python -m bolbhai bench -n 5                       # real screen capture latency on this PC
python -m bolbhai replay list                      # list recorded Freefall runs in runs/freefall/
# 7. Novel workflows: multi-agent compare, macros, pipelines, local voice STT, target triage, audit
python -m bolbhai agents compare --text "compare error handling in server.py"
python -m bolbhai macros list
python -m bolbhai pipelines list
python -m bolbhai pipelines run re-and-explain --input D:\bolbhai\vendor\freefall\.venv\Scripts\freefall.exe
python -m bolbhai rea triage D:\bolbhai\vendor\freefall\.venv\Scripts\freefall.exe
python -m bolbhai voice-transcribe clip.wav --language auto
python -m bolbhai audit -n 20
```

`live` needs an interactive terminal to type the confirmation. `--yes-live` exists only for scripted use and still goes through the same argv builder.

## Providers

Free-first order; nothing is auto-escalated to a paid provider:

| Order | Provider | `--provider` spec | Needs | Notes |
|---|---|---|---|---|
| 1 | Demo (offline) | `fake:demo` | nothing | Dry-run only; Freefall refuses it for `--live` |
| 2 | Ollama (local vision) | `ollama:qwen3-vl:8b` | Ollama + model pulled | Free, private; checked at `127.0.0.1:11434` |
| 3 | Google Gemini | `gemini:gemini-3.1-flash-lite` | `GEMINI_API_KEY` (free tier) | Works **without** OAuth |
| 4 | Vercel AI Gateway | `vercel:google/gemini-3.1-flash-lite` | `AI_GATEWAY_API_KEY` | Free credits, many models |
| 5 | Azure OpenAI | `openai-compatible:bolbhai` | `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, deployment | Free account tier; unverified until provisioned |
| 6 | OpenAI | `openai:gpt-4o-mini` | `OPENAI_API_KEY` | Paid fallback, only when picked explicitly |
| 7 | Anthropic | `anthropic:claude-haiku-4-5` | `ANTHROPIC_API_KEY` | Optional |
| 8 | OpenRouter | `openrouter:google/gemini-3.1-flash-lite` | `OPENROUTER_API_KEY` | Optional |

Copy `.env.example` to `.env` for optional model pins and keys. Process environment always wins over `.env`. Keys are never printed by the CLI, the dashboard, or the logs.

## Account auth (Email + Password & Brevo Email OTP)

Google and Microsoft OAuth sign-in/up are deferred for now. Active account auth supports **Email + Password** (`scrypt` salted hash) and **Email OTP** via **Brevo** (`https://api.brevo.com/v3/smtp/email`):

- Set `BREVO_API_KEY` (and optionally `BREVO_SENDER_EMAIL` / `BREVO_SENDER_NAME`) in your environment or `.env`. If `BREVO_SENDER_EMAIL` is omitted, BolBhai auto-selects the first active verified sender from your Brevo account.
- OTPs are 6-digit single-use CSPRNG codes stored strictly as salted SHA-256 digests (`10 min` expiry, `60s` resend cooldown, `5` max attempts, purpose-scoped `signup`/`signin`/`verify`).
- Sessions use `HttpOnly; SameSite=Strict` cookies; only SHA-256 token digests are stored in `.bolbhai-users.json` (gitignored).
- CLI commands:

```powershell
python -m bolbhai auth status
python -m bolbhai auth signup --email you@example.com
python -m bolbhai auth signin --email you@example.com
python -m bolbhai auth otp-send --email you@example.com --purpose signin
python -m bolbhai auth otp-verify --email you@example.com --purpose signin
```

## Account access (Google / Microsoft OAuth — deferred)

BolBhai uses OAuth 2.0 Authorization Code + PKCE as a **public client** with a **loopback-only** redirect. A client secret is optional. Tokens are stored in `.bolbhai-tokens.json` (gitignored, written atomically, never rendered by the dashboard — only status/account/scopes are shown).

### Google

1. Open <https://console.cloud.google.com/apis/credentials> (a free Google account works).
2. **Create credentials → OAuth client ID → Application type: Desktop app**.
   Desktop clients accept any loopback port, so no redirect URI entry is needed. If you pick *Web application* instead, add `http://127.0.0.1:8767/callback`.
3. Enable the APIs you need (Gemini API: `generativelanguage.googleapis.com`).
4. Connect:

```powershell
python -m bolbhai connect google --client-id <YOUR_CLIENT_ID>
```

Scopes requested by default are identity-only: `openid email profile`. Add `--capability gemini` to also request `https://www.googleapis.com/auth/generative-language.retrieve`.

> The Gemini model itself already works with a free `GEMINI_API_KEY` from <https://aistudio.google.com/apikey>; OAuth is for account identity and capability scopes.

### Microsoft

1. Open <https://portal.azure.com> → **Microsoft Entra ID → App registrations → New registration**.
2. Add redirect URI, platform **Mobile and desktop applications**: `http://127.0.0.1:8767/callback`.
3. **Authentication → Allow public client flows: Yes** (required for PKCE without a secret).
4. API permissions: Microsoft Graph delegated `User.Read` (default). Add Azure OpenAI only if you use Entra for it.
5. Connect:

```powershell
python -m bolbhai connect microsoft --client-id <YOUR_CLIENT_ID> --tenant common
```

Default scopes: `openid profile email offline_access User.Read` (identity only; `offline_access` gives a refresh token). Add `--capability azure_openai` to request `https://cognitiveservices.azure.com/.default`. `--tenant` accepts `common`, `consumers`, `organizations`, or a tenant ID.

> Azure OpenAI additionally needs a provisioned Azure OpenAI resource and a model deployment; until then it stays marked unconfigured in `doctor --ping`.

### Managing connections

```powershell
python -m bolbhai oauth-status            # registration + connection state, with setup steps when missing
python -m bolbhai disconnect google       # forget stored tokens for a provider
```

The dashboard's **Accounts** section does the same: Connect / Reconnect / Refresh / Disconnect, with the browser flow handled by the loopback receiver. You can store client IDs and secrets with `connect ... --client-id` / `--secret` (or in `.env` as `GOOGLE_CLIENT_ID`, `MICROSOFT_CLIENT_ID`, …).

Security properties of the OAuth flow:

- Redirect URI must be `http://127.0.0.1:<port>/...` (loopback only); `BOLBHAI_REDIRECT_URI` can pin the port, otherwise the receiver binds 8767 and falls back to an ephemeral port when busy.
- PKCE S256 with a fresh verifier per flow; `state` is single-use; a pending flow expires after 600 seconds.
- Token refresh happens 60 seconds before expiry, using the stored refresh token.
- `disconnect` removes the local token record; revoke access at the provider if you also want the grant removed there.

## Open-source ChatGPT Skydive feature map

| ChatGPT Skydive (paid) | BolBhai (free, open-source, local-first) |
|---|---|
| Live screen vision + click/type/scroll | **Freefall** (`dry-run` default, `live` after typing `live`, `Esc`×2 stop, takeover pause, never `--no-confirm`) |
| Voice commands (multimodal, multilingual) | Freefall `--voice` + `--stt-language` (`auto`, `hi`, `en`, `es`, …) + on-device ONNX STT (`python -m bolbhai speech install whisper:small`, `parakeet:v3`, `canary:180m-flash`, `whisper:turbo`) |
| Fast action judgment | `--decider local` (free heuristics by default) |
| Per-app guidance | `python -m bolbhai notes add/list/remove/clear` (stored in `~/.freefall/app-notes.json`; never alters safety gates) |
| Performance & timing inspection | `python -m bolbhai bench` (real capture latency) + `python -m bolbhai replay` (6-clock timing table from `runs/freefall/*.jsonl`) |
| Autonomous coding/reasoning agents | **OpenCode** (`opencode acp`, free models) & **Google Antigravity** (`agy acp`, account models) via ACP v1 stdio |
| Tool/skill extensibility | Vendored **REA** (`rea-agents@7.1.0`) skills + opt-in authenticated Freefall HTTP MCP bridge (`--with-freefall-mcp` or dashboard checkbox; ephemeral in-memory Bearer token on `127.0.0.1:8766/mcp`) |
| Quick launch (Windows) | `python -m bolbhai hotkey --combo ctrl+shift+space` (pure `ctypes` `RegisterHotKey`, opens the local dashboard) |

## ACP agents (OpenCode & Google Antigravity)

BolBhai integrates **OpenCode** (`opencode acp`) and **Google Antigravity** (`agy acp`) as separate selectable agent backends over **Agent Client Protocol (ACP v1) stdio** — using your already signed-in official CLIs, **not** model API keys, proxies, or direct model endpoints.

- **No API keys or Ollama required** for these two paths.
- **No silent fallback**: if a chosen agent or free model is unavailable, rate limited, or signed out, BolBhai reports the real error and stops instead of switching to another model, paid provider, or Ollama.
- **Internet & limits**: both model services require internet access, and free-tier usage may have rate or quota limits.
- **Separate from Freefall live**: ACP agent sessions never trigger Freefall mouse/keyboard injection or bypass Freefall's typed `live` confirmation gate.

### Setup & sign-in

Install and sign in using each agent's official CLI (BolBhai never reads, copies, prints, or stores their auth tokens):

- **OpenCode**: run `opencode auth login` in a terminal.
- **Google Antigravity**: run `agy acp --login` in a terminal.

Binaries resolve from `PATH` by default. To pin explicit executable paths (no secrets!), set in your environment or `.env`:

- `BOLBHAI_OPENCODE_BIN` (e.g. `C:\Users\...\npm\opencode.cmd`)
- `BOLBHAI_ANTIGRAVITY_BIN` (e.g. `C:\Users\...\agy\bin\agy.exe`)

PowerShell `.ps1` shims are never launched (BolBhai runs without a shell): if `PATH` or an override points at a `.ps1`, a sibling `.cmd`/`.exe` is preferred, otherwise the error explains how to fix it.

**What "ready" means (measured):** `doctor` and `agents status` launch each CLI with `acp`, perform the real ACP `initialize` handshake, and report `installed=True/False` and `initialized=True/False` with the CLI version. They do not make a model call or read credentials. Sign-in is confirmed when a session starts or a prompt is sent — OpenCode/Antigravity surface "not signed in" as an ACP error (`not_signed_in`), because neither runtime exposes an `auth.status` method.

### Commands

```powershell
python -m bolbhai doctor                               # includes measured ACP agent init status
python -m bolbhai agents status                        # check CLI installation + ACP initialize handshake
python -m bolbhai agents models --agent opencode       # list models advertised by OpenCode ACP
python -m bolbhai agents models --agent antigravity    # list models advertised by Antigravity ACP
python -m bolbhai agents run --agent opencode --model opencode/deepseek-v4.1-flash-free --text "hello"
python -m bolbhai agents run --agent antigravity --text "hello" --permission-mode reject
```

`agents run` accepts `--model` (exact advertised ID), `--effort` (the agent's advertised thinking/effort option), `--mode` (the agent's advertised mode option), `--cwd`, `--with-freefall-mcp` (opt-in loopback Bearer-authenticated Freefall HTTP MCP bridge), and `--permission-mode prompt|reject`. `--permission-mode` defaults to `prompt` (asks interactively on a TTY; cancels/rejects when non-interactive). It **never** auto-approves permissions.

### Model selection

- **OpenCode** advertises models through ACP `session/new` `configOptions` (`id: "model"`). When advertised, BolBhai floats these known working free IDs to the top of the selector:
  - `opencode/deepseek-v4.1-flash-free`
  - `opencode/muse-ember-1.1-free`
  Other advertised `opencode/*-free` models appear right below, followed by the rest of your OpenCode-configured models.
  **Default without `--model`/saved preference:** BolBhai auto-selects the first advertised known-free ID (so it never silently runs OpenCode's paid-looking default such as `azure-grok/grok-4.7`). An explicit `--model` that is not advertised fails loudly with `model_unavailable` — there is no silent substitution.
- **Google Antigravity** advertises the models available to your signed-in account through ACP `configOptions` (paired with `Thinking Level` and `Mode`) and `models.availableModels`. BolBhai never hard-codes unavailable Antigravity models or treats it as a Gemini API key provider. Without an explicit choice it keeps the account's advertised default (`gemini-4-neon` on the tested account); any saved preference is reused only if still advertised.
- Non-secret UI preferences (`selected_agent`, chosen model/options) are saved to `.bolbhai-agents.json` (gitignored).

### REA / MCP tool exposure

BolBhai inspects each agent's `initialize` capabilities (`mcpCapabilities`) and passes `mcpServers: []` to `session/new`. Neither OpenCode v2.2.6 nor Antigravity 1.5.32 advertises `stdio` MCP support (both advertise HTTP MCP only), so BolBhai's stdio `mcp.json` (`rea`) is **not** injected into ACP sessions and your existing OpenCode, Antigravity, MCP, and account configs are never modified. Each agent uses only the tools already configured in its own CLI runtime plus workspace skills in `.agents/skills/`.

### Local security & troubleshooting

- Subprocesses launch with argument arrays (`shell=False`), `stdout` is strictly JSON-RPC 2.0 (non-JSON lines are counted and ignored, never parsed as protocol), `stderr` goes to `runs/agents/*.stderr.log` (redacted before appearing in error messages), and closing a session or stopping the server kills the process tree.
- Dashboard ACP endpoints are loopback-only (`127.0.0.1`) and protected by the same `X-Bolbhai-Token` and same-origin checks as existing POST routes.
- ACP permission requests (`session/request_permission`) are shown manually in the dashboard/CLI; **approve always** is shown only when the runtime actually offers `allow_always`. Cancelling a prompt also answers any pending permission request as `cancelled`.
- Common error codes:
  - `cli_missing`: install the CLI or set `BOLBHAI_OPENCODE_BIN` / `BOLBHAI_ANTIGRAVITY_BIN`.
  - `not_signed_in`: run `opencode auth login` or `agy acp --login`.
  - `model_unavailable`: pick a model listed by `agents models --agent <id>`.
  - `rate_limited`: wait for quota reset or pick another free advertised model.
  - `process_stopped`: inspect the stderr log path reported in the session snapshot.

## REA skills and MCP

```powershell
python -m bolbhai rea skills          # list vendored REA skills + install state
python -m bolbhai rea install-skills  # copy them into .agents/skills for agents in this workspace
python -m bolbhai rea mcp-write       # write mcp.json (stdio MCP server: vendored Node 24 + rea.mjs mcp)
python -m bolbhai rea doctor          # REA's own environment audit
python -m bolbhai rea <anything else> # passthrough to the REA CLI
```

REA runs from `vendor/rea` (pinned `rea-agents@7.1.0`) with `vendor/node-v24.24.0-win-x64/node.exe`; if the checkout is missing it falls back to `npx -y rea-agents@7.1.0`. REA's native analysis engines (Ghidra, IDA, JADX, Kuna) are not configured on this machine — JS/Electron/web analysis still works, and `rea doctor` reports `healthy=false` until those tools are set up.

## Dashboard

`python -m bolbhai serve` binds `127.0.0.1:8777` only.

- Every POST requires the `X-Bolbhai-Token` header (a per-server random token embedded in the served HTML) and a same-origin `Origin` header, so other sites cannot drive it.
- Jobs run one at a time. **Dry run** uses `fake:demo` unless you pick a provider; **Live** requires typing `live` in the panel before the server will pass `--live --yes-live` to Freefall.
- A job can be stopped from the UI (terminates the child process).
- **Agents section** (OpenCode / Google Antigravity): shows availability, version, tier, known free IDs and actionable errors; start a session, pick from advertised models (known-free first, with filter), adjust advertised effort/thinking/mode options, send prompts, watch streaming text/thinking, tool calls, file diffs and plans, cancel, and close. One live ACP session is kept at a time — starting a new one closes an idle old session, and starting while a prompt is running is rejected. Reloading the page restores the live session. One prompt runs at a time across ACP agents and Freefall jobs (both directions are rejected with `409` while the other is running). Permission requests appear with only the options the agent offered; nothing is auto-approved.
- API: `GET /api/status`, `/api/providers`, `/api/agents`, `/api/agents/sessions`, `/api/agents/sessions/<id>?after=<seq>`, `/api/oauth`, `/api/oauth/<provider>/status`, `/api/oauth/flow/<state>`, `/api/jobs`, `/api/jobs/<id>`, `/api/skills`, `/api/footer`; `POST /api/agents/sessions`, `/api/agents/sessions/<id>/config|prompt|cancel|permission|close`, `/api/oauth/<provider>/start|disconnect|refresh`, `/api/run`, `/api/jobs/<id>/stop`.

## Safety model

- **Dry-run is the default.** The demo provider never touches the screen, mouse, or keyboard.
- **Live needs a typed confirmation** (`live` + Enter) in the CLI, or the word `live` in the dashboard, before `--live` is passed.
- **`--no-confirm` is never passed.** Freefall's own confirmation gate for sends, deletes, payments and credentials stays in force; the argv builder fails closed if it ever sees that flag.
- **Secrets never leave the server in responses.** `doctor`, `providers`, `/api/status` and the dashboard only report SET/MISSING and masked state.
- **Local only.** Dashboard and OAuth callback bind `127.0.0.1`; token and `.env` files are gitignored.

## File layout

```
bolbhai/
  __main__.py     CLI: doctor, providers, agents, demo, live, connect, disconnect, oauth-status, rea, serve
  config.py       paths, env loading, callback URI
  providers.py    free-first provider chain, live pings
  acp.py          ACP v1 stdio client, OpenCode & Antigravity manager, error classifier
  freefall.py     argv builder (safety rules) + streaming runner
  auth.py         email+password (scrypt) and Brevo email OTP auth + hashed sessions
  macros.py       safe reusable workflow macros (no live Freefall macros)
  pipelines.py    multi-step chained workflows (REA triage -> ACP -> Freefall dry-run)
  audit.py        secret-redacted local safety & activity audit log (runs/audit.jsonl)
  oauth.py        PKCE loopback OAuth for Google/Microsoft (deferred in UI)
  rea.py          REA CLI/skills/MCP bridge
  doctor.py       measured health report
  server.py       dashboard API + job runner + CSRF guard
dashboard/index.html   single-page dashboard
tests/                 offline unittest suite (100 tests, stdlib only)
vendor/rea/            REA checkout (rea-agents 7.1.0)
vendor/freefall/       Freefall checkout + .venv (freefall 0.3.0)
vendor/node-v24.24.0-win-x64/
.agents/skills/        installed REA skills (gitignored)
mcp.json               REA MCP registration (stdio)
.env.example           env template
.bolbhai-users.json   local email/password hashes, OTP digests, hashed sessions (gitignored)
.bolbhai-tokens.json   OAuth client IDs + tokens (created on use, gitignored)
```

## Tests

```powershell
python -m unittest discover -s tests -t . -v
```

The suite is fully offline (OAuth token exchange, Freefall argv rules, REA parsing, dashboard CSRF/job logic, and ACP agent lifecycle with a mocked stdio child process: startup, initialize, model listing/selection, streaming, permissions, cancellation, timeouts, errors, cleanup). No test makes a real network call or injects real input.

## Known limits on this machine

- **Google / Microsoft OAuth** is not connected yet: no client IDs are registered. Run `python -m bolbhai oauth-status` for the exact steps, then `connect ...`.
- **On-device speech-to-text** (`whisper:small`) is installed and SHA-256 verified (`doctor` reports `on-device`). Optional additional models (`parakeet:v3`, `canary:180m-flash`, `whisper:turbo`) can be installed anytime with `python -m bolbhai speech install <model>` or from the dashboard.
- **Input injection** is "limited" on this Windows host: elevated windows need an elevated terminal.
- **Azure OpenAI** is unconfigured (no resource/deployment). `OPENAI_API_KEY` on this machine points at a custom `OPENAI_BASE_URL` where `gpt-4o-mini` is not listed; pick a model available there via `BOLBHAI_OPENAI_MODEL` if you use it.
- **REA native engines** (Ghidra/IDA/JADX/Kuna) are not installed.
