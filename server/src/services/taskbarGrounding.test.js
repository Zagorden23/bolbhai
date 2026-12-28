import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchApp, parseControlsTsv, isPrivateHostIp } from '../../../bridge/bolbhai-bridge.mjs';
import { misclickedHit, wrongWindowOpened, settingCommand, notForDevice } from './deviceSettings.js';
import { computeNextRun, normalizeTimezone } from '../utils/scheduleUtils.js';
import { assertPublicUrl } from '../utils/web.js';
import { liveHands } from '../../../client/src/lib/liveHands.js';

// Realistic Windows 11 taskbar strip (1920x1200, 55px adjacent icons matching the real desktop layout)
const TASKBAR_APPS = [
  { name: 'File Explorer', taskbar: 'File Explorer pinned', x: 252, y: 975, proc: 'explorer', title: 'File Explorer', lnk: 'C:\\Users\\Demo\\Start Menu\\File Explorer.lnk' },
  { name: 'Microsoft Store', taskbar: 'Microsoft Store pinned', x: 281, y: 975, proc: 'WinStore.App', title: 'Microsoft Store', lnk: 'C:\\Users\\Demo\\Start Menu\\Microsoft Store.lnk' },
  { name: 'Xbox', taskbar: 'Xbox pinned', x: 310, y: 975, proc: 'XboxPcApp', title: 'Xbox', lnk: 'C:\\Users\\Demo\\Start Menu\\Xbox.lnk' },
  { name: 'Riot Client', taskbar: 'Riot Client pinned', x: 339, y: 975, proc: 'RiotClientUx', title: 'Riot Client', lnk: 'C:\\ProgramData\\Start Menu\\Riot Client.lnk' },
  { name: 'WhatsApp', taskbar: 'WhatsApp pinned', x: 397, y: 975, proc: 'WhatsApp', title: 'WhatsApp', lnk: 'shell:AppsFolder\\5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App' },
  { name: 'YouTube', taskbar: 'YouTube pinned', x: 426, y: 975, proc: 'brave', title: 'YouTube', lnk: 'C:\\Users\\Demo\\Start Menu\\Programs\\Brave Apps\\YouTube.lnk' },
  { name: 'Google Chrome', taskbar: 'Google Chrome pinned', x: 455, y: 975, proc: 'chrome', title: 'New Tab - Google Chrome', lnk: 'C:\\ProgramData\\Start Menu\\Google Chrome.lnk' },
  { name: 'Microsoft Edge', taskbar: 'Microsoft Edge pinned', x: 484, y: 975, proc: 'msedge', title: 'New tab - Microsoft Edge', lnk: 'C:\\ProgramData\\Start Menu\\Microsoft Edge.lnk' },
  { name: 'Stitch', taskbar: 'Stitch pinned', x: 513, y: 975, proc: 'brave', title: 'Stitch', lnk: 'C:\\Users\\Demo\\Start Menu\\Programs\\Brave Apps\\Stitch.lnk' },
  { name: 'Visual Studio Code', taskbar: 'Visual Studio Code pinned', x: 542, y: 975, proc: 'Code', title: 'bolbhai - Visual Studio Code', lnk: 'C:\\Users\\Demo\\Start Menu\\Visual Studio Code.lnk' },
  { name: 'Antigravity', taskbar: 'Antigravity pinned', x: 571, y: 975, proc: 'Antigravity', title: 'Antigravity', lnk: 'C:\\Users\\Demo\\Start Menu\\Antigravity.lnk' },
  { name: 'BolBhai', taskbar: 'BolBhai — The autonomous AI workspace pinned', x: 626, y: 975, proc: 'msedge', title: 'BolBhai — The autonomous AI workspace', lnk: 'C:\\Users\\Demo\\Start Menu\\Programs\\Edge Apps\\BolBhai.lnk' },
  { name: 'Zoom', taskbar: 'Zoom Workplace pinned', x: 655, y: 975, proc: 'Zoom', title: 'Zoom Workplace', lnk: 'C:\\Users\\Demo\\Start Menu\\Zoom Workplace.lnk' },
  { name: 'Spotify', taskbar: 'Spotify pinned', x: 684, y: 975, proc: 'Spotify', title: 'Spotify Free', lnk: 'C:\\Users\\Demo\\Start Menu\\Spotify.lnk' },
  { name: 'Discord', taskbar: 'Discord pinned', x: 713, y: 975, proc: 'Discord', title: 'Discord', lnk: 'C:\\Users\\Demo\\Start Menu\\Discord.lnk' },
  { name: 'Notepad', taskbar: 'Notepad pinned', x: 742, y: 975, proc: 'Notepad', title: 'Untitled - Notepad', lnk: 'C:\\ProgramData\\Start Menu\\Notepad.lnk' },
];

const START_MENU_ENTRIES = [
  // Include decoy .url shortcuts alongside real .lnk / AppsFolder entries to verify native-app preference
  { name: 'YouTube', path: 'C:\\Users\\Demo\\Desktop\\YouTube.url' },
  { name: 'Spotify', path: 'C:\\Users\\Demo\\Desktop\\Spotify.url' },
  ...TASKBAR_APPS.map((a) => ({ name: a.name, path: a.lnk })),
];

test('hardcore 128-trial Windows taskbar & app resolution: never substitutes Chrome or .url for a native app', () => {
  const templates = [
    (n) => n,
    (n) => `${n} app`,
    (n) => `${n} windows app`,
    (n) => `${n} desktop app`,
    (n) => `the ${n} app`,
    (n) => `${n} app from the taskbar`,
    (n) => `${n} icon on the taskbar`,
    (n) => `${n} shortcut from taskbar`,
  ];

  let trials = 0;
  for (const app of TASKBAR_APPS) {
    for (const fmt of templates) {
      const query = fmt(app.name);
      const found = matchApp(query, START_MENU_ENTRIES);
      assert.ok(found, `trial ${trials + 1}: matchApp(${JSON.stringify(query)}) returned nothing`);
      assert.equal(found.name, app.name, `trial ${trials + 1}: "${query}" matched "${found.name}" instead of "${app.name}"`);
      assert.equal(found.path, app.lnk, `trial ${trials + 1}: "${query}" picked "${found.path}" instead of native "${app.lnk}"`);
      assert.ok(!/\.url$/i.test(found.path), `trial ${trials + 1}: must prefer .lnk/AppsFolder over .url`);
      trials += 1;
    }
  }
  assert.equal(trials, 128);
});

test('hardcore 120+ trial adjacent taskbar misclick matrix catches every off-by-one icon click with 0 false positives', () => {
  let caught = 0;
  let exactOk = 0;

  // Every app clicked accurately -> 0 false positives
  for (const app of TASKBAR_APPS) {
    for (const wanted of [app.name, `${app.name} app`, `${app.name} taskbar icon`, `Open ${app.name}`]) {
      const hit = [{ step: 1, role: 'Button', name: app.taskbar, wanted }];
      assert.equal(misclickedHit(hit), null, `false positive when wanted="${wanted}" and landed on "${app.taskbar}"`);
      exactOk += 1;
    }
  }

  // Every adjacent pair (left and right neighbor, 55px apart) -> 100% caught
  for (let i = 0; i < TASKBAR_APPS.length; i += 1) {
    const intended = TASKBAR_APPS[i];
    const neighbors = [TASKBAR_APPS[i - 1], TASKBAR_APPS[i + 1]].filter(Boolean);
    for (const wrong of neighbors) {
      for (const wanted of [intended.name, `${intended.name} app`, `${intended.name} from taskbar`]) {
        const hit = [{ step: 1, role: 'Button', name: wrong.taskbar, wanted }];
        const miss = misclickedHit(hit);
        assert.ok(miss, `missed misclick: wanted="${wanted}" but clicked neighbor "${wrong.taskbar}"`);
        assert.equal(miss.actual, wrong.taskbar);
        caught += 1;
      }
    }
  }

  assert.equal(exactOk, 64);
  assert.equal(caught, 90);
});

test('app-vs-browser and wrong-window verifier catches Chrome/neighbor openings while accepting real PWA & native windows', () => {
  // User asked for YouTube app, Chrome opened instead -> CAUGHT
  assert.equal(
    wrongWindowOpened('YouTube', { frontmostApp: 'chrome', frontmostTitle: 'New Tab - Google Chrome' })?.actual,
    'New Tab - Google Chrome',
  );
  // User asked for YouTube app, adjacent WhatsApp opened instead -> CAUGHT
  assert.equal(
    wrongWindowOpened('YouTube app from taskbar', { frontmostApp: 'WhatsApp', frontmostTitle: 'WhatsApp' })?.actual,
    'WhatsApp',
  );
  // User asked for YouTube app, Brave PWA YouTube window opened -> ACCEPTED (title contains YouTube!)
  assert.equal(
    wrongWindowOpened('YouTube app', { frontmostApp: 'brave', frontmostTitle: 'YouTube' }),
    null,
  );
  // User asked for YouTube app, Edge PWA YouTube window opened -> ACCEPTED
  assert.equal(
    wrongWindowOpened('YouTube', { frontmostApp: 'msedge', frontmostTitle: '(3) YouTube' }),
    null,
  );
  // User asked for BolBhai app, Zoom opened instead -> CAUGHT
  assert.equal(
    wrongWindowOpened('BolBhai app', { frontmostApp: 'Zoom', frontmostTitle: 'Zoom Workplace' })?.actual,
    'Zoom Workplace',
  );
  // User asked for BolBhai app, BolBhai PWA window opened -> ACCEPTED
  assert.equal(
    wrongWindowOpened('BolBhai app', { frontmostApp: 'msedge', frontmostTitle: 'BolBhai — The autonomous AI workspace' }),
    null,
  );
  // User asked for an explicit URL -> browser is allowed
  assert.equal(
    wrongWindowOpened('https://youtube.com', { frontmostApp: 'chrome', frontmostTitle: 'YouTube - Google Chrome' }),
    null,
  );
  // User asked for Notepad, Calculator opened -> CAUGHT
  assert.equal(
    wrongWindowOpened('Notepad', { frontmostApp: 'CalculatorApp', frontmostTitle: 'Calculator' })?.actual,
    'Calculator',
  );
  // User asked for Notepad, Notepad opened -> ACCEPTED
  assert.equal(
    wrongWindowOpened('Notepad', { frontmostApp: 'Notepad', frontmostTitle: 'Untitled - Notepad' }),
    null,
  );
});

test('parseControlsTsv tags taskbar controls with scope=taskbar separately from foreground window controls', () => {
  const tsv = [
    'Button\tYouTube pinned\t426\t975\t29\t40\t\ttaskbar',
    'Button\tGoogle Chrome pinned\t455\t975\t29\t40\t\ttaskbar',
    'Button\tSend\t820\t900\t80\t36\t\twindow',
  ].join('\n');
  const parsed = parseControlsTsv(tsv);
  assert.equal(parsed.length, 3);
  const yt = parsed.find((c) => c.name === 'YouTube pinned');
  const send = parsed.find((c) => c.name === 'Send');
  assert.equal(yt.scope, 'taskbar');
  assert.deepEqual([yt.x, yt.y], [426, 975]);
  assert.equal(send.scope, 'window');
});

test('liveHands refuses finish() when a taskbar click misclicked the neighbor icon or opened the wrong app', async () => {
  const answers = [];
  const turns = [];
  const screen = {
    covered: () => false,
    aim: () => ({ id: 'd1', name: 'My PC', cloud: false, seen: true }),
    open: async () => {},
    moved: async () => false,
    news: () => true,
    act: async () => ({
      did: 'Click YouTube',
      error: '',
      failed: '',
      left: '',
      frontmostApp: 'chrome',
      frontmostTitle: 'New Tab - Google Chrome',
      hits: [{ step: 1, role: 'Button', name: 'Google Chrome pinned', wanted: 'YouTube' }],
      misclicked: true,
      wrongApp: true,
      notes: 'MISCLICK: wanted "YouTube" but landed on "Google Chrome pinned". WRONG APP OPENED.',
      picture: null,
    }),
    set: async () => ({}),
    kind: () => 'windows',
  };
  const hands = liveHands({
    screen,
    on: { work: () => {}, ask: () => {}, marks: () => {}, stop: () => {}, dryRun: () => false },
    say: {
      turn: (_pic, text) => turns.push(text),
      frame: () => {},
      answer: (call, response) => answers.push({ call, response }),
      playing: () => false,
    },
  });

  hands.call({ id: 'c1', name: 'computer', args: { steps: [{ action: 'click', target: 'YouTube', x: 455, y: 975 }] } });
  await new Promise((r) => setImmediate(r));
  // AI tries to lie and finish anyway — liveHands MUST refuse finish() once!
  hands.call({ id: 'c2', name: 'finish', args: {} });
  const fin = answers.find((a) => a.call.id === 'c2');
  assert.ok(fin?.response?.error, 'finish() must be refused after misclick/wrongApp');
  assert.match(fin.response.error, /Not done|did not|wrong/i);
  hands.halt();
});

test('deviceSettings rejects malformed inputs, handles inverted aliases, and checks per-setting capability', () => {
  assert.throws(() => settingCommand(null), /Say which setting/);
  assert.throws(() => settingCommand({ setting: 'volume', value: { bad: 1 } }), /0 to 100|volume/i);
  assert.deepEqual(settingCommand({ setting: 'volume', change: 0 }), { setting: 'volume' });
  assert.throws(() => settingCommand({ setting: 'volume', value: '+0' }), /0 to 100/i);
  assert.throws(() => settingCommand({ setting: 'volume', value: 'to -10' }), /0 to 100/i);
  assert.deepEqual(settingCommand({ setting: 'volume', value: -10 }), { setting: 'volume', change: -10 });
  assert.throws(() => settingCommand({ setting: 'lock', value: 'off' }), /lock/i);
  assert.deepEqual(settingCommand({ setting: 'unmute' }), { setting: 'mute', value: 'off' });
  assert.deepEqual(settingCommand({ setting: 'light_mode', value: 'on' }), { setting: 'dark_mode', value: 'off' });
  assert.deepEqual(settingCommand({ setting: 'mute', value: 'off' }), { setting: 'mute', value: 'off' });
  assert.match(notForDevice('My Mac', { platform: 'darwin', settings: ['volume', 'brightness'] }, [{ action: 'setting', setting: 'wifi', value: 'off' }]), /does not support changing Wi-Fi directly/i);
  assert.equal(notForDevice('My PC', { platform: 'win32', settings: ['volume', 'wifi'] }, [{ action: 'setting', setting: 'wifi', value: 'off' }]), '');
});

test('scheduleUtils canonicalizes IANA timezone aliases and avoids DST fall-back double-fire', () => {
  assert.equal(normalizeTimezone('america/new_york'), 'America/New_York');
  assert.equal(normalizeTimezone('Not/A_Zone'), 'UTC');
  assert.equal(normalizeTimezone('utc'), 'UTC');
  // America/New_York fall-back on 2026-11-01 (01:30 EDT = 05:30Z, 01:30 EST = 06:30Z).
  // After firing on local date 2026-11-01 at 05:30Z, advancing with afterLocalDate='2026-11-01' MUST skip to 2026-11-02!
  const firstFire = new Date('2026-11-01T05:30:00.000Z');
  const next = computeNextRun(
    { type: 'daily', time: '01:30', timezone: 'America/New_York', enabled: true },
    new Date(firstFire.getTime() + 1000),
    { afterLocalDate: '2026-11-01' },
  );
  assert.ok(next instanceof Date);
  // 2026-11-02 01:30 EST is 06:30 UTC on Nov 2 (NOT 06:30 UTC on Nov 1!)
  assert.equal(next.toISOString(), '2026-11-02T06:30:00.000Z');
});

test('IPv6 SSRF parser blocks private/mapped/ULA/link-local addresses and assertPublicUrl rejects private hosts', async () => {
  for (const ip of [
    '::1',
    '0:0:0:0:0:0:0:1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '0:0:0:0:0:ffff:169.254.169.254',
    '0:0:0:0:0:ffff:a9fe:a9fe',
    'fe80::1',
    'fc00::1',
    'fd12:3456:789a::1',
    '100.64.0.1',
  ]) {
    assert.equal(isPrivateHostIp(ip), true, `expected private: ${ip}`);
  }
  for (const pub of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2001:4860:4860::8888']) {
    assert.equal(isPrivateHostIp(pub), false, `expected public: ${pub}`);
  }
  await assert.rejects(assertPublicUrl(new URL('http://127.0.0.1/admin')), /private|local/i);
  await assert.rejects(assertPublicUrl(new URL('http://[::ffff:169.254.169.254]/latest/meta-data')), /private|local/i);
});
