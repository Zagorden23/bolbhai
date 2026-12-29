import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import mongoose from 'mongoose';
import { Memory } from '../models/Memory.js';
import { UserCognition } from '../models/UserCognition.js';
import { invalidateUserMemoryCache } from './brainMemory.js';
import { bridgeStatus, cleanEngines, deliverDesktopEvents, deliverDesktopResult, pollForCommand } from './desktopBridge.js';
import { resolveApproval } from './safetyGate.js';
import { ANTIGRAVITY_TOP_GEMINI, freePcModel, limitMs, pcModelName, pcPrompt, pcResting, runPcAgent } from './pcAgent.js';

mongoose.set('bufferCommands', false); // the flight recorder is best-effort; there is no database here

const MODEL = 'opencode:opencode/a-free';
const tick = () => new Promise((r) => setTimeout(r, 5));

/** Plays the bridge: keeps polling and hands every command to onCommand. */
function fakeBridge(userId, onCommand, info = { version: '1.1.0', agents: true, boot: 'b1' }) {
  let open = true;
  const poll = () => {
    if (!open) return;
    const res = new EventEmitter();
    res.headersSent = false;
    res.status = () => res;
    res.end = () => res;
    res.json = (cmd) => {
      res.headersSent = true;
      setImmediate(() => {
        poll();
        onCommand(cmd);
      });
    };
    fakeBridge.last = res;
    pollForCommand(userId, info, res);
  };
  poll();
  return () => {
    open = false;
    fakeBridge.last.emit('close'); // clears the poll timer
  };
}

test('a run on the PC streams text and tools, and a permission waits for the user', async () => {
  const user = { _id: 'u1', prefs: { deviceId: 'pc1' } };
  const seen = [];
  const answers = [];
  let run;
  const stop = fakeBridge('pc1', (cmd) => {
    if (cmd.action === 'models') {
      deliverDesktopResult('pc1', { id: cmd.id, ok: true, engines: [{ id: 'opencode', name: 'OpenCode', models: [{ id: 'opencode/a-free', name: 'A Free', free: true }, { id: 'bad id', name: 'x' }] }, { id: 'evil', models: [] }] });
    } else if (cmd.action === 'agent') {
      run = cmd;
      const batch = { id: cmd.id, seq: 1, events: [{ type: 'text', text: 'Hello' }, { type: 'tool', id: 't1', title: 'shell', status: 'pending' }] };
      deliverDesktopEvents('pc1', batch);
      deliverDesktopEvents('pc1', batch); // a resent batch must not show twice
      deliverDesktopEvents('pc1', { id: cmd.id, seq: 2, events: [{ type: 'tool', id: 't1', title: 'echo hi', status: 'in_progress', input: 'echo hi' }, { type: 'permission', requestId: 'r1', title: 'echo hi', detail: 'echo hi' }] });
    } else if (cmd.action === 'agent_permission') {
      answers.push([cmd.target === run.id, cmd.requestId, cmd.approved]);
      deliverDesktopResult('pc1', { id: cmd.id, ok: true });
      deliverDesktopEvents('pc1', { id: run.id, seq: 3, events: [{ type: 'tool', id: 't1', title: 'echo hi', status: 'completed', output: 'hi' }, { type: 'text', text: 'Done' }] });
      deliverDesktopResult('pc1', { id: run.id, ok: true, stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } });
    }
  });
  for (let i = 0; i < 200 && !bridgeStatus('pc1').engines?.length; i += 1) await tick();
  assert.deepEqual(bridgeStatus('pc1').engines, [
    { id: 'opencode', name: 'OpenCode', error: '', models: [{ id: 'opencode:opencode/a-free', name: 'A Free', free: true }] },
  ]);

  const out = await runPcAgent({
    user,
    mode: 'chat',
    effort: 'very_high',
    model: MODEL,
    userText: 'hi',
    emit: (ev) => {
      seen.push(ev.type);
      if (ev.type === 'approval_required') setImmediate(() => resolveApproval(ev.token, 'u1', true));
    },
  });
  stop();
  assert.equal(run.model, 'opencode/a-free');
  assert.equal(run.effort, 'very_high');
  assert.equal(out.status, 'done');
  assert.deepEqual(answers, [[true, 'r1', true]]);
  assert.deepEqual(out.blocks.map((b) => (b.type === 'text' ? b.text : `${b.label}:${b.status}`)), ['Hello', 'echo hi:done', 'Done']);
  assert.equal(out.usage.totalTokens, 5);
  assert.deepEqual(seen, ['status', 'delta', 'tool_start', 'approval_required', 'approval_resolved', 'tool_end', 'delta', 'usage']);
});

test('no computer, an old bridge and a stopped run each end clearly', async () => {
  const owner = (deviceId) => ({ _id: 'u2', prefs: { deviceId } });
  const off = await runPcAgent({ user: { _id: 'u2' }, model: MODEL, userText: 'hi' });
  assert.equal(off.status, 'error');
  assert.match(off.error, /not connected/);

  const stopOld = fakeBridge('pc-old', () => {}, { version: '1.0.0', agents: false });
  assert.match((await runPcAgent({ user: owner('pc-old'), model: MODEL, userText: 'hi' })).error, /older version/);
  stopOld();

  const ac = new AbortController();
  const cancelled = [];
  const stop = fakeBridge('pc2', (cmd) => {
    if (cmd.action === 'agent') ac.abort();
    if (cmd.action === 'agent_cancel') cancelled.push(cmd.target);
    if (cmd.action !== 'agent') deliverDesktopResult('pc2', { id: cmd.id, ok: true });
  });
  const out = await runPcAgent({ user: owner('pc2'), model: MODEL, userText: 'hi', signal: ac.signal });
  await tick();
  stop();
  assert.equal(out.status, 'stopped');
  assert.equal(cancelled.length, 1);
});

test('a model that used up its quota rests until the time it names', async () => {
  const quota = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 117h47m52s.';
  assert.equal(limitMs(quota), (117 * 3600 + 47 * 60 + 52) * 1000);
  assert.equal(limitMs('429 Too Many Requests'), 10 * 60_000);
  assert.equal(limitMs('The file was not found.'), 0);

  const user = { _id: 'u3', prefs: { deviceId: 'pc3' } };
  const stop = fakeBridge('pc3', (cmd) => {
    deliverDesktopResult('pc3', cmd.action === 'agent' ? { id: cmd.id, ok: false, error: quota } : { id: cmd.id, ok: true, engines: [] });
  });
  const out = await runPcAgent({ user, model: MODEL, userText: 'hi' });
  stop();
  assert.equal(out.status, 'error');
  assert.equal(pcResting(user, MODEL), true);
  assert.equal(pcResting(user, 'opencode:opencode/b-free'), false);
});

test('Auto takes a free OpenCode model, DeepSeek first, and leaves one that just failed alone', async () => {
  const user = { _id: 'u4', prefs: { deviceId: 'pc4' } };
  assert.equal(freePcModel(user), '', 'no computer');
  const models = [['opencode/gpt-9', false], ['opencode/muse-ember-1.1-free', true], ['opencode/deepseek-v4.1-flash-free', true]].map(([id, free]) => ({ id, name: id, free }));
  const engines = [{ id: 'agy', name: 'Antigravity', models: [{ id: 'x', name: 'x', free: true }] }, { id: 'opencode', name: 'OpenCode', models }];
  const stop = fakeBridge('pc4', (cmd) => {
    deliverDesktopResult('pc4', cmd.action === 'agent' ? { id: cmd.id, ok: false, error: 'It crashed.' } : { id: cmd.id, ok: true, engines });
  });
  for (let i = 0; i < 200 && !bridgeStatus('pc4').engines; i += 1) await tick();
  const first = freePcModel(user);
  assert.equal(first, 'opencode:opencode/deepseek-v4.1-flash-free');
  await runPcAgent({ user, model: first, userText: 'hi' });
  assert.equal(freePcModel(user), first, 'one crash of a model the user picked changes nothing');
  await runPcAgent({ user, model: first, userText: 'hi', auto: true });
  assert.equal(freePcModel(user), 'opencode:opencode/muse-ember-1.1-free');
  stop();
});

test('pcPrompt carries the conversation, the new message and the files', () => {
  const p = pcPrompt({ mode: 'chat', history: [{ role: 'user', content: 'A' }, { role: 'assistant', content: 'B' }], userText: 'C', attached: ['- File: x'] });
  assert.match(p, /User: A\n\nAssistant: B[\s\S]*\[New message\][\s\S]*C[\s\S]*- File: x/);
});

test('Karjak Live Antigravity top 4 Gemini models sort first, keep friendly names, and forward live stage frames', async () => {
  const cleaned = cleanEngines([
    {
      id: 'agy',
      name: 'Google Antigravity',
      models: [
        { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', free: false },
        { id: 'gemini-4-hydrogen', name: 'Gemini Hydrogen', free: false },
        { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)', free: false },
        { id: 'gemini-helium', name: 'Gemini Helium', free: false },
        { id: 'gemini-4-carbon', name: 'Gemini Carbon', free: false },
        { id: 'gemini-4-neon', name: 'Gemini Neon', free: false },
      ],
    },
  ]);
  assert.deepEqual(
    cleaned[0].models.slice(0, 4).map((m) => m.id),
    ANTIGRAVITY_TOP_GEMINI.map((m) => m.id),
  );
  for (const m of ANTIGRAVITY_TOP_GEMINI) {
    assert.equal(pcModelName({ _id: 'offline-user' }, m.id), m.name);
  }

  const user = { _id: 'u5', prefs: { deviceId: 'pc5' } };
  let sentCmd = null;
  const stop = fakeBridge('pc5', (cmd) => {
    if (cmd.action === 'models') {
      deliverDesktopResult('pc5', { id: cmd.id, ok: true, engines: cleaned });
    } else if (cmd.action === 'agent') {
      sentCmd = cmd;
      deliverDesktopEvents('pc5', { id: cmd.id, seq: 1, events: [{ type: 'text', text: 'Saw the screen.' }] });
      deliverDesktopResult('pc5', { id: cmd.id, ok: true, stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 4, totalTokens: 16 } });
    }
  });
  try {
    const out = await runPcAgent({
      user,
      mode: 'act',
      effort: 'high',
      model: 'agy:gemini-4-neon',
      userText: 'Check what is on the stage',
      inlineFrame: { dataUrl: 'data:image/jpeg;base64,AAAA' },
      screenContext: { source: 'live-screen-stream', label: 'User Shared Screen', resolution: '1920x1200', interactiveElements: [{ label: 'Submit' }] },
    });
    assert.equal(out.status, 'done');
    assert.equal(sentCmd.engine, 'agy');
    assert.equal(sentCmd.model, 'gemini-4-neon');
    assert.deepEqual(sentCmd.images, [{ mimeType: 'image/jpeg', data: 'AAAA' }]);
    assert.match(sentCmd.prompt, /\[Karjak live stage\][\s\S]*live-screen-stream[\s\S]*Submit/);
  } finally {
    stop();
  }
});

test('Antigravity and OpenCode runs spontaneously inject stimulated bi-hemispheric memories and respect memoryEnabled=false', async (t) => {
  const prevReady = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  invalidateUserMemoryCache();
  t.after(() => {
    mongoose.connection.readyState = prevReady;
    invalidateUserMemoryCache();
  });

  const mems = [
    { _id: new mongoose.Types.ObjectId(), content: 'My SolarGrid project folder is D:\\Projects\\SolarGrid.', category: 'context', hemisphere: 'right', updatedAt: new Date() },
    { _id: new mongoose.Types.ObjectId(), content: 'Always format technical answers with crisp bullet points.', category: 'instruction', hemisphere: 'left', updatedAt: new Date() },
  ];
  t.mock.method(Memory, 'find', () => ({ sort: () => ({ limit: () => ({ lean: async () => mems }) }), lean: async () => mems }));
  t.mock.method(Memory, 'bulkWrite', async () => ({}));
  t.mock.method(UserCognition, 'updateOne', async () => ({}));

  const prompts = [];
  const stop = fakeBridge('pc6', (cmd) => {
    if (cmd.action === 'agent') {
      prompts.push(cmd.prompt);
      deliverDesktopEvents('pc6', { id: cmd.id, seq: 1, events: [{ type: 'text', text: 'Done.' }] });
      deliverDesktopResult('pc6', { id: cmd.id, ok: true, stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } });
    }
  });
  try {
    const userOn = { _id: new mongoose.Types.ObjectId(), prefs: { deviceId: 'pc6', instructions: 'Keep replies concise.' } };
    await runPcAgent({ user: userOn, mode: 'act', effort: 'medium', model: 'agy:gemini-4-neon', userText: 'Open my SolarGrid project folder' });
    assert.match(prompts[0], /Keep replies concise\./);
    assert.match(prompts[0], /Remembered user context/);
    assert.match(prompts[0], /D:\\Projects\\SolarGrid/);
    assert.match(prompts[0], /crisp bullet points/);

    const userOff = { _id: new mongoose.Types.ObjectId(), prefs: { deviceId: 'pc6', memoryEnabled: false } };
    await runPcAgent({ user: userOff, mode: 'act', effort: 'medium', model: 'agy:gemini-4-neon', userText: 'Open my SolarGrid project folder' });
    assert.doesNotMatch(prompts[1], /Remembered user context/);
    assert.doesNotMatch(prompts[1], /D:\\Projects\\SolarGrid/);
  } finally {
    stop();
  }
});
