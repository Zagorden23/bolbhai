import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keysToVk, isSafeOpenTarget, createRunner } from './bolbhai-bridge.mjs';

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
  const run = createRunner(native, { width: 1000, height: 1000 }, () => takeovers++);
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
  const run = createRunner(native, { width: 1000, height: 1000 }, () => takeovers++);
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
