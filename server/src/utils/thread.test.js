import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInThread } from './thread.js';

// Sends its name back after `ms`.
const SLOW = new URL(`data:text/javascript,${encodeURIComponent("import { parentPort, workerData } from 'node:worker_threads'; setTimeout(() => parentPort.postMessage(workerData.name), workerData.ms);")}`);
const job = (name, ms, more) => runInThread(SLOW, { name, ms }, { ms: 10_000, memoryMb: 32, tooLong: 'too long', ...more });

test('Stop works at once for a job that is still waiting for its turn', async () => {
  const first = job('first', 1500, { user: 'a' });
  const stop = new AbortController();
  const startedAt = Date.now();
  const waiting = job('second', 0, { user: 'a', signal: stop.signal });
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(waiting, { name: 'AbortError' });
  assert.ok(Date.now() - startedAt < 1000, `took ${Date.now() - startedAt} ms`);
  assert.equal(await first, 'first', 'the running one is left alone');
});

test('users take turns, so one with a lot of work does not hold up the others', async () => {
  const order = [];
  await Promise.all([['a1', 'a'], ['a2', 'a'], ['a3', 'a'], ['b1', 'b']].map(([name, user]) => job(name, 50, { user }).then((done) => order.push(done))));
  assert.deepEqual(order, ['a1', 'b1', 'a2', 'a3']);
});

test('one user cannot fill the line: what is too much is refused at once, and others still get in', async () => {
  const mine = [1, 2, 3].map((n) => job(`a${n}`, 100, { user: 'a' }));
  await assert.rejects(job('a4', 0, { user: 'a' }), /Try again in a moment/);
  assert.equal(await job('b1', 0, { user: 'b' }), 'b1');
  assert.deepEqual(await Promise.all(mine), ['a1', 'a2', 'a3']);
  assert.equal(await job('a5', 0, { user: 'a' }), 'a5', 'there is room again');
});
