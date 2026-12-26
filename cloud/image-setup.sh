#!/bin/bash
# Turns a plain Ubuntu cloud sandbox into a BolBhai cloud computer. Run as root by cloud/build-image.mjs.
set -eo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get update -q
apt-get install -y -q --no-install-recommends ca-certificates curl procps mousepad \
  fonts-noto-core fonts-noto-color-emoji fonts-liberation fonts-wqy-zenhei
curl -fsSL -o /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
apt-get install -y -q /tmp/chrome.deb
# Pinned: server/src/services/cloudComputer.js and client/src/lib/cloudScreen.js speak this version's protocol.
npm install -g screen-relay@0.2.0
screen-relay install --yes
# The desktop runs as a plain user without sudo, so Chrome keeps its own sandbox.
id bolbhai >/dev/null 2>&1 || useradd -m -s /bin/bash bolbhai
su - bolbhai -c 'screen-relay install --yes'

mkdir -p /etc/opt/chrome/policies/managed
cat > /etc/opt/chrome/policies/managed/bolbhai.json <<'EOF'
{
  "BrowserSignin": 0,
  "PasswordManagerEnabled": false,
  "AutofillCreditCardEnabled": false,
  "MetricsReportingEnabled": false,
  "DefaultBrowserSettingEnabled": false,
  "PromotionsEnabled": false,
  "DefaultGeolocationSetting": 1,
  "HomepageLocation": "https://duckduckgo.com/",
  "NewTabPageLocation": "https://duckduckgo.com/",
  "DefaultSearchProviderEnabled": true,
  "DefaultSearchProviderName": "DuckDuckGo",
  "DefaultSearchProviderSearchURL": "https://duckduckgo.com/?q={searchTerms}"
}
EOF

cat > /usr/local/bin/bolbhai-geo <<'EOF'
#!/usr/bin/env node
// Applies user-permitted GPS coordinates and timezone to Chrome inside the cloud computer via loopback CDP.
// Keeps a single lightweight browser-level CDP watcher alive so session-scoped overrides persist across new tabs.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const cfgPath = path.join(os.homedir(), '.config', 'bolbhai-geo.json');
const pidPath = path.join(os.homedir(), '.config', 'bolbhai-geo.pid');
const args = process.argv.slice(2);

function readConfig() {
  try {
    const saved = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const lat = Number(saved.lat);
    const lon = Number(saved.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return { lat, lon, accuracy: Math.max(1, Number(saved.accuracy) || 50), timezone: String(saved.timezone || '') };
  } catch {
    return null;
  }
}

if (args[0] === '--daemon') {
  let cfg = readConfig();
  let ws = null;
  let nextId = 1;
  const sessions = new Set();

  function send(method, params, sessionId) {
    if (!ws || ws.readyState !== 1) return;
    const msg = { id: nextId++, method, params };
    if (sessionId) msg.sessionId = sessionId;
    try { ws.send(JSON.stringify(msg)); } catch {}
  }

  function applyToSession(sessionId) {
    if (!cfg) return;
    send('Emulation.setGeolocationOverride', { latitude: cfg.lat, longitude: cfg.lon, accuracy: cfg.accuracy }, sessionId);
    if (cfg.timezone) send('Emulation.setTimezoneOverride', { timezoneId: cfg.timezone }, sessionId);
  }

  function applyAll() {
    cfg = readConfig();
    for (const sid of sessions) applyToSession(sid);
  }

  const cleanupPid = () => {
    try {
      if (Number(fs.readFileSync(pidPath, 'utf8').trim()) === process.pid) fs.unlinkSync(pidPath);
    } catch {}
  };
  process.on('SIGHUP', applyAll);
  process.on('SIGTERM', () => { cleanupPid(); process.exit(0); });
  process.on('exit', cleanupPid);

  async function loop() {
    while (true) {
      try {
        const res = await fetch('http://127.0.0.1:9222/json/version', { signal: AbortSignal.timeout(2000) });
        const info = res.ok ? await res.json() : null;
        if (info?.webSocketDebuggerUrl) {
          await new Promise((resolve) => {
            sessions.clear();
            ws = new WebSocket(info.webSocketDebuggerUrl);
            ws.onopen = () => {
              send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
            };
            ws.onmessage = (ev) => {
              try {
                const msg = JSON.parse(String(ev.data || ''));
                if (msg.method === 'Target.attachedToTarget' && msg.params?.sessionId) {
                  const sid = msg.params.sessionId;
                  if (msg.params.targetInfo?.type === 'page') {
                    sessions.add(sid);
                    applyToSession(sid);
                  }
                } else if (msg.method === 'Target.detachedFromTarget' && msg.params?.sessionId) {
                  sessions.delete(msg.params.sessionId);
                }
              } catch {}
            };
            ws.onclose = () => { ws = null; sessions.clear(); resolve(); };
            ws.onerror = () => { try { ws.close(); } catch {} };
          });
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  fs.mkdirSync(path.dirname(pidPath), { recursive: true });
  fs.writeFileSync(pidPath, String(process.pid));
  loop();
} else {
  let [lat, lon, acc, tz] = args;
  if (lat && lon) {
    const latitude = Number(lat);
    const longitude = Number(lon);
    const accuracy = Math.max(1, Number(acc) || 50);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) process.exit(1);
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify({ lat: latitude, lon: longitude, accuracy, timezone: tz || '' }));
  } else if (!readConfig()) {
    process.exit(0);
  }
  let signalled = false;
  try {
    const pid = Number(fs.readFileSync(pidPath, 'utf8').trim());
    if (pid > 1 && fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('bolbhai-geo')) {
      process.kill(pid, 'SIGHUP');
      signalled = true;
    }
  } catch {}
  if (!signalled) {
    const child = spawn(process.execPath, [__filename, '--daemon'], { detached: true, stdio: 'ignore' });
    child.unref();
  }
  process.exit(0);
}
EOF

cat > /usr/local/bin/bolbhai-open <<'EOF'
#!/bin/bash
# bolbhai-open <web address | app>: opens it on the desktop.
CHROME_FLAGS="--user-data-dir=/home/bolbhai/.config/bolbhai-chrome --no-first-run --no-default-browser-check --password-store=basic --start-maximized --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1"
case "$1" in
  http://*|https://*)
    screen-relay run -- google-chrome $CHROME_FLAGS "$1"
    (sleep 1.2 && /usr/local/bin/bolbhai-geo) </dev/null >/dev/null 2>&1 &
    exit 0
    ;;
  browser)
    screen-relay run -- google-chrome $CHROME_FLAGS
    (sleep 1.2 && /usr/local/bin/bolbhai-geo) </dev/null >/dev/null 2>&1 &
    exit 0
    ;;
  files) set -- thunar ;;
  editor) set -- mousepad ;;
  terminal) set -- xfce4-terminal ;;
  *) echo "unknown app" >&2; exit 2 ;;
esac
exec screen-relay run -- "$@"
EOF

cat > /usr/local/bin/bolbhai-desk <<'EOF'
#!/bin/bash
# bolbhai-desk <https origin>: starts the desktop and prints the key BolBhai's server uses to reach it.
export SCREEN_RELAY_FPS=24 SCREEN_RELAY_BITRATE_MIN=300k SCREEN_RELAY_BITRATE_START=1200k SCREEN_RELAY_BITRATE_MAX=4000k
screen-relay up -d --yes --bind 0.0.0.0 --port 8080 --public "$1" --audio-output off --mic off --json >/tmp/desk.log 2>&1 || { tail -c 600 /tmp/desk.log >&2; exit 1; }
bolbhai-open https://duckduckgo.com/ >/dev/null 2>&1 || true
cat ~/.local/state/screen-relay/default/token
EOF
chmod 755 /usr/local/bin/bolbhai-geo /usr/local/bin/bolbhai-open /usr/local/bin/bolbhai-desk

# Leave nothing behind that every copy would share: no keys, no browser profile, no logs.
su - bolbhai -c 'screen-relay down --json' >/dev/null 2>&1 || true
rm -rf /home/bolbhai/.local/state/screen-relay /home/bolbhai/.config/google-chrome /home/bolbhai/.config/bolbhai-chrome /home/bolbhai/.cache /root/.local /root/.npm /root/.cache /tmp/* /var/lib/apt/lists/*
apt-get clean
echo BOLBHAI_IMAGE_READY
