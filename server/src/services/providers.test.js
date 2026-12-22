import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.GEMINI_API_KEY = 'test-key';
process.env.OPENAI_API_KEY = '';
const { cooldownMs, firstContentMs, isPcModel, modelChain, modelChoice, streamChat, totalCallMs } = await import('./providers.js');

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const sse = (text) =>
  new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
const collect = async (options) => {
  const events = [];
  for await (const ev of streamChat({ messages: [{ role: 'user', content: 'hi' }], ...options })) events.push(ev);
  return events;
};

test('the strong models come first at every effort; the light ones are never first', () => {
  for (const effort of ['low', 'medium', 'high', 'very_high', 'max']) assert.notEqual(modelChain('', effort)[0].tier, 'light', effort);
  assert.equal(modelChain('', 'high')[0].id, 'gemini-helium');
  assert.equal(modelChain('', 'high').at(-1).tier, 'light');
  assert.equal(modelChain('gemini-3.5-flash-lite', 'high')[0].id, 'gemini-3.5-flash-lite', 'a model the user picked goes first');
});

test('modelChoice: Auto is empty, unknown ids are refused, models on the PC are kept', () => {
  assert.equal(modelChoice('auto'), '');
  assert.equal(modelChoice(undefined), '');
  assert.equal(modelChoice('gemini-helium'), 'gemini-helium');
  assert.equal(modelChoice('opencode:opencode/deepseek-v4.1-flash-free'), 'opencode:opencode/deepseek-v4.1-flash-free');
  assert.equal(modelChoice('gemini-2.5-flash-lite'), null);
  assert.equal(isPcModel('agy:gemini-4-neon & calc'), false);
});

test('cooldownMs: a daily limit rests until midnight Pacific, a minute limit for the delay Google gives', () => {
  const now = Date.parse('2026-12-22T10:00:00Z'); // 02:00 in California
  assert.equal(cooldownMs(429, '{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}', now), 22 * 3600_000);
  assert.equal(cooldownMs(429, '{"quotaId":"GenerateRequestsPerMinute","retryDelay": "34.2s"}', now), 34_700);
  assert.equal(cooldownMs(429, 'no details', now), 60_000);
  assert.equal(cooldownMs(400, '', now), 0);
  assert.equal(cooldownMs(503, '', now), 5 * 60_000);
});

test('a model at its limit is skipped now and on the next request, and the thinking level is sent', async () => {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    asked.push([body.model, body.reasoning_effort]);
    assert.equal(body.temperature, undefined);
    assert.equal(body.max_tokens, undefined);
    return body.model === 'gemini-helium' ? new Response('{"quotaId":"PerDay"}', { status: 429 }) : sse(`from ${body.model}`);
  };
  const first = await collect({ model: '', effort: 'max' });
  assert.equal(first.find((e) => e.type === 'text').text, 'from gemini-4-hydrogen');
  const second = await collect({ model: 'gemini-helium', effort: 'max' });
  assert.match(second[0].message, /Gemini Helium is not available right now/);
  assert.deepEqual(asked, [
    ['gemini-helium', 'xhigh'],
    ['gemini-4-hydrogen', 'xhigh'],
    ['gemini-4-hydrogen', 'xhigh'],
  ]);
});

/** Every model in `stuck` never answers; the others do at once. */
function stuckModels(stuck, asked) {
  globalThis.fetch = (url, { body, signal }) => {
    const { model } = JSON.parse(body);
    asked.push(model);
    if (!stuck.includes(model)) return Promise.resolve(sse(`from ${model}`));
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    });
  };
}

test('an easy question leaves a silent model after 10 seconds, and the next step does not ask it again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [];
  stuckModels(['gemini-3.8-flash'], asked);
  const run = collect({ model: '', effort: 'low' });
  await new Promise(setImmediate);
  t.mock.timers.tick(10_000);
  assert.equal((await run).find((e) => e.type === 'text').text, 'from gemini-3.6-flash');
  await collect({ model: '', effort: 'low' });
  assert.deepEqual(asked, ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.6-flash']);
});

test('hard work may think for longer than an easy question', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [];
  stuckModels(['gemini-4-hydrogen'], asked);
  const run = collect({ model: 'gemini-4-hydrogen', effort: 'high' });
  await new Promise(setImmediate);
  t.mock.timers.tick(60_000);
  await new Promise(setImmediate);
  assert.deepEqual(asked, ['gemini-4-hydrogen'], 'still thinking after a minute');
  t.mock.timers.tick(30_000);
  await run;
  assert.equal(asked.length, 2);
});

test('budgets: first content and total time bound every attempt', () => {
  assert.equal(firstContentMs({ tier: 'strong' }, 'low'), 30_000);
  assert.equal(firstContentMs({ tier: 'light' }, 'high'), 60_000);
  assert.equal(firstContentMs({ tier: 'top' }, 'max'), 240_000);
  assert.equal(totalCallMs({ tier: 'top' }, 'low'), 180_000);
  assert.equal(totalCallMs({ tier: 'top' }, 'max'), 900_000);
});

test('reasoning-only chunks do not hold the answer hostage (first-content deadline)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [];
  globalThis.fetch = (url, { body, signal }) => {
    const { model } = JSON.parse(body);
    asked.push(model);
    if (model !== 'gemini-3.6-flash') return Promise.resolve(sse(`from ${model}`));
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'thinking…' } }] })}\n\n`),
        );
        signal.addEventListener('abort', () => controller.error(signal.reason));
      },
    });
    return Promise.resolve(new Response(stream, { headers: { 'content-type': 'text/event-stream' } }));
  };
  const run = collect({ model: '', effort: 'low' });
  await new Promise(setImmediate);
  t.mock.timers.tick(29_000);
  await new Promise(setImmediate);
  assert.deepEqual(asked, ['gemini-3.6-flash'], 'still within the first-content budget');
  t.mock.timers.tick(1_000);
  const events = await run;
  assert.equal(events.find((e) => e.type === 'text').text, 'from gemini-3-flash-preview');
  assert.deepEqual(asked, ['gemini-3.6-flash', 'gemini-3-flash-preview']);
  assert.ok(events.some((e) => e.type === 'status' && /Gemini 3.6 Flash is thinking…/.test(e.message)), 'thinking is surfaced, not silent');
});

test('a busy model is not asked twice while another one is free', async () => {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const { model } = JSON.parse(init.body);
    asked.push(model);
    return asked.length === 1 ? new Response('busy', { status: 503 }) : sse('hello');
  };
  await collect({ model: '', effort: 'low' });
  await collect({ model: '', effort: 'low' });
  assert.equal(asked.length, 3);
  assert.equal(new Set(asked.slice(0, 2)).size, 2, 'moved on at once');
  assert.equal(asked[2], asked[1], 'the busy one is resting');
});

// The last tests run in 2099, so nothing that rested above matters here. It is noon in California: a daily limit is far from over.
const NOON_2099 = Date.parse('2099-01-01T20:00:00Z');
const refuse = (quotaId, delay) => new Response(`{"quotaId":"${quotaId}","retryDelay": "${delay}s"}`, { status: 429 });
const settle = async () => {
  for (let i = 0; i < 40; i += 1) await new Promise(setImmediate);
};

test('when no model can answer right now, it says so and asks again every few seconds, whatever wait Google hints at', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOON_2099 });
  t.mock.method(Math, 'random', () => 0);
  let asked = [];
  let refusals = 2;
  globalThis.fetch = async (url, init) => {
    const { model } = JSON.parse(init.body);
    asked.push(model);
    if (model !== 'gemini-3.5-flash-lite') return refuse('PerDay', 43200);
    refusals -= 1;
    if (refusals < 0) return sse('here you are');
    return refusals % 2 ? new Response('busy', { status: 503 }) : refuse('PerMinute', 50);
  };
  const run = collect({ model: '', effort: 'low' });
  run.catch(() => {});
  await settle();
  asked = [];
  t.mock.timers.tick(4_000);
  await settle();
  t.mock.timers.tick(4_000);
  const events = await run;
  assert.equal(events.filter((e) => e.type === 'status' && /Trying again in 4 seconds/.test(e.message)).length, 2, 'the user is told about each wait');
  assert.equal(events.find((e) => e.type === 'text').text, 'here you are');
  assert.deepEqual(asked, ['gemini-3.5-flash-lite', 'gemini-3.5-flash-lite'], 'models at their daily limit are left alone');

  // Never free: it gives up after a minute and a half of waiting. Stop ends a wait at once.
  refusals = Number.POSITIVE_INFINITY;
  let waitedMs = 0;
  let over = false;
  const never = assert.rejects(collect({ model: '', effort: 'low' }), { code: 'rate_limited' }).finally(() => { over = true; });
  await settle();
  while (!over && waitedMs < 300_000) {
    t.mock.timers.tick(4_000);
    waitedMs += 4_000;
    await settle();
  }
  await never;
  assert.ok(waitedMs > 80_000 && waitedMs <= 90_000, `gave up after ${waitedMs} ms`);
  const stop = new AbortController();
  const stopped = assert.rejects(collect({ model: '', effort: 'low', signal: stop.signal }), { name: 'AbortError' });
  await settle();
  stop.abort();
  await stopped;
});
test('when every model is at its daily limit, it says so at once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOON_2099 + 3600_000 });
  globalThis.fetch = async () => refuse('PerDay', 43200);
  await assert.rejects(collect({ model: '', effort: 'low' }), { code: 'rate_limited' });
});
