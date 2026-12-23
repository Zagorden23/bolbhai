# BolBhai — an autonomous interactive AI agent

BolBhai is an autonomous interactive AI agent platform built on **MERN (MongoDB, Express, React 19, Node.js)** in pure **JavaScript / JSX** (zero `.ts`/`.tsx`).

**Live app:** https://bolbhai-app.onrender.com (free Render instance, so the first load after a quiet spell can take about a minute)

## Core Real Features

- **Works on every device**: BolBhai runs in any modern browser on phones, tablets, laptops and desktops (Windows, macOS, Linux, iOS/iPadOS, Android). Install it from the browser menu ("Add to Home Screen" / "Install app") for a full-screen app icon. On phones, the screen button in Chat takes a photo with the camera, and Karjak Live can share the camera live where screen sharing is not offered. In Guide and Act modes, live screen or camera frames are never stored.
- **Cloud computer or your own (Act mode → My Computer)**: each user chooses. The cloud computer is a private Linux desktop with Chrome that needs nothing installed: watch it live from any phone, tablet or laptop you sign in on, and take control at any time. Or connect several devices of your own (Windows PCs, Macs, Linux computers and Android phones over ADB). With both, BolBhai uses the one you talk about ("my laptop" is always your own), and its screen shows up right in the chat. How it works: [docs/cloud-computers.md](docs/cloud-computers.md).
- **Real desktop control of your own device**: a small JS bridge you run on that device (`bridge/bolbhai-bridge.mjs`, no npm install) lets the agent's `desktop` tool take real screenshots, click, type, press keys, scroll and open apps or URLs. It checks a fresh screenshot after every step. The bridge connects out over HTTPS (no open ports) using one pairing token per device, stored only as a hash. Press `Esc` twice or move your mouse (or a finger on Android) to stop a run instantly. Sensitive steps pause for your approval, screenshots are never stored, and scheduled Autopilot runs can never use the desktop.
- **Control any of your connected devices yourself**: press **Control** next to a connected device in Karjak Live → My Computer from any signed-in phone, tablet or laptop to see its live screen, tap or click, scroll, type and press keys. You can also run BolBhai on an iPhone or iPad as a remote; Apple does not let apps control them.
- **Files on your own computer**: through the same bridge (version 2.0 or newer) BolBhai finds, lists, opens, moves and deletes files on Windows, macOS and Linux. Every change first asks you with the exact path and size, "delete" only ever means the Recycle Bin (Trash on macOS/Linux), and drives, system, program folders and your main personal folders are refused. Android devices do not have the files tool.
- **Dictation that also works in Chrome, Edge and Firefox on an iPhone**: Apple lets only Safari turn speech into text, so there BolBhai records your voice and writes it down itself. The recording is not stored.
- **Karjak Live (`/karjak`)**:
  - **Real Live Screen Vision (`getDisplayMedia`)**: streams transient screen/window/tab frames directly to Gemini Vision with a live change-gated pixel-delta HUD, **Zero-Retention** memory-only processing (frames are never written to MongoDB or disk), and a 1-click **Vision Blindfold** privacy shield.
  - **Guide (Show) Mode**: calls `annotate_screen` to project glowing SVG/DOM boxes, highlights, circles, animated curved arrows, numbered step badges, pointers, and callout cards directly over the live screen or interactive stage (per-overlay `✕` dismiss + `Esc` clear all).
  - **Act (Do) Mode**: deploys an animated **AI Companion Cursor** and executes real DOM interactions (`click`, `type`, `select`, `scroll`, `press`) inside the live interactive stage or newly generated HTML artifacts via `postMessage`.
  - **Human-in-the-Loop Safety Gate**: genuinely pauses sensitive server tool calls (`send_email`, `delete_artifact`, `delete_schedule`, sensitive cursor actions) and presents an interactive **Approve / Reject Confirmation Pill** (`POST /api/chat/confirm/:token`) with countdown and audit logging.
  - **Unified Voice + Text & Mid-Task Steering**: live 5-bar Web Audio API microphone waveform, `Ctrl+D` voice/text flip, spoken TTS output, instant mid-task interruption/redirect, and `Esc × 2` Emergency Stop.
  - **Effort**: Auto, Low, Medium, High, Very high or Max, chosen on the page or with `/effort high`.
- **Models and effort**: Auto asks the free OpenRouter models first (GLM 5.3, INTELLECT-4, Particle-1), then a free OpenCode model on your connected PC, then Google's free Gemini models. Questions with pictures or a live screen start with Gemini, which points at things on a screen most accurately. A model that stays silent or reaches its free limit hands over to the next one. If none is free at that moment, the chat says so and asks again every few seconds, for up to 90 seconds. Higher effort means deeper thinking and more steps, and Max also checks its own answer.
- **Your own free OpenRouter account**: press **Connect** in the model menu or in Settings → Preferences and sign in at OpenRouter. There is no key to copy; BolBhai stores it encrypted and only ever asks models whose id ends in `:free`. OpenRouter gives each free account [50 requests a day](https://openrouter.ai/docs/api/reference/limits), and one answer can use several.
- **Room for long work**: messages up to 200,000 characters, attached text files up to 400,000 characters together, and as much of the earlier chat as the model can read (about 1 million tokens for the large OpenRouter models).
- **OpenCode and Antigravity models in Chat**: with your PC connected, Chat can also use the models of the OpenCode and Antigravity programs installed there (see below). Auto uses OpenCode's free ones by itself in Chat and Research. They work only there, because [OpenCode's free models require OpenCode](https://opencode.ai/docs/zen/).
- **Floating Karjak Top Capsule (`Ctrl+Shift+Space`)**: accessible from any route, dockable Top-Left / Top-Center / Top-Right, with quick voice/text commands, Guide/Act switch, Vision Blindfold, and Emergency Stop.
- **Flight Recorder Timeline & Routines**: MongoDB-backed audit log (`GET /api/karjak/timeline`) with 1-click Markdown report download (`GET /api/karjak/report`) and reusable `/run <slug>` Routines (`GET/POST/DELETE /api/karjak/routines`).
- **24 Live Agent Tools**: real desktop control, files on your own PC, live web search, readable URL extraction, live webpage DOM inspection, QuickJS WebAssembly code sandbox in a thread of its own (4s watchdog), persistent HTML/Markdown/SVG/Code Library artifacts, long-term Memory, scheduled Autopilot tasks, Brevo email delivery, visual overlays, companion cursor actions, and routines.
- **Auth & Security**: JWT `httpOnly` cookie sessions, PBKDF2/scrypt password hashing, optional Brevo 6-digit email OTP verification & password reset, SSRF-blocked fetcher, and rate limiting.

## Local Development

```bash
npm install
npm run dev
```

- API server: `http://localhost:5000`
- React client: `http://localhost:5173`
- Tests: `npm test` (bridge, desktop relay, cloud and own computers, live screen input, model choice, effort levels and PC models). `node scripts/api-test.mjs` runs an end-to-end check against a local server.

## Connect your device

1. Open **Karjak Live → My Computer → My own computers → Connect a device** and pick **Windows**, **Mac**, **Linux** or **Android**.
2. Run the shown command on that device and keep the window open. It needs Node.js 18+ (Android: Termux with Node, or from a PC over USB/wireless debugging with `adb`; the Android tab shows the exact command) and downloads `bolbhai-bridge.mjs` from your BolBhai server.
3. Ask in **Act** mode, e.g. "open Notepad and write a shopping list", or press **Control** next to the device to use it yourself from wherever you are signed in.

You can connect up to 10 devices; BolBhai operates the one marked **In use**, and the `device` tool argument picks another one by name. Removing a device from the list revokes its token. Linux control needs X11 (Wayland does not let a bridge move the pointer), macOS asks once for Accessibility and Screen Recording permission, and Android needs Developer options with USB or wireless debugging on. iOS and iPadOS cannot be controlled by any app; they can sign in as a remote.

### Use OpenCode and Antigravity models

The same bridge (version 1.1 or newer) finds [OpenCode](https://opencode.ai) and [Antigravity](https://antigravity.google) on your PC and lists their models in the Chat model menu under **Your computer**, for example OpenCode's free DeepSeek and Muse models, and Gemini Neon or Claude through your Google plan.

- Install the program and sign in to it once. BolBhai never sees those logins: the bridge starts the program itself on your PC and passes only your message and its answer.
- They run only on your PC and only for your own account, because both services limit these models to their own programs and to personal use.
- They work in the `BolBhai` folder in your home directory. Commands ask for your approval in the chat first. BolBhai's own tools, memory, Library and Autopilot are not available to them.
- If the menu says your bridge is older, run the connect command again.

## Fonts

Headings use Algerian, labels use Centaur and text uses Century when the device has them. These are commercial fonts, so they are not in this repository. Other devices get free ones that look close: Cinzel Decorative, Cardo and Domine.

## Production Build & Render Deployment

```bash
npm run build
npm start
```

Includes a validated [`render.yaml`](render.yaml) Blueprint (`npm ci && npm run build`, `npm start`, `/api/health`). Set `MONGODB_URI` and `GEMINI_API_KEY` (plus optional `BREVO_API_KEY`) in Render environment variables. `OPENROUTER_API_KEY` is optional too: one shared OpenRouter key for everybody who has not connected their own account; its daily free requests are then shared as well.
