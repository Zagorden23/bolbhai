import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.GEMINI_API_KEY = 'test-key';
process.env.OPENAI_API_KEY = '';
const { cooldownMs, isPcModel, modelChain, modelChoice, streamChat } = await import('./providers.js');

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

test('a light model that says nothing for a minute makes way for the next one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [];
  globalThis.fetch = (url, { body, signal }) => {
    asked.push(JSON.parse(body).model);
    if (asked.length > 1) return Promise.resolve(sse('hello'));
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    });
  };
  const run = collect({ model: 'gemini-3.1-flash-lite', effort: 'low' });
  await new Promise(setImmediate);
  t.mock.timers.tick(60_000);
  assert.equal((await run).find((e) => e.type === 'text').text, 'hello');
  assert.equal(asked[0], 'gemini-3.1-flash-lite');
  assert.equal(asked.length, 2, 'the silent model is not asked again');
});
