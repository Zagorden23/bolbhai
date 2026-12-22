# BolBhai — an autonomous interactive AI agent

BolBhai is an autonomous interactive AI agent platform built on **MERN (MongoDB, Express, React 19, Node.js)** in pure **JavaScript / JSX** (zero `.ts`/`.tsx`).

**Live app:** https://bolbhai-c6b3.onrender.com (free Render instance, so the first load after a quiet spell can take about a minute)

## Core Real Features

- **Real desktop control (Act mode → My Computer)**: a small JS bridge you run on your Windows PC (`bridge/bolbhai-bridge.mjs`, no npm install) lets the agent's `desktop` tool take real screenshots, click, type, press keys, scroll and open apps or URLs. It checks a fresh screenshot after every step. The bridge connects out over HTTPS (no open ports) using a per-account pairing token stored only as a hash. Press `Esc` twice or move your mouse to stop a run instantly. Sensitive steps pause for your approval, screenshots are never stored, and scheduled Autopilot runs can never use the desktop.
- **Skydive Live Studio (`/skydive`)**:
  - **Real Live Screen Vision (`getDisplayMedia`)**: streams transient screen/window/tab frames directly to Gemini Vision with a live change-gated pixel-delta HUD, **Zero-Retention** memory-only processing (frames are never written to MongoDB or disk), and a 1-click **Vision Blindfold** privacy shield.
  - **Guide (Show) Mode**: calls `annotate_screen` to project glowing SVG/DOM boxes, highlights, circles, animated curved arrows, numbered step badges, pointers, and callout cards directly over the live screen or interactive stage (per-overlay `✕` dismiss + `Esc` clear all).
  - **Act (Do) Mode**: deploys an animated **AI Companion Cursor** and executes real DOM interactions (`click`, `type`, `select`, `scroll`, `press`) inside the live interactive stage or newly generated HTML artifacts via `postMessage`.
  - **Human-in-the-Loop Safety Gate**: genuinely pauses sensitive server tool calls (`send_email`, `delete_artifact`, `delete_schedule`, sensitive cursor actions) and presents an interactive **Approve / Reject Confirmation Pill** (`POST /api/chat/confirm/:token`) with countdown and audit logging.
  - **Unified Voice + Text & Mid-Task Steering**: live 5-bar Web Audio API microphone waveform, `Ctrl+D` voice/text flip, spoken TTS output, instant mid-task interruption/redirect, and `Esc × 2` Emergency Stop.
  - **Speed Tiers (`Default` vs `Fastest`)**: routes across verified Gemini models (`gemini-3.8-flash`, `gemini-3.5-flash`, `gemini-2.5-flash`, `gemini-3.1-pro-preview`, `gemini-2.5-flash-lite`) with automatic multi-model failover.
- **Floating Skydive Top Capsule (`Ctrl+Shift+Space`)**: accessible from any route, dockable Top-Left / Top-Center / Top-Right, with quick voice/text commands, Guide/Act switch, Vision Blindfold, and Emergency Stop.
- **Flight Recorder Timeline & Routines**: MongoDB-backed audit log (`GET /api/skydive/timeline`) with 1-click Markdown report download (`GET /api/skydive/report`) and reusable `/run <slug>` Routines (`GET/POST/DELETE /api/skydive/routines`).
- **23 Live Agent Tools**: real desktop control, live web search, readable URL extraction, live webpage DOM inspection, QuickJS WebAssembly code sandbox (4s watchdog), persistent HTML/Markdown/SVG/Code Library artifacts, long-term Memory, scheduled Autopilot tasks, Brevo email delivery, visual overlays, companion cursor actions, and routines.
- **Auth & Security**: JWT `httpOnly` cookie sessions, PBKDF2/scrypt password hashing, optional Brevo 6-digit email OTP verification & password reset, SSRF-blocked fetcher, and rate limiting.

## Local Development

```bash
npm install
npm run dev
```

- API server: `http://localhost:5000`
- React client: `http://localhost:5173`
- Tests: `npm test` (bridge parsing and takeover rules, and the desktop relay)

## Connect your computer

1. Open **Skydive Studio → My Computer → Connect this computer**.
2. Paste the shown command into PowerShell and keep the window open. It needs Node.js 18+ and downloads `bolbhai-bridge.mjs` from your BolBhai server.
3. Ask in **Act** mode, e.g. "open Notepad and write a shopping list".

Pairing again or pressing **Disconnect** revokes the token. The bridge drives Windows only for now, and the primary monitor only.

## Production Build & Render Deployment

```bash
npm run build
npm start
```

Includes a validated [`render.yaml`](render.yaml) Blueprint (`npm ci && npm run build`, `npm start`, `/api/health`). Set `MONGODB_URI` and `GEMINI_API_KEY` (plus optional `BREVO_API_KEY`) in Render environment variables.
