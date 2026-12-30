import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { inflateSync } from 'node:zlib';
import { androidBackend, androidKeys, adbText, changedBoxes, createRunner, createView, patchChanged, png, shrinkRaw, keysToVk, linuxBackend, macBackend, macKey, markLines, isInFront, matchApp, parseControlsTsv, parseInstalledAppsTsv, pickApp, steadyNative, windowsBackend, xdoKeys, xdoTyping,
  changeablePath, connectionStore, isPrivateHostIp, isSafeOpenTarget, createAgentRunner, createTalk, eventQueue, fileAction, pickLevel, VERSION } from './bolbhai-bridge.mjs';
import { runLiveChecks } from './live-check.mjs';

test('an old command that the server refuses leaves the good saved connection alone', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bb-link-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'bridge.json');
  const token = () => JSON.parse(readFileSync(file, 'utf8')).token;
  const good = connectionStore(file, { server: 'https://a.example', token: 'good' });
  good.keep();
  assert.equal(connectionStore(file, { server: 'https://a.example', token: 'old' }).forget(), false);
  assert.equal(token(), 'good');
  connectionStore(file, { server: 'https://a.example', token: 'newer' }).keep();
  good.keep(); // it reconnects after a network problem: the newer one stays saved
  assert.equal(token(), 'newer');
  assert.equal(connectionStore(file, { server: 'https://a.example', token: 'newer' }).forget(), true);
  assert.equal(existsSync(file), false);
});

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
  assert.ok(isSafeOpenTarget('Notepad++'));
  assert.ok(isSafeOpenTarget('ইউটিউব'), 'the name of an app can be in any script');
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
  const run = createRunner(windowsBackend(native, { width: 1000, height: 1000 }), () => takeovers++, 0);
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
  const run = createRunner(windowsBackend(native, { width: 1000, height: 1000 }), () => takeovers++, 0);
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

// Real file actions happen only in a folder this test makes for itself.
function ownFolder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bolbhai-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// changeablePath only looks. Never call a real move or delete on these.
test('files: Windows, drives and the main personal folders are refused', () => {
  const winSys = {
    platform: 'win32',
    home: 'C:\\Users\\Asha',
    env: { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramData: 'C:\\ProgramData' },
    exists: () => true,
    realpath: (p) => path.win32.resolve(p).replace(/[. ]+(?=\\|$)/g, ''),
  };
  const neverProtected = [
    'C:\\', 'c:/', 'C:\\Windows', 'C:\\Windows.', 'c:\\windows\\System32', 'C:\\Windows\\..\\Windows',
    'C:\\Users\\Asha', 'C:\\Users', 'C:\\Users\\Asha\\Desktop', 'C:\\Users\\Asha\\AppData',
    'C:\\Program Files', 'C:\\ProgramData',
  ];
  for (const target of neverProtected) assert.throws(() => changeablePath(target, winSys), /protected/, String(target));
  for (const bad of ['C:\\*', 'C:\\Windows::$INDEX_ALLOCATION', 'notes.txt', '\\\\server\\share\\file.txt', '\\\\?\\C:\\Windows', '', undefined]) {
    assert.throws(() => changeablePath(bad, winSys), /full path/, String(bad));
  }
  assert.equal(changeablePath('C:\\Users\\Asha\\Desktop\\notes.txt', winSys), 'C:\\Users\\Asha\\Desktop\\notes.txt');

  if (process.platform === 'win32') {
    const win = process.env.SystemRoot || 'C:\\Windows';
    const home = os.homedir();
    for (const live of ['C:\\', win, home, path.dirname(home), path.join(home, 'Desktop'), 'notes.txt', '', undefined]) {
      assert.throws(() => changeablePath(live), /protected|full path|not there/, String(live));
    }
  }
});

test('files: finds by words in any order, lists, counts, and moves without overwriting', async (t) => {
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

  const sysProtected = process.platform === 'win32' ? (process.env.SystemRoot || 'C:\\Windows') : '/etc';
  const progProtected = process.platform === 'win32' ? (process.env.ProgramFiles || 'C:\\Program Files') : '/usr';
  await assert.rejects(fileAction({ op: 'move', path: path.join(dir, 'notes.txt'), to: path.join(dir, 'other.txt') }), /already/);
  await assert.rejects(fileAction({ op: 'move', path: path.join(dir, 'notes.txt'), to: path.join(sysProtected, 'evil.txt') }), /protected/);
  await assert.rejects(fileAction({ op: 'facts', path: path.join(dir, 'notes.txt'), change: true, to: path.join(progProtected, 'evil.txt') }), /protected/);
  const moveFacts = await fileAction({ op: 'facts', path: path.join(dir, 'notes.txt'), change: true, to: path.join(dir, 'games', '..', 'renamed.txt') });
  assert.equal(path.basename(moveFacts.to), 'renamed.txt');
  assert.ok(!moveFacts.to.includes('..'));
  const progChild = process.platform === 'win32' ? path.join(progProtected, 'Common Files') : '/usr/bin';
  if (existsSync(progChild)) {
    await assert.rejects(fileAction({ op: 'facts', path: progChild, change: true }), /protected/);
  }
  await fileAction({ op: 'move', path: path.join(dir, 'notes.txt'), to: path.join(dir, 'renamed.txt') });
  assert.ok(existsSync(path.join(dir, 'renamed.txt')) && !existsSync(path.join(dir, 'notes.txt')));
});

test('files: delete hands over the exact path, and says so when it is still there', async (t) => {
  const file = path.join(ownFolder(t), 'old game.iso');
  writeFileSync(file, 'x');
  await assert.rejects(fileAction({ op: 'delete', path: `${file}.missing` }, { recycle: assert.fail }), /not there/);
  assert.equal((await fileAction({ op: 'delete', path: file }, { recycle: async () => {} })).done, false, 'Windows is still asking');
  const done = await fileAction({ op: 'delete', path: file }, { recycle: async (p) => renameSync(p, `${p}.gone`) });
  assert.equal(done.done, true);
  assert.equal(path.basename(done.path), 'old game.iso');
});

test('files: a document from the web lands in Downloads under a free name, and nothing but documents does', async (t) => {
  const downloads = ownFolder(t);
  const web = http.createServer((req, res) => res.end(req.url === '/page' ? '<html>Are you a person?</html>' : req.url === '/setup' ? 'MZ program' : '%PDF-1.7 hello'));
  await new Promise((ready) => web.listen(0, '127.0.0.1', ready));
  t.after(() => web.close());
  const save = (page, name) => fileAction({ op: 'download', url: `http://127.0.0.1:${web.address().port}/${page}`, name }, { downloads, allowLocal: true });

  await assert.rejects(fileAction({ op: 'download', url: `http://127.0.0.1:${web.address().port}/book`, name: 'book.pdf' }, { downloads }), /blocked/);
  assert.equal(path.basename((await save('book', 'Class 10: Science.pdf')).path), 'Class 10  Science.pdf');
  assert.equal(path.basename((await save('book', 'Class 10: Science.pdf')).path), 'Class 10  Science (1).pdf', 'the first one is not overwritten');
  assert.equal(path.basename((await save('book', '..\\..\\Startup\\run.bat')).path), 'Startup run.bat.pdf', 'only ever a document in this folder');
  await assert.rejects(save('page', 'book.pdf'), /not a document/);
  await assert.rejects(save('setup', 'book.pdf'), /not a document/);
  await assert.rejects(save('setup', 'setup.exe'), /not a document/);
  assert.equal((await fileAction({ op: 'list', path: downloads })).items.length, 3);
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
  assert.deepEqual(['valorant', 'Riot', 'word', 'whats app', 'vs code', 'code', 'uninstall valorant', '...'].map(id), ['game', 'riot', 'word', 'chat', 'code', 'code', undefined, undefined]);
  const more = ['Chrome Remote Desktop', 'Google Chrome', 'WordPad', 'Microsoft Word', 'Drive', 'Google Drive'].map((name) => ({ name, id: name }));
  assert.deepEqual(['chrome', 'word', 'drive', 'google drive'].map((name) => matchApp(name, more).name), ['Google Chrome', 'Microsoft Word', 'Drive', 'Google Drive'], 'people leave out who made it');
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

test('Windows: a relative of the app that was asked for is not opened, only named', async () => {
  const names = ['YouTube Music', 'OBS Studio', 'VLC media player', 'Telegram Desktop', 'Adobe Photoshop 2025', 'Epic Games Launcher', 'Python 3.12 (64-bit)', 'Calculator', 'Visual Studio Code'];
  const apps = names.map((name) => ({ name, id: name }));
  const of = (name) => matchApp(name, apps)?.name;
  assert.deepEqual(['obs', 'vlc', 'telegram', 'photoshop', 'epic games', 'python', 'calc', 'youtube music'].map(of), ['OBS Studio', 'VLC media player', 'Telegram Desktop', 'Adobe Photoshop 2025', 'Epic Games Launcher', 'Python 3.12 (64-bit)', 'Calculator', 'YouTube Music']);
  assert.deepEqual(['youtube', 'youtube app', 'visual studio'].map(of), [undefined, undefined, undefined]);
  const opened = [];
  const native = { async call(line) {
    if (line === 'apps') return Buffer.from(names.map((n) => `${n}\t${n}`).join('\n')).toString('base64');
    if (line.startsWith('open ')) { opened.push(Buffer.from(line.slice(5), 'base64').toString()); throw new Error('The system cannot find the file specified'); }
    return '';
  } };
  await assert.rejects(windowsBackend(native, { width: 100, height: 100 }).open('youtube app'), /no app called "youtube app".*near: YouTube Music\./);
  assert.ok(!opened.includes('YouTube Music'), opened.join());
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

test('files on Mac and Linux: the system and your main folders are refused', () => {
  const linuxSys = {
    platform: 'linux',
    home: '/home/asha',
    tmpdir: '/tmp',
    exists: () => true,
    realpath: (p) => path.posix.resolve(p),
  };
  for (const target of ['/', '/etc', '/usr/bin', '/bin/../etc/passwd', '/home/asha', '/home', '/home/asha/Desktop', '/home/asha/.ssh']) {
    assert.throws(() => changeablePath(target, linuxSys), /protected/, String(target));
  }
  for (const bad of ['notes.txt', '', undefined]) {
    assert.throws(() => changeablePath(bad, linuxSys), /full path/, String(bad));
  }
  assert.equal(changeablePath('/home/asha/Desktop/report.pdf', linuxSys), '/home/asha/Desktop/report.pdf');

  // macOS: /System, /Applications, ~/Library and /private/etc are protected, while /private/tmp scratch files stay changeable.
  const macSys = {
    platform: 'darwin',
    home: '/Users/asha',
    tmpdir: '/private/tmp',
    exists: () => true,
    realpath: (p) => path.posix.resolve(p),
  };
  for (const target of ['/', '/System', '/Applications', '/private/etc/hosts', '/Users/asha', '/Users', '/Users/asha/Library']) {
    assert.throws(() => changeablePath(target, macSys), /protected/, String(target));
  }
  assert.equal(changeablePath('/private/tmp/scratch.txt', macSys), '/private/tmp/scratch.txt');

  if (process.platform !== 'win32') {
    const home = os.homedir();
    for (const live of ['/', '/etc', '/usr/bin', home, path.dirname(home), path.join(home, 'Desktop'), 'notes.txt', '', undefined]) {
      assert.throws(() => changeablePath(live), /protected|full path|not there/, String(live));
    }
  }
});

test('Linux: installed tools are found without the program "which", which not every system has', async (t) => {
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
  await assert.rejects(start, /Install two tools first/, 'import and convert/magick are still missing');
  writeFileSync(path.join(dir, 'import'), '', { mode: 0o755 });
  await assert.rejects(start, /Install two tools first/, 'ImageMagick converter (convert or magick) is still missing');
  writeFileSync(path.join(dir, 'convert'), '', { mode: 0o755 });
  assert.deepEqual((await start()).screen, { width: 1920, height: 1080 });
  // ImageMagick 7 systems ship `magick` instead of `convert`.
  rmSync(path.join(dir, 'convert'));
  writeFileSync(path.join(dir, 'magick'), '', { mode: 0o755 });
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

/** A PC that writes down what it is asked to do. `changedAt` is a place that looks different from the last picture. */
function livePc(changedAt = '', patience = 0) {
  const log = [];
  const state = { cursor: [0, 0], log, changedAt, typed: null, idle: [0], hits: [] };
  const native = { async call(line) {
    const [op, ...rest] = line.split(' ');
    if (op === 'pos') return state.cursor.join(' ');
    if (op === 'focus' || op === 'icons') return '';
    if (op === 'hit') return Buffer.from(state.hits.shift() || '').toString('base64');
    if (op === 'findui') return Buffer.from('Button\tSave\t400\t300\t80\t30\n').toString('base64');
    if (op === 'controls') return Buffer.from('Slider\tVolume\t700\t840\t200\t20\t45%\n').toString('base64');
    if (op === 'idle') return String(state.idle.length > 1 ? state.idle.shift() : state.idle[0]);
    if (op === 'still') return rest.join(',') === state.changedAt ? '0' : '1';
    if (op === 'view' && state.blind) throw new Error('The screen is locked.');
    if (op === 'view') return '1280 800 full PICTURE';
    if (op === 'type') state.typed?.();
    log.push(op === 'type' || op === 'say' ? `${op} ${Buffer.from(rest[0], 'base64')}` : line);
    if (op === 'click' || op === 'move') state.cursor = [Number(rest[0]), Number(rest[1])];
    if (op === 'drag') state.cursor = [Number(rest[2]), Number(rest[3])];
    return state.cursor.join(' ');
  } };
  let takeovers = 0;
  const run = createRunner(windowsBackend(native, { width: 1000, height: 1000, monitors: 1 }), () => (takeovers += 1), patience);
  return { state, log, run, takeovers: () => takeovers };
}

test('live talk: several steps run in order and end with one picture; the last one waits until the screen is quiet', async () => {
  const { log, run } = livePc();
  const steps = [{ action: 'click', x: 100, y: 200, label: 'the name field' }, { action: 'type', text: 'Asha' }, { action: 'drag', x: 10, y: 20, toX: 30, toY: 40 }];
  const seen = await run({ id: 'a', steps, pace: 'fast', runId: 'talk' });
  assert.deepEqual([seen.ok, seen.done, seen.error], [true, 3, '']);
  assert.match(seen.image, /PICTURE$/);
  assert.ok(seen.tag, 'the next picture needs only what changed since this one');
  assert.deepEqual(log, ['say BolBhai: the name field', 'click 100 200 left 1 0', 'type Asha', 'mark', 'drag 10 20 30 40 0', 'quiet 540']);
});

test('live talk: a step that does not work ends the rest, and the picture still comes', async () => {
  const { log, run } = livePc();
  const seen = await run({ id: 'a', steps: [{ action: 'key', keys: 'ctrl+banana' }, { action: 'click', x: 1, y: 1 }], runId: 'talk' });
  assert.deepEqual([seen.ok, seen.done], [true, 0]);
  assert.match(seen.error, /Unknown key/);
  assert.match(seen.image, /PICTURE$/);
  assert.ok(!log.some((l) => l.startsWith('click')));
});

test('live talk: "stop" ends a long text in the middle, and nothing after it happens', async () => {
  const { state, log, run } = livePc();
  state.typed = () => run.takeBack('a');
  const seen = await run({ id: 'a', steps: [{ action: 'type', text: 'x'.repeat(300) }, { action: 'key', keys: 'enter' }], runId: 'talk' });
  assert.deepEqual([seen.done, seen.error], [0, 'Stopped.']);
  assert.deepEqual(log.map((l) => [l.slice(0, 4), l.length]), [['type', 125]], 'one part of the text, no Enter');
});

test('live talk: a click where the screen has changed since the picture is held back once', async () => {
  const { log, run } = livePc('500,500');
  const click = { steps: [{ action: 'click', x: 500, y: 500 }], runId: 'talk' };
  const first = await run({ id: 'a', ...click });
  assert.match(first.error, /changed at that place/);
  assert.equal(log.length, 0);
  assert.equal((await run({ id: 'b', ...click })).done, 1, 'the same click again is meant, as on a playing video');
});

test('live talk: the user takes the mouse between two steps', async () => {
  const { state, log, run, takeovers } = livePc();
  const steps = [{ action: 'click', x: 100, y: 100 }, { action: 'type', text: 'a' }, { action: 'click', x: 200, y: 200 }];
  const first = await run({ id: 'a', steps: [...steps, { action: 'wait', ms: 200 }], runId: 'talk' });
  assert.equal(first.error, '', 'the moves of its own clicks are no takeover');
  state.cursor = [10, 10];
  const next = await run({ id: 'b', steps, runId: 'talk' });
  assert.match(next.error, /took over/);
  assert.equal(takeovers(), 1);
  assert.equal(log.filter((l) => l.startsWith('click')).length, 2);
});

test('the user takes the mouse during a long text: the rest is not typed, and no Enter follows', async () => {
  const long = { action: 'type', text: 'x'.repeat(600) };
  for (const cmd of [{ steps: [long, { action: 'key', keys: 'enter' }] }, long]) {
    const { state, log, run, takeovers } = livePc();
    let parts = 0;
    state.typed = () => {
      parts += 1;
      if (parts === 2) state.cursor = [700, 700];
    };
    const error = await run({ id: 'a', runId: 'talk', ...cmd }).then((seen) => seen.error, (err) => err.message);
    assert.match(error, /took over/);
    assert.deepEqual([parts, takeovers(), log.filter((l) => l.startsWith('key')).length], [2, 1, 0]);
  }
});

test('the user uses the mouse for a moment: the step is left out, and after a new look the task goes on', async () => {
  const click = (id, x) => ({ id, action: 'click', x, y: x, runId: 'talk' });
  const { state, log, run, takeovers } = livePc('', 5000);
  await run(click('a', 100));
  state.cursor = [700, 700];
  state.idle = [0, 900, 3100]; // still busy, still busy, done
  await assert.rejects(run(click('b', 200)), /is done now.*Look at the screen again/);
  assert.deepEqual(log.filter((l) => l.startsWith('click')).length, 1, 'the step was planned for a screen that may be gone');
  assert.ok(log.some((l) => l.startsWith('say') && l.includes('Esc twice')), 'the user is told how to stop it');
  await run(click('c', 300));
  assert.equal(takeovers(), 0);
  assert.deepEqual(state.cursor, [300, 300]);
});

test('while BolBhai waits for the user, Esc twice, Stop and a user who goes on all end the task', async () => {
  const click = { id: 'b', steps: [{ action: 'click', x: 200, y: 200 }], runId: 'talk' };
  for (const [patience, end, error, told] of [
    [5000, (run) => run.stop(), /took over/, 0], // Esc twice has told BolBhai already
    [5000, (run) => run.takeBack('b'), /^Stopped/, 0],
    [300, () => {}, /took over/, 1],
  ]) {
    const { state, log, run, takeovers } = livePc('', patience);
    await run({ id: 'a', action: 'click', x: 100, y: 100, runId: 'talk' });
    state.cursor = [700, 700];
    setTimeout(() => end(run), 50);
    assert.match((await run(click)).error, error);
    assert.equal(takeovers(), told);
    assert.equal(log.filter((l) => l.startsWith('click')).length, 1);
  }
});

test('Esc twice ends the steps on this computer itself, also when BolBhai cannot be reached', async () => {
  const { state, log, run } = livePc();
  state.typed = () => run.stop();
  const seen = await run({ id: 'a', steps: [{ action: 'type', text: 'x'.repeat(300) }, { action: 'key', keys: 'enter' }], runId: 'talk' });
  assert.match(seen.error, /took over/);
  assert.equal(log.length, 1, 'one part of the text, no Enter');
  assert.equal((await run({ id: 'b', steps: [{ action: 'click', x: 1, y: 1 }], runId: 'next' })).done, 1, 'the next order works again');
});

test('live talk: without a picture at the end, it still says what was done', async () => {
  const { state, run } = livePc();
  state.blind = true;
  const seen = await run({ id: 'a', steps: [{ action: 'click', x: 1, y: 1 }], runId: 'talk' });
  assert.equal(seen.done, 1);
  assert.match(seen.error, /locked/);
});

test('marks for the real screen: in its pixels, with text that cannot break the lines', () => {
  const marks = [{ kind: 'box', x: 100, y: 500, width: 50, height: 100, label: 'one\ttwo\nthree', color: 'mint' }, { kind: 'arrow', x: 0, y: 0, toX: 1000, toY: 1000 }, { kind: 'nonsense', x: 1, y: 1, label: 'note' }];
  const lines = markLines(marks, { width: 2000, height: 1000 }).split('\n').map((l) => l.split('\t'));
  assert.deepEqual(lines[0], ['box', '200', '500', '100', '100', '200', '500', '1', '#6fdc98', 'one two three']);
  assert.deepEqual(lines[1].slice(0, 7), ['arrow', '0', '0', '0', '0', '2000', '1000']);
  assert.deepEqual([lines[2][0], lines[2][9]], ['text', 'note']);
});

test('patchChanged: a mostly changed place counts, a quiet or barely changed one does not', () => {
  const w = 100;
  const h = 60;
  const blank = (fill = 0) => Buffer.alloc(w * h * 3, fill);
  assert.equal(patchChanged(blank(), blank(), w, h, 50, 30), false);
  assert.equal(patchChanged(blank(), blank(255), w, h, 50, 30), true);
  const spot = blank();
  for (let y = 25; y < 35; y += 1) for (let x = 45; x < 55; x += 1) spot.fill(255, (y * w + x) * 3, (y * w + x) * 3 + 3);
  assert.equal(patchChanged(blank(), spot, w, h, 50, 30), false, 'a small change inside the patch is not most of it');
  assert.equal(patchChanged(null, blank(), w, h, 50, 30), true, 'unknown compares as changed');
  assert.equal(patchChanged(blank(), Buffer.alloc(10), w, h, 50, 30), true, 'a different size compares as changed');
});

test('Linux: still() compares the place with the last View, like Windows', async (t) => {
  const { PATH, XDG_SESSION_TYPE } = process.env;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bolbhai-still-'));
  t.after(() => {
    process.env.PATH = PATH;
    if (XDG_SESSION_TYPE) process.env.XDG_SESSION_TYPE = XDG_SESSION_TYPE;
    rmSync(dir, { recursive: true, force: true });
  });
  delete process.env.XDG_SESSION_TYPE;
  process.env.PATH = dir;
  writeFileSync(path.join(dir, 'xdotool'), '', { mode: 0o755 });
  writeFileSync(path.join(dir, 'import'), '', { mode: 0o755 });
  writeFileSync(path.join(dir, 'convert'), '', { mode: 0o755 });
  const state = { fill: 0 };
  const rgb = () => Buffer.alloc(1280 * 800 * 3, state.fill);
  const backend = await linuxBackend(async (file) => {
    if (file === 'xdotool') return '1920 1080\n';
    if (file === 'import') return rgb();
    if (file === 'convert') return Buffer.from('/9j/');
    return '';
  });
  assert.equal(await backend.still(960, 540), true, 'no View yet, so nothing to compare with');
  await backend.view('');
  assert.equal(await backend.still(960, 540), true, 'the place looks the same');
  state.fill = 255;
  assert.equal(await backend.still(960, 540), false, 'the whole screen changed at that place');
});

test('parseControlsTsv sorts in reading order, clamps coords, numbers controls, and skips password roles', () => {
  const raw = [
    'Button\tSubmit\t500\t200\t120\t40',
    'Edit\tSearch\t100\t50\t300\t30',
    'Button\tCancel\t300\t205\t100\t40',
    'PasswordBox\tSecret\t100\t100\t200\t30',
    'Button\tBad\x07Label\t-10\t1200\t0\t2000',
  ].join('\n');
  const parsed = parseControlsTsv(raw);
  assert.equal(parsed.length, 4);
  assert.deepEqual(
    parsed.map((c) => [c.n, c.role, c.name, c.x, c.y]),
    [
      [1, 'Edit', 'Search', 100, 50],
      [2, 'Button', 'Cancel', 300, 205],
      [3, 'Button', 'Submit', 500, 200],
      [4, 'Button', 'Bad Label', 0, 1000],
    ],
  );
  assert.equal(parsed[3].w, 1);
  assert.equal(parsed[3].h, 1000);
});

test('Windows runner supports controls, clear_marks, and frontmostApp propagation on screenshots', async () => {
  const calls = [];
  const tsv = Buffer.from('Button\tSave\t400\t300\t80\t30\n', 'utf8').toString('base64');
  const native = {
    async call(line) {
      calls.push(line);
      if (line === 'pos') return '100 100';
      if (line === 'focus') return 'WindowsTerminal';
      if (line === 'controls') return tsv;
      if (line === 'clear') return '';
      if (line.startsWith('shot')) return '1280 800 /9j/';
      return '100 100';
    },
  };
  const run = createRunner(windowsBackend(native, { width: 1000, height: 1000 }), () => {}, 0);
  const shot = await run({ action: 'screenshot', runId: 'r1' });
  assert.equal(shot.frontmostApp, 'WindowsTerminal');
  const ctrl = await run({ action: 'controls', runId: 'r1' });
  assert.equal(ctrl.ok, true);
  assert.equal(ctrl.frontmostApp, 'WindowsTerminal');
  assert.deepEqual(ctrl.controls, [{ n: 1, role: 'Button', name: 'Save', x: 400, y: 300, w: 80, h: 30 }]);
  const clr = await run({ action: 'clear_marks', runId: 'r1' });
  assert.deepEqual(clr, { ok: true });
  assert.ok(calls.includes('clear'));
});

test('parseInstalledAppsTsv parses registry entries cleanly and Windows runner supports find_ui and installed_apps without misidentifying apps', async () => {
  const appsRaw = [
    'Grok Bot\txAI\t1.4.2\tHKCU',
    'Google Chrome\tGoogle LLC\t131.0\tHKLM',
  ].join('\n');
  const parsedApps = parseInstalledAppsTsv(appsRaw);
  assert.equal(parsedApps.length, 2);
  assert.deepEqual(parsedApps[0], {
    name: 'Grok Bot',
    publisher: 'xAI',
    version: '1.4.2',
    source: 'HKCU',
  });
  assert.deepEqual(parseInstalledAppsTsv(appsRaw, 'grokbot').map((a) => a.name), ['Grok Bot']);
  assert.deepEqual(parseInstalledAppsTsv(appsRaw, 'grok bot app').map((a) => a.name), ['Grok Bot']);
  assert.deepEqual(parseInstalledAppsTsv(appsRaw, 'SomeMissingProgram'), []);

  const findTsv = Buffer.from('DataItem\tGrok Bot\t200\t420\t360\t24\n', 'utf8').toString('base64');
  const appTsv = Buffer.from('Grok Bot\txAI\t1.4.2\tHKCU\n', 'utf8').toString('base64');
  const native = {
    async call(line) {
      if (line === 'pos') return '100 100';
      if (line === 'focus') return 'explorer';
      if (line.startsWith('findui ')) {
        const q = Buffer.from(line.slice(7), 'base64').toString('utf8');
        return q.toLowerCase().includes('grok') ? findTsv : '';
      }
      if (line.startsWith('installed_apps')) {
        const q = line.length > 15 ? Buffer.from(line.slice(15), 'base64').toString('utf8') : '';
        return q.toLowerCase().includes('grok') ? appTsv : '';
      }
      return '100 100';
    },
  };
  const run = createRunner(windowsBackend(native, { width: 1000, height: 1000 }), () => {}, 0);

  const found = await run({ action: 'find_ui', query: 'Grok Bot', runId: 'r1' });
  assert.equal(found.ok, true);
  assert.equal(found.matches.length, 1);
  assert.equal(found.matches[0].role, 'DataItem');
  assert.equal(found.matches[0].name, 'Grok Bot');
  assert.deepEqual([found.matches[0].cx, found.matches[0].cy], [380, 432]);

  const missingUi = await run({ action: 'find_ui', query: 'NonExistentApp', runId: 'r1' });
  assert.equal(missingUi.ok, true);
  assert.deepEqual(missingUi.matches, []);

  const apps = await run({ action: 'installed_apps', query: 'grok bot', runId: 'r1' });
  assert.equal(apps.ok, true);
  assert.equal(apps.apps.length, 1);
  assert.equal(apps.apps[0].name, 'Grok Bot');

  const noApps = await run({ action: 'installed_apps', query: 'SomeMissingProgram', runId: 'r1' });
  assert.equal(noApps.ok, true);
  assert.deepEqual(noApps.apps, []);
});

/** A device with settings of its own. `stuck` names the ones that do not react when they are set. */
function deviceWith(settings, { stuck = [], cursor = null } = {}) {
  const log = [];
  const state = { cursor };
  const one = (name) => ({
    get: async () => settings[name],
    set: async (value) => {
      log.push(`${name} ${value}`);
      if (!stuck.includes(name)) settings[name] = value;
    },
  });
  const all = Object.fromEntries(Object.keys(settings).map((name) => [name, one(name)]));
  if (all.battery) delete all.battery.set;
  const backend = {
    screen: { width: 1000, height: 1000 },
    settings: { ...all, media: { set: async (key) => log.push(`media ${key}`) } },
    screenshot: async () => ({ image: 'PICTURE' }),
    cursor: async () => state.cursor,
    async click(x, y) {
      log.push(`click ${x} ${y}`);
      state.cursor = [x, y];
    },
  };
  return { log, state, settings, run: createRunner(backend, () => {}, 0) };
}
const setting = (name, rest) => ({ action: 'setting', setting: name, ...rest, runId: 'talk' });

test('a device setting is set exactly and measured before and after, without the mouse and without a picture', async () => {
  const { run, log } = deviceWith({ volume: 45, mute: 'off' });
  assert.deepEqual(await run(setting('volume', { value: 100 })), {
    ok: true,
    settings: [{ setting: 'volume', before: 45, now: 100, wanted: 100, reached: true }],
  });
  assert.deepEqual(log, ['volume 100']);
});

test('a setting goes up or down by some points and stays between 0 and 100', async () => {
  const { run } = deviceWith({ volume: 45, mute: 'off', brightness: 5 });
  const now = async (name, change) => (await run(setting(name, { change }))).settings[0].now;
  assert.equal(await now('volume', 20), 65);
  assert.equal(await now('volume', 60), 100);
  assert.equal(await now('brightness', -20), 0);
});

test('a setting that does not react is reported as it really is, never as done', async () => {
  const { run } = deviceWith({ volume: 45, mute: 'off' }, { stuck: ['volume'] });
  const [volume] = (await run(setting('volume', { value: 100 }))).settings;
  assert.deepEqual([volume.before, volume.now, volume.reached], [45, 45, false]);
});

test('turning the sound up also ends mute and says so; turning it down does not', async () => {
  const { run, settings } = deviceWith({ volume: 45, mute: 'on' });
  const [volume] = (await run(setting('volume', { change: 10 }))).settings;
  assert.equal(settings.mute, 'off');
  assert.match(volume.note, /mute/i);
  settings.mute = 'on';
  await run(setting('volume', { change: -10 }));
  assert.equal(settings.mute, 'on');
});

test('without a value a setting is only read; a switch can be turned over; what a device lacks is said plainly', async () => {
  const { run, log } = deviceWith({ battery: '83%', dark_mode: 'off' });
  assert.deepEqual((await run(setting('battery'))).settings, [{ setting: 'battery', now: '83%' }]);
  assert.deepEqual(log, []);
  assert.equal((await run(setting('dark_mode', { value: 'toggle' }))).settings[0].now, 'on');
  assert.deepEqual((await run(setting('media', { value: 'next' }))).settings, [{ setting: 'media', wanted: 'next' }], 'sent, but nothing to measure');
  await assert.rejects(run(setting('battery', { value: 100 })), /only be read/);
  for (const missing of ['wifi', 'constructor', '']) await assert.rejects(run(setting(missing, { value: 'off' })), /cannot/);
});

test('settings are steps like any other: all are measured, the mouse does not matter, and after Esc twice nothing changes', async () => {
  const { run, log, state, settings } = deviceWith({ volume: 45, mute: 'off', brightness: 50 }, { cursor: [0, 0] });
  const steps = [{ action: 'setting', setting: 'volume', value: 100 }, { action: 'click', x: 10, y: 10 }, { action: 'setting', setting: 'brightness', value: 80 }];
  const seen = await run({ id: 'a', runId: 'talk', pace: 'fast', steps });
  assert.deepEqual([seen.done, seen.error, log], [3, '', ['volume 100', 'click 10 10', 'brightness 80']]);
  assert.deepEqual(seen.settings.map((s) => s.now), [100, 80]);
  assert.equal(seen.image, 'PICTURE');
  state.cursor = [700, 700]; // the user has the mouse
  assert.equal((await run(setting('volume', { value: 30 }))).settings[0].now, 30);
  run.stop();
  await assert.rejects(run(setting('volume', { value: 90 })), /took over/);
  assert.match((await run({ id: 'b', runId: 'talk', steps: [{ action: 'setting', setting: 'volume', value: 90 }] })).error, /took over/);
  assert.equal(settings.volume, 30);
});

test('a setting asked for while a task runs leaves that task alone, also one that the user has stopped', async () => {
  const { run, state } = deviceWith({ volume: 45, mute: 'off' }, { cursor: [0, 0] });
  const click = { action: 'click', x: 10, y: 10, runId: 'task' };
  await run(click);
  state.cursor = [700, 700]; // the user takes the mouse
  await assert.rejects(run(click), /took over/);
  assert.equal((await run(setting('volume', { value: 100 }))).settings[0].now, 100);
  await assert.rejects(run(click), /took over/, 'the talk about the sound does not start it again');
});

test('Windows: the settings are those of the PC itself, and nothing else gets into its commands', async () => {
  const log = [];
  const pc = { volume: '44', brightness: '47', mute: 'off', dark_mode: 'on', wifi: 'off', bluetooth: 'on', battery: '100%, plugged in' };
  const native = { async call(line) {
    const [op, name, value] = line.split(' ');
    log.push(op === 'open' ? `open ${Buffer.from(name, 'base64')}` : line);
    if (op !== 'setting') return '0 0';
    if (value) pc[name] = value;
    return pc[name];
  } };
  const { settings } = windowsBackend(native, { width: 100, height: 100 });
  assert.deepEqual([await settings.volume.get(), await settings.brightness.get(), await settings.mute.get(), await settings.battery.get()], [44, 47, 'off', '100%, plugged in']);
  await settings.volume.set(100);
  assert.equal(await settings.volume.get(), 100);
  await settings.bluetooth.set('off');
  await settings.media.set('next');
  await settings.page.set('bluetooth');
  await settings.lock.set('on');
  assert.deepEqual(log.filter((l) => !/^setting \w+$/.test(l)), ['setting volume 100', 'setting bluetooth off', 'keys 176', 'open ms-settings:bluetooth']);
  assert.equal(log.at(-1), 'setting lock');
  for (const [name, value] of [['volume', '5\nkeys 91'], ['volume', 101], ['volume', ''], ['mute', 'maybe'], ['media', 'constructor'], ['page', 'windowsupdate-action']]) {
    await assert.rejects(async () => settings[name].set(value), /0 to 100|on or off|Choose one of/, `${name} ${value}`);
  }
});

test('Mac: sound, dark mode and battery are read from the system and set there', async () => {
  const mac = { 'output volume': 45, 'output muted': false, 'dark mode': false };
  let locked = false;
  const { settings } = await macBackend(async (file, args) => {
    if (file === 'pmset') return "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t85%; charging; 0:45 remaining present: true\n";
    if (args.includes('JavaScript')) return '1440 900';
    const dash = args.indexOf('--');
    const [body, value] = [args[3], dash >= 0 ? args[dash + 1] : args[6]];
    if (/key code 12 using \{control down, command down\}/.test(body)) locked = true;
    const name = Object.keys(mac).find((key) => body.includes(key));
    if (!name) return '';
    if (/\bset\b/.test(body)) mac[name] = name === 'output volume' ? Number(value) : value === 'on';
    return `${mac[name]}\n`;
  });
  assert.deepEqual([await settings.volume.get(), await settings.mute.get(), await settings.dark_mode.get(), await settings.battery.get()], [45, 'off', 'off', '85%, charging']);
  await settings.volume.set(100);
  await settings.mute.set('on');
  await settings.dark_mode.set('on');
  await settings.lock.set('on');
  assert.deepEqual([mac, locked], [{ 'output volume': 100, 'output muted': true, 'dark mode': true }, true]);
  mac['output volume'] = 'missing value'; // some screens with a built-in speaker
  await assert.rejects(settings.volume.get(), /no volume/);
});

test('Linux: settings go through the programs that a desktop has, and a missing one is named', async (t) => {
  const { PATH, XDG_SESSION_TYPE } = process.env;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bolbhai-set-'));
  t.after(() => {
    process.env.PATH = PATH;
    if (XDG_SESSION_TYPE) process.env.XDG_SESSION_TYPE = XDG_SESSION_TYPE;
    rmSync(dir, { recursive: true, force: true });
  });
  delete process.env.XDG_SESSION_TYPE;
  process.env.PATH = dir;
  for (const name of ['xdotool', 'import', 'convert', 'pactl', 'gsettings']) writeFileSync(path.join(dir, name), '', { mode: 0o755 });
  const log = [];
  const { settings } = await linuxBackend(async (file, args) => {
    const line = [file, ...args].join(' ');
    if (line.includes('getdisplaygeometry')) return '1920 1080\n';
    if (line.includes('get-sink-volume')) return 'Volume: front-left: 29491 /  45% / -20.81 dB,   front-right: 29491 /  45% / -20.81 dB\n';
    if (line.includes('get-sink-mute')) return 'Mute: yes\n';
    if (line.includes('gsettings get')) return "'prefer-dark'\n";
    log.push(line);
    return '';
  });
  assert.deepEqual([await settings.volume.get(), await settings.mute.get(), await settings.dark_mode.get()], [45, 'on', 'on']);
  await settings.volume.set(100);
  await settings.mute.set('off');
  await settings.dark_mode.set('off');
  await settings.media.set('play_pause');
  assert.deepEqual(log, [
    'pactl set-sink-volume @DEFAULT_SINK@ 100%',
    'pactl set-sink-mute @DEFAULT_SINK@ 0',
    'gsettings set org.gnome.desktop.interface color-scheme default',
    'xdotool key XF86AudioPlay',
  ]);
  await assert.rejects(async () => settings.brightness.set(50), /brightnessctl/);
  writeFileSync(path.join(dir, 'brightnessctl'), '', { mode: 0o755 });
  await settings.brightness.set(0);
  assert.equal(log.at(-1), 'brightnessctl -c backlight set 1%', 'at 0 the screen of many laptops is black');
});

test('Android: sound in its own steps, brightness, battery and switches', async (t) => {
  const { BOLBHAI_ADB } = process.env;
  process.env.BOLBHAI_ADB = 'adb';
  t.after(() => (BOLBHAI_ADB === undefined ? delete process.env.BOLBHAI_ADB : (process.env.BOLBHAI_ADB = BOLBHAI_ADB)));
  const log = [];
  const raw = Buffer.alloc(16 + 4);
  raw.writeUInt32LE(1, 0);
  raw.writeUInt32LE(1, 4);
  const { settings } = await androidBackend('', async (file, args) => {
    if (args[0] === 'devices') return 'List of devices attached\nphone1\tdevice\n';
    if (args.includes('screencap')) return raw;
    const line = args.at(-1);
    if (line.includes('--get')) return '[V] will get volume\n[V] volume is 6 in range [0..15]\n';
    if (line === 'settings get system screen_brightness') return '128\n';
    if (line === 'dumpsys battery') return '  AC powered: false\n  status: 2\n  level: 85\n';
    if (line === 'cmd uimode night') return 'Night mode: no\n';
    if (line === 'settings get global wifi_on') return '1\n';
    log.push(line);
    return '';
  });
  log.length = 0;
  assert.deepEqual(
    [await settings.volume.get(), await settings.brightness.get(), await settings.battery.get(), await settings.dark_mode.get(), await settings.wifi.get()],
    [40, 50, '85%, charging', 'off', 'on'],
  );
  await settings.volume.set(100);
  await settings.brightness.set(100);
  await settings.wifi.set('off');
  await settings.media.set('previous');
  await settings.page.set('bluetooth');
  assert.deepEqual(log, [
    'cmd media_session volume --stream 3 --set 15',
    'settings put system screen_brightness_mode 0; settings put system screen_brightness 255',
    'svc wifi disable',
    'input keyevent 88',
    'am start -a android.settings.BLUETOOTH_SETTINGS',
  ]);
});

test('live talk: what a click, a drag or typed text really landed on comes back, and how it stood before and after', async () => {
  const { state, run } = livePc();
  state.hits = ['Slider\tVolume\t45%\t45%', 'Button\tClose\u0007 all\t\tgone', 'Edit\tSearch\t\t', ''];
  const steps = [{ action: 'drag', x: 1, y: 1, toX: 2, toY: 2 }, { action: 'click', x: 5, y: 5 }, { action: 'type', text: 'a' }, { action: 'click', x: 9, y: 9 }];
  const seen = await run({ id: 'a', runId: 'talk', pace: 'fast', steps });
  assert.deepEqual([seen.done, seen.hits], [4, [
    { step: 1, role: 'Slider', name: 'Volume', before: '45%', now: '45%' },
    { step: 2, role: 'Button', name: 'Close all', now: 'gone' },
    { step: 3, role: 'Edit', name: 'Search' },
  ]]);
  state.hits = ['CheckBox\tWi-Fi\toff\ton'];
  assert.deepEqual((await run({ id: 'b', runId: 'talk', action: 'click', x: 5, y: 5 })).hits, [{ step: 1, role: 'CheckBox', name: 'Wi-Fi', before: 'off', now: 'on' }], 'one step alone, too');
  state.hits = ['CheckBox\tWi-Fi\ton\toff'];
  assert.equal((await run({ id: 'c', action: 'click', x: 5, y: 5, remote: true })).hits, undefined, 'the user sees for themselves');
});

test('controls tell how they stand: a slider in percent, a switch on or off', () => {
  const rows = parseControlsTsv('Slider\tVolume\t700\t840\t200\t20\t45%\nButton\tSave\t10\t10\t50\t20\t\n');
  assert.deepEqual(rows.map((c) => [c.name, c.state]), [['Save', undefined], ['Volume', '45%']]);
});

test('live talk: looking for controls works among other steps, and a device that cannot do it says so', async () => {
  const { run } = livePc();
  const seen = await run({ id: 'a', runId: 'talk', pace: 'fast', steps: [{ action: 'find_ui', query: 'save' }, { action: 'controls' }, { action: 'click', x: 440, y: 315 }] });
  assert.deepEqual([seen.done, seen.error, seen.matches[0].name, seen.controls[0].state], [3, '', 'Save', '45%']);
  const phone = createRunner({ screen: { width: 10, height: 10 }, cursor: async () => null, screenshot: async () => ({ image: 'PICTURE' }) }, () => {});
  for (const action of ['find_ui', 'controls', 'installed_apps', 'taskbar']) await assert.rejects(phone({ action, query: 'x' }), /cannot list/, action);
});

/* What Windows knows about some apps: the id it gives them, the program, and the title of their window. */
const DESK = {
  YouTube: ['Brave._crx_yt', 'brave', 'YouTube'],
  'YouTube Music': ['Chrome._crx_music', 'chrome', 'YouTube Music'],
  'Google Chrome': ['Chrome', 'chrome', 'YouTube - Google Chrome'],
  WhatsApp: ['WhatsAppDesktop!App', 'WhatsApp', 'WhatsApp'],
  'Microsoft Store': ['Microsoft.WindowsStore!App', 'WinStore.App', 'Microsoft Store'],
  'Windows Security': ['Microsoft.SecHealthUI!App', 'SecHealthUI', 'Windows Security'],
  'Norton Security': ['{6D80}\\Norton\\norton.exe', 'norton', 'Norton'],
  Word: ['Microsoft.Office.WINWORD', 'WINWORD', 'YouTube ideas - Word'],
  'Visual Studio Code': ['Microsoft.VisualStudioCode', 'Code', 'youtube.js - site - Visual Studio Code'],
  'Notepad++': ['{6D80}\\Notepad++\\notepad++.exe', 'notepad++', 'new 1'],
  'Riot Client': ['com.riot.client', 'RiotClientUx', 'Riot Client'],
};

/**
 * A PC with a taskbar, whose windows come to the front as on a real one. `running` says how many windows an app has,
 * `opens` which app comes up instead of another, and `behind` that new windows stay behind the one in front.
 */
function deskPc({ installed = Object.keys(DESK).filter((n) => n !== 'Riot Client'), bar = ['WhatsApp', 'YouTube', 'Google Chrome', 'Riot Client', 'Visual Studio Code'], running = {}, front = '', opens = {}, behind = false, covered = false, game = false, folder = [] } = {}) {
  const state = { front, running: { ...running }, started: [], clicks: [], lists: 0, cursor: [500, 500] };
  const b64 = (text) => Buffer.from(text).toString('base64');
  const left = (i) => 200 + i * 30; // 30 of the 1000 wide, side by side, 950 to 1000 from the top
  const rows = () => bar.map((name, i) => {
    const n = state.running[name] || 0;
    return ['Button', `${name}${n ? ` - ${n} running window${n > 1 ? 's' : ''}` : ''} pinned`, left(i), 950, 30, 50, '', 'taskbar', DESK[name][0]].join('\t');
  }).concat('Button\tStart\t0\t950\t30\t50\t\ttaskbar\t', 'Button\tVolume Speakers: 40%\t900\t950\t15\t50\t\ttaskbar\t').join('\n');
  const show = (name) => { state.running[name] ||= 1; if (!behind || !state.front) state.front = name; };
  const native = { async call(line) {
    const [op, a, b] = line.split(' ');
    if (op === 'apps') state.lists += 1;
    if (op === 'apps') return b64(installed.map((n) => `${n}\tshell:AppsFolder\\${DESK[n][0]}`).join('\n'));
    if (op === 'taskbar' || op === 'findui' || op === 'controls') return b64(rows());
    if (op === 'hit') return b64(state.hit || '');
    if (op === 'icons' && Number(b) < 950) return b64(folder.map((name, i) => ['ListItem', name, 100, 200 + i * 31, 500, 26, '', 'list'].join('\t')).join('\n'));
    if (op === 'icons') return !covered ? b64(rows()) : '';
    if (op === 'focus') return state.front ? [DESK[state.front][1], b64(DESK[state.front][2]), b64(DESK[state.front][0])].join('\t') : 'explorer';
    if (op === 'open') {
      const target = Buffer.from(a, 'base64').toString();
      state.started.push(target);
      const name = Object.keys(DESK).find((n) => target === `shell:AppsFolder\\${DESK[n][0]}`);
      if (!name) throw new Error('The system cannot find the file specified');
      show(opens[name] || name);
    }
    if (op === 'click') {
      if (game) throw new Error('A game is open in front.');
      state.clicks.push([Number(a), Number(b)]);
      state.cursor = [Number(a), Number(b)];
      const name = Number(b) >= 950 && bar[Math.floor((a - 200) / 30)];
      state.hit = name ? `Button\t${name}${state.running[name] ? ' - 1 running window' : ''} pinned\t\t` : '';
      if (name && state.front === name) state.front = ''; // a click on the icon of the window in front minimises it
      else if (name) { behind = false; show(name); }
    }
    if (op === 'shot') return '1280 800 /9j/';
    if (op === 'still') return '1';
    return state.cursor.join(' ');
  } };
  const backend = windowsBackend(native, { width: 1000, height: 1000, monitors: 1 }, 30);
  return { state, backend, run: createRunner(backend, () => {}, 0) };
}
const icon = (i) => [215 + i * 30, 975];

test('open: exactly the app that was asked for, and it says whether that one is in front', async () => {
  for (const name of ['YouTube', 'youtube app', 'YouTube windows app', 'the YouTube app from the taskbar', 'open YouTube icon on taskbar']) {
    const { state, backend } = deskPc();
    assert.deepEqual(await backend.open(name), { openedApp: 'YouTube', openedInFront: true }, name);
    assert.deepEqual(state.started, ['shell:AppsFolder\\Brave._crx_yt'], name);
  }
  const wrong = deskPc({ opens: { YouTube: 'Google Chrome' } });
  const seen = await wrong.run({ action: 'open', target: 'YouTube app', runId: 'r' });
  assert.deepEqual([seen.openedApp, seen.openedInFront, seen.frontmostTitle], ['YouTube', false, 'YouTube - Google Chrome'], 'the website in Chrome is not the app');
  for (const [name, app] of [['Windows Security app', 'Windows Security'], ['Microsoft Word', 'Word'], ['vs code', 'Visual Studio Code'], ['whats app', 'WhatsApp'], ['Notepad++', 'Notepad++']]) {
    const { backend } = deskPc();
    assert.deepEqual(await backend.open(name), { openedApp: app, openedInFront: true }, name);
  }
});

test('icons have the same name everywhere: without the words that Windows adds to it', async () => {
  const { run } = deskPc({ running: { YouTube: 1 } });
  for (const [action, list] of [['taskbar', 'taskbar'], ['find_ui', 'matches'], ['controls', 'controls']]) {
    const names = (await run({ action, query: 'youtube', runId: 'r' }))[list].map((c) => c.name);
    assert.ok(names.includes('YouTube') && names.includes('WhatsApp') && !names.some((n) => /pinned|running/.test(n)), `${action}: ${names}`);
  }
  assert.deepEqual((await run({ action: 'click', x: icon(1)[0], y: 975, label: 'YouTube', runId: 'r' })).hits.map((h) => h.name), ['YouTube']);
});

test('open: a running app gets its own window back by its icon, and is not minimised or started twice', async () => {
  const back = deskPc({ running: { YouTube: 1 }, front: 'Word' });
  assert.deepEqual(await back.backend.open('youtube'), { openedApp: 'YouTube', openedInFront: true });
  assert.deepEqual([back.state.clicks, back.state.started], [[icon(1)], []]);
  const there = deskPc({ running: { YouTube: 1 }, front: 'YouTube' });
  assert.equal((await there.backend.open('youtube')).openedInFront, true);
  assert.deepEqual([there.state.clicks, there.state.started, there.state.front], [[], [], 'YouTube']);
  for (const why of [{ covered: true }, { game: true }, { running: { YouTube: 2 } }]) { // two windows only show small pictures of both
    const other = deskPc({ running: { YouTube: 1 }, front: 'Word', ...why });
    assert.equal((await other.backend.open('youtube')).openedInFront, true, JSON.stringify(why));
    assert.deepEqual([other.state.clicks, other.state.started.length], [[], 1], JSON.stringify(why));
  }
  const behind = deskPc({ front: 'Word', behind: true });
  assert.equal((await behind.backend.open('youtube')).openedInFront, true, 'it opened behind the others, and its icon brings it up');
  assert.deepEqual([behind.state.started.length, behind.state.clicks], [1, [icon(1)]]);
  const other = deskPc({ front: 'Word', opens: { YouTube: 'Google Chrome' }, running: { YouTube: 0 } });
  assert.equal((await other.backend.open('youtube')).openedInFront, false);
  assert.deepEqual(other.state.clicks, [], 'something came up: another click could minimise it');
});

test('open: an app that is only on the taskbar, one that is missing, one that is new, and a name that several have', async (t) => {
  const riot = deskPc();
  assert.deepEqual(await riot.backend.open('riot client'), { openedApp: 'Riot Client', openedInFront: true });
  assert.deepEqual(riot.state.clicks, [icon(3)]);
  assert.equal((await riot.backend.open('youtube')).openedInFront, true);
  assert.equal(riot.state.lists, 1);
  const none = deskPc({ installed: ['YouTube Music', 'Google Chrome', 'Norton Security', 'Windows Security'], bar: ['Google Chrome'] });
  await assert.rejects(none.backend.open('Spotify'), /no app called "Spotify" on this computer/);
  assert.equal(none.state.front, '', 'and nothing else is opened in its place');
  await assert.rejects(none.backend.open('youtube app'), /no app called "youtube app".*near: YouTube Music\./, 'a relative is named, not opened');
  assert.equal(none.state.front, '');
  await assert.rejects(none.backend.open('security'), /Norton Security, Windows Security/, 'never one of them at random');
  const installed = ['Google Chrome'];
  const { backend } = deskPc({ installed, bar: [] });
  await assert.rejects(backend.open('whatsapp'), /no app called/);
  installed.push('WhatsApp');
  const now = performance.now.bind(performance);
  t.mock.method(performance, 'now', () => now() + 60_000);
  assert.equal((await backend.open('whatsapp')).openedInFront, true, 'installed a minute ago');
});

test('what is in front counts as an app by the id from Windows, and by its name only where a document cannot fake it', () => {
  const front = (name) => ({ appId: DESK[name][0], app: DESK[name][1], title: DESK[name][2] });
  const app = (name) => ({ name, appId: DESK[name][0] });
  assert.equal(isInFront(app('YouTube'), front('YouTube')), true);
  assert.equal(isInFront(app('YouTube'), front('Google Chrome')), false);
  assert.equal(isInFront(app('YouTube'), { ...front('Word'), appId: '' }), false, 'a document with that name');
  assert.equal(isInFront(app('WhatsApp'), { app: 'Code', title: 'WhatsApp.js - site - Visual Studio Code' }), false);
  assert.equal(isInFront(app('Google Chrome'), { ...front('Google Chrome'), appId: 'Chrome.UserData.Profile 6' }), true);
  assert.equal(isInFront(app('Google Chrome'), front('YouTube Music')), false, 'a web app is not the browser');
  assert.equal(isInFront(app('Visual Studio Code'), { ...front('Visual Studio Code'), appId: '' }), true);
  assert.equal(isInFront(app('Notepad++'), { app: 'notepad++', title: 'new 1' }), true);
  assert.equal(isInFront({ name: 'calc' }, { app: 'ApplicationFrameHost', title: 'Calculator' }), true);
  for (const [name, title, right] of [['Word', 'Letter - Word', true], ['Word', 'Letter - WordPad', false], ['Notepad', 'new 1 - Notepad++', false], ['Visual Studio', 'site - Visual Studio Code', false], ['Paint', 'Untitled - Paint 3D', false],
    ['Unity Hub', 'Unity Hub 3.9.1', true], ['Visual Studio Code', 'a.js - Visual Studio Code [Administrator]', true], ['Google Classroom (1)', 'Google Classroom', true]]) {
    assert.equal(isInFront({ name, appId: 'some.id' }, { app: 'other', title }), right, `${name}: ${title}`);
  }
  assert.equal(isInFront(app('YouTube'), { app: '', title: '' }), false);
});

test('on the taskbar the name decides, not the place: never the icon next to it', async () => {
  const click = async (i, label, more = {}) => {
    const pc = deskPc({ bar: ['WhatsApp', 'YouTube', 'Google Chrome', 'Microsoft Store', 'Word'], ...more });
    const seen = await pc.run({ id: 'a', runId: 'r', pace: 'fast', steps: [{ action: 'click', x: icon(i)[0] + 4, y: 970, label }] });
    return [pc.state.clicks[0], seen.error];
  };
  for (const label of ['YouTube', 'YouTube icon on the taskbar', 'red YouTube app icon', 'YouTube pinned']) {
    assert.deepEqual(await click(2, label), [icon(1), ''], `${label}: aimed at Chrome`);
    assert.deepEqual(await click(1, label), [[249, 970], ''], `${label}: aimed right`);
  }
  assert.deepEqual(await click(3, 'Microsoft Word icon'), [icon(4), ''], 'the same maker is not the same app');
  assert.deepEqual(await click(2, 'the third icon in the taskbar'), [[279, 970], ''], 'a label without a name goes where it points');
  const [nothing, why] = await click(2, 'Spotify icon');
  assert.equal(nothing, undefined);
  assert.match(why, /"Google Chrome".*not "Spotify icon".*WhatsApp, YouTube, Google Chrome/s);
  assert.deepEqual(await click(2, 'YouTube icon', { covered: true }), [[279, 970], ''], 'something else is there, not the taskbar');
  const far = deskPc();
  await far.run({ id: 'a', runId: 'r', steps: [{ action: 'click', x: 279, y: 300, label: 'YouTube video' }] });
  assert.deepEqual(far.state.clicks, [[279, 300]]);
  const start = deskPc();
  await start.run({ id: 'a', runId: 'r', steps: [{ action: 'click', x: 10, y: 975, label: 'Start button' }] });
  assert.deepEqual(start.state.clicks, [[10, 975]]);
});

test('in a folder the name decides too: Temp, and never the row above it', async () => {
  const folder = ['AMDAcp_v6.0.2.118', 'AMDAcp_v6.0.2.124', 'Program Files', 'Program Files (x86)', 'Recovery', 'Temp', 'tmp', 'Windows'];
  const row = (name) => 200 + folder.indexOf(name) * 31 + 13;
  const click = async (y, label) => {
    const pc = deskPc({ folder });
    const seen = await pc.run({ id: 'a', runId: 'r', pace: 'fast', steps: [{ action: 'double_click', x: 150, y, label }] });
    return [pc.state.clicks[0], seen.error];
  };
  for (const label of ['Temp', 'Temp folder', 'the Temp folder in File Explorer', 'Temp files folder']) {
    assert.deepEqual(await click(row('Recovery'), label), [[150, row('Temp')], ''], `${label}: aimed at Recovery`);
    assert.deepEqual(await click(row('Temp') - 15, label), [[150, row('Temp')], ''], `${label}: aimed between two rows`);
    assert.deepEqual(await click(row('Temp') + 4, label), [[150, row('Temp') + 4], ''], `${label}: aimed right`);
  }
  for (const [label, name] of [['tmp folder', 'tmp'], ['Program Files folder', 'Program Files'], ['Program Files (x86)', 'Program Files (x86)'], ['Windows folder', 'Windows'], ['recov', 'Recovery']]) {
    assert.deepEqual(await click(row('AMDAcp_v6.0.2.118'), label), [[150, row(name)], ''], label);
  }
  assert.deepEqual(await click(row('Recovery'), 'the fifth folder'), [[150, row('Recovery')], ''], 'a label without a name goes where it points');
  assert.deepEqual(await click(row('Windows'), 'files'), [[150, row('Windows')], '']);
  const [nothing, why] = await click(row('Recovery'), 'AMDAcp folder');
  assert.equal(nothing, undefined);
  assert.match(why, /"Recovery".*not "AMDAcp folder".*AMDAcp_v6\.0\.2\.118, AMDAcp_v6\.0\.2\.124/s);
});

test('old temporary files go to the Recycle Bin as one folder, and what is new or in use stays', async (t) => {
  const temp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bolbhai-temp-')));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const now = Date.now() + 3 * 86_400_000; // everything here was made three days ago, and some of it is still written to
  for (const name of ['old.tmp', 'setup/a/b.log', 'new.tmp', 'running/old.dll', 'running/deep/new.log', 'link/x.txt']) {
    mkdirSync(path.dirname(path.join(temp, name)), { recursive: true });
    writeFileSync(path.join(temp, name), 'x'.repeat(100));
    if (name.includes('new')) utimesSync(path.join(temp, name), now / 1000, now / 1000);
  }
  symlinkSync(os.homedir(), path.join(temp, 'link', 'home'), 'junction');
  const tools = { temp, windows: true, now };
  const seen = await fileAction({ op: 'temp' }, tools);
  assert.deepEqual([seen.path, seen.files, seen.size], [temp, 2, 200]);
  assert.deepEqual(readdirSync(temp).sort(), ['link', 'new.tmp', 'old.tmp', 'running', 'setup'], 'looking changes nothing');

  let binned;
  const out = await fileAction({ op: 'clear_temp' }, { ...tools, recycle: async (p) => { binned = readdirSync(p).sort(); rmSync(p, { recursive: true }); } });
  assert.deepEqual([binned, out.files, out.size, out.done], [['old.tmp', 'setup'], 2, 200, true]);
  assert.deepEqual(readdirSync(temp).sort(), ['link', 'new.tmp', 'running'], 'also what leads out of the folder');
  assert.ok(existsSync(path.join(temp, 'running', 'old.dll')), 'a folder in use stays whole');

  assert.equal((await fileAction({ op: 'temp' }, tools)).files, 0);
  const unpacked = path.join(temp, 'unpacked-today.dll');
  writeFileSync(unpacked, 'x');
  utimesSync(unpacked, 1, 1);
  assert.equal((await fileAction({ op: 'temp' }, { ...tools, now: Date.now() })).files, 0, 'its date is old, but it came just now');
  rmSync(unpacked);
  await assert.rejects(fileAction({ op: 'clear_temp' }, { ...tools, recycle: assert.fail }), /no old temporary files/);
  await assert.rejects(fileAction({ op: 'temp' }, { temp, windows: false }), /only on Windows/);
  if (process.platform === 'win32') await assert.rejects(fileAction({ op: 'temp' }, { temp: os.homedir(), windows: true }), /protected/, 'whatever TEMP says');
});

test('the names of the icons: as the user reads them, with the middle of each and whether it runs', async () => {
  const { run } = deskPc({ running: { 'Visual Studio Code': 1 } });
  const seen = await run({ id: 'a', action: 'taskbar' });
  assert.deepEqual(seen.taskbar.map((c) => [c.name, c.state, c.cx, c.cy]), [
    ['Start', undefined, 15, 975], ['WhatsApp', undefined, 215, 975], ['YouTube', undefined, 245, 975], ['Google Chrome', undefined, 275, 975],
    ['Riot Client', undefined, 305, 975], ['Visual Studio Code', 'open', 335, 975], ['Volume Speakers: 40%', undefined, 908, 975],
  ]);
  assert.ok(seen.taskbar.every((c) => !('appId' in c)), 'the ids are of no use to an AI');
});

test('bridge hardening: IPv6 SSRF parser, macOS -- separator, Android leading minus, fresh setting after stop, and quantized volume tolerance', async (t) => {
  for (const bad of ['::ffff:7f00:1', '0:0:0:0:0:0:0:1', '::ffff:0:7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::', '169.254.169.254']) {
    assert.equal(isPrivateHostIp(bad), true, bad);
  }
  assert.equal(isPrivateHostIp('1.1.1.1'), false);
  assert.equal(isPrivateHostIp('2606:4700:4700::1111'), false);

  const macCalls = [];
  const mac = await macBackend(async (file, args) => {
    if (args.includes('JavaScript')) return '1440 900';
    macCalls.push(args);
    return '';
  });
  await mac.type('-e evil');
  assert.equal(macCalls[0][macCalls[0].length - 2], '--');
  assert.equal(macCalls[0].at(-1), '-e evil');

  const { BOLBHAI_ADB } = process.env;
  process.env.BOLBHAI_ADB = 'adb';
  t.after(() => (BOLBHAI_ADB === undefined ? delete process.env.BOLBHAI_ADB : (process.env.BOLBHAI_ADB = BOLBHAI_ADB)));
  const adbLog = [];
  const raw = Buffer.alloc(16 + 4);
  raw.writeUInt32LE(1, 0);
  raw.writeUInt32LE(1, 4);
  const phone = await androidBackend('', async (_file, args) => {
    if (args[0] === 'devices') return 'List of devices attached\nphone1\tdevice\n';
    if (args.includes('screencap')) return raw;
    adbLog.push(args.at(-1));
    return '';
  });
  await phone.type('--flag');
  assert.deepEqual(adbLog.slice(-3), ['input keyevent 69', 'input keyevent 69', "input text 'flag'"]);

  // Approved setting with fresh:true clears prior stop, and quantized absolute step (47 vs 45) counts as reached.
  let vol = 47;
  const run = createRunner({
    screen: { width: 10, height: 10 },
    cursor: async () => [0, 0],
    screenshot: async () => ({ image: 'P' }),
    settings: { volume: { get: async () => vol, set: async () => { vol = 47; }, near: 4 }, brightness: { get: async () => 40, set: async () => {} } },
  }, () => {});
  run.stop();
  vol = 60;
  const res = await run({ id: 's1', runId: 'r1', fresh: true, action: 'setting', setting: 'volume', value: 45 });
  assert.equal(res.settings[0].reached, true);
  const stuck = await run({ id: 's2', runId: 'r1', action: 'setting', setting: 'brightness', value: 43 });
  assert.equal(stuck.settings[0].reached, false, 'near is not there: it did not move at all');
});

test('live-check: runs all 10 read-only checks without calling any mutating action or setting.set', async () => {
  const mutated = [];
  const failWrite = (name) => async () => {
    mutated.push(name);
    throw new Error(`read-only check called ${name}`);
  };
  const tbTsv = [
    'Button\tStart\t10\t960\t30\t40\t\ttaskbar',
    'Button\tYouTube pinned\t411\t960\t29\t40\t\ttaskbar',
    'Button\tWhatsApp pinned\t440\t960\t29\t40\t\ttaskbar',
  ].join('\n');
  const appsTsv = [
    'Notepad\tshell:AppsFolder\\Microsoft.WindowsNotepad_8wekyb3d8bbwe!App',
    'Calculator\tshell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App',
    'Settings\tshell:AppsFolder\\windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel',
  ].join('\n');
  const installedTsv = 'Notepad\tMicrosoft\t11.0\tStore\nGit\tGit\t2.47\tControlPanel';
  const native = {
    async call(line) {
      if (line === 'apps') return Buffer.from(appsTsv).toString('base64');
      if (line === 'taskbar' || line.startsWith('icons ')) return Buffer.from(tbTsv).toString('base64');
      if (line.startsWith('findui ')) return Buffer.from('Button\tStart\t10\t960\t30\t40\t\ttaskbar').toString('base64');
      if (line.startsWith('installed_apps ')) return Buffer.from(installedTsv).toString('base64');
      if (line === 'focus') return `Code\t${Buffer.from('bolbhai - Visual Studio Code').toString('base64')}`;
      if (line === 'geo') return '22.57260 88.36390 120';
      if (line.startsWith('shot ')) return '1280 800 /9j/';
      if (line === 'setting volume') return '42';
      if (line === 'setting mute') return 'off';
      if (line === 'setting brightness') return '';
      if (line === 'setting dark_mode') return 'on';
      if (line === 'setting wifi') return 'on';
      if (line === 'setting bluetooth') return 'off';
      if (line === 'setting battery') return '95% plugged in';
      mutated.push(line);
      throw new Error(`unexpected native op: ${line}`);
    },
  };
  const base = windowsBackend(native, { width: 1920, height: 1200, monitors: 1 });
  const guarded = {
    ...base,
    move: failWrite('move'),
    click: failWrite('click'),
    drag: failWrite('drag'),
    scroll: failWrite('scroll'),
    type: failWrite('type'),
    key: failWrite('key'),
    open: failWrite('open'),
    settings: Object.fromEntries(
      Object.entries(base.settings).map(([k, h]) => [k, { ...(h.get ? { get: h.get } : {}), set: failWrite(`setting.set:${k}`) }]),
    ),
  };

  const report = await runLiveChecks(guarded, { native, platform: 'win32' });
  assert.equal(report.version, VERSION);
  assert.equal(report.ok, true, JSON.stringify(report.checks));
  assert.equal(report.passed, 10);
  assert.equal(report.failed, 0);
  assert.equal(report.skipped, 0);
  assert.deepEqual(mutated, []);

  // Broken screen & empty taskbar must fail loudly rather than passing silently.
  const bad = await runLiveChecks({
    ...guarded,
    screen: { width: 0, height: 0 },
    taskbar: async () => [],
  }, { native, platform: 'win32' });
  assert.equal(bad.ok, false);
  assert.equal(bad.checks.find((c) => c.name === 'screen').ok, false);
  assert.equal(bad.checks.find((c) => c.name === 'taskbar').ok, false);
});

test('Antigravity ACP runner sorts top 4 Gemini models first and recovers when a cached child exits', async () => {
  const AGY_FAKE = `
const rl = require('node:readline').createInterface({ input: process.stdin });
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
let sessions = 0;
const opts = () => ({ sessionId: 's' + (++sessions), configOptions: [
  { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [
    { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
    { value: 'gemini-4-hydrogen', name: 'Gemini Hydrogen' },
    { value: 'gemini-helium', name: 'Gemini Helium' },
    { value: 'gemini-4-carbon', name: 'Gemini Carbon' },
    { value: 'gemini-4-neon', name: 'Gemini Neon' },
  ] },
  { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
] });
rl.on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') out({ id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === 'session/new') {
    if (process.env.EXIT_ON_SECOND === '1' && sessions === 1) process.exit(0);
    out({ id: m.id, result: opts() });
  } else if (m.method === 'session/set_config_option') out({ id: m.id, result: { configOptions: opts().configOptions } });
  else if (m.method === 'session/prompt') {
    out({ method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } } });
    out({ id: m.id, result: { stopReason: 'end_turn', usage: { totalTokens: 4 } } });
  } else if (m.method === 'session/close') out({ id: m.id, result: {} });
});`;
  const runner = createAgentRunner({
    specs: {
      agy: {
        name: 'Google Antigravity',
        installed: () => true,
        command: [process.execPath, ['-e', AGY_FAKE]],
        env: { EXIT_ON_SECOND: '1' },
        keep: () => true,
        free: () => false,
      },
    },
    dir: path.join(os.tmpdir(), 'bolbhai-agy-test'),
    sendEvents: async () => {},
  });
  try {
    const { engines } = await runner.handle({ action: 'models' });
    assert.deepEqual(
      engines[0].models.slice(0, 4).map((m) => m.id),
      ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen'],
    );
    // Second session hits EXIT_ON_SECOND=1 on the cached child; runner restarts cleanly and finishes.
    const run = await runner.handle({ id: 'a1', action: 'agent', engine: 'agy', model: 'gemini-4-carbon', effort: 'high', prompt: 'hi' });
    assert.equal(run.ok, true);
    assert.equal(run.stopReason, 'end_turn');
  } finally {
    runner.stop();
  }
});

test('the round window: an order goes to BolBhai, its steps, questions and answer come back, and the chat goes on', async (t) => {
  const shown = [];
  const sent = [];
  let events = [];
  let status = 200;
  t.mock.method(globalThis, 'fetch', async (url, { body, headers }) => {
    sent.push({ route: url.split('/api/bridge/')[1], auth: headers.Authorization, ...JSON.parse(body) });
    if (!url.endsWith('/ask')) return Response.json({ ok: true });
    if (status !== 200) return Response.json({ error: 'Conversation not found.' }, { status: status === 'gone' ? ((status = 200), 404) : status });
    const text = `: ping\n\n${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')}`;
    return new Response(new ReadableStream({ start(c) { for (let i = 0; i < text.length; i += 7) c.enqueue(new TextEncoder().encode(text.slice(i, i + 7))); c.close(); } }));
  });
  let now = 0;
  const talk = createTalk({ server: 'https://bolbhai.test', auth: { Authorization: 'Bridge t' }, show: (...what) => shown.push(what), timezone: 'Asia/Kolkata', now: () => now });

  events = [{ type: 'meta', conversationId: 'c1' }, { type: 'delta', text: 'I look.' }, { type: 'tool_start', label: 'Looking for files' }, { type: 'approval_required', token: 'q1', title: 'Open notes.pdf', detail: 'It is in Documents.' }, { type: 'approval_resolved', approved: true }, { type: 'delta', text: '**Here** is [notes.pdf](/api/f/1).' }, { type: 'done', status: 'done' }];
  await talk.ask('open my notes');
  assert.deepEqual(sent[0], { route: 'ask', auth: 'Bridge t', message: 'open my notes', timezone: 'Asia/Kolkata' });
  assert.deepEqual(shown, [
    ['work', 'I am on it…'],
    ['stream', 'I look.'],
    ['work', 'Looking for files'],
    ['ask', 'Open notes.pdf\n\nIt is in Documents.', 'Yes'],
    ['work', 'I am on it…'],
    ['stream', 'Here is notes.pdf (https://bolbhai.test/api/f/1).'],
    ['say', 'Here is notes.pdf (https://bolbhai.test/api/f/1).'],
  ]);
  assert.equal(talk.page(), 'https://bolbhai.test/app/c/c1');

  // A yes counts for the open question only, and once.
  await talk.answer(true);
  assert.equal(sent.length, 1, 'nothing is asked any more');
  events = [{ type: 'approval_required', token: 'q2', title: 'Sign in', detail: '', done: 'Done' }];
  const asking = talk.ask('go on');
  await asking;
  assert.equal(sent[1].conversationId, 'c1');
  assert.deepEqual(shown.at(-2), ['ask', 'Sign in', 'Done']);
  assert.match(shown.at(-1)[1], /connection/i, 'the answer broke off');

  now = 31 * 60_000;
  events = [{ type: 'error', message: 'No model is free.' }, { type: 'done', status: 'error' }];
  await talk.ask('hello');
  assert.equal(sent.at(-1).conversationId, undefined, 'after half an hour it is a new chat');
  assert.deepEqual(shown.at(-1), ['say', 'No model is free.']);

  events = [{ type: 'meta', conversationId: 'c2' }, { type: 'delta', text: 'Hi' }, { type: 'done' }];
  await talk.ask('a');
  status = 'gone';
  await talk.ask('b');
  assert.deepEqual(sent.slice(-2).map((s) => s.conversationId), ['c2', undefined], 'a deleted chat is begun anew');
  assert.deepEqual(shown.at(-1), ['say', 'Hi']);
  status = 429;
  await talk.ask('c');
  assert.deepEqual(shown.at(-1), ['say', 'Conversation not found.']);
});

test('the round window: the open question is answered with its own token, and stop ends everything', async (t) => {
  const sent = [];
  let finish;
  t.mock.method(globalThis, 'fetch', async (url, { body, signal }) => {
    sent.push([url.split('/api/bridge/')[1], JSON.parse(body)]);
    if (!url.endsWith('/ask')) return Response.json({ ok: true });
    return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"type":"approval_required","token":"q9","title":"Delete a.txt"}\n\n')); finish = () => c.error(new Error('gone')); signal?.addEventListener('abort', finish); } }));
  });
  const shown = [];
  const talk = createTalk({ server: 'https://bolbhai.test', auth: {}, show: (...what) => shown.push(what) });
  const going = talk.ask('delete a.txt');
  while (!shown.some(([what]) => what === 'ask')) await new Promise((r) => setTimeout(r, 1));
  await talk.answer(false);
  assert.deepEqual(sent.at(-1), ['confirm', { token: 'q9', approved: false }]);
  await talk.stop();
  await going;
  assert.equal(sent.at(-1)[0], 'stop');
  assert.deepEqual(shown.at(-1), ['say', 'Stopped.']);
});

test('the round window: what is said is written down by BolBhai and taken as the order, and nothing is ordered by guessing', async (t) => {
  const shown = [];
  const sent = [];
  let answer;
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    const route = url.split('/api/bridge/')[1];
    sent.push([route, JSON.parse(body)]);
    return route === 'transcribe' ? answer() : new Response('data: {"type":"delta","text":"Opening YouTube."}\n\ndata: {"type":"done"}\n\n');
  });
  const talk = createTalk({ server: 'https://bolbhai.test', auth: { Authorization: 'Bridge t' }, show: (...what) => shown.push(what) });
  answer = () => Response.json({ text: ' ইউটিউব অ্যাপ খোলো ' });
  await talk.voice('UklGRg==');
  assert.deepEqual(sent.map(([route, body]) => [route, body.audio || body.message]), [['transcribe', 'UklGRg=='], ['ask', 'ইউটিউব অ্যাপ খোলো']]);
  assert.deepEqual([shown[0], shown.at(-1)], [['voice_heard', 'ইউটিউব অ্যাপ খোলো'], ['say', 'Opening YouTube.']]);

  sent.length = 0;
  for (const [reply, says] of [
    [() => Response.json({ text: '' }), /did not hear any words/],
    [() => Response.json({ error: 'Please type instead.' }, { status: 503 }), /^Please type instead\.$/],
    [() => { throw new Error('offline'); }, /Could not reach BolBhai/],
  ]) {
    answer = reply;
    await talk.voice('UklGRg==');
    assert.equal(shown.at(-1)[0], 'voice_ready');
    assert.match(shown.at(-1)[1], says);
  }
  assert.deepEqual(sent.map(([route]) => route), ['transcribe', 'transcribe', 'transcribe']);
});

test('Windows backend decodes read-only network, system, and processes diagnostics from base64 cleanly via createRunner', async () => {
  const payloads = {
    network: 'Primary connectivity: Ethernet. Ethernet [Ethernet], Adapter: Realtek PCIe GbE Family Controller, Link speed: 1 Gbps, IPv4: 192.168.31.104, Gateway: 192.168.31.1 | Latency: gateway 2 ms, internet 54 ms (1.1.1.1)',
    system: 'OS: Windows 11 Home (Build 26300) | RAM: 11.9/15.2 GB used (79%) | CPU: AMD Ryzen 9 8940HX (16C/32T) | Drives: C: 40.1/288.7 GB free',
    processes: 'Total processes: 420 | Open windows: BolBhai, Code | Top RAM: Code (820 MB), chrome (640 MB)',
  };
  const calls = [];
  const native = {
    async call(line) {
      calls.push(line);
      if (line === 'pos') return '0 0';
      const m = /^setting (network|system|processes)$/.exec(line);
      if (m) return Buffer.from(payloads[m[1]], 'utf8').toString('base64');
      return '';
    },
  };
  const backend = windowsBackend(native, { width: 1920, height: 1200 });
  assert.ok(backend.settings.network?.get);
  assert.ok(backend.settings.system?.get);
  assert.ok(backend.settings.processes?.get);
  const run = createRunner(backend, () => {});
  for (const setting of ['network', 'system', 'processes']) {
    const res = await run({ action: 'setting', setting, runId: 'diag' });
    assert.equal(res.ok, true, setting);
    assert.deepEqual(res.settings, [{ setting, now: payloads[setting] }]);
  }
  assert.deepEqual(calls.filter((c) => c.startsWith('setting ')), [
    'setting network',
    'setting system',
    'setting processes',
  ]);
});
