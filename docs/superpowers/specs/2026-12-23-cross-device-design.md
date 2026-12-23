# BolBhai on every device

**Intent (user, 2026-12-23):** BolBhai works on phones, tablets, laptops and desktops of any OS, and controls any device
its owner allows. The user said to build it without a question round.

## Limits from outside

- iOS and iPadOS let no app control the screen. They can only be the remote.
- Android: a sideloaded app with accessibility access is blocked by Play Protect fraud protection in India and needs
  developer verification worldwide from January 2027. So Android is controlled over ADB, not by a BolBhai APK.

## Approaches

| For Android | Trade-off |
|---|---|
| **ADB inside the same bridge (chosen)**: from a PC (USB / wireless debugging) or on the phone in Termux | Nothing to publish or sign, works today. Needs developer options. |
| Native companion APK with AccessibilityService | Nicer once installed, but install is blocked as above, plus a signing key and updates to look after. |

| For other desktops | Trade-off |
|---|---|
| **One bridge file, a backend per OS (chosen)** | Still one download, no npm. |
| Electron/Tauri app per OS | Installers, signing fees, much more code. |

## Design

1. **Runs outlive the connection.** `services/runs.js` buffers each run's events in memory. A dropped client reattaches
   with `GET /api/chat/runs/:runId?after=N`. Only Stop (`POST /api/chat/stop`), Emergency Stop, a newer message in the
   same chat, or 10 minutes with nobody attached end a run.
2. **Bridge backends** behind one small interface (screenshot, cursor, click, scroll, type, key, open): Windows
   (unchanged helper), macOS (`osascript` + `screencapture`), Linux X11 (`xdotool` + ImageMagick), Android (`adb`,
   `--android`). One process and one pairing token per controlled device.
3. **Any connected device by name.** The `desktop` and `files` tools take `device`; the prompt lists every connected one
   with its platform.
4. **Remote control from any device.** "Control" on a connected computer: live pictures, tap, scroll, type, keys.
   Same validation as the AI path.
5. **Mobile client.** Installable (manifest + icons), camera where screen sharing does not exist, per-OS connect
   commands, layouts checked at phone and tablet sizes.

## Non-goals

Controlling iOS, Wayland input, Android file tool, offline use (no service worker), more than one server instance.
