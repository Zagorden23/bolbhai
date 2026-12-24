import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { bridgeStatus, cleanEngines, deliverDesktopResult, pollForCommand, refreshEngines, sendDesktopCommand, stopRuns, trackRun } from './desktopBridge.js';
import { readRatings } from './modelRatings.js';

// Minimal stand-in for an Express response.
function fakeRes() {
  const res = new EventEmitter();
  res.headersSent = false;
  res.body = undefined;
  res.code = 200;
  res.json = (b) => {
    res.headersSent = true;
    res.body = b;
    return res;
  };
  res.status = (c) => {
    res.code = c;
    return res;
  };
  res.end = () => {
    res.headersSent = true;
    return res;
  };
  return res;
}
const info = { screen: '1920x1080', platform: 'win32', version: 'test' };
const closePoll = (res) => res.emit('close'); // clears the 25 s poll timer
/** Lets `seconds` go by on the fake clock, one by one, because it does not show the time in between by itself. */
const pass = (t, seconds) => {
  for (let i = 0; i < seconds; i += 1) t.mock.timers.tick(1000);
};

test('offline: a command fails at once when no bridge has polled', async () => {
  await assert.rejects(sendDesktopCommand('nobody', { action: 'screenshot' }), /No computer is connected/);
  assert.equal(bridgeStatus('nobody').online, false);
});

test('a command reaches a waiting poll, and the result resolves it', async () => {
  const poll = fakeRes();
  pollForCommand('u1', info, poll);
  assert.equal(bridgeStatus('u1').online, true);
  const pending = sendDesktopCommand('u1', { action: 'screenshot' });
  assert.equal(poll.body.action, 'screenshot');
  assert.ok(deliverDesktopResult('u1', { id: poll.body.id, ok: true, image: 'x' }));
  assert.deepEqual(await pending, { id: poll.body.id, ok: true, image: 'x' });
  assert.equal(deliverDesktopResult('u1', { id: poll.body.id }), false, 'a result is accepted once');
});

test('a command queues until the next poll', async () => {
  const first = fakeRes();
  pollForCommand('u2', info, first);
  closePoll(first);
  const pending = sendDesktopCommand('u2', { action: 'wait', ms: 200 });
  const next = fakeRes();
  pollForCommand('u2', info, next);
  assert.equal(next.body.action, 'wait');
  deliverDesktopResult('u2', { id: next.body.id, ok: true });
  assert.equal((await pending).ok, true);
});

test('a computer whose bridge ended is off within seconds, and a step for it fails soon', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  const poll = fakeRes();
  pollForCommand('gone', { ...info, steady: true }, poll);
  pass(t, 20);
  assert.equal(bridgeStatus('gone').online, true, 'an open poll means that it is there');
  closePoll(poll); // the program ended
  pass(t, 5);
  assert.equal(bridgeStatus('gone').online, true, 'it may ask again in a moment');
  pass(t, 2);
  assert.equal(bridgeStatus('gone').online, false);
  const step = sendDesktopCommand('gone', { action: 'screenshot' });
  pass(t, 12);
  await assert.rejects(step, /No computer is connected.*Connect again/);
  pass(t, 60);
  await assert.rejects(sendDesktopCommand('gone', { action: 'screenshot' }), /No computer is connected/);
});

test('a step waits for a computer that lost its network for a moment; older bridges stay on while they work', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  const poll = fakeRes();
  pollForCommand('blip', { ...info, steady: true }, poll);
  closePoll(poll);
  pass(t, 9);
  const step = sendDesktopCommand('blip', { action: 'screenshot' });
  pass(t, 5);
  const back = fakeRes();
  pollForCommand('blip', { ...info, steady: true }, back);
  assert.equal(back.body.action, 'screenshot');
  deliverDesktopResult('blip', { id: back.body.id, ok: true });
  assert.equal((await step).ok, true);

  const old = fakeRes();
  pollForCommand('old', info, old); // a bridge before 2.1 is silent while it types a long text
  const typing = sendDesktopCommand('old', { action: 'type' });
  pass(t, 30);
  assert.equal(bridgeStatus('old').online, true);
  deliverDesktopResult('old', { id: old.body.id, ok: true });
  assert.equal((await typing).ok, true);
});

test('of two bridges with one token only the one that started last goes on, and it does not inherit a hanging step', async () => {
  const poll = (boot) => {
    const res = fakeRes();
    pollForCommand('twice', { ...info, boot }, res);
    return res;
  };
  assert.equal(poll('a').code, 204, 'a new bridge hears at once that it is connected');
  const older = poll('a');
  const step = sendDesktopCommand('twice', { action: 'click' });
  assert.equal(older.body.action, 'click');
  assert.equal(poll('b').code, 204);
  await assert.rejects(step, /started again during this step/);
  const newer = poll('b');
  assert.equal(poll('a').code, 409);
  assert.equal(newer.headersSent, false, 'the newer one is left alone');
  closePoll(newer);
});

test('stopping a run rejects its queued command and removes it from the queue', async () => {
  const first = fakeRes();
  pollForCommand('u3', info, first);
  closePoll(first);
  const ac = new AbortController();
  const pending = sendDesktopCommand('u3', { action: 'click', x: 1, y: 1 }, { signal: ac.signal });
  ac.abort();
  await assert.rejects(pending, (err) => err.name === 'AbortError');
  const next = fakeRes();
  pollForCommand('u3', info, next);
  assert.equal(next.body, undefined, 'the aborted click must never reach the desktop');
  closePoll(next);
});

test('a step that BolBhai has given up on is taken back, so that it does not happen later', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  const poll = () => {
    const res = fakeRes();
    pollForCommand('late', { ...info, steady: true, live: true }, res);
    return res;
  };
  const first = poll();
  const slow = sendDesktopCommand('late', { action: 'type' }, { timeoutMs: 20_000 });
  const second = poll(); // it goes on asking while it works
  pass(t, 20);
  await assert.rejects(slow, /did not answer in time/);
  assert.deepEqual([second.body?.action, second.body?.of], ['take_back', first.body.id]);

  const third = poll();
  const lost = sendDesktopCommand('late', { action: 'type' });
  pass(t, 18); // its network is gone
  await assert.rejects(lost, /connection to that computer was lost/);
  const back = poll();
  assert.deepEqual([back.body?.action, back.body?.of], ['take_back', third.body.id]);
});

test('stopRuns aborts every tracked run of that user only', () => {
  const mine = new AbortController();
  const other = new AbortController();
  const untrack = trackRun('u4', mine);
  trackRun('u5', other);
  assert.equal(stopRuns('u4'), 1);
  assert.equal(mine.signal.aborted, true);
  assert.equal(other.signal.aborted, false);
  untrack();
  assert.equal(stopRuns('u4'), 0);
});

test('refreshEngines re-probes PC models and updates bridgeStatus', async () => {
  const poll = fakeRes();
  pollForCommand('u6', { ...info, agents: true, boot: 'b6' }, poll);
  assert.equal(poll.body.action, 'models');
  deliverDesktopResult('u6', { id: poll.body.id, ok: false, error: 'busy' });
  await new Promise((r) => setTimeout(r, 15));

  const next = fakeRes();
  pollForCommand('u6', { ...info, agents: true, boot: 'b6' }, next);
  const refreshing = refreshEngines('u6');
  assert.equal(next.body.action, 'models');
  deliverDesktopResult('u6', {
    id: next.body.id,
    ok: true,
    engines: [{ id: 'agy', name: 'Google Antigravity', models: [{ id: 'gemini-4-neon', name: 'Gemini Neon', free: false }] }],
  });
  const engines = await refreshing;
  assert.equal(engines.length, 1);
  assert.deepEqual(bridgeStatus('u6').engines[0].models[0], { id: 'agy:gemini-4-neon', name: 'Gemini Neon', free: false });
  closePoll(next);
});

test('free OpenCode models older than three months are left out; paid ones and ones nobody knows stay', () => {
  const day = (n) => Date.now() / 1000 - n * 86_400;
  readRatings([{ id: 'x/old', created: day(120) }, { id: 'x/new', created: day(20) }, { id: 'x/paid', created: day(400) }]);
  const models = [['old-free', true], ['new-free', true], ['paid', false], ['mystery', true]].map(([id, free]) => ({ id: `opencode/${id}`, name: id, free }));
  assert.deepEqual(cleanEngines([{ id: 'opencode', models }])[0].models.map((m) => m.name), ['new-free', 'paid', 'mystery']);
});
