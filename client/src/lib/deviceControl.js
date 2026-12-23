// Helpers for the remote control panel and for connecting a device of any OS.
// No DOM here, so the tests can run them in Node.

/** Where on the picture (0-1000, as the bridge takes it) a tap or click at clientX/clientY landed. */
export function remotePoint(clientX, clientY, rect) {
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return { x: 500, y: 500 };
  const clamp = (n) => Math.max(0, Math.min(1000, Math.round(n)));
  return {
    x: clamp(((clientX - rect.left) / rect.width) * 1000),
    y: clamp(((clientY - rect.top) / rect.height) * 1000),
  };
}

const SLOP_PX = 10; // a finger never holds quite still
const LONG_PRESS_MS = 500;

/**
 * What a press on the picture asks of the device: `tap` where it was pressed, a right click (press and hold on a phone)
 * after a long press or with the right mouse button, or a scroll as far as the finger moved. Null: nothing.
 */
export function pressAction(from, to, rect, tap) {
  const at = remotePoint(from.x, from.y, rect);
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  if (Math.hypot(dx, dy) < SLOP_PX) return { action: to.button === 2 || to.at - from.at > LONG_PRESS_MS ? 'right_click' : tap, ...at };
  if (Math.abs(dx) > Math.abs(dy)) return null;
  // One notch moves a page by about a twelfth of the screen.
  return { action: 'scroll', direction: dy > 0 ? 'up' : 'down', amount: Math.max(1, Math.min(20, Math.round((Math.abs(dy) / rect.height) * 12))), ...at };
}

/**
 * Puts a command in the waiting line; false when the line is full. Two taps on one spot become a double click: sent one
 * by one, they would reach the device too far apart. Scrolls the same way add up.
 */
export function addCommand(line, command) {
  const last = line.at(-1);
  if (command.action === 'click' && last?.action === 'click' && Math.hypot(command.x - last.x, command.y - last.y) < 20) {
    last.action = 'double_click';
    return true;
  }
  if (command.action === 'scroll' && last?.action === 'scroll' && command.direction === last.direction) {
    last.amount = Math.min(20, last.amount + command.amount);
    return true;
  }
  if (line.length >= 5) return false;
  line.push({ ...command });
  return true;
}

const PLATFORMS = {
  win32: 'Windows',
  windows: 'Windows',
  darwin: 'macOS',
  mac: 'macOS',
  macos: 'macOS',
  linux: 'Linux',
  android: 'Android',
  ios: 'iPhone / iPad',
  ipados: 'iPhone / iPad',
  chromeos: 'ChromeOS',
};

/** A bridge's platform name in words: win32 -> Windows, darwin -> macOS. */
export function platformName(platform) {
  const raw = String(platform || '').trim();
  return PLATFORMS[raw.toLowerCase()] || raw;
}

/** The OS this browser is running on, as one of the connect tabs' ids. */
export function hostPlatform(nav = typeof navigator === 'undefined' ? null : navigator) {
  const ua = String(nav?.userAgent || '');
  const platform = String(nav?.platform || '');
  if (/iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && (nav?.maxTouchPoints || 0) > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  if (/Win/i.test(platform) || /Windows/i.test(ua)) return 'windows';
  if (/Mac/i.test(platform) || /Mac OS X/i.test(ua)) return 'mac';
  if (/Linux|X11/i.test(platform) || /Linux|X11/i.test(ua)) return 'linux';
  return 'windows';
}

/** What the user is holding, for the AI: { kind: 'phone' | 'tablet' | 'computer', os }. */
export function heldDevice(nav = typeof navigator === 'undefined' ? null : navigator) {
  const os = hostPlatform(nav);
  const ua = String(nav?.userAgent || '');
  const phone = os === 'ios' ? /iPhone|iPod/.test(ua) : /Mobile/.test(ua);
  return { kind: os !== 'ios' && os !== 'android' ? 'computer' : phone ? 'phone' : 'tablet', os };
}

/** Which connect tab to open first: what the user is on, unless that is an iPhone or iPad (cannot be controlled). */
export function defaultTarget(host) {
  return host === 'ios' || !host ? 'windows' : host;
}

/**
 * The connect command for each OS. One bridge file, downloaded from this server; `host` picks how Android's
 * command downloads it (PowerShell on Windows, curl everywhere else).
 */
export function connectOptions({ origin, token, host = 'windows' }) {
  const script = `${origin}/api/bridge/script`;
  const windows = `irm "${script}" -OutFile bolbhai-bridge.mjs; node bolbhai-bridge.mjs --server ${origin} --token ${token}`;
  const unix = `curl -fsSL "${script}" -o bolbhai-bridge.mjs && node bolbhai-bridge.mjs --server ${origin} --token ${token}`;
  const android = host === 'windows' ? `${windows} --android` : `${unix} --android`;
  return [
    {
      id: 'windows',
      label: 'Windows',
      where: 'PowerShell',
      target: 'PC',
      command: windows,
      note: 'Needs Node.js 18 or newer. Keep the PowerShell window open.',
    },
    {
      id: 'mac',
      label: 'macOS',
      where: 'Terminal',
      target: 'Mac',
      command: unix,
      note: 'Needs Node.js 18 or newer. If macOS asks, allow Terminal under System Settings → Privacy & Security → Screen Recording and Accessibility, then run the command again.',
    },
    {
      id: 'linux',
      label: 'Linux',
      where: 'Terminal',
      target: 'computer',
      command: unix,
      note: 'Needs Node.js 18 or newer, xdotool and ImageMagick. Works on X11; Wayland cannot be controlled.',
    },
    {
      id: 'android',
      label: 'Android',
      where: host === 'windows' ? 'PowerShell' : 'Terminal',
      target: 'phone',
      command: android,
      note: 'Turn on Developer options → USB debugging (or Wireless debugging with adb pair and adb connect), connect the phone to this computer with adb, then run the command. On the phone itself in Termux: pkg install -y nodejs android-tools, connect Wireless debugging, then run the same command there.',
    },
  ];
}
