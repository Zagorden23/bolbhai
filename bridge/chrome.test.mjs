import { test } from 'node:test';
import assert from 'node:assert/strict';

const SERVER = 'https://bolbhai.example';

/** Runs BolBhai for Chrome against a stand-in browser, gives it `orders` one after the other and returns what happened. */
async function runInChrome(orders) {
  const tabs = [
    { id: 2, windowId: 1, url: `${SERVER}/karjak`, lastAccessed: 99, active: true, status: 'complete' }, // the user is on BolBhai
    { id: 3, windowId: 1, url: 'chrome://settings/', lastAccessed: 50, active: false, status: 'complete' },
  ];
  const seen = { attached: [], sent: [], results: [], stored: {} };
  const event = (name) => ({ addListener: (fn) => (seen[name] = fn) });
  const realTimeout = globalThis.setTimeout;
  // Short waits end at once, and the long limits do not keep the test running.
  globalThis.setTimeout = (fn, ms) => (ms >= 10_000 ? realTimeout(fn, ms).unref() : realTimeout(fn, 1));
  globalThis.chrome = {
    runtime: { getPlatformInfo() {}, getManifest: () => ({ version: '2.1.0' }), onStartup: event(), onInstalled: event() },
    alarms: { onAlarm: event(), create() {} },
    action: { onClicked: event(), setBadgeText() {}, setTitle() {} },
    storage: { local: { get: async () => ({}), set: async (what) => Object.assign(seen.stored, what), remove: async () => {} } },
    windows: { getLastFocused: async () => ({ width: 1280, height: 800 }), update: async () => {}, create: async () => {} },
    tabs: {
      query: async () => tabs.map((tab) => ({ ...tab })),
      update: async () => {},
      create: async ({ url }) => tabs.push({ id: 10 + tabs.length, windowId: 1, url, lastAccessed: 100 + tabs.length, active: true, status: 'complete' }),
    },
    debugger: {
      onEvent: event('happens'),
      onDetach: event('detached'),
      attach: async ({ tabId }) => seen.attached.push(tabId),
      detach: async () => {},
      sendCommand: async ({ tabId }, method, params) => {
        seen.sent.push({ tabId, method, ...params });
        if (params.type === 'mouseReleased' && params.x === 900) {
          seen.happens({ tabId }, 'Page.javascriptDialogOpening', { message: 'Delete it?' });
          return new Promise(() => {}); // Chrome answers only when the message box is closed
        }
        return { 'Runtime.evaluate': { result: { value: [1000, 500] } }, 'Page.captureScreenshot': { data: '' } }[method] || {};
      },
    },
  };
  globalThis.createImageBitmap = async () => ({ width: 2560, height: 1280 });
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      Object.assign(this, { width, height });
    }
    getContext = () => ({ drawImage() {} });
    convertToBlob = async () => new Blob([]);
  };
  globalThis.FileReader = class {
    readAsDataURL() {
      this.result = 'data:image/jpeg;base64,AA==';
      queueMicrotask(() => this.onload());
    }
  };
  const answer = (status, data) => ({ status, ok: status < 300, json: async () => data, blob: async () => new Blob([]) });
  await new Promise((done) => {
    const queue = orders.map((order, id) => ({ id, ...order }));
    globalThis.fetch = async (url, { headers, body } = {}) => {
      if (url === 'connection.json') return answer(200, { server: SERVER, token: 'bb_mine' });
      if (url.startsWith('data:')) return answer(200);
      assert.equal(headers.Authorization, 'Bridge bb_mine');
      if (url.endsWith('/result')) {
        seen.results.push(JSON.parse(body));
        if (seen.results.length === orders.length) done();
        return answer(204);
      }
      seen.poll = url;
      if (queue.length) return answer(200, queue.shift());
      realTimeout(done, 3000).unref(); // only when an answer never comes: Windows can stretch each short wait to 16 ms
      return answer(409); // the user has pressed Connect again since
    };
    import('./chrome/worker.js');
  });
  await new Promise((r) => realTimeout(r, 20));
  return seen;
}

test('Chrome: BolBhai uses only web pages, never its own page, and stops when it was connected again', async () => {
  const { attached, sent, results, stored, poll } = await runInChrome([
    { action: 'click', x: 1, y: 1 },
    { action: 'screenshot' },
    { action: 'open', target: 'https://shop.example/' },
    { action: 'click', x: 500, y: 500 },
    { action: 'key', keys: 'ctrl+a' },
    { action: 'key', keys: 'shift+a' },
    { action: 'type', text: 'one\ntwo' },
    { action: 'key', keys: 'ctrl+l' },
    { action: 'key', keys: 'hyper+x' },
    { action: 'open', target: 'notepad' },
    { action: 'open', target: `${SERVER}/library` },
    { action: 'click', x: 900, y: 500 },
    { action: 'click', x: 500, y: 500 },
    { action: 'key', keys: 'Escape' },
    { action: 'open', target: 'https://www.example.com/' },
    { steps: [{ action: 'click', x: 100, y: 100 }, { action: 'drag', x: 0, y: 0, toX: 100, toY: 200 }, { action: 'key', keys: 'hyper+y' }, { action: 'type', text: 'never' }], pace: 'fast' },
    { steps: [{ action: 'click', x: 100, y: 100 }, { action: 'click', x: 900, y: 500 }, { action: 'type', text: 'never' }], pace: 'fast' },
  ]);
  assert.match(poll, /platform=chromeos&version=2\.1\.0&steady=1&live=1/);
  // Only BolBhai itself and Chrome's settings are open: nothing to click on, and looking opens a start page.
  assert.match(results[0].error, /No web page is open/);
  assert.deepEqual([results[1].ok, results[1].width, results[1].height], [true, 1280, 640], 'a large screen is sent smaller');
  results.splice(0, 3);
  assert.deepEqual(results.map((r) => r.ok), [true, true, true, true, false, false, false, false, false, false, true, true, true, false]);
  assert.match(results[4].error, /Use open with a web address/);
  assert.match(results[5].error, /Unknown key "hyper\+x"/);
  assert.match(results[6].error, /only use web pages/);
  assert.match(results[7].error, /except its own/);
  for (const i of [8, 9]) assert.match(results[i].error, /message box: "Delete it\?"/, 'only a key answers it');
  assert.deepEqual(sent.filter((s) => s.method === 'Page.handleJavaScriptDialog').map((s) => s.accept), [false]);

  // The live talk: what worked until then, what did not, and the picture all the same.
  assert.deepEqual([results[12].done, Boolean(results[12].image)], [2, true]);
  assert.match(results[12].error, /Unknown key "hyper\+y"/);
  assert.deepEqual([results[13].done, /message box/.test(results[13].error)], [1, true], 'without a picture it still says how far it came');
  const dragged = sent.filter((s) => s.type === 'mouseMoved' && s.buttons === 1);
  assert.deepEqual([dragged.length, dragged.at(-1).x, dragged.at(-1).y], [10, 100, 100]);

  // Never tab 2, BolBhai's own page, although the user is on it: there it could press Approve for them.
  assert.deepEqual(attached, [12, 13, 14]);
  const pressed = sent.find((s) => s.type === 'mousePressed');
  assert.deepEqual([pressed.tabId, pressed.x, pressed.y], [13, 500, 250]);
  const keys = sent.filter((s) => s.type === 'keyDown');
  assert.deepEqual([keys[0].modifiers, keys[0].text, keys[0].commands], [2, undefined, ['selectAll']]);
  assert.deepEqual([keys[1].key, keys[1].text, keys[1].code], ['A', 'A', 'KeyA']);
  assert.equal(keys[2].key, 'Enter', 'a new line is the Enter key');
  assert.deepEqual(sent.filter((s) => s.method === 'Input.insertText').map((s) => s.text), ['one', 'two']);
  assert.deepEqual(stored, { refused: 'bb_mine' }, 'it does not ask again with a token that was replaced');
});
