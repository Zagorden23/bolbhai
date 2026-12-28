// BolBhai for Chrome: lets your own BolBhai account see and use the web pages in this browser when you ask it to. Made
// for Chromebooks, where no program can control the whole screen; it works the same in Chrome or Edge on any computer.
// It talks to BolBhai like ../bolbhai-bridge.mjs: it asks for the next step, carries it out and sends a picture back.
// connection.json (server and token) and the version come with the download: server/src/services/chromeBridge.js.
const HOLD_MS = 30_000; // the AI waits this long after the user controlled this browser from another device
const LET_GO_MS = 60_000; // then Chrome's bar "BolBhai started debugging this browser" goes away
const LONGEST_SIDE = 1280;
const START_PAGE = 'https://www.google.com/';

const boot = crypto.randomUUID();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let connection = null;
let listening = false;
let work = Promise.resolve();
let held = null; // the tab that Chrome's debugger is attached to
let letGo = 0;
let box = null; // the text of an open message box (alert, confirm) on that page
let giveUp = () => {}; // ends the request that such a box would leave hanging
let userActedAt = -HOLD_MS;
const takenBack = new Set(); // ids of commands that BolBhai does not want any more
let doing = ''; // the id of the command it works on
const PACE = { careful: 1.5, balanced: 1, fast: 0.6 }; // the speed the user chose for the live talk

const api = (route, { body, signal } = {}) =>
  fetch(`${connection.server}/api/bridge/${route}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bridge ${connection.token}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
    credentials: 'omit',
    signal,
  });

const boxError = () => new Error(`The page shows a message box: "${box.slice(0, 200)}". Press the key enter to accept it, or escape to close it.`);

/** One request to the page through Chrome's debugger. */
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    giveUp = reject;
    const timer = setTimeout(() => reject(new Error('The page does not answer. Try again, or open another web address.')), 10_000);
    chrome.debugger.sendCommand({ tabId: held }, method, params).then(resolve, reject).finally(() => {
      clearTimeout(timer);
      if (giveUp === reject) giveUp = () => {};
    });
  });

/** Web pages only, and never BolBhai's own, where it could press its own buttons, such as Approve. */
const allowed = (address) => {
  try {
    const u = new URL(String(address || ''));
    const serverOrigin = connection?.server ? new URL(connection.server).origin : '';
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin !== serverOrigin;
  } catch {
    return false;
  }
};

const pages = async () => (await chrome.tabs.query({})).filter((tab) => allowed(tab.url || tab.pendingUrl));

async function openPage(url) {
  await chrome.tabs.create({ url }).catch(() => chrome.windows.create({ url })); // no window is open
  await loaded(12_000);
}

/** The page that was opened or used last. */
async function front() {
  const tab = (await pages()).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  if (!tab) throw new Error('No web page is open in this browser. Use open with a web address first.');
  if (!tab.active) await chrome.tabs.update(tab.id, { active: true });
  return tab;
}

async function release() {
  clearTimeout(letGo);
  const tabId = held;
  held = null;
  box = null;
  if (tabId !== null) await chrome.debugger.detach({ tabId }).catch(() => {});
}

async function hold(tab) {
  clearTimeout(letGo);
  letGo = setTimeout(release, LET_GO_MS);
  if (held === tab.id) return;
  await release();
  letGo = setTimeout(release, LET_GO_MS);
  await chrome.windows.update(tab.windowId, { focused: true });
  await chrome.debugger.detach({ tabId: tab.id }).catch(() => {}); // still attached by a worker that Chrome has ended
  await chrome.debugger.attach({ tabId: tab.id }, '1.3').catch((err) => {
    throw new Error(`Chrome does not let BolBhai use the page that is open (${err.message}). Open another web address.`);
  });
  held = tab.id;
  await send('Page.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await sleep(300); // Chrome's bar has just made the page a little lower
}

async function loaded(ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if ((await front()).status === 'complete') return;
}

async function picture() {
  const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
  const shot = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${data}`)).blob());
  try {
    const scale = Math.min(1, LONGEST_SIDE / Math.max(shot.width, shot.height));
    const canvas = new OffscreenCanvas(Math.round(shot.width * scale), Math.round(shot.height * scale));
    canvas.getContext('2d').drawImage(shot, 0, 0, canvas.width, canvas.height);
    const reader = new FileReader();
    const read = new Promise((resolve) => {
      reader.onload = resolve;
    });
    reader.readAsDataURL(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.7 }));
    await read;
    return { image: reader.result, width: canvas.width, height: canvas.height };
  } finally {
    shot.close?.();
  }
}

/** Where a point of the picture (0-1000) is on the page. */
async function spot({ x, y }) {
  const { result } = await send('Runtime.evaluate', { expression: '[innerWidth, innerHeight]', returnByValue: true });
  if (!Array.isArray(result?.value) || result.value.length < 2) throw new Error('The page is reloading. Try again in a moment.');
  return { x: (x / 1000) * result.value[0], y: (y / 1000) * result.value[1] };
}

const mouse = (type, at, more) => send('Input.dispatchMouseEvent', { type, ...at, ...more });

async function click(cmd, button, times) {
  const at = await spot(cmd);
  await mouse('mouseMoved', at);
  for (let clickCount = 1; clickCount <= times; clickCount += 1) {
    await mouse('mousePressed', at, { button, clickCount, buttons: button === 'left' ? 1 : 2 });
    await mouse('mouseReleased', at, { button, clickCount });
  }
}

async function drag(cmd) {
  const from = await spot(cmd);
  const to = await spot({ x: cmd.toX, y: cmd.toY });
  const held = { button: 'left', buttons: 1 };
  await mouse('mouseMoved', from);
  await mouse('mousePressed', from, { ...held, clickCount: 1 });
  for (let i = 1; i <= 10; i += 1) {
    await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10 }, held);
    await sleep(20);
  }
  await mouse('mouseReleased', to, { button: 'left', clickCount: 1 });
}

const KEYS = {
  enter: ['Enter', 13, '\r'],
  tab: ['Tab', 9],
  escape: ['Escape', 27],
  space: [' ', 32, ' '],
  backspace: ['Backspace', 8],
  delete: ['Delete', 46],
  home: ['Home', 36],
  end: ['End', 35],
  pageup: ['PageUp', 33],
  pagedown: ['PageDown', 34],
  left: ['ArrowLeft', 37],
  up: ['ArrowUp', 38],
  right: ['ArrowRight', 39],
  down: ['ArrowDown', 40],
};
const SAME = { return: 'enter', esc: 'escape', del: 'delete', control: 'ctrl', cmd: 'ctrl', meta: 'ctrl', plus: '+', minus: '-' };
const MODIFIERS = { alt: 1, ctrl: 2, shift: 8 };
const EDITS = { 'ctrl+a': 'selectAll', 'ctrl+c': 'copy', 'ctrl+x': 'cut', 'ctrl+v': 'paste', 'ctrl+z': 'undo', 'ctrl+y': 'redo' };
const noAddressBar = () => {
  throw new Error('The address bar is not part of the page. Use open with a web address instead.');
};
// These belong to the browser itself, so the page would never see them.
const BROWSER_KEYS = {
  'alt+left': (tab) => chrome.tabs.goBack(tab.id),
  'alt+right': (tab) => chrome.tabs.goForward(tab.id),
  'ctrl+r': (tab) => chrome.tabs.reload(tab.id),
  f5: (tab) => chrome.tabs.reload(tab.id),
  'ctrl+w': (tab) => chrome.tabs.remove(tab.id),
  'ctrl+tab': async (tab) => {
    const all = await pages();
    if (!all.length) return;
    await chrome.tabs.update(all[(all.findIndex((t) => t.id === tab.id) + 1) % all.length].id, { active: true });
  },
  'ctrl+l': noAddressBar,
  'ctrl+t': noAddressBar,
  'ctrl+n': noAddressBar,
};

async function press(combo, tab) {
  const names = String(combo).toLowerCase().split('+').map((n) => n.trim()).filter(Boolean).map((n) => SAME[n] || n);
  const all = names.join('+');
  if (BROWSER_KEYS[all]) {
    await BROWSER_KEYS[all](tab);
    return;
  }
  const name = names.pop() || '';
  const letter = /^[a-z0-9]$/.test(name);
  const f = /^f([1-9]|1[0-2])$/.exec(name);
  if (names.some((n) => !MODIFIERS[n]) || !(KEYS[name] || f || name.length === 1)) throw new Error(`Unknown key "${combo}".`);
  const modifiers = names.reduce((sum, n) => sum | MODIFIERS[n], 0);
  const typed = names.includes('shift') ? name.toUpperCase() : name;
  const [key, code, text] = KEYS[name] || (f ? [name.toUpperCase(), 111 + Number(f[1])] : [typed, letter ? name.toUpperCase().charCodeAt(0) : 0, typed]);
  const event = { key, modifiers, windowsVirtualKeyCode: code, code: letter ? `${/\d/.test(name) ? 'Digit' : 'Key'}${name.toUpperCase()}` : name === 'space' ? 'Space' : key };
  const plain = !(modifiers & (MODIFIERS.alt | MODIFIERS.ctrl)); // with those, a letter is a shortcut and writes nothing
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...(plain && text && { text }), ...(EDITS[all] && { commands: [EDITS[all]] }) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
}

async function type(text, tab) {
  for (const [i, line] of String(text).split('\n').entries()) {
    if (i) await press('enter', tab);
    if (line) await send('Input.insertText', { text: line });
  }
}

const ACTIONS = {
  click: (cmd) => click(cmd, 'left', 1),
  double_click: (cmd) => click(cmd, 'left', 2),
  right_click: (cmd) => click(cmd, 'right', 1),
  move: async (cmd) => mouse('mouseMoved', await spot(cmd)),
  drag,
  scroll: async (cmd) => mouse('mouseWheel', await spot(cmd), { deltaX: 0, deltaY: (cmd.direction === 'up' ? -100 : 100) * cmd.amount }),
  type: (cmd, tab) => type(cmd.text, tab),
  key: (cmd, tab) => press(cmd.keys, tab),
};

/** One step. Returns whether it may have changed the page. */
async function act(cmd, remote) {
  const { action } = cmd;
  if (action === 'clear_marks' || action === 'controls') return false;
  const acting = action !== 'screenshot' && action !== 'wait';
  if (acting && remote) userActedAt = Date.now();
  else if (acting && Date.now() - userActedAt < HOLD_MS) throw new Error('The user is controlling this device themselves right now. Stop and ask how to continue.');

  if (box !== null) {
    const accept = { enter: true, return: true, escape: false, esc: false }[action === 'key' && String(cmd.keys).toLowerCase()];
    if (accept === undefined) throw boxError();
    await send('Page.handleJavaScriptDialog', { accept });
    box = null;
  } else if (action === 'open') {
    if (!allowed(cmd.target)) throw new Error('On this device BolBhai can only use web pages, except its own: give open a web address, such as https://www.youtube.com.');
    await openPage(cmd.target);
  } else if (action === 'wait') await sleep(cmd.ms);
  else if (!acting) {
    if (!(await pages()).length) await openPage(START_PAGE); // so that there is something to see and to begin with
  } else {
    if (!ACTIONS[action]) throw new Error(`BolBhai cannot do "${action}" in Chrome.`);
    const tab = await front();
    await hold(tab);
    await ACTIONS[action](cmd, tab);
  }
  return acting;
}

/** One step, or the `steps` of the live talk, which end with one picture, also when one of them did not work. */
async function carryOut(cmd) {
  if (!cmd.steps) {
    if (cmd.action === 'clear_marks') return { ok: true };
    if (cmd.action === 'controls') return { ok: true, controls: [] };
    if (cmd.action === 'zoom') return { ok: false, error: 'Zoom is not supported in Chrome.' };
  }
  const steps = cmd.steps || [cmd];
  const pace = PACE[cmd.pace] || 1;
  let done = 0;
  let error = '';
  doing = cmd.id;
  try {
    for (const one of steps) {
      if (takenBack.has(cmd.id)) throw new Error('Stopped.');
      const acted = await act(one, cmd.remote);
      done += 1;
      if (acted) {
        await sleep(one === steps.at(-1) ? 500 * pace : 150 * pace);
        if ((await pages()).length) await loaded(4_000);
      }
      if (box !== null && one !== steps.at(-1)) throw boxError();
    }
    if ((await pages()).length) await hold(await front()); // a click can open another tab
    else await release();
    if (box !== null) throw boxError();
  } catch (err) {
    if (!cmd.steps) throw err;
    error = err.message;
    if (box !== null) return { ok: false, done, error }; // while a message box is open, Chrome gives no picture
    await front().then(hold).catch(() => {}); // then there is no picture either, and it says so below
  } finally {
    takenBack.delete(cmd.id);
    doing = '';
  }
  if (!cmd.steps) return held === null ? { ok: true } : { ok: true, ...(await picture()) };
  return { ok: true, done, error, ...(held === null ? {} : await picture().catch((err) => ({ error: error || err.message }))) };
}

async function step(cmd) {
  const result = await carryOut(cmd).catch((err) => ({ ok: false, error: err.message }));
  for (let tries = 0; tries < 3; tries += 1) {
    const res = await api('result', { body: { id: cmd.id, ...result } }).catch(() => null);
    if (res && res.status < 500) return;
    await sleep(1000);
  }
}

function show(connected, title) {
  chrome.action.setBadgeText({ text: connected ? '' : '!' });
  chrome.action.setTitle({ title });
}

async function listen() {
  if (listening) return;
  listening = true;
  try {
    connection ||= await (await fetch('connection.json')).json();
    const { refused } = await chrome.storage.local.get('refused');
    const { width, height } = await chrome.windows.getLastFocused().catch(() => ({}));
    const query = new URLSearchParams({ screen: width ? `${width}x${height}` : '', platform: 'chromeos', version: chrome.runtime.getManifest().version, steady: '1', live: '1', boot });
    let wait = 1000;
    while (refused !== connection.token) {
      chrome.runtime.getPlatformInfo(); // Chrome ends a worker that has not used its interface for 30 seconds...
      try {
        const res = await api(`poll?${query}`, { signal: AbortSignal.timeout(28_000) }); // ...or whose request takes longer than that
        if (res.status === 401 || res.status === 409) {
          await chrome.storage.local.set({ refused: connection.token }); // removed in BolBhai, or connected again since
          show(false, 'BolBhai is not connected any more. Press Connect again in BolBhai and load the new download.');
          break;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        show(true, 'BolBhai is connected. Click to stop what it is doing.');
        wait = 1000;
        if (res.status === 200) {
          const cmd = await res.json();
          if (cmd.action === 'take_back') {
            if (takenBack.size > 500) takenBack.clear();
            takenBack.add(cmd.of);
          } else if (cmd.action === 'zoom') step(cmd);
          else work = work.then(() => step(cmd)); // one after the other, while it goes on asking
        }
      } catch {
        show(false, 'BolBhai cannot be reached. It tries again by itself.');
        await sleep(wait);
        wait = Math.min(wait * 2, 15_000);
      }
    }
  } finally {
    listening = false;
  }
}

function stop(reason) {
  if (doing) takenBack.add(doing); // also when BolBhai cannot be reached now
  if (connection) api('stop', { body: { reason } }).catch(() => {});
}

chrome.debugger.onEvent.addListener(({ tabId }, method, params) => {
  if (tabId !== held) return;
  if (method === 'Page.javascriptDialogOpening') {
    box = params.message || '';
    giveUp(boxError());
  }
  if (method === 'Page.javascriptDialogClosed') box = null;
});
chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  if (tabId !== held) return;
  held = null;
  box = null;
  if (reason === 'canceled_by_user') stop('Cancel was pressed in Chrome');
});
chrome.action.onClicked.addListener(async () => {
  stop('The BolBhai icon was clicked');
  await chrome.storage.local.remove('refused');
  listen();
});
// Each of these wakes the worker when Chrome has ended it.
chrome.runtime.onStartup.addListener(listen);
chrome.runtime.onInstalled.addListener(listen);
chrome.alarms.onAlarm.addListener(listen);
chrome.alarms.create('listen', { periodInMinutes: 0.5 });
listen();
