import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { AuditEvent } from '../models/AuditEvent.js';
import { Device } from '../models/Device.js';
import { bridgeStatus, deliverDesktopResult, forgetBridge, pollForCommand, stopRuns } from './desktopBridge.js';
import { describeStep, foreseeable, liveAct, liveCommands } from './liveControl.js';
import { createRun } from './runs.js';
import { executeTool } from './tools.js';

const id = () => new mongoose.Types.ObjectId();
const JPEG = 'data:image/jpeg;base64,AAAA';
const never = new AbortController().signal;

/** A device whose bridge is connected. `answer(msg)` is what it does with a command; null leaves the command open. */
function connect(t, info, answer) {
  t.mock.method(AuditEvent, 'create', async () => {});
  const device = { _id: id(), name: 'Laptop' };
  t.mock.method(Device, 'findOne', ({ _id, userId }) => ({ lean: async () => (String(_id) === String(device._id) && String(userId) === String(user._id) ? device : null) }));
  const user = { _id: id(), prefs: {} };
  const got = [];
  let hangUp;
  const poll = () => {
    const res = {
      headersSent: false,
      on: (_close, over) => (hangUp = over),
      status: () => ({ end() {} }),
      json(msg) {
        got.push(msg);
        poll();
        const out = answer(msg);
        if (out) deliverDesktopResult(device._id, { id: msg.id, ...out });
      },
    };
    pollForCommand(device._id, info, res);
  };
  poll();
  assert.equal(bridgeStatus(device._id).online, true);
  t.after(() => {
    stopRuns(user._id);
    hangUp();
    forgetBridge(device._id);
  });
  return { user, got, device: String(device._id) };
}

test('steps of the live AI are checked and brought into the form the computers take', () => {
  const steps = liveCommands([
    { action: 'type', target: 'search box', x: 500, y: 40, text: 'lofi music\n' },
    { action: 'key', target: 'start the search', text: 'enter' },
    { action: 'open', target: 'YouTube', text: 'https://www.youtube.com' },
    { action: 'scroll', target: 'the list', text: 'up 8' },
    { action: 'wait', target: '', text: '2' },
  ]);
  assert.deepEqual(steps.map((s) => s.action), ['click', 'type', 'key', 'open', 'scroll', 'wait'], 'a text with a place is a click there first');
  assert.deepEqual([steps[1].text, steps[2].keys, steps[3].target, steps[4].direction, steps[4].amount, steps[5].ms], ['lofi music', 'enter', 'https://www.youtube.com', 'up', 8, 2000]);
  assert.equal(describeStep(steps[2]), 'Press enter (start the search)');
  for (const action of ['type', 'click']) {
    const again = liveCommands([{ action, target: 'search box', x: 500, y: 40, text: 'jazz', replace: true }]);
    assert.deepEqual(again.map((s) => s.keys || s.action), ['click', 'ctrl+a', 'type'], 'the old search goes first');
  }
  assert.deepEqual(liveCommands([{ action: 'click', target: 'Save button', x: 5, y: 5, text: 'Save', replace: false }]).map((s) => s.action), ['click'], 'that is only its name');
  for (const bad of [undefined, [], [{ action: 'explode', target: 'x' }], [{ action: 'click', target: 'no place' }], Array(9).fill({ action: 'wait', target: '' })]) {
    assert.throws(() => liveCommands(bad));
  }
  const name = { action: 'type', target: 'name', x: 5, y: 5, text: 'Asha' };
  const nowhere = { action: 'type', target: 'phone', text: '90000', replace: true };
  for (const lost of [[nowhere], [name, nowhere]]) assert.throws(() => liveCommands(lost), /Give x and y/, 'it could replace anything');
  assert.equal(liveCommands([{ action: 'key', target: 'address bar', text: 'ctrl+l' }, nowhere]).length, 3);
});

test('what was aimed at an old picture is not carried out', async (t) => {
  const click = (target) => ({ action: 'click', target, x: 10, y: 10 });
  const type = (target) => ({ action: 'type', target, text: 'Asha' });
  const kept = (...steps) => foreseeable(liveCommands(steps)).length;
  assert.equal(kept(click('Name field'), type('Name field'), click('Phone field'), type('Phone field'), click('Save button')), 5, 'a form that is on the screen');
  assert.equal(kept(click('New contact button'), click('Name field'), type('Name field')), 1, 'the form comes with the first click');
  assert.equal(kept(click('Search icon'), type('Search')), 1);
  assert.equal(kept(click('Search icon'), { ...type('Search'), replace: true }), 2, 'the text itself is not typed');
  assert.equal(kept(click('Name field'), { ...type('Name field'), x: 12, y: 10 }, click('Save button')), 3, 'one click for the same place');
  assert.equal(kept({ action: 'open', target: 'Notepad', text: 'notepad' }, { action: 'wait', target: '', text: '1' }, type('the note')), 2, 'it could land in another app');
  assert.equal(kept(click('Address bar'), { action: 'key', target: 'all', text: 'ctrl+a' }, type('Address bar'), { action: 'key', target: 'go', text: 'enter' }, click('First result')), 4);

  const { user, device, got } = connect(t, { live: true }, () => ({ ok: true, done: 1, image: JPEG }));
  const res = await liveAct(user, { run: 'c1', device, steps: [click('New contact button'), click('Name field'), type('Name field')] }, never);
  assert.deepEqual([got[0].steps.length, res.left, res.error], [1, 'Type Name field "Asha"', '']);
});

test('what sends, pays or deletes is risky, whatever the AI says about it', () => {
  const risky = (target, action = 'click', more = {}) => liveCommands([{ action, target, x: 1, y: 1, text: 'enter', ...more }])[0].risky;
  for (const target of ['Send button', 'Delete contact', 'Pay ₹500', 'Buy now', 'Place your order', 'Confirm', 'the Post button', 'Empty the recycle bin', 'Uninstall']) assert.equal(risky(target), true, target);
  for (const target of ['Search box', 'Order history', 'First post in the list', 'Sent folder', 'Payment methods', 'the close button']) assert.equal(risky(target), false, target);
  assert.equal(risky('send the message', 'key'), true);
  assert.equal(risky('anything', 'click', { risky: true }), true);
  assert.equal(risky('Send message box', 'scroll'), false);
  assert.deepEqual(['Save contact button', 'Save and send'].map((target) => risky(target, 'click', { risky: true })), [false, true], 'saving is no reason to ask');
});

test('a new device gets all steps at once and answers with one picture', async (t) => {
  const { user, got, device } = connect(t, { live: true, platform: 'win32' }, (msg) => ({ ok: true, done: msg.steps.length, error: '', image: JPEG, tag: 'p1', width: 1280, height: 800 }));
  user.prefs.actionSpeed = 'fast';
  const answer = await liveAct(user, { device, run: 'r1', steps: [{ action: 'click', target: 'New', x: 10, y: 20 }, { action: 'type', target: 'name', text: 'Asha' }] }, never);
  assert.equal(got.length, 1);
  assert.deepEqual([got[0].pace, got[0].runId, got[0].steps.map((s) => s.action), 'risky' in got[0].steps[0]], ['fast', 'r1', ['click', 'type'], false]);
  assert.deepEqual([answer.error, answer.left, answer.held, answer.image, answer.tag], ['', '', null, JPEG, 'p1']);
  assert.equal(answer.did, 'Click New; Type name "Asha"');
});

test('a device that fails as a whole has done only what it says, or nothing', async (t) => {
  const failure = { ok: false, error: 'The page shows a message box: "Sure?"' };
  const { user, device } = connect(t, { live: true }, () => failure);
  const act = () => liveAct(user, { device, run: 'r1', steps: [{ action: 'click', target: 'Name field', x: 10, y: 20 }, { action: 'type', target: 'Name field', text: 'Asha' }] }, never);
  const nothing = await act();
  assert.deepEqual([nothing.did, nothing.failed, nothing.error], ['', 'Click Name field', failure.error]);
  failure.done = 1;
  const half = await act();
  assert.deepEqual([half.did, half.failed], ['Click Name field', 'Type Name field']);
});

test('an older bridge gets one step after the other, and none after one that failed', async (t) => {
  const { user, got, device } = connect(t, { platform: 'win32' }, (msg) => (msg.action === 'key' ? { ok: false, error: 'Unknown key' } : { ok: true, image: JPEG, width: 1, height: 1 }));
  const answer = await liveAct(user, { device, run: 'r1', steps: [{ action: 'click', target: 'New', x: 10, y: 20 }, { action: 'key', target: '', text: 'hyper' }, { action: 'key', target: '', text: 'enter' }] }, never);
  assert.deepEqual(got.map((m) => m.action), ['click', 'key']);
  assert.deepEqual([answer.did, answer.failed, answer.error, answer.image], ['Click New', 'Press hyper', 'Unknown key', JPEG]);
});

test('a risky step waits for the user, and only the yes to that very question lets it happen, once', async (t) => {
  const { user, got, device } = connect(t, { live: true }, (msg) => ({ ok: true, done: msg.steps.length, error: '', parts: [], tag: 'p' }));
  const steps = [{ action: 'type', target: 'message', text: 'I am late' }, { action: 'click', target: 'Send', x: 900, y: 900 }, { action: 'type', target: 'message', text: 'Sorry' }, { action: 'click', target: 'Delete chat', x: 1, y: 1 }];
  const first = await liveAct(user, { device, run: 'r1', steps }, never);
  assert.deepEqual([got[0].steps.map((s) => s.action), first.held.title], [['type'], 'Click Send'], 'what is harmless happens at once, so that the user sees it');
  assert.equal(first.did, 'Type message "I am late"');

  await assert.rejects(liveAct({ _id: id(), prefs: {} }, { run: 'x', token: first.held.token, approved: true }, never), { status: 404 }, 'nobody else can answer');
  const second = await liveAct(user, { run: 'r1', token: first.held.token, approved: true }, never);
  assert.deepEqual([got[1].steps.map((s) => s.label), got[1].fresh, second.held.title], [['Send', 'message'], true, 'Click Delete chat'], 'one yes is for one risky step');
  await assert.rejects(liveAct(user, { run: 'r1', token: first.held.token, approved: true }, never), { status: 404 }, 'a yes counts once');
  assert.deepEqual(await liveAct(user, { run: 'r1', token: second.held.token, approved: false }, never), { rejected: true });
  assert.equal(got.length, 2);

  user.prefs.guardMode = false;
  await liveAct(user, { device, run: 'r2', steps }, never);
  assert.equal(got[2].steps.length, 4, 'with Guard off nothing is asked');
});

test('Stop ends the steps, what waits for a yes, and the rest of that order; a new order works again', async (t) => {
  const { user, got, device } = connect(t, { live: true }, (msg) => (msg.steps?.[0].label === 'slow' ? null : { ok: true, done: 1, error: '', parts: [], tag: 'p' }));
  const act = (run, target) => liveAct(user, { device, run, steps: [{ action: 'click', target, x: 1, y: 1 }] }, never);
  const { held } = await act('r1', 'Send');
  const slow = act('r1', 'slow');
  await new Promise((done) => setTimeout(done, 20));
  stopRuns(user._id);
  assert.deepEqual(await slow, { stopped: true });
  assert.deepEqual([got.at(-1).action, got.at(-1).of], ['take_back', got.at(-2).id], 'the device drops the rest too');
  assert.deepEqual(await act('r1', 'one more'), { stopped: true }, 'the AI cannot go on with it by itself');
  await assert.rejects(liveAct(user, { run: 'r1', token: held.token, approved: true }, never), { status: 404 });
  assert.equal((await act('r2', 'something else')).error, '');
});

test('a browser that hangs up in the middle ends the steps', async (t) => {
  const { user, got, device } = connect(t, { live: true }, () => null);
  const gone = new AbortController();
  const answer = liveAct(user, { device, run: 'r1', steps: [{ action: 'click', target: 'slow', x: 1, y: 1 }] }, gone.signal);
  await new Promise((done) => setTimeout(done, 20));
  gone.abort();
  assert.deepEqual(await answer, { stopped: true });
  assert.equal(got.at(-1).action, 'take_back');
});

test('nobody reaches a device of somebody else, or one that is off', async (t) => {
  const { user, got, device } = connect(t, { live: true }, () => ({ ok: true }));
  const steps = [{ action: 'wait', target: '' }];
  assert.match((await liveAct({ _id: id(), prefs: {} }, { device, run: 'r', steps }, never)).error, /No device is connected/);
  assert.match((await liveAct(user, { device: { $ne: null }, run: 'r', steps }, never)).error, /No device is connected/);
  forgetBridge(device);
  assert.match((await liveAct(user, { device, run: 'r', steps }, never)).error, /"Laptop" is not connected/);
  assert.equal(got.length, 0);
});

test('liveCommands preserves explicit scroll direction/amount, wait ms, and flags opening a terminal as risky', () => {
  const [up, wait, term] = liveCommands([
    { action: 'scroll', target: 'Scroll up', direction: 'up', amount: 12 },
    { action: 'wait', target: 'Wait', ms: 250 },
    { action: 'open', target: 'helper', text: 'powershell' },
  ]);
  assert.deepEqual([up.direction, up.amount, wait.ms, term.risky], ['up', 12, 250, true]);
});

test('liveCommands and liveAct support read-only find_ui and installed_apps inspection steps', async (t) => {
  const steps = liveCommands([
    { action: 'installed_apps', target: 'Grok Bot', query: 'Grok Bot' },
    { action: 'find_ui', target: 'Grok Bot', text: 'Grok Bot' },
  ]);
  assert.deepEqual(steps.map((s) => [s.action, s.query, s.risky]), [
    ['installed_apps', 'Grok Bot', false],
    ['find_ui', 'Grok Bot', false],
  ]);

  const { user, device } = connect(t, { live: true, platform: 'win32' }, (msg) => {
    if (msg.action === 'installed_apps') {
      return { ok: true, apps: [{ name: 'Grok Bot', version: '1.0', publisher: 'xAI' }] };
    }
    if (msg.action === 'find_ui') {
      return { ok: true, matches: [{ role: 'DataItem', name: 'Grok Bot', cx: 320, cy: 410 }] };
    }
    return { ok: true, done: 1, image: JPEG };
  });
  const appRes = await liveAct(user, { device, run: 'r-inspect', steps: [{ action: 'installed_apps', target: 'Grok Bot', query: 'Grok Bot' }] }, never);
  assert.equal(appRes.error, '');
  assert.equal(appRes.apps[0].name, 'Grok Bot');

  const uiRes = await liveAct(user, { device, run: 'r-inspect', steps: [{ action: 'find_ui', target: 'Grok Bot', query: 'Grok Bot' }] }, never);
  assert.equal(uiRes.error, '');
  assert.equal(uiRes.matches[0].name, 'Grok Bot');
});

test('liveCommands and liveAct support direct verified device settings and propagate UIA hits', async (t) => {
  const [vol, lock, wifiOff] = liveCommands([
    { action: 'setting', target: 'Full volume', setting: 'volume', value: 'full' },
    { action: 'setting', target: 'Lock PC', setting: 'lock', value: 'on' },
    { action: 'setting', target: 'Wi-Fi off', setting: 'wifi', value: 'off' },
  ]);
  assert.deepEqual([vol.setting, vol.value, vol.risky], ['volume', 100, false]);
  assert.equal(lock.risky, true);
  assert.equal(wifiOff.risky, true);

  const { user, device } = connect(t, { live: true, platform: 'win32', settings: ['volume', 'mute'] }, (msg) => {
    if (msg.action === 'setting') {
      return { ok: true, settings: [{ setting: 'volume', before: 30, now: 100, wanted: 100, reached: true }] };
    }
    return {
      ok: true,
      done: 1,
      image: JPEG,
      hits: [{ step: 1, role: 'Slider', name: 'Volume', before: '30%', now: '30%' }],
    };
  });
  const setRes = await liveAct(user, { device, run: 'r-vol', steps: [{ action: 'setting', target: 'Full volume', setting: 'volume', value: 100 }] }, never);
  assert.equal(setRes.error, '');
  assert.equal(setRes.settings[0].now, 100);
  assert.match(setRes.settingsSummary, /30% -> 100% \(verified\)/);

  const hitRes = await liveAct(user, { device, run: 'r-hit', steps: [{ action: 'drag', target: 'Slider', x: 10, y: 10, to_x: 90, to_y: 10 }] }, never);
  assert.match(hitRes.hitSummary, /the slider "Volume", state UNCHANGED at 30%/);
  assert.equal(hitRes.unmoved, true, 'so that nobody can say it worked');
});

test('whether an app that was opened is in front is what the device measured, by voice and in a chat', async (t) => {
  const { user, device } = connect(t, { live: true, platform: 'win32' }, ({ steps, target = steps[0].target }) => ({
    ok: true, done: 1, image: JPEG, openedApp: target, openedInFront: target === 'YouTube', frontmostApp: 'Code', frontmostTitle: 'notes.txt - Visual Studio Code',
  }));
  user.prefs.deviceId = device;
  const open = (text) => liveAct(user, { device, run: 'r1', steps: [{ action: 'open', target: 'the app', text }] }, never);
  const chat = async (target) => JSON.parse((await executeTool('desktop', { action: 'open', target }, { mode: 'act', user, runId: 'r2' })).content);
  const good = await open('YouTube');
  assert.deepEqual([/"YouTube" is open and in front/.test(good.opened), good.notInFront, good.frontmostTitle], [true, false, 'notes.txt - Visual Studio Code']);
  assert.match((await chat('YouTube')).note, /"YouTube" is open and in front/);
  const bad = await open('WhatsApp');
  assert.deepEqual([/"WhatsApp" was started, but the window in front is "notes/.test(bad.opened), bad.notInFront], [true, true]);
  assert.match((await chat('WhatsApp')).note, /"WhatsApp" was started, but the window in front is "notes/);
  const names = Array.from({ length: 25 }, (_, i) => `Application ${i}`).join(', ');
  const wrong = connect(t, { live: true, platform: 'win32' }, () => ({ ok: false, done: 0, error: `Nothing was clicked. The icons there are: ${names}.` }));
  wrong.user.prefs.deviceId = wrong.device;
  const click = { action: 'click', x: 1, y: 1 };
  assert.match((await liveAct(wrong.user, { device: wrong.device, run: 'r1', steps: [{ ...click, target: 'YouTube' }] }, never)).error, /Application 24/, 'no name is cut off');
  assert.match((await executeTool('desktop', { ...click, target_label: 'YouTube' }, { mode: 'act', user: wrong.user, runId: 'r2' })).content, /Application 24/);
  assert.equal(liveCommands([{ action: 'open', target: 'হোয়াটসঅ্যাপ' }])[0].target, 'হোয়াটসঅ্যাপ', 'apps have names in every script');
  assert.equal(liveCommands([{ action: 'open', target: 'Notepad++ (64-bit)' }])[0].target, 'Notepad++ (64-bit)');
  for (const bad of ['C:\\Windows\\notepad.exe', 'notepad & calc', 'a"b', '$(calc)', 'x|y', 'file:///c:/x']) assert.throws(() => liveCommands([{ action: 'open', target: bad }]), /plain app name/, bad);
});

const FULL = { action: 'setting', setting: 'volume', value: 'full' };
const DRAG = { action: 'drag', target: 'volume slider', x: 450, y: 900, to_x: 990, to_y: 900 };
/** A device that sets its volume to what it is told, or stays at 45%. */
const speaker = (moves = true) => ({ value }) => ({ ok: true, settings: [{ setting: 'volume', before: 45, now: moves ? value : 45, wanted: value, reached: moves }] });

test('a setting is measured on the device itself, also while a task runs and with the cloud computer on show', async (t) => {
  const { user, got, device } = connect(t, { live: true, platform: 'win32', settings: ['volume'] }, speaker());
  user.prefs.deviceId = device;
  const task = createRun({ userId: user._id, runId: 'task', mode: 'act' });
  t.after(() => task.end());
  for (const on of [device, 'cloud', '']) {
    const answer = await liveAct(user, { device: on, run: 'r1', steps: [FULL] }, never);
    assert.deepEqual([answer.error, answer.settingsSummary], ['', 'volume: 45% -> 100% (verified)'], `on "${on}"`);
  }
  assert.deepEqual([got.length, got[0].action, got[0].setting, got[0].value], [3, 'setting', 'volume', 100]);
  assert.match((await liveAct(user, { device, run: 'r1', steps: [{ action: 'wait' }] }, never)).error, /A task is running/, 'steps on the screen still wait for it');
});

test('the slider of a device that sets its volume itself is never dragged', async (t) => {
  const { user, got, device } = connect(t, { live: true, platform: 'win32', settings: ['volume'] }, () => ({ ok: true, done: 1 }));
  user.prefs.deviceId = device;
  assert.match((await liveAct(user, { device, run: 'r1', steps: [{ action: 'click', target: 'speaker icon', x: 900, y: 990 }, DRAG] }, never)).error, /Nothing was done.*device_control.*volume/s);
  const chat = await executeTool('desktop', { ...DRAG, target_label: DRAG.target }, { mode: 'act', user, runId: 'r2' });
  assert.deepEqual([chat.isError, /device_control/.test(chat.content), got.length], [true, true, 0]);
  await liveAct(user, { device, run: 'r1', steps: [{ ...DRAG, target: 'volume slider of the YouTube video' }] }, never);
  assert.equal(got.length, 1, 'the one of a website is a slider like any other');
});

test('a device that cannot set anything says why, and nothing is tried on it', async (t) => {
  const old = connect(t, { live: true, platform: 'win32' }, () => ({ ok: true, done: 1 }));
  old.user.prefs.deviceId = old.device;
  assert.match((await liveAct(old.user, { device: old.device, run: 'r1', steps: [FULL] }, never)).error, /"Laptop" still runs an older BolBhai program.*updated once/s);
  const chat = await executeTool('device_control', { setting: 'volume', value: 100 }, { mode: 'act', user: old.user, runId: 'r2' });
  assert.deepEqual([chat.isError, /older BolBhai program/.test(chat.content), old.got.length], [true, true, 0]);
  const chrome = connect(t, { live: true, platform: 'chromeos' }, () => ({ ok: true }));
  assert.match((await liveAct(chrome.user, { device: chrome.device, run: 'r1', steps: [FULL] }, never)).error, /only a Chrome browser/);
});

test('in a chat, the AI reads what the device measured, and a setting that was not reached is a failure', async (t) => {
  const works = connect(t, { live: true, platform: 'win32', settings: ['volume'] }, speaker());
  works.user.prefs.deviceId = works.device;
  const set = async ({ user }, args) => executeTool('device_control', args, { mode: 'act', user, runId: 'r1' });
  const done = await set(works, { setting: 'sound', value: 'full' });
  assert.deepEqual([JSON.parse(done.content), done.isError, done.display.deviceControl.summary], [{ measured: 'volume: 45% -> 100% (verified)' }, false, 'volume: 45% -> 100% (verified)']);
  const stuck = connect(t, { live: true, platform: 'win32', settings: ['volume'] }, speaker(false));
  stuck.user.prefs.deviceId = stuck.device;
  const failed = await set(stuck, { setting: 'volume', value: 100 });
  assert.equal(failed.isError, true);
  assert.match(JSON.parse(failed.content).measured, /NOT REACHED, wanted 100%, but it is still 45%/);
});

test('in a chat, the place of a control is the point to click on, not its corner', async (t) => {
  const found = { controls: [{ role: 'Slider', name: 'Sound', state: '45%', x: 100, y: 200, w: 300, h: 20 }], matches: [{ role: 'Button', name: 'Save', x: 10, y: 20, w: 40, h: 10, cx: 30, cy: 25 }] };
  const { user, device } = connect(t, { live: true, platform: 'win32' }, () => ({ ok: true, ...found }));
  user.prefs.deviceId = device;
  const seen = JSON.parse((await executeTool('desktop', { action: 'controls' }, { mode: 'act', user, runId: 'r1' })).content);
  assert.deepEqual([seen.controls, seen.matches], [[{ role: 'Slider', name: 'Sound', state: '45%', x: 250, y: 210 }], [{ role: 'Button', name: 'Save', x: 30, y: 25 }]]);
});

after(() => mongoose.disconnect());
