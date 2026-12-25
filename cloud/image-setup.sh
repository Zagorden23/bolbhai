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
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const cfgPath = path.join(os.homedir(), '.config', 'bolbhai-geo.json');
let [lat, lon, acc, tz] = process.argv.slice(2);
if (!lat || !lon) {
  try {
    const saved = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    lat = String(saved.lat);
    lon = String(saved.lon);
    acc = String(saved.accuracy ?? 50);
    tz = String(saved.timezone || '');
  } catch {
    process.exit(0);
  }
}
const latitude = Number(lat);
const longitude = Number(lon);
const accuracy = Math.max(1, Number(acc) || 50);
if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) process.exit(1);

fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
fs.writeFileSync(cfgPath, JSON.stringify({ lat: latitude, lon: longitude, accuracy, timezone: tz || '' }));

async function applyCdp() {
  let targets = [];
  try {
    const res = await fetch('http://127.0.0.1:9222/json', { signal: AbortSignal.timeout(2000) });
    if (res.ok) targets = await res.json();
  } catch {
    return;
  }
  const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  await Promise.all(
    pages.map(
      (page) =>
        new Promise((resolve) => {
          const ws = new WebSocket(page.webSocketDebuggerUrl);
          const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(); }, 2000);
          ws.onopen = () => {
            ws.send(JSON.stringify({ id: 1, method: 'Emulation.setGeolocationOverride', params: { latitude, longitude, accuracy } }));
            if (tz) ws.send(JSON.stringify({ id: 2, method: 'Emulation.setTimezoneOverride', params: { timezoneId: tz } }));
            setTimeout(() => { clearTimeout(timer); try { ws.close(); } catch {} resolve(); }, 200);
          };
          ws.onerror = () => { clearTimeout(timer); resolve(); };
        }),
    ),
  );
}
applyCdp().finally(() => process.exit(0));
EOF

cat > /usr/local/bin/bolbhai-open <<'EOF'
#!/bin/bash
# bolbhai-open <web address | app>: opens it on the desktop.
CHROME_FLAGS="--no-first-run --no-default-browser-check --password-store=basic --start-maximized --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1"
case "$1" in
  http://*|https://*)
    screen-relay run -- google-chrome $CHROME_FLAGS "$1"
    (sleep 1.2 && /usr/local/bin/bolbhai-geo >/dev/null 2>&1) &
    exit 0
    ;;
  browser)
    screen-relay run -- google-chrome $CHROME_FLAGS
    (sleep 1.2 && /usr/local/bin/bolbhai-geo >/dev/null 2>&1) &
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
rm -rf /home/bolbhai/.local/state/screen-relay /home/bolbhai/.config/google-chrome /home/bolbhai/.cache /root/.local /root/.npm /root/.cache /tmp/* /var/lib/apt/lists/*
apt-get clean
echo BOLBHAI_IMAGE_READY
