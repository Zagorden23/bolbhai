import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.GEMINI_API_KEY = 'test-key';
process.env.OPENAI_API_KEY = '';
process.env.OPENROUTER_API_KEY = '';
const {
  chainWaitMs,
  cooldownMs,
  firstContentMs,
  fitHistory,
  isPcModel,
  modelChain,
  modelChoice,
  openRouterRest,
  OPENROUTER_MODELS,
  streamChat,
  toolCallsFor,
  totalCallMs,
} = await import('./providers.js');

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

test('with an OpenRouter account the free models there come before Gemini; pictures start with Gemini', () => {
  assert.ok(OPENROUTER_MODELS.every((m) => m.id.endsWith(':free')), 'nothing that could cost money');
  for (const effort of ['low', 'medium', 'high', 'max']) {
    const chain = modelChain('', effort, { key: 'k' }).map((m) => m.provider);
    assert.equal(chain.lastIndexOf('openrouter') + 1, chain.indexOf('google'), effort);
  }
  assert.equal(modelChain('', 'high', { key: 'k' })[0].id, 'z-ai/glm-5.3:free');
  assert.equal(modelChain('', 'low', { key: 'k' })[0].id, 'particle-ai/particle-1:free');
  assert.equal(modelChain('gemini-helium', 'low', { key: 'k' })[0].id, 'gemini-helium', "the user's pick goes first");
  assert.ok(modelChain('z-ai/glm-5.3:free', 'high').every((m) => m.provider === 'google'), 'no account, no OpenRouter');
  const eyes = modelChain('z-ai/glm-5.3:free', 'high', { key: 'k', eyes: true });
  assert.equal(eyes[0].provider, 'google');
  assert.ok(eyes.every((m) => m.vision) && eyes.some((m) => m.provider === 'openrouter'));
});

test('openRouterRest: the free requests of the day or minute and a refused key rest the whole account', () => {
  const now = Date.parse('2026-12-22T22:00:00Z');
  const rest = (status, raw, headers) => openRouterRest(status, raw, new Headers(headers), now);
  assert.deepEqual(rest(429, 'Rate limit exceeded: free-models-per-day'), { ms: 2 * 3600_000, account: true });
  assert.deepEqual(rest(429, 'Rate limit exceeded: free-models-per-min'), { ms: 60_000, account: true });
  assert.deepEqual(rest(429, 'Rate limit exceeded', { 'x-ratelimit-reset': String(now + 5000) }), { ms: 5000, account: true });
  assert.deepEqual(rest(429, 'Provider returned error', { 'retry-after': '7' }), { ms: 7000, account: false });
  assert.deepEqual(rest(401, ''), { ms: 3600_000, account: true });
  assert.deepEqual(rest(404, 'No endpoints found'), { ms: 3600_000, account: false });
  assert.deepEqual(rest(400, ''), { ms: 0, account: false });
});

test('one used-up OpenRouter account moves on to Gemini at once, and other accounts are not affected', async () => {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const { model } = JSON.parse(init.body);
    asked.push([new URL(url).host, model, init.headers.Authorization]);
    return init.headers.Authorization === 'Bearer empty' ? new Response('{"error":{"message":"free-models-per-day"}}', { status: 429 }) : sse(`from ${model}`);
  };
  const last = () => asked.at(-1);
  await collect({ effort: 'high', key: 'empty' });
  assert.equal(asked.length, 2, 'one refusal is enough for all models of that account');
  assert.equal(last()[0], 'generativelanguage.googleapis.com');
  assert.equal(last()[2], 'Bearer test-key', 'each key only goes to its own service');
  await collect({ effort: 'high', key: 'empty' });
  assert.equal(asked.length, 3, 'not asked again today');
  await collect({ effort: 'high', key: 'full' });
  assert.deepEqual(last(), ['openrouter.ai', 'z-ai/glm-5.3:free', 'Bearer full']);
});

test('fitHistory leaves out the oldest chat only, and never the system prompt, the question or this run', () => {
  const say = (role, n) => ({ role, content: role[0].repeat(n) });
  const all = [say('system', 300), say('user', 3000), say('assistant', 3000), say('user', 300), say('user', 300)];
  assert.equal(fitHistory(all, 1_000_000, 3), all);
  assert.deepEqual(fitHistory(all, 2000, 3), [all[0], all[2], all[3], all[4]]); // 1,600 tokens fit: 100 + 1,000 + 100 + 100
  assert.deepEqual(fitHistory(all, 10, 3), [all[0], all[4]]);
  const seen = { role: 'user', content: [{ type: 'image_url', image_url: { url: 'x'.repeat(900_000) } }] };
  assert.equal(fitHistory([all[0], all[3], seen], 10_000, 1).length, 3, 'a picture is not counted by its bytes');
});

test('a run can move between providers: Gemini gets its signatures, the others get none', () => {
  const call = (id, extra) => ({ id, type: 'function', function: { name: 'f', arguments: '{}' }, ...(extra ? { extra_content: extra } : {}) });
  const own = { google: { thought_signature: 'real' } };
  const messages = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: null, tool_calls: [call('a'), call('b')] }, { role: 'assistant', content: null, tool_calls: [call('c', own)] }];
  const [, first, second] = toolCallsFor('google', messages);
  assert.equal(first.tool_calls[0].extra_content.google.thought_signature, 'skip_thought_signature_validator');
  assert.equal(first.tool_calls[1].extra_content, undefined);
  assert.deepEqual(second.tool_calls[0].extra_content, own);
  assert.ok(toolCallsFor('openrouter', messages).slice(1).every((m) => m.tool_calls.every((c) => !('extra_content' in c))));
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

test('silent models are tried once and the whole first round stays within its deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOON_2099 + 24 * 3600_000 });
  const asked = [];
  globalThis.fetch = (url, { body, signal }) => {
    asked.push(JSON.parse(body).model);
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  };
  const run = collect({ model: '', effort: 'low' });
  let over = false;
  const failed = assert.rejects(run.finally(() => { over = true; }), { code: 'timeout' });
  await settle();
  let waited = 0;
  while (!over && waited < 120_000) {
    t.mock.timers.tick(5_000);
    waited += 5_000;
    await settle();
  }
  await failed;
  assert.equal(waited, chainWaitMs('low'), 'gives up at the round deadline, not after minutes');
  assert.equal(new Set(asked).size, asked.length, 'a silent model is not asked twice');
  assert.equal(asked.length, 5, 'four silent models then the last one gets the remaining time');
});

test('a timed-out model is left alone while a busy model gets another chance', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOON_2099 + 2 * 24 * 3600_000 });
  t.mock.method(Math, 'random', () => 0);
  const asked = [];
  let busy = 1;
  globalThis.fetch = (url, { body, signal }) => {
    const { model } = JSON.parse(body);
    asked.push(model);
    if (model === 'gemini-3.8-flash') {
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    }
    if (model === 'gemini-3.6-flash') {
      if (busy > 0) {
        busy -= 1;
        return new Response('busy', { status: 503 });
      }
      return sse('from the busy model');
    }
    return refuse('PerDay', 43200);
  };
  const run = collect({ model: '', effort: 'low' });
  await settle();
  t.mock.timers.tick(10_000);
  await settle();
  assert.equal(new Set(asked).size, asked.length, 'the first round asked every model once');
  assert.equal(asked.length, 7);
  t.mock.timers.tick(4_000);
  const events = await run;
  assert.equal(events.find((e) => e.type === 'text').text, 'from the busy model');
  assert.equal(asked.filter((m) => m === 'gemini-3.8-flash').length, 1, 'the silent model is not asked again');
  assert.equal(asked.filter((m) => m === 'gemini-3.6-flash').length, 2, 'the busy model is retried');
});

test('a model that is busy writing a long tool call, such as a whole web page, is not cut short', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOON_2099 + 4 * 24 * 3600_000 });
  const asked = [];
  const part = (delta) => new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  let page;
  globalThis.fetch = async (url, { body, signal }) => {
    asked.push(JSON.parse(body).model);
    const stream = new ReadableStream({
      start(controller) {
        page = controller;
        signal.addEventListener('abort', () => controller.error(signal.reason));
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  };
  const run = collect({ model: '', effort: 'medium' });
  run.catch(() => {});
  await settle();
  page.enqueue(part({ tool_calls: [{ index: 0, id: 'a', function: { name: 'create_artifact', arguments: '' } }] }));
  for (let waited = 0; waited < chainWaitMs('medium') + 60_000 && asked.length === 1; waited += 5_000) {
    page.enqueue(part({ tool_calls: [{ index: 0, function: { arguments: 'x' } }] }));
    await settle();
    t.mock.timers.tick(5_000);
    await settle();
  }
  assert.equal(asked.length, 1, 'no other model took over');
  page.close();
  const done = (await run).find((e) => e.type === 'done');
  assert.equal(done.toolCalls[0].function.arguments, 'x'.repeat(30));
});
