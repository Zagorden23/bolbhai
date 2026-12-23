import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { androidKeys, adbText, changedBoxes, createRunner, createView, png, shrinkRaw, keysToVk, linuxBackend, macBackend, macKey, matchApp, pickApp, steadyNative, windowsBackend, xdoKeys, xdoTyping,
  changeablePath, isSafeOpenTarget, createAgentRunner, eventQueue, fileAction, pickLevel } from './bolbhai-bridge.mjs';

test('keysToVk maps combos, function keys and punctuation', () => {
  assert.deepEqual(keysToVk('ctrl+l'), [0x11, 0x4c]);
  assert.deepEqual(keysToVk('Ctrl + Shift + T'), [0x11, 0x10, 0x54]);
  assert.deepEqual(keysToVk('enter'), [0x0d]);
  assert.deepEqual(keysToVk('alt+f4'), [0x12, 0x73]);
  assert.deepEqual(keysToVk('win+r'), [0x5b, 0x52]);
  assert.deepEqual(keysToVk('ctrl+/'), [0x11, 0xbf]);
  assert.throws(() => keysToVk('ctrl+banana'), /Unknown key/);
  assert.throws(() => keysToVk(''), /Invalid key combo/);
});

test('isSafeOpenTarget allows URLs and plain app names only', () => {
  assert.ok(isSafeOpenTarget('https://example.com/a?b=1'));
  assert.ok(isSafeOpenTarget('notepad'));
  assert.ok(isSafeOpenTarget('msedge'));
  assert.ok(!isSafeOpenTarget('cmd /c del C:\\x'));
  assert.ok(!isSafeOpenTarget('calc & shutdown'));
  assert.ok(!isSafeOpenTarget('file:///C:/Windows/System32/cmd.exe'));
  assert.ok(!isSafeOpenTarget('C:\\Windows\\System32\\cmd.exe'));
});

// Fake native helper: a cursor the "agent" moves with click/move and the "user" moves by setting it directly.
function fakeNative() {
  const state = { cursor: [100, 100] };
  return {
    state,
    async call(line) {
      const [op, a, b] = line.split(' ');
      if (op === 'pos') return state.cursor.join(' ');
      if (op === 'shot') return '1280 800 /9j/';
      if (op === 'click' || op === 'move') state.cursor = [Number(a), Number(b)];
      return state.cursor.join(' ');
    },
  };
}

test('takeover: user mouse moves between agent steps stop the run, and stay stopped', async () => {
  const native = fakeNative();
  let takeovers = 0;
  const run = createRunner(windowsBackend(native, { width: 1000, height: 1000 }), () => takeovers++);
  await run({ action: 'screenshot', runId: 'r1' });
  native.state.cursor = [600, 600]; // the user grabs the mouse while the model thinks
  await assert.rejects(run({ action: 'click', x: 200, y: 200, runId: 'r1' }), /took over/);
  assert.equal(takeovers, 1);
  await assert.rejects(run({ action: 'key', keys: 'enter', runId: 'r1' }), /took over/);
  assert.deepEqual(native.state.cursor, [600, 600], 'no click happened');
});

test('takeover: a new run or an approved step is not a takeover; screenshots do not reset the baseline', async () => {
  const native = fakeNative();
  let takeovers = 0;
  const run = createRunner(windowsBackend(native, { width: 1000, height: 1000 }), () => takeovers++);
  await run({ action: 'click', x: 200, y: 200, runId: 'r1' });
  native.state.cursor = [800, 50]; // user clicks into BolBhai to start the next task
  await run({ action: 'click', x: 300, y: 300, runId: 'r2' });
  native.state.cursor = [700, 700]; // user clicks Approve in the browser
  await run({ action: 'click', x: 400, y: 400, runId: 'r2', fresh: true });
  assert.equal(takeovers, 0);
  native.state.cursor = [900, 900]; // user moves; a screenshot must not absorb that
  await run({ action: 'screenshot', runId: 'r2' });
  await assert.rejects(run({ action: 'click', x: 100, y: 100, runId: 'r2' }), /took over/);
  assert.equal(takeovers, 1);
});

test('pickLevel: highest offered level that is not above the ask', () => {
  const muse = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'default'];
  assert.equal(pickLevel(muse, 'very_high'), 'xhigh');
  assert.equal(pickLevel(muse, 'max'), 'max');
  assert.equal(pickLevel(['low', 'high', 'max', 'default'], 'medium'), 'low');
  assert.equal(pickLevel(['high', 'max'], 'low'), 'high'); // nothing that low: take its lowest
  assert.equal(pickLevel([], 'high'), undefined);
});

test('eventQueue joins text, keeps order and numbers its batches', async () => {
  const batches = [];
  const q = eventQueue('c1', async (b) => batches.push(b), 5);
  q.push({ type: 'text', text: 'a' });
  q.push({ type: 'text', text: 'b' });
  q.push({ type: 'tool', id: 't' });
  await q.flush();
  q.push({ type: 'text', text: 'c' });
  await q.flush();
  assert.deepEqual(batches, [
    { id: 'c1', seq: 1, events: [{ type: 'text', text: 'ab' }, { type: 'tool', id: 't' }] },
    { id: 'c1', seq: 2, events: [{ type: 'text', text: 'c' }] },
  ]);
});

// A tiny stand-in for OpenCode/Antigravity: speaks ACP, asks before its one command, and reports what was chosen.
const FAKE_AGENT = `
const rl = require('node:readline').createInterface({ input: process.stdin });
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const say = (text) => out({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
const tool = (u) => out({ method: 'session/update', params: { sessionId: 's1', update: { toolCallId: 't1', ...u } } });
const chosen = {}; let promptId;
const opts = () => ({ sessionId: 's1', configOptions: [
  { id: 'model', category: 'model', currentValue: 'other/x', options: [{ value: 'opencode/a-free', name: 'opencode/A Free' }, { value: 'opencode/b', name: 'B' }, { value: 'other/x', name: 'X' }] },
  { id: 'effort', category: 'thought_level', currentValue: 'default', options: [{ value: 'low' }, { value: 'high' }, { value: 'default' }] } ] });
rl.on('line', (l) => { const m = JSON.parse(l);
  if (m.method === 'initialize') out({ id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === 'session/new') out({ id: m.id, result: opts() });
  else if (m.method === 'session/set_config_option') { chosen[m.params.configId] = m.params.value; out({ id: m.id, result: opts() }); }
  else if (m.method === 'session/prompt') { promptId = m.id; say(chosen.model + ' ' + chosen.effort + ' ' + m.params.prompt[0].text);
    tool({ sessionUpdate: 'tool_call', title: 'shell', status: 'pending' });
    out({ id: 'p1', method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 't1', title: 'echo hi', rawInput: { command: 'echo hi', cwd: 'x' } },
      options: [{ optionId: 'always', kind: 'allow_always' }, { optionId: 'once', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } }); }
  else if (m.method === 'session/cancel') out({ id: promptId, result: { stopReason: 'cancelled' } });
  else if (m.id === 'p1') { const o = m.result.outcome; if (o.optionId === 'no') return out({ id: promptId, result: { stopReason: 'cancelled' } });
    tool({ sessionUpdate: 'tool_call_update', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'hi' } }] }); say(' done:' + o.optionId);
    out({ id: promptId, result: { stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } } }); }
});`;

function fakeRunner(onEvent) {
  const spec = {
    name: 'OpenCode',
    installed: () => true,
    command: [process.execPath, ['-e', FAKE_AGENT]],
    env: {},
    keep: (id) => id.startsWith('opencode/'),
    free: (id) => id.endsWith('-free'),
  };
  const events = [];
  const runner = createAgentRunner({
    specs: { opencode: spec },
    dir: path.join(os.tmpdir(), 'bolbhai-bridge-test'),
    sendEvents: async (batch) => {
      for (const ev of batch.events) {
        events.push(ev);
        onEvent?.(ev, runner);
      }
    },
  });
  return { runner, events };
}
const runCmd = { id: 'c1', action: 'agent', engine: 'opencode', model: 'opencode/a-free', effort: 'high', prompt: 'hello' };

test('AI programs: lists only their own models, runs one, and "approve" allows once, never always', async () => {
  const { runner, events } = fakeRunner((ev, r) => {
    if (ev.type === 'permission') r.handle({ action: 'agent_permission', target: 'c1', requestId: ev.requestId, approved: true });
  });
  try {
    const { engines } = await runner.handle({ action: 'models' });
    assert.deepEqual(engines[0].models, [
      { id: 'opencode/a-free', name: 'A Free', free: true },
      { id: 'opencode/b', name: 'B', free: false },
    ]);
    const result = await runner.handle(runCmd);
    assert.deepEqual(result, { ok: true, stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } });
    const text = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
    assert.equal(text, 'opencode/a-free high hello done:once');
    const ask = events.find((e) => e.type === 'permission');
    assert.equal(ask.detail, 'echo hi');
    assert.deepEqual(events.filter((e) => e.type === 'tool').map((e) => e.status), ['pending', 'in_progress', 'completed']);
    assert.equal(events.filter((e) => e.type === 'tool').at(-1).output, 'hi');
  } finally {
    runner.stop();
  }
});

test('AI programs: "deny" and "stop" both end the run without the command', async () => {
  for (const answer of [
    (ev) => ({ action: 'agent_permission', target: 'c1', requestId: ev.requestId, approved: false }),
    () => ({ action: 'agent_cancel', target: 'c1' }),
  ]) {
    const { runner, events } = fakeRunner((ev, r) => ev.type === 'permission' && r.handle(answer(ev)));
    try {
      const result = await runner.handle(runCmd);
      assert.equal(result.stopReason, 'cancelled');
      assert.ok(!events.some((e) => e.type === 'tool' && e.status === 'completed'));
    } finally {
      runner.stop();
    }
  }
});

const windows = { skip: process.platform !== 'win32' && 'Windows paths' };
const posix = { skip: process.platform === 'win32' && 'Mac and Linux paths' };

// Real file actions happen only in a folder this test makes for itself.
function ownFolder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bolbhai-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// changeablePath only looks. Never call a real move or delete on these.
test('files: Windows, drives and the main personal folders are refused', windows, () => {
  const win = process.env.SystemRoot;
  const home = os.homedir();
  const never = [
    'C:\\', 'c:/', win, `${win}.`, `${win.toLowerCase()}\\System32`, `${win}\\..\\Windows`, home, path.dirname(home), path.join(home, 'Desktop'),
    path.join(home, 'AppData'), process.env.ProgramFiles, process.env.ProgramData, 'C:\\*', 'C:\\Windows::$INDEX_ALLOCATION', 'notes.txt',
    '\\\\server\\share\\file.txt', '\\\\?\\C:\\Windows', '', undefined,
  ];
  for (const target of never) assert.throws(() => changeablePath(target), /protected|full path|not there/, String(target));
});

test('files: finds by words in any order, lists, counts, and moves without overwriting', windows, async (t) => {
  const dir = ownFolder(t);
  mkdirSync(path.join(dir, 'games', 'Old_Game 27 Ultimate'), { recursive: true });
  writeFileSync(path.join(dir, 'games', 'Old_Game 27 Ultimate', 'data.bin'), 'x'.repeat(2000));
  writeFileSync(path.join(dir, 'notes.txt'), 'hi');
  writeFileSync(path.join(dir, 'other.txt'), 'hi');

  const found = await fileAction({ op: 'find', query: '27 old game', path: dir });
  assert.deepEqual(found.items.map((i) => [path.basename(i.path), i.kind]), [['Old_Game 27 Ultimate', 'folder']]);
  assert.equal(found.complete, true);
  assert.equal((await fileAction({ op: 'find', query: 'nothing like this', path: dir })).items.length, 0);
  assert.deepEqual((await fileAction({ op: 'list', path: dir })).items.map((i) => path.basename(i.path)).sort(), ['games', 'notes.txt', 'other.txt']);
  const facts = await fileAction({ op: 'facts', path: path.join(dir, 'games') });
  assert.deepEqual([facts.kind, facts.files, facts.size, facts.complete], ['folder', 1, 2000, true]);

  await assert.rejects(fileAction({ op: 'move', path: path.join(dir, 'notes.txt'), to: path.join(dir, 'other.txt') }), /already/);
  await fileAction({ op: 'move', path: path.join(dir, 'notes.txt'), to: path.join(dir, 'renamed.txt') });
  assert.ok(existsSync(path.join(dir, 'renamed.txt')) && !existsSync(path.join(dir, 'notes.txt')));
});

test('files: delete hands over the exact path, and says so when it is still there', windows, async (t) => {
  const file = path.join(ownFolder(t), 'old game.iso');
  writeFileSync(file, 'x');
  await assert.rejects(fileAction({ op: 'delete', path: `${file}.missing` }, { recycle: assert.fail }), /not there/);
  assert.equal((await fileAction({ op: 'delete', path: file }, { recycle: async () => {} })).done, false, 'Windows is still asking');
  const done = await fileAction({ op: 'delete', path: file }, { recycle: async (p) => renameSync(p, `${p}.gone`) });
  assert.equal(done.done, true);
  assert.equal(path.basename(done.path), 'old game.iso');
});

test('takeover on a phone: a finger on the screen stops the run until a new one', async () => {
  let finger = false;
  const done = [];
  const phone = {
    screen: { width: 1080, height: 2400 },
    async screenshot() {
      return { image: 'data:image/png;base64,AA==', width: 540, height: 1200 };
    },
    async cursor() {
      return null; // a phone has no mouse pointer
    },
    touched: () => finger,
    watch: () => {
      finger = false;
    },
    async click(x, y) {
      done.push([x, y]);
    },
  };
  let takeovers = 0;
  const run = createRunner(phone, () => takeovers++);
  const first = await run({ action: 'click', x: 500, y: 500, runId: 'a' });
  assert.equal(first.cursor, null);
  finger = true; // the user touches the phone while the model thinks
  await assert.rejects(run({ action: 'click', x: 100, y: 100, runId: 'a' }), /took over/);
  assert.equal(takeovers, 1);
  await run({ action: 'click', x: 1000, y: 1000, runId: 'b' });
  assert.deepEqual(done, [[540, 1200], [1079, 2399]]);
});

test('key names mean the same on every system', () => {
  assert.equal(xdoKeys('ctrl+l'), 'ctrl+l');
  assert.equal(xdoKeys('Enter'), 'Return');
  assert.equal(xdoKeys('win+d'), 'super+d');
  assert.equal(xdoKeys('ctrl+shift+/'), 'ctrl+shift+slash');
  assert.equal(xdoKeys('pagedown'), 'Next');
  assert.deepEqual(macKey('cmd+a'), { code: 0, using: ['command down'] });
  assert.deepEqual(macKey('shift+enter'), { code: 36, using: ['shift down'] });
  assert.deepEqual(macKey('esc'), { code: 53, using: [] });
  assert.deepEqual(androidKeys('back'), [4]);
  assert.deepEqual(androidKeys('ctrl+a'), [113, 29]);
  assert.deepEqual(androidKeys('enter'), [66]);
  for (const keys of [xdoKeys, macKey, androidKeys]) assert.throws(() => keys('ctrl+banana'), /Unknown key/);
  assert.throws(() => androidKeys('power'), /Unknown key/);
});

test('text for a phone is quoted for its shell, and only what it can type', () => {
  assert.deepEqual(adbText("it's $HOME; rm -rf /"), ["'it'\\''s%s$HOME;%srm%s-rf%s/'"]);
  assert.deepEqual(adbText('one\ntwo'), ["'one'", null, "'two'"]);
  assert.throws(() => adbText('₹500'), /only type/);
});

test('an app is found by its name, never a random one', () => {
  const apps = ['com.android.chrome/.Main', 'com.google.android.youtube/.Home', 'com.android.settings/.Settings', 'com.whatsapp/.Main', 'com.google.android.gm/.Mail'];
  assert.equal(pickApp('Chrome', apps), 'com.android.chrome/.Main');
  assert.equal(pickApp('youtube', apps), 'com.google.android.youtube/.Home');
  assert.equal(pickApp('WhatsApp', apps), 'com.whatsapp/.Main');
  assert.equal(pickApp('gmail', apps), 'com.google.android.gm/.Mail');
  assert.equal(pickApp('android', apps), null);
  assert.equal(pickApp('banking', apps), null);
});

test('Windows: an app opens by the name of its shortcut when Windows does not know the name itself', async () => {
  const menu = ['VALORANT\tgame', 'Uninstall VALORANT\tnever', 'Riot Client\triot', 'WordPad\tpad', 'Word\tword', 'Visual Studio Code\tcode', 'WhatsApp\tchat'];
  const apps = menu.map((l) => ({ name: l.split('\t')[0], id: l.split('\t')[1] }));
  const id = (name) => matchApp(name, apps)?.id;
  assert.deepEqual(['valorant', 'Riot', 'word', 'whats app', 'vs code', 'code', 'uninstall valorant', '...'].map(id), ['game', 'riot', 'word', 'chat', undefined, 'code', undefined, undefined]);
  const opened = [];
  const native = { async call(line) {
    if (line === 'apps') return Buffer.from(menu.join('\n')).toString('base64');
    const target = Buffer.from(line.split(' ')[1], 'base64').toString();
    if (!['notepad', 'game'].includes(target)) throw new Error('The system cannot find the file specified');
    opened.push(target);
    return '1 1';
  } };
  const pc = windowsBackend(native, { width: 100, height: 100 });
  await pc.open('valorant');
  await pc.open('notepad');
  assert.deepEqual(opened, ['game', 'notepad']);
  await assert.rejects(pc.open('no such thing'), /no app called/);
});

test('Windows: a helper that stops or hangs costs one step, not the connection', async () => {
  let started = 0;
  const native = steadyNative((onExit) => {
    const mine = ++started;
    const kill = () => onExit();
    return { ready: Promise.resolve(), kill, async call(cmd) {
      if (cmd === 'crash') { kill(); throw new Error('Native helper stopped.'); }
      return cmd === 'hang' ? new Promise(() => {}) : `${cmd} by ${mine}`;
    } };
  }, 30);
  assert.equal(await native.call('pos'), 'pos by 1');
  await assert.rejects(native.call('crash'), /stopped/);
  assert.equal(await native.call('pos'), 'pos by 2');
  await assert.rejects(native.call('hang'), /did not react in time/);
  assert.equal(await native.call('pos'), 'pos by 3');
});

test('a phone screen is shrunk and packed as a PNG', () => {
  // 4x2 pixels: left half red, right half blue. Android 9+ puts a 16 byte header before the pixels.
  const raw = Buffer.alloc(16 + 4 * 2 * 4);
  raw.writeUInt32LE(4, 0);
  raw.writeUInt32LE(2, 4);
  raw.writeUInt32LE(1, 8);
  for (let y = 0; y < 2; y += 1) for (let x = 0; x < 4; x += 1) raw.set(x < 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], 16 + (y * 4 + x) * 4);
  const out = shrinkRaw(raw, 2);
  assert.deepEqual([out.screen, out.width, out.height], [{ width: 4, height: 2 }, 2, 1]);
  const whole = png(out.rgb, 2, { left: 0, right: 2, top: 0, bottom: 1 });
  assert.equal(whole.subarray(1, 4).toString(), 'PNG');
  assert.deepEqual([whole.readUInt32BE(16), whole.readUInt32BE(20)], [2, 1]);
  assert.equal(whole.readUInt32BE(whole.length - 4), 0xae426082, 'the checksum that every PNG ends with');
  assert.deepEqual(pixels(whole), [0, 255, 0, 0, 0, 0, 255]); // filter byte, red, blue
  assert.deepEqual(pixels(png(out.rgb, 2, { left: 1, right: 2, top: 0, bottom: 1 })), [0, 0, 0, 255], 'only the right half');
});

function pixels(file) {
  const idat = file.indexOf('IDAT');
  return [...inflateSync(file.subarray(idat + 4, idat + 4 + file.readUInt32BE(idat - 4)))];
}

test('changes far apart become separate boxes, and nothing outside them has changed', () => {
  const before = Buffer.alloc(100 * 200 * 3);
  const now = Buffer.from(before);
  assert.deepEqual(changedBoxes(before, now, 100), []);
  now[(5 * 100 + 10) * 3 + 2] = 1; // one colour of the pixel 10,5
  now[(20 * 100 + 40) * 3] = 9; // 40,20: close by, so the same box
  now[(199 * 100 + 99) * 3] = 9; // the last pixel
  assert.deepEqual(changedBoxes(before, now, 100), [
    { left: 10, right: 41, top: 5, bottom: 21 },
    { left: 99, right: 100, top: 199, bottom: 200 },
  ]);
});

test('the user\'s own remote control gets only changes, and a whole picture whenever its last one is not the newest', async () => {
  const asked = [];
  let next = { image: 'whole' };
  const view = createView(async (changes) => {
    asked.push(changes);
    return { ...next, width: 4, height: 2 };
  });
  const first = await view('');
  assert.deepEqual([first.image, first.width], ['whole', 4]);
  next = { parts: [] };
  const same = await view(first.tag);
  assert.equal(same.tag, first.tag, 'nothing changed, so it is still the same picture');
  next = { parts: [{ image: 'bit', x: 1, y: 0 }] };
  const changed = await view(first.tag);
  assert.notEqual(changed.tag, first.tag);
  next = { image: 'whole' };
  await view(first.tag); // another phone, or an answer that got lost
  await view(undefined); // an older server does not say what the viewer has
  assert.deepEqual(asked, [false, true, true, false, false]);
});

test('the AI always gets whole screenshots; only your own control gets parts', async () => {
  const native = { async call(line) {
    if (line === 'pos') return '1 1';
    if (line === 'shot 1280') return '1280 800 WHOLE';
    return line === 'view 1280 0' ? '1280 800 full FULL' : '1280 800 parts 3,7,BIT 0,90,BOB';
  } };
  const run = createRunner(windowsBackend(native, { width: 1280, height: 800 }), () => {});
  assert.match((await run({ action: 'screenshot', runId: 'ai', have: 'x' })).image, /WHOLE$/);
  const first = await run({ action: 'screenshot', remote: true });
  assert.match(first.image, /FULL$/);
  const next = await run({ action: 'screenshot', remote: true, have: first.tag });
  assert.equal(next.image, undefined);
  assert.deepEqual(next.parts, [{ image: 'data:image/jpeg;base64,BIT', x: 3, y: 7 }, { image: 'data:image/jpeg;base64,BOB', x: 0, y: 90 }]);
});

test('files on Mac and Linux: the system and your main folders are refused', posix, () => {
  const home = os.homedir();
  for (const target of ['/', '/etc', '/usr/bin', '/bin/../etc/passwd', home, path.dirname(home), path.join(home, 'Desktop'), 'notes.txt', '', undefined]) {
    assert.throws(() => changeablePath(target), /protected|full path|not there/, String(target));
  }
});

test('Linux: installed tools are found without the program "which", which not every system has', posix, async (t) => {
  const { PATH, XDG_SESSION_TYPE } = process.env;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bolbhai-path-'));
  t.after(() => {
    process.env.PATH = PATH;
    if (XDG_SESSION_TYPE) process.env.XDG_SESSION_TYPE = XDG_SESSION_TYPE;
    rmSync(dir, { recursive: true, force: true });
  });
  delete process.env.XDG_SESSION_TYPE;
  process.env.PATH = dir;
  const start = () => linuxBackend(async () => '1920 1080\n');
  writeFileSync(path.join(dir, 'xdotool'), '', { mode: 0o755 });
  await assert.rejects(start, /Install two tools first/, 'one of the two is still missing');
  writeFileSync(path.join(dir, 'import'), '', { mode: 0o755 });
  assert.deepEqual((await start()).screen, { width: 1920, height: 1080 });
});

test('while the user controls a device from BolBhai, the AI waits; looking changes nothing', async () => {
  const native = fakeNative();
  const run = createRunner(windowsBackend(native, { width: 1000, height: 1000 }), () => {});
  await run({ action: 'click', x: 200, y: 200, runId: 'ai' });
  await run({ action: 'screenshot', remote: true });
  await run({ action: 'click', x: 210, y: 200, runId: 'ai' });
  await run({ action: 'click', x: 900, y: 900, remote: true });
  await run({ action: 'key', keys: 'enter', remote: true });
  await assert.rejects(run({ action: 'key', keys: 'enter', runId: 'next', fresh: true }), /controlling this device/);
});

test('Linux: letters the keyboard lacks get the time that slow apps need', () => {
  const type = (delay, text) => ['type', '--delay', delay, '--', text];
  assert.deepEqual(xdoTyping('hi ₹5'), [type('12', 'hi '), type('100', '₹'), type('12', '5')]);
  assert.throws(() => xdoTyping('न'.repeat(301)), /300 letters/);
});

test('Mac: text its keyboard cannot type is pasted, and text is never part of the script', async () => {
  const calls = [];
  const mac = await macBackend(async (file, args) => {
    calls.push(args);
    return '1440 900';
  });
  for (const [text, how] of [['say "hi"', /keystroke \(item 1 of argv\)/], ['₹" & quit', /set the clipboard to \(item 1 of argv\)/]]) {
    await mac.type(text);
    const args = calls.at(-1);
    assert.equal(args.at(-1), text);
    assert.match(args.slice(0, -1).join('\n'), how);
    assert.ok(!args.slice(0, -1).join('\n').includes(text));
  }
});
