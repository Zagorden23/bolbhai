import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followRun, streamChat } from './api.js';

globalThis.window = new EventTarget();
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' });

/** A server stream that says `events` and then either closes or breaks. */
function stream(events, { breaks = false } = {}) {
  let i = 0;
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (i < events.length) controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(events[i++])}\n\n`));
        else if (breaks) controller.error(new TypeError('network'));
        else controller.close();
      },
    }),
  );
}

function server(t, ...answers) {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url, opts = {}) => {
    asked.push({ url, body: opts.body ? JSON.parse(opts.body) : null });
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  return asked;
}

const collect = () => {
  const got = [];
  return { got, onEvent: (e) => e.type !== 'status' && got.push(e.text || e.type) };
};

test('a dropped stream is picked up where it stopped, without repeating anything', async (t) => {
  const asked = server(t, stream([{ type: 'meta' }, { type: 'delta', text: 'a' }], { breaks: true }), stream([{ type: 'delta', text: 'b' }, { type: 'done' }]));
  const { got, onEvent } = collect();
  await streamChat({ message: 'hi', runId: 'run-12345678' }, { onEvent });
  assert.deepEqual(got, ['meta', 'a', 'b', 'done']);
  assert.equal(asked[0].body.runId, 'run-12345678');
  assert.equal(asked[1].url, '/api/chat/runs/run-12345678?after=2');
});

test('a run is named even when the caller does not name it', async (t) => {
  const asked = server(t, stream([{ type: 'done' }]));
  await streamChat({ message: 'hi' }, {});
  assert.match(asked[0].body.runId, /^[\w-]{8,64}$/);
  assert.equal(asked[0].body.device.kind, 'computer', 'the AI is told what the user holds');
});

test('coming back to a run that is over says so', async (t) => {
  server(t, new Response('{"error":"That run has finished."}', { status: 404 }));
  await assert.rejects(followRun('run-12345678', {}), { code: 'run_gone' });
});

test('a message that never reached the server reports the connection, not a finished run', async (t) => {
  server(t, new TypeError('offline'), new Response('{}', { status: 404 }));
  await assert.rejects(streamChat({ message: 'hi' }, {}), { code: 'network' });
});

test('leaving the page stops watching and asks for nothing more', async (t) => {
  const leave = new AbortController();
  const asked = server(t, stream([{ type: 'meta' }], { breaks: true }));
  await assert.rejects(streamChat({ message: 'hi' }, { signal: leave.signal, onEvent: () => leave.abort() }), { name: 'AbortError' });
  assert.equal(asked.length, 1);
});
