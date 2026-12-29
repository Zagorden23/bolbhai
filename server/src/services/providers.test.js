import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.GEMINI_API_KEY = 'test-key';
process.env.OPENAI_API_KEY = '';
process.env.OPENROUTER_API_KEY = '';
process.env.KILO_API_KEY = '';
const {
  allCatalogModels,
  chainWaitMs,
  cooldownMs,
  firstContentMs,
  fitHistory,
  isPcModel,
  kiloRest,
  MODEL_CATALOG,
  modelChain,
  modelChoice,
  openRouterRest,
  refreshFreeModels,
  streamChat,
  toolCallsFor,
  totalCallMs,
} = await import('./providers.js');

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// A small world of its own, so that these tests do not depend on today's models or on today. Smartest first:
// gemini-helium 55, gemini-4-hydrogen 50, bright 40, smart 30, light 20, basic 10. Bright can see.
for (const m of MODEL_CATALOG) m.released = '2099-01-01';
const NEW = Date.parse('2099-01-01') / 1000;
const row = (name, score, more) => ({
  id: `lab/${name}:free`,
  name: `Lab: ${name} (free)`,
  created: NEW,
  isFree: true,
  pricing: { prompt: '0', completion: '0' },
  supported_parameters: ['tools'],
  context_length: 1_000_000,
  architecture: { input_modalities: name === 'bright' ? ['text', 'image'] : ['text'] },
  benchmarks: { artificial_analysis: { intelligence_index: score } },
  ...more,
});
const LAB = [row('bright', 40), row('smart', 30), row('light', 20), row('basic', 10), row('untested', null), row('ancient', 60, { created: Date.parse('2026-01-01') / 1000 })];
const offer = async (openrouter, kilo) => {
  globalThis.fetch = async (url) => Response.json({ data: String(url).includes('kilo') ? kilo : [...openrouter, row('champion', 65, { id: 'lab/champion' })] });
  await refreshFreeModels();
  globalThis.fetch = realFetch;
};
await offer(LAB, LAB);
const KILO = (name) => `kilo:lab/${name}:free`;
const ids = (...args) => modelChain(...args).map((m) => m.id);

const sse = (text) =>
  new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
// Each test that needs it starts two days later than the one before, at noon in California, so nothing that rested there
// matters and a daily limit is far from over. (The models came out on that day, so none of them grows too old.)
let today = Date.parse('2099-01-01T20:00:00Z');
const later = (t) => {
  today += 2 * 24 * 3600_000;
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: today });
};
const collect = async (options) => {
  const events = [];
  for await (const ev of streamChat({ messages: [{ role: 'user', content: 'hi' }], ...options })) events.push(ev);
  return events;
};

test('Auto gives each job a model that is smart enough, and keeps the few Google answers for hard work', () => {
  const [bright, smart, light, basic, untested] = ['bright', 'smart', 'light', 'basic', 'untested'].map(KILO);
  const hard = ['gemini-helium', 'gemini-4-hydrogen', bright, smart, light, basic, untested];
  assert.deepEqual(ids('', 'low'), [light, smart, bright, 'gemini-helium', 'gemini-4-hydrogen', basic, untested]);
  assert.deepEqual(ids('', 'medium'), [smart, bright, 'gemini-helium', 'gemini-4-hydrogen', light, basic, untested]);
  for (const effort of ['high', 'very_high', 'max']) assert.deepEqual(ids('', effort), hard, effort);
  assert.deepEqual(ids('', 'low', { eyes: true }), ['gemini-helium', 'gemini-4-hydrogen', bright], 'pictures: only models that see');
  assert.deepEqual(ids('', 'high', { ears: true }), ['gemini-helium', 'gemini-4-hydrogen'], 'recordings: only models that hear');
  assert.equal(ids(basic, 'high')[0], basic, "the user's pick goes first");
});

test('free models older than three months are not offered, wherever they come from', () => {
  assert.ok(!allCatalogModels().some((m) => m.name === 'ancient'));
  MODEL_CATALOG[0].released = '2026-01-01';
  assert.ok(!ids('', 'high').includes('gemini-helium'));
  MODEL_CATALOG[0].released = '2099-01-01';
});

test('modelChoice: Auto is empty, unknown ids are refused, models on the PC and ended free ones are kept', () => {
  assert.equal(modelChoice('auto'), '');
  assert.equal(modelChoice(undefined), '');
  for (const id of ['gemini-helium', 'gemini-3.8-flash', 'z-ai/glm-5.3:free', 'kilo:lab/gone-free', 'opencode:opencode/deepseek-v4.1-flash-free']) assert.equal(modelChoice(id), id);
  for (const id of ['gpt-9', 'kilo:x', 'kilo:a/b c', 'lab/champion', 'gemini-<b>']) assert.equal(modelChoice(id), null, id);
  assert.equal(isPcModel('agy:gemini-4-neon & calc'), false);
});

test('OpenRouter models need an account; then they stand next to the same model without one', () => {
  assert.ok(!ids('', 'high').some((id) => id.startsWith('lab/')));
  assert.deepEqual(ids('', 'high', { key: 'k' }).slice(2, 4), [KILO('bright'), 'lab/bright:free']);
  assert.ok(!ids('lab/bright:free', 'high').includes('lab/bright:free'));
  assert.ok(allCatalogModels().some((m) => m.id === 'lab/bright:free'), 'but everybody sees them in the menu');
});

test("Auto uses the user's own models only where they allowed it, and never a very expensive one", () => {
  const own = (name, score, more) => ({ id: `own:64b000000000000000000001/${name}`, provider: 'own', apiKey: 'k', auto: true, score, price: 10, vision: true, ...more });
  const mine = [own('genius', 64), own('good', 35), own('dear', 65, { price: 40 }), own('unrated', undefined), own('a', 45), own('b', 46)];
  const used = (effort, list = mine, more = {}) => ids('', effort, { own: list, ...more }).filter((id) => id.startsWith('own:')).map((id) => id.split('/')[1]);
  assert.deepEqual(used('high'), ['genius', 'b', 'a'], 'the three smartest that are not too expensive');
  assert.equal(ids('', 'high', { own: mine })[0], mine[0].id);
  assert.deepEqual(used('medium'), ['good', 'a', 'b'], 'the lightest that are smart enough');
  assert.equal(ids('', 'medium', { own: mine })[0], mine[1].id);
  assert.equal(ids('', 'low', { own: mine })[0], KILO('light'), 'easy questions stay free');
  assert.deepEqual(used('high', mine.map((m) => ({ ...m, auto: false }))), []);
  assert.deepEqual(used('high', [own('blind', 60, { vision: undefined })], { eyes: true }), []);
  assert.deepEqual(ids(mine[2].id, 'high', { own: mine }), [mine[2].id], 'one the user picks is asked alone');
  // User's own Google key keeps the same Google ordering (fast+smart gemini-helium before deep-reasoning gemini-4-hydrogen).
  const ownGoogle = [
    own('gemini-4-hydrogen', 50, { company: 'google', price: 0 }),
    own('gemini-helium', 55, { company: 'google', price: 0 }),
  ];
  assert.deepEqual(used('medium', ownGoogle), ['gemini-helium', 'gemini-4-hydrogen']);
  assert.equal(ids('', 'medium', { own: ownGoogle })[0], ownGoogle[1].id);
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

test("kiloRest: Kilo's own limit rests all its models, a busy company only its own model", () => {
  assert.deepEqual(kiloRest(429, '{"error":{"code":"PROMOTION_MODEL_LIMIT_REACHED"}}'), { ms: 600_000, account: true });
  assert.deepEqual(kiloRest(429, '{"error_type":"rate_limit_exceeded"}', new Headers({ 'retry-after': '1200' })), { ms: 1200_000, account: true });
  assert.deepEqual(kiloRest(429, 'temporarily rate-limited upstream', new Headers({ 'retry-after': '1' })), { ms: 30_000, account: false });
  const busyModel = '{"error":{"message":"Provider returned error","code":429,"metadata":{"raw":"liquid/lfm-3-1.7b:free is temporarily rate-limited upstream.","provider_name":"Liquid","provider_error_code":"model_rate_limit_exceeded","limit_source":"upstream_provider_shared_pool","retry_after_seconds":1}}}';
  assert.deepEqual(kiloRest(429, busyModel, new Headers({ 'retry-after': '1' })), { ms: 30_000, account: false }, 'one busy model, not the account');
  assert.deepEqual(kiloRest(401, ''), { ms: 3600_000, account: true });
  assert.deepEqual(kiloRest(404, ''), { ms: 3600_000, account: false });
  assert.deepEqual(kiloRest(400, ''), { ms: 0, account: false });
  const now = Date.parse('2026-12-29T20:00:00.000Z');
  assert.deepEqual(
    kiloRest(422, '{"error":"Provider message: Key limit exceeded (daily limit); resets 2026-12-30T00:00:00.000Z.","error_type":"upstream_error"}', new Headers(), now),
    { ms: 4 * 3600_000, account: false },
    'Kilo 422 upstream key limit rests until reset instead of failing every step',
  );
  assert.deepEqual(kiloRest(422, '{"error_type":"upstream_error"}', new Headers(), now), { ms: 600_000, account: false });
});

test('the free models answer without any account or key, and each model is told how to work', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push([new URL(url).host, init.headers.Authorization, JSON.parse(init.body)]);
    return sse('hello');
  };
  const messages = [{ role: 'system', content: 'You are BolBhai.' }, { role: 'user', content: 'hi' }];
  await collect({ effort: 'low', messages });
  await collect({ effort: 'high', messages });
  const [easy, hard] = sent;
  assert.deepEqual([easy[0], easy[1], easy[2].model], ['api.kilo.ai', undefined, 'lab/light:free']);
  assert.match(easy[2].messages[0].content, /^You are BolBhai\.\n\n## How to work\nWork in small, safe steps/);
  assert.deepEqual([hard[0], hard[1], hard[2].model], ['generativelanguage.googleapis.com', 'Bearer test-key', 'gemini-helium']);
  assert.match(hard[2].messages[0].content, /one of the strongest/);
  assert.equal(messages[0].content, 'You are BolBhai.', 'the conversation itself stays as it is');
});

test('one used-up OpenRouter account rests as a whole, and other accounts are not affected', async (t) => {
  later(t);
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const { model } = JSON.parse(init.body);
    asked.push([new URL(url).host, model, init.headers.Authorization]);
    if (!String(url).includes('openrouter')) return new Response('', { status: 404 }); // so that OpenRouter gets its turn
    return init.headers.Authorization === 'Bearer empty' ? new Response('{"error":{"message":"free-models-per-day"}}', { status: 429 }) : sse(`from ${model}`);
  };
  const atOpenRouter = () => asked.splice(0).filter(([host]) => host === 'openrouter.ai');
  await assert.rejects(collect({ effort: 'high', key: 'empty' }));
  assert.equal(atOpenRouter().length, 1, 'one refusal is enough for all models of that account');
  await collect({ effort: 'high', key: 'full' });
  assert.deepEqual(atOpenRouter(), [['openrouter.ai', 'lab/bright:free', 'Bearer full']], 'each key only goes to its own service');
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

test('a run that has become too long for a model: its oldest results are shortened, those of the last step never', () => {
  const step = (n) => [{ role: 'assistant', content: null, tool_calls: [{ id: `c${n}`, type: 'function', function: { name: 'f', arguments: '{}' } }] }, { role: 'tool', tool_call_id: `c${n}`, content: `${n}`.repeat(30_000) }];
  const run = [{ role: 'system', content: 'You are BolBhai.' }, { role: 'user', content: 'hi' }, ...[1, 2, 3, 4].flatMap(step), { role: 'tool', tool_call_id: 'c5', content: '5'.repeat(30_000) }];
  assert.equal(fitHistory(run, 1_000_000), run);
  const lengths = (context) => fitHistory(run, context).filter((m) => m.role === 'tool').map((m) => (m.content.length === 30_000 ? 'whole' : m.content.length < 2_000 ? 'short' : m.content.length));
  assert.deepEqual(lengths(55_000), ['short', 'whole', 'whole', 'whole', 'whole'], 'no more than needed');
  assert.deepEqual(lengths(1_000), ['short', 'short', 'short', 'whole', 'whole']);
  assert.match(fitHistory(run, 55_000)[3].content, /^1{1000}.*left out/s, 'and the model is told');
  assert.equal(fitHistory(run, 55_000).length, run.length, 'every call keeps its answer');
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

test('a run can move between companies: Mistral and Anthropic get ids of tool calls that they accept', () => {
  const ids = ['call_00_Ab-3', 'functions.web_search:0', 'aB3dE6gH9'];
  const messages = ids.flatMap((id) => [{ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'f', arguments: '{}' } }] }, { role: 'tool', tool_call_id: id, content: '1' }]);
  const sent = (company) => {
    const out = toolCallsFor(company, messages);
    return ids.map((_, i) => {
      assert.equal(out[2 * i].tool_calls[0].id, out[2 * i + 1].tool_call_id, 'the answer still belongs to its call');
      return out[2 * i + 1].tool_call_id;
    });
  };
  for (const id of sent('mistral')) assert.match(id, /^[a-zA-Z0-9]{9}$/);
  for (const id of sent('anthropic')) assert.match(id, /^[a-zA-Z0-9_-]{1,64}$/);
  assert.equal(new Set(sent('mistral')).size, 3);
  assert.deepEqual([sent('mistral')[2], sent('anthropic')[0]], [ids[2], ids[0]], 'a good id stays');
  assert.deepEqual(sent('kilo'), ids);
});

test('cooldownMs: a daily limit rests until midnight Pacific, a minute limit for the delay Google gives', () => {
  const now = Date.parse('2026-12-22T10:00:00Z'); // 02:00 in California
  assert.equal(cooldownMs(429, '{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}', now), 22 * 3600_000);
  assert.equal(cooldownMs(429, '{"quotaId":"GenerateRequestsPerMinute","retryDelay": "34.2s"}', now), 34_700);
  assert.equal(cooldownMs(429, 'no details', now), 60_000);
  assert.equal(cooldownMs(400, '', now), 0);
  assert.equal(cooldownMs(503, '', now), 5 * 60_000);
});

test('a model at its limit is skipped now and on the next request, and the thinking level is sent', async (t) => {
  later(t);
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

test('an easy question leaves a silent model after 5 seconds, and the next step does not ask it again', async (t) => {
  later(t);
  const asked = [];
  stuckModels(['lab/light:free'], asked);
  const run = collect({ model: '', effort: 'low' });
  await new Promise(setImmediate);
  t.mock.timers.tick(5_000);
  assert.equal((await run).find((e) => e.type === 'text').text, 'from lab/smart:free');
  await collect({ model: '', effort: 'low' });
  assert.deepEqual(asked, ['lab/light:free', 'lab/smart:free', 'lab/smart:free']);
});

test('hard work may think for longer than an easy question', async (t) => {
  later(t);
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
  assert.equal(firstContentMs({ level: 3 }, 'low'), 30_000);
  assert.equal(firstContentMs({ level: 1 }, 'high'), 60_000);
  assert.equal(firstContentMs({ level: 4 }, 'max'), 240_000);
  assert.equal(totalCallMs({ level: 4 }, 'low'), 180_000);
  assert.equal(totalCallMs({ level: 4 }, 'max'), 900_000);
});

test('reasoning-only chunks do not hold the answer hostage (first-content deadline)', async (t) => {
  later(t);
  const asked = [];
  globalThis.fetch = (url, { body, signal }) => {
    const { model } = JSON.parse(body);
    asked.push(model);
    if (model !== 'lab/light:free') return Promise.resolve(sse(`from ${model}`));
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
  assert.deepEqual(asked, ['lab/light:free'], 'still within the first-content budget');
  t.mock.timers.tick(1_000);
  const events = await run;
  assert.equal(events.find((e) => e.type === 'text').text, 'from lab/smart:free');
  assert.deepEqual(asked, ['lab/light:free', 'lab/smart:free']);
  assert.ok(events.some((e) => e.type === 'status' && /light is thinking…/.test(e.message)), 'thinking is surfaced, not silent');
});

test('a busy model is not asked twice while another one is free', async (t) => {
  later(t);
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

const refuse = (quotaId, delay) => new Response(`{"quotaId":"${quotaId}","retryDelay": "${delay}s"}`, { status: 429 });
const gone = () => new Response('', { status: 404 });
const settle = async () => {
  for (let i = 0; i < 40; i += 1) await new Promise(setImmediate);
};

test('when no model can answer right now, it says so and asks again every few seconds, whatever wait it hints at', async (t) => {
  later(t);
  t.mock.method(Math, 'random', () => 0);
  let asked = [];
  let refusals = 2;
  globalThis.fetch = async (url, init) => {
    const { model } = JSON.parse(init.body);
    asked.push(model);
    if (model !== 'lab/light:free') return model.startsWith('gemini') ? refuse('PerDay', 43200) : gone();
    refusals -= 1;
    if (refusals < 0) return sse('here you are');
    return refusals % 2 ? new Response('busy', { status: 503 }) : new Response('busy', { status: 429, headers: { 'retry-after': '50' } });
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
  assert.deepEqual(asked, ['lab/light:free', 'lab/light:free'], 'models at their daily limit are left alone');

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
  later(t);
  const asked = [];
  globalThis.fetch = async (url, init) => {
    asked.push(JSON.parse(init.body).model);
    return String(url).includes('kilo') ? new Response('{"error":{"code":"PROMOTION_MODEL_LIMIT_REACHED"}}', { status: 429 }) : refuse('PerDay', 43200);
  };
  await assert.rejects(collect({ model: '', effort: 'low' }), { code: 'rate_limited' });
  assert.deepEqual(asked, ['lab/light:free', 'gemini-helium', 'gemini-4-hydrogen'], "Kilo's limit counts for all its models");
});

test('silent models are tried once and the whole first round stays within its deadline', async (t) => {
  later(t);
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
  assert.equal(asked.length, 7, 'five free models get 5 seconds each and two of Google 10');
});

test('a timed-out model is left alone while a busy model gets another chance', async (t) => {
  later(t);
  t.mock.method(Math, 'random', () => 0);
  const asked = [];
  let busy = 1;
  globalThis.fetch = (url, { body, signal }) => {
    const { model } = JSON.parse(body);
    asked.push(model);
    if (model === 'lab/light:free') {
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    }
    if (model === 'lab/smart:free') {
      if (busy > 0) {
        busy -= 1;
        return new Response('busy', { status: 503 });
      }
      return sse('from the busy model');
    }
    return model.startsWith('gemini') ? refuse('PerDay', 43200) : gone();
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
  assert.equal(asked.filter((m) => m === 'lab/light:free').length, 1, 'the silent model is not asked again');
  assert.equal(asked.filter((m) => m === 'lab/smart:free').length, 2, 'the busy model is retried');
});

test('a model that is busy writing a long tool call, such as a whole web page, is not cut short', async (t) => {
  later(t);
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

/** A provider whose first answer is fed by the test; every later request is answered at once. */
function fedStream(asked) {
  const feed = {};
  const encode = (text) => new TextEncoder().encode(text);
  feed.send = (delta, more) => feed.stream.enqueue(encode(`data: ${JSON.stringify({ choices: [{ delta, ...more }] })}\n\n`));
  feed.comment = () => feed.stream.enqueue(encode(': KILO PROCESSING\n\n'));
  feed.raw = (text) => feed.stream.enqueue(encode(text));
  globalThis.fetch = async (url, { body, signal }) => {
    const { model } = JSON.parse(body);
    asked.push(model);
    if (asked.length > 1) return sse(`from ${model}`);
    const stream = new ReadableStream({
      start(controller) {
        feed.stream = controller;
        signal.addEventListener('abort', () => controller.error(signal.reason));
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  };
  return feed;
}
const longCall = (args) => ({ tool_calls: [{ index: 0, id: 'a', function: { name: 'create_artifact', arguments: args } }] });

test('a model that writes a long document before it sends any of it is not left, one that only waits in the queue is', async (t) => {
  later(t);
  const asked = [];
  const feed = fedStream(asked);
  const quiet = async (ms) => {
    for (let waited = 0; waited < ms && asked.length === 1; waited += 1_000) {
      feed.comment();
      await settle();
      t.mock.timers.tick(1_000);
      await settle();
    }
  };
  let run = collect({ effort: 'medium', inRun: true });
  await settle();
  feed.send({ reasoning: 'I will write the whole page now.' });
  await quiet(95_000); // measured on INTELLECT-4: 72 seconds for a page of 58,000 characters
  assert.equal(asked.length, 1, 'its server says that it is at work');
  feed.send(longCall('{"title":"x"}'), { finish_reason: 'tool_calls' });
  feed.stream.close();
  assert.equal((await run).at(-1).toolCalls[0].function.arguments, '{"title":"x"}');

  asked.length = 0;
  run = collect({ effort: 'medium', inRun: true });
  await settle();
  feed.send({ role: 'assistant', content: '' });
  await quiet(200_000);
  assert.equal(asked.length, 2, 'nothing but signs of life: the next model answers');
  await run;

  later(t);
  asked.length = 0;
  run = collect({ effort: 'medium', inRun: true });
  await settle();
  feed.send({ reasoning: 'Hm.' });
  await quiet(400_000);
  assert.equal(asked.length, 2, 'and it does not go on like that for ever');
  await run;
});

test('in a run, what has arrived of a broken answer is handed over, and another model goes on', async (t) => {
  later(t);
  const asked = [];
  const ways = {
    'the line breaks': (feed) => feed.stream.error(new TypeError('terminated')),
    'the server gives up': (feed) => feed.raw('data: {"error":{"message":"upstream","code":502}}\n\n'),
    'it just ends': (feed) => feed.stream.close(),
    'it goes silent': () => t.mock.timers.tick(60_000),
  };
  for (const [way, breakOff] of Object.entries(ways)) {
    later(t);
    asked.length = 0;
    const feed = fedStream(asked);
    const run = collect({ effort: 'medium', inRun: true });
    await settle();
    feed.send({ content: 'The first half' });
    await settle();
    breakOff(feed);
    const events = await run;
    assert.equal(events.find((e) => e.type === 'text').text, 'The first half', way);
    assert.deepEqual([events.at(-1).type, events.at(-1).cut, asked.length], ['done', true, 1], way);
    await collect({ effort: 'medium', inRun: true });
    if (way !== 'it just ends') assert.notEqual(asked[1], asked[0], `${way}: the broken one rests`);
  }

  // A document that is half written is worth keeping, a search that broke off is not: that is simply made again.
  for (const [args, kept] of [[`{"title":"Book","content":"${'word '.repeat(400)}`, true], ['{"query":"wea', false]]) {
    later(t);
    asked.length = 0;
    const feed = fedStream(asked);
    const run = collect({ effort: 'medium', inRun: true });
    await settle();
    feed.send(longCall(args));
    await settle();
    feed.stream.error(new TypeError('terminated'));
    const end = (await run).at(-1);
    assert.deepEqual([Boolean(end.cut), end.toolCalls[0]?.function.arguments, asked.length], kept ? [true, args, 1] : [false, undefined, 2]);
  }

  // Elsewhere half an answer is none: a rule or the words someone spoke must be whole.
  later(t);
  asked.length = 0;
  const feed = fedStream(asked);
  const failed = assert.rejects(collect({ effort: 'medium' }), { code: 'stream_interrupted' });
  await settle();
  feed.send({ content: 'The first half' });
  await settle();
  feed.stream.error(new TypeError('terminated'));
  await failed;
});

test('in a run, an empty answer counts as none and the next model is asked', async (t) => {
  later(t);
  const asked = [];
  globalThis.fetch = async (url, { body }) => {
    asked.push(JSON.parse(body).model);
    return asked.length === 1 ? sse('') : sse('here it is');
  };
  const events = await collect({ effort: 'medium', inRun: true });
  assert.equal(events.find((e) => e.type === 'text').text, 'here it is');
  assert.equal(new Set(asked).size, 2);
});

test('a model gets its own thinking back between the steps, and no other model does', async (t) => {
  later(t);
  const sent = [];
  const answers = [];
  globalThis.fetch = async (url, { body }) => {
    sent.push(JSON.parse(body));
    const deltas = answers.shift() || [{ content: 'ok' }];
    return new Response(`${deltas.map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`).join('')}data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  const again = async (thinking, model) => {
    const call = { id: 'a', type: 'function', function: { name: 'f', arguments: '{}' } };
    await collect({ model, effort: 'medium', messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: null, tool_calls: [call], thinking }, { role: 'tool', tool_call_id: 'a', content: '1' }] });
    return sent.at(-1).messages[1];
  };
  const [smart, light] = ['smart', 'light'].map(KILO);
  answers.push([{ reasoning_content: 'First ' }, { reasoning_content: 'this.' }, longCall('{}')]);
  const plain = (await collect({ model: smart, effort: 'medium' })).at(-1).thinking;
  assert.equal((await again(plain, smart)).reasoning_content, 'First this.');
  const other = await again(plain, light);
  assert.deepEqual([other.reasoning_content, 'thinking' in other], [undefined, false]);

  // OpenRouter sends it in small pieces. A signed or a hidden one must come back whole.
  const piece = (text, more) => ({ reasoning: text, reasoning_details: [{ type: 'reasoning.text', index: 0, text, ...more }] });
  answers.push([piece('First '), piece('this.'), piece('', { signature: 'sig' }), { reasoning_details: [{ type: 'reasoning.encrypted', index: 1, data: 'xyz' }] }, longCall('{}')]);
  const details = (await collect({ model: smart, effort: 'medium' })).at(-1).thinking;
  const back = await again(details, smart);
  assert.deepEqual(back.reasoning_details, [{ type: 'reasoning.text', index: 0, text: 'First this.', signature: 'sig' }, { type: 'reasoning.encrypted', index: 1, data: 'xyz' }]);
  assert.equal(back.reasoning, undefined, 'not twice');
});
