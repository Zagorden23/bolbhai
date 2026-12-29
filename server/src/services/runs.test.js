import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abortConversation, abortRun, abortUserRuns, activeRuns, createRun, findRun } from './runs.js';

function reader() {
  const res = {
    chunks: [],
    writableEnded: false,
    write(chunk) {
      this.chunks.push(chunk);
    },
    end() {
      this.writableEnded = true;
    },
    on(name, fn) {
      if (name === 'close') this.close = fn;
    },
    events() {
      return this.chunks.filter((c) => c.startsWith('data:')).map((c) => JSON.parse(c.slice(5)));
    },
  };
  return res;
}

test('a reader gets what was said before and after it attached, and can skip what it has', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const run = createRun({ userId: 'u1', runId: 'r1', conversationId: 'c1' });
  run.push({ type: 'meta' });
  run.push({ type: 'delta', text: 'a' });

  const first = reader();
  run.attach(first);
  run.push({ type: 'delta', text: 'b' });
  assert.deepEqual(first.events().map((e) => e.text || e.type), ['meta', 'a', 'b']);

  const back = reader();
  run.attach(back, 2); // it already had two
  assert.deepEqual(back.events(), [{ type: 'delta', text: 'b' }]);
  run.end();
});

test('a dropped connection does not stop the run; ten minutes with nobody watching does', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const run = createRun({ userId: 'u1', runId: 'r2' });
  const phone = reader();
  run.attach(phone);
  phone.close(); // the phone locked
  assert.equal(run.ac.signal.aborted, false);

  t.mock.timers.tick(9 * 60_000);
  const again = reader();
  run.attach(again);
  t.mock.timers.tick(5 * 60_000);
  assert.equal(run.ac.signal.aborted, false, 'someone is back');

  again.close();
  t.mock.timers.tick(10 * 60_000);
  assert.equal(run.ac.signal.aborted, true);
  run.end();
});

test('an ended run closes its readers, can still be read for two minutes, and belongs to one user', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const run = createRun({ userId: 'u1', runId: 'r3', conversationId: 'c3', mode: 'act' });
  const live = reader();
  run.attach(live);
  assert.deepEqual(activeRuns('u1'), [{ runId: 'r3', conversationId: 'c3', mode: 'act' }]);
  assert.equal(findRun('u2', 'r3'), undefined);
  assert.equal(abortRun('u2', 'r3'), false);
  assert.equal(createRun({ userId: 'u1', runId: 'r3' }), null, 'the same run twice');

  run.push({ type: 'done' });
  run.end();
  assert.equal(live.writableEnded, true);
  assert.deepEqual(activeRuns('u1'), []);

  const late = reader();
  findRun('u1', 'r3').attach(late);
  assert.deepEqual(late.events(), [{ type: 'done' }]);
  assert.equal(late.writableEnded, true);

  t.mock.timers.tick(2 * 60_000);
  assert.equal(findRun('u1', 'r3'), undefined);
});

test('only the newest screenshot keeps its picture', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const run = createRun({ userId: 'u1', runId: 'r4' });
  run.push({ type: 'desktop_frame', image: 'data:one', x: 1 });
  run.push({ type: 'desktop_frame', image: 'data:two' });
  const res = reader();
  run.attach(res);
  assert.deepEqual(res.events().map((e) => e.image), ['', 'data:two']);
  assert.equal(res.events()[0].x, 1);
  run.end();
});

test('Stop, and a newer message in the same chat, abort the run', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const one = createRun({ userId: 'u5', runId: 'a', conversationId: 'c5' });
  const other = createRun({ userId: 'u5', runId: 'b', conversationId: 'c6' });
  abortConversation('u5', 'c5');
  assert.deepEqual([one.ac.signal.aborted, other.ac.signal.aborted], [true, false]);
  assert.equal(abortRun('u5', 'b'), true);
  assert.equal(other.ac.signal.aborted, true);
  one.end();
  other.end();
});

test('abortUserRuns stops all runs for a user, user cap rejects 7th concurrent run, and replay slims huge args', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const created = [];
  for (let i = 0; i < 6; i += 1) {
    const r = createRun({ userId: 'u_cap', runId: `cap_${i}` });
    assert.ok(r && !(r instanceof Error), `run ${i} should succeed`);
    created.push(r);
  }
  const seventh = createRun({ userId: 'u_cap', runId: 'cap_6' });
  assert.ok(seventh instanceof Error && seventh.status === 429);
  created[0].push({ type: 'tool_start', id: 't1', name: 'create_artifact', args: { content: 'A'.repeat(12_000), title: 'Big' } });
  const res = reader();
  created[0].attach(res);
  assert.ok(res.events()[0].args.content.length < 4100, 'oversized replay args are slimmed');
  assert.equal(abortUserRuns('u_cap'), 6);
  for (const r of created) {
    assert.equal(r.ac.signal.aborted, true);
    r.end();
  }
});

test('a phone that comes back late in a very long run gets the rest and the end of it', () => {
  const run = createRun({ userId: 'u_long', runId: 'long' });
  run.attach(reader());
  for (let i = 0; i < 6000; i += 1) run.push({ type: 'text', delta: `${i} ` });
  run.push({ type: 'done', status: 'done' });
  const back = reader();
  run.attach(back, 4500);
  run.end();
  assert.equal(back.events().length, 1501);
  assert.equal(back.events()[0].delta, '4500 ');
  assert.equal(back.events().at(-1).type, 'done');
});
