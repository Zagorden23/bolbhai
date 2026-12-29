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

const PICTURE_MS = 2500;

/**
 * How long until the next picture while nobody touches the controls. The free host allows 5 GB a month, so a screen that
 * is all in motion (`whole`: a whole picture had to come) gets fewer, and so does one that was left alone for a minute.
 */
export const pictureWait = (whole, untouchedMs) => PICTURE_MS * (whole ? 2 : 1) * (untouchedMs > 60_000 ? 2 : 1);

const PLATFORMS = {
  win32: 'Windows',
  windows: 'Windows',
  darwin: 'macOS',
  mac: 'macOS',
  macos: 'macOS',
  linux: 'Linux',
  android: 'Android',
  chromeos: 'ChromeOS / Chrome',
};

/** A bridge's platform name in words: win32 -> Windows, darwin -> macOS. */
export function platformName(platform) {
  const raw = String(platform || '').trim();
  return PLATFORMS[raw.toLowerCase()] || raw;
}

/** Touch is the main way to point here. On a laptop with a touch screen that is still its touchpad. */
const touchFirst = () => Boolean(globalThis.matchMedia?.('(pointer: coarse)').matches);

/** The OS this browser is running on: the id of its connect tab. */
export function hostPlatform(nav = typeof navigator === 'undefined' ? null : navigator, touch = touchFirst()) {
  const ua = String(nav?.userAgent || '');
  const platform = String(nav?.platform || '');
  if (/iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && (nav?.maxTouchPoints || 0) > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  if (/CrOS/.test(ua)) return 'chromeos';
  if (/Win/i.test(platform) || /Windows/i.test(ua)) return 'windows';
  if (/Mac/i.test(platform) || /Mac OS X/i.test(ua)) return 'mac';
  // Chrome on a big Android tablet asks for desktop sites, and then it says what a Linux computer says.
  if (/Linux|X11/i.test(platform) || /Linux|X11/i.test(ua)) return touch ? 'android' : 'linux';
  return 'windows';
}

/** What the user is holding, for the AI: { kind: 'phone' | 'tablet' | 'computer', os }. */
export function heldDevice(nav = typeof navigator === 'undefined' ? null : navigator, touch = touchFirst()) {
  const os = hostPlatform(nav, touch);
  const ua = String(nav?.userAgent || '');
  const phone = os === 'ios' ? /iPhone|iPod/.test(ua) : /Mobile/.test(ua);
  return { kind: os !== 'ios' && os !== 'android' ? 'computer' : phone ? 'phone' : 'tablet', os };
}

/**
 * Whether this page is open on that device itself: the same system, and a screen of the same size. The picture of that
 * screen would then show this page with the picture in it, and an AI that looks at it could click on the copy.
 * shortcut: two devices with equal screens look the same here, so the user can say once that it is another one (showScreen).
 */
export function isThisScreen(device, nav = globalThis.navigator, view = globalThis) {
  const [short, long] = String(device?.screen || '').split('x').map(Number).sort((a, b) => a - b);
  if (!long || !view.screen || device.monitors > 1) return false; // with several monitors the page can be on another one
  if (platformName(hostPlatform(nav)) !== platformName(device.platform)) return false;
  const [low, high] = [view.screen.width, view.screen.height].sort((a, b) => a - b);
  const pixels = view.devicePixelRatio || 1;
  // Macs count in points, others in pixels, and Chrome puts the zoom of the page into devicePixelRatio.
  return [1, pixels, (pixels * view.innerWidth) / view.outerWidth].some((n) => Math.abs(low * n - short) < short * 0.03 && Math.abs(high * n - long) < long * 0.03);
}

const shownKey = (id) => `bb:show-screen:${id}`;
/** Whether the live picture of `device` is left out here (see isThisScreen). */
export const hidesScreen = (device) => isThisScreen(device) && !localStorage.getItem(shownKey(device.id));
/** The user wants to see it all the same, now and later. */
export const showScreen = (id) => localStorage.setItem(shownKey(id), '1');

/** Whether this browser can share its screen. On Android it can have the function, but that always refuses. */
export function screenSharing(nav = typeof navigator === 'undefined' ? null : navigator, touch = touchFirst()) {
  return Boolean(nav?.mediaDevices?.getDisplayMedia) && hostPlatform(nav, touch) !== 'android';
}

const NODE = '[Node.js](https://nodejs.org/en/download) 18 or newer';
const DEVELOPER = 'open **Settings → About phone** (or **About tablet**) and tap **Build number** seven times. Then turn on';
const paste = (where) => `Open **${where}**, paste the command below and press Enter. Keep that window open.`;
const shell = (line) => `\n   \`\`\`sh\n   ${line}\n   \`\`\``;
const list = (steps) => steps.map((step, i) => `${i + 1}. ${step}`).join('\n');

/**
 * How to connect each system: the command that downloads the one bridge file from this server and starts it, and the
 * steps around it, in Markdown. `host` is the system they are read on. An Android phone is connected to the computer
 * they are read on, or runs the bridge itself in Termux when they are read on a phone. A Chromebook gets a `file` to
 * load into Chrome instead of a command, and an iPhone neither.
 */
export function connectOptions({ origin, token, host = 'windows' }) {
  const script = `${origin}/api/bridge/script`;
  const start = `node bolbhai-bridge.mjs --server ${origin} --token ${token}`;
  const windows = `irm "${script}" -OutFile bolbhai-bridge.mjs; ${start}`;
  const unix = `curl -fsSL "${script}" -o bolbhai-bridge.mjs && ${start}`;
  const inTermux = host === 'android' || host === 'ios';
  const shellHere = host === 'windows' ? 'PowerShell' : 'Terminal';
  // The command has to be pasted on the device itself, so the steps start there when they are read somewhere else.
  const on = (id, target, steps) =>
    list(id === host ? steps : [`Open BolBhai on that ${target}, sign in and press **Connect a device** there, so that you can copy the command.`, ...steps]);
  return [
    {
      id: 'windows',
      label: 'Windows',
      where: 'PowerShell',
      target: 'PC',
      command: windows,
      steps: on('windows', 'PC', [
        `Install ${NODE} on the PC, if it is not there yet.`,
        'Open **PowerShell**, paste the command below and press Enter. When it says that it is connected, you can close that window.',
        'A small round **K** stays above your windows, also when you close the browser. Click it to give Karjak an order. Right-click it to hide or close it, or to let it start with Windows.',
      ]),
    },
    {
      id: 'mac',
      label: 'macOS',
      where: 'Terminal',
      target: 'Mac',
      command: unix,
      steps: on('mac', 'Mac', [
        `Install ${NODE} on the Mac, if it is not there yet.`,
        paste('Terminal'),
        'When macOS asks, allow Terminal under **System Settings → Privacy & Security**, in both **Screen Recording** and **Accessibility**. Then run the command again.',
      ]),
    },
    {
      id: 'linux',
      label: 'Linux',
      where: 'Terminal',
      target: 'computer',
      command: unix,
      steps: on('linux', 'computer', [
        'Install what it needs: `sudo apt install nodejs xdotool imagemagick` (Fedora: `sudo dnf install nodejs xdotool ImageMagick`). `node -v` has to show 18 or newer.',
        'Use an X11 (“Xorg”) session, which you pick on the sign-in screen. If yours only offers Wayland, BolBhai cannot control it yet.',
        paste('Terminal'),
      ]),
    },
    {
      id: 'android',
      label: 'Android',
      where: inTermux ? 'Termux' : shellHere,
      target: 'phone',
      command: `${host === 'windows' ? windows : unix} --android`,
      steps: inTermux
        ? on('android', 'phone', [
            `Install [Termux](https://f-droid.org/packages/com.termux/) on the phone, open it and run:${shell('pkg install -y nodejs android-tools && termux-wake-lock')}`,
            `On the phone, ${DEVELOPER} **Wireless debugging** under **Developer options** and tap **Pair device with pairing code**.`,
            `Put Termux next to Settings (split screen), because the code goes away when you leave Settings. In Termux, use the port and the code you see there:${shell('adb pair localhost:PORT CODE')}`,
            `Then use the other port, the one under **IP address & Port** on the Wireless debugging page:${shell('adb connect localhost:PORT')}`,
            'Paste the command below into Termux and press Enter. Keep Termux open.',
          ])
        : `${list([
            host === 'windows'
              ? 'In PowerShell, run `winget install OpenJS.NodeJS.LTS Google.PlatformTools`. Then close that window.'
              : `On this computer, install ${NODE} and [adb](https://developer.android.com/tools/releases/platform-tools).`,
            `On the phone, ${DEVELOPER} **USB debugging** under **Developer options**.`,
            'Connect the phone to this computer with a USB cable and tap **Allow** on the phone.',
            paste(shellHere),
          ])}\n\nTo do without a computer, open BolBhai on the phone itself and press **Connect a device** there.`,
    },
    {
      id: 'chromeos',
      label: PLATFORMS.chromeos,
      target: 'Chrome',
      file: 'bolbhai-chrome.zip',
      steps: `${list([
        ...(inTermux ? ['Open BolBhai on that Chromebook, sign in and press **Connect a device** there.'] : []),
        'Press **Download** below. Open **bolbhai-chrome.zip** in your Downloads folder: right-click it and choose **Extract all**.',
        'Type `chrome://extensions` in the address bar of a new tab and press Enter. Turn on **Developer mode** at the top right.',
        'Press **Load unpacked** and choose the folder **bolbhai-chrome** that you have just extracted.',
      ])}\n\nBolBhai can then see and use the web pages in that Chrome when you ask it to, but no other apps and no system settings, because Chrome does not let it. To stop it, press **Cancel** in the bar that Chrome shows, or click the BolBhai icon. It works the same in Chrome and Edge on Windows, Mac and Linux, without Node.js. A school or work Chromebook may not allow it.`,
    },
    {
      id: 'ios',
      label: 'iPhone / iPad',
      steps: `Apple lets no app control an iPhone or iPad directly. This is what works:\n\n${list([
        '**BolBhai on the iPhone itself**: in Safari tap **Share → Add to Home Screen**. You get chat, voice, the camera and the control of your other devices.',
        '**One tap instead of many**: ask for what you need, such as “tell Asha on WhatsApp that I am late”. BolBhai prepares it and you tap the link. Calls, text messages and your own shortcuts from the **Shortcuts** app work the same way.',
        '**An iPhone through a Mac**: connect the Mac under **macOS**, and set up Apple’s app **iPhone Mirroring** there once (macOS 15 and iOS 18 or newer, the same Apple Account on both). Then ask, for example, “open Notes on my iPhone”. BolBhai taps and types on it through the Mac.',
      ])}`,
    },
  ];
}
