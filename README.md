# BolBhai — Skydive-Class Autonomous AI Workspace (Pure JS/JSX MERN)

BolBhai is a full-stack **MERN (MongoDB, Express, React 19, Node.js)** pure **JavaScript / JSX** (zero `.ts`/`.tsx`) agentic AI platform inspired by **OpenAI Skydive**.

## Core Real Features

- **Skydive Live Studio (`/skydive`)**:
  - **Real Live Screen Vision (`getDisplayMedia`)**: streams transient screen/window/tab frames directly to Gemini Vision with a live change-gated pixel-delta HUD, **Zero-Retention** memory-only processing (frames are never written to MongoDB or disk), and a 1-click **Vision Blindfold** privacy shield.
  - **Guide (Show) Mode**: calls `annotate_screen` to project glowing SVG/DOM boxes, highlights, circles, animated curved arrows, numbered step badges, pointers, and callout cards directly over the live screen or interactive stage (per-overlay `✕` dismiss + `Esc` clear all).
  - **Act (Do) Mode**: deploys an animated **AI Companion Cursor** and executes real DOM interactions (`click`, `type`, `select`, `scroll`, `press`) inside the live interactive stage or newly generated HTML artifacts via `postMessage`.
  - **Human-in-the-Loop Safety Gate**: genuinely pauses sensitive server tool calls (`send_email`, `delete_artifact`, `delete_schedule`, sensitive cursor actions) and presents an interactive **Approve / Reject Confirmation Pill** (`POST /api/chat/confirm/:token`) with countdown and audit logging.
  - **Unified Voice + Text & Mid-Task Steering**: live 5-bar Web Audio API microphone waveform, `Ctrl+D` voice/text flip, spoken TTS output, instant mid-task interruption/redirect, and `Esc × 2` Emergency Stop.
  - **Speed Tiers (`Default` vs `Fastest`)**: routes across verified Gemini models (`gemini-3.8-flash`, `gemini-3.5-flash`, `gemini-2.5-flash`, `gemini-3.1-pro-preview`, `gemini-2.5-flash-lite`) with automatic multi-model failover.
- **Floating Skydive Top Capsule (`Ctrl+Shift+Space`)**: accessible from any route, dockable Top-Left / Top-Center / Top-Right, with quick voice/text commands, Guide/Act switch, Vision Blindfold, and Emergency Stop.
- **Flight Recorder Timeline & Routines**: MongoDB-backed audit log (`GET /api/skydive/timeline`) with 1-click Markdown report download (`GET /api/skydive/report`) and reusable `/run <slug>` Routines (`GET/POST/DELETE /api/skydive/routines`).
- **22 Live Agent Tools**: live web search, readable URL extraction, live webpage DOM inspection, QuickJS WebAssembly code sandbox (4s watchdog), persistent HTML/Markdown/SVG/Code Library artifacts, long-term Memory, scheduled Autopilot tasks, Brevo email delivery, visual overlays, companion cursor actions, and routines.
- **Auth & Security**: JWT `httpOnly` cookie sessions, PBKDF2/scrypt password hashing, optional Brevo 6-digit email OTP verification & password reset, SSRF-blocked fetcher, and rate limiting.

## Local Development

```bash
npm install
npm run dev
```

- API server: `http://localhost:5000`
- React client: `http://localhost:5173`

## Production Build & Render Deployment

```bash
npm run build
npm start
```

Includes a validated [`render.yaml`](render.yaml) Blueprint (`npm ci && npm run build`, `npm start`, `/api/health`). Set `MONGODB_URI` and `GEMINI_API_KEY` (plus optional `BREVO_API_KEY`) in Render environment variables.
