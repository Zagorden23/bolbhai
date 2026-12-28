import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';

process.env.GEMINI_API_KEY = 'server-key';
process.env.OPENAI_API_KEY = '';
process.env.OPENROUTER_API_KEY = '';
const { AiAccount } = await import('../models/AiAccount.js');
const { addAccount, chatModels, COMPANIES, ownModels, publicFetch } = await import('./ownAi.js');
const { freeModelsIn, MODEL_CATALOG, modelChoice, streamChat } = await import('./providers.js');
const { readRatings } = await import('./modelRatings.js');
const { seal } = await import('./cloudIdentity.js');

for (const m of MODEL_CATALOG) m.released = '2099-01-01'; // these tests are not about the age of a model

const realFetch = globalThis.fetch;
const stubbed = [];
const stub = (object, name, value) => {
  stubbed.push([object, name, object[name]]);
  object[name] = value;
};
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [object, name, value] of stubbed.splice(0)) object[name] = value;
});

const ID = '64b000000000000000000001';
const sse = (text) =>
  new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
const mine = (more) => ({
  id: `own:${ID}/gpt-x`, apiModel: 'gpt-x', name: 'GPT X', provider: 'own', company: 'openai', providerName: 'OpenAI', level: 4, levels: ['low', 'high'],
  context: 100_000, baseUrl: 'https://ai.example/v1', apiKey: 'user-key', fetch: (...a) => globalThis.fetch(...a), ...more,
});
const tools = [{ type: 'function', function: { name: 'f', parameters: {} } }];
const ask = async (options) => {
  const events = [];
  for await (const ev of streamChat({ effort: 'low', messages: [{ role: 'user', content: 'hi' }], ...options })) events.push(ev);
  return events;
};

test('chatModels reads the lists of different companies and leaves out what cannot chat', () => {
  const list = chatModels([
    { id: 'gpt-old', created: 100 },
    { id: 'gpt-new', created: 200 },
    { id: 'text-embedding-3-large', created: 300 },
    { id: 'whisper-1' },
    { id: 'gpt-image-2' },
    { id: 'models/gemini-x', created: 50 },
    { id: 'claude-x', display_name: 'Claude X', created_at: '1970-01-01T00:05:00Z', max_input_tokens: 200_000, capabilities: { image_input: { supported: true } } },
    { id: 'mistral-x', max_context_length: 32_000, capabilities: { completion_chat: true, function_calling: false, vision: false } },
    { id: 'mistral-ocr-3', capabilities: { completion_chat: true } },
    { id: 'gone', active: false },
    { id: 'black-forest/flux', type: 'image' },
    { id: 'bad id <script>' },
    null,
  ]);
  assert.deepEqual(list.map((m) => m.id), ['claude-x', 'gpt-new', 'gpt-old', 'gemini-x', 'mistral-x']);
  assert.deepEqual(list[0], { id: 'claude-x', name: 'Claude X', context: 200_000, vision: true, tools: undefined });
  assert.deepEqual([list[4].context, list[4].vision, list[4].tools], [32_000, false, false]);
  assert.deepEqual(chatModels({ error: 'no list' }), []);
});

test('an own model is asked alone, with its own key at its own address', async () => {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    asked.push([String(url), JSON.parse(init.body).model, init.headers.Authorization]);
    return sse('hello');
  };
  const own = [mine()];
  await ask({ model: own[0].id, own });
  assert.deepEqual(asked, [['https://ai.example/v1/chat/completions', 'gpt-x', 'Bearer user-key']]);
  assert.equal(modelChoice(own[0].id), own[0].id);
  assert.equal(modelChoice('own:nope/gpt-x'), null);
});

test('when an own model fails, the user is told why, and no other company is asked instead', async () => {
  const cases = [
    [401, 'Incorrect API key', /refused your key/],
    [429, '{"error":{"code":"insufficient_quota","message":"check your plan"}}', /no credit left/],
    [400, '{"error":{"message":"Your credit balance is too low"}}', /no credit left/],
    [404, 'no such model', /does not offer GPT X/],
    [403, '{"error":{"message":"Country not supported"}}', /Country not supported/],
  ];
  for (const [status, body, message] of cases) {
    const hosts = [];
    globalThis.fetch = async (url) => {
      hosts.push(new URL(url).host);
      return new Response(body, { status });
    };
    const own = [mine({ id: `own:${ID}/m${status}${body.length}` })];
    await assert.rejects(ask({ model: own[0].id, own }), (err) => message.test(err.message) && err.code === 'own_ai', `${status} ${body}`);
    assert.deepEqual(hosts, ['ai.example'], `${status}: asked once, and nobody else`);
  }
});

test('what a company does not accept is left out, and the question is asked again', async () => {
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(Object.keys(body));
    if (body.reasoning_effort && !body.stream_options) return new Response('{"error":{"message":"Function tools with reasoning_effort are not supported for this model"}}', { status: 400 });
    if (body.stream_options) return new Response('{"detail":"stream_options: extra inputs are not permitted"}', { status: 422 });
    if (body.tools) return new Response('{"error":{"message":"this model does not support tools"}}', { status: 400 });
    return sse('in words');
  };
  const own = [mine()];
  const events = await ask({ model: own[0].id, own, tools });
  assert.equal(bodies.length, 4, 'usage, then the thinking level, then the tools');
  assert.ok(events.some((e) => e.type === 'text' && e.text === 'in words'));
  assert.ok(events.some((e) => e.type === 'status' && /cannot use tools/.test(e.message)));
});

test('some companies want the thinking of every earlier step back, others refuse it', async () => {
  const sent = [];
  let answerTo;
  globalThis.fetch = async (url, init) => {
    const [, step] = JSON.parse(init.body).messages;
    sent.push(step.reasoning_content);
    const refusal = answerTo(step.reasoning_content);
    return refusal ? Response.json({ error: { message: refusal } }, { status: 400 }) : sse('ok');
  };
  const after = async (thinking) => {
    sent.length = 0;
    const own = [mine()];
    const call = { id: 'a', type: 'function', function: { name: 'f', arguments: '{}' } };
    const messages = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: null, tool_calls: [call], thinking }, { role: 'tool', tool_call_id: 'a', content: '1' }];
    const events = await ask({ model: own[0].id, own, tools, messages });
    assert.ok(events.some((e) => e.type === 'text' && e.text === 'ok'));
    assert.deepEqual(own[0].levels, ['low', 'high'], 'its thinking level is not what was refused');
    return [...sent];
  };
  // DeepSeek and Kimi, when another model made the earlier step: https://api-docs.deepseek.com/guides/thinking_mode.md
  for (const refusal of ['The `reasoning_content` in the thinking mode must be passed back to the API.', 'thinking is enabled but reasoning_content is missing in assistant tool call message at index 1']) {
    answerTo = (thinking) => !thinking && refusal;
    assert.deepEqual(await after(undefined), [undefined, ' ']);
  }
  answerTo = (thinking) => thinking && 'messages.1.assistant.reasoning_content: Extra inputs are not permitted';
  assert.deepEqual(await after({ model: mine().id, sent: { reasoning_content: 'So.' } }), ['So.', undefined]);
});

test('a model whose account was removed: Auto answers and says so', async () => {
  globalThis.fetch = async () => sse('hello');
  const events = await ask({ model: `own:${ID}/gone`, own: [] });
  assert.match(events[0].message, /not available any more/);
  assert.ok(events.some((e) => e.type === 'text'));
});

test('publicFetch refuses private addresses, redirects and endless answers', async () => {
  let init;
  globalThis.fetch = async (url, options) => {
    init = options;
    return new Response(new Uint8Array(51_000_000));
  };
  for (const host of ['localhost', '127.0.0.1', '10.0.0.5', '169.254.169.254', '[::1]']) await assert.rejects(publicFetch(`https://${host}/v1/models`), /blocked/, host);
  assert.equal(init, undefined, 'nothing was sent there');
  stub(dns, 'lookup', async () => [{ address: '93.184.216.34' }]);
  const res = await publicFetch('https://ai.example/v1/models');
  assert.equal(init.redirect, 'error');
  await assert.rejects(res.text(), /too large/);
});

test('adding an account checks the key first and stores it encrypted', async () => {
  stub(dns, 'lookup', async () => [{ address: '93.184.216.34' }]);
  stub(AiAccount, 'exists', async () => null);
  stub(AiAccount, 'countDocuments', async () => 0);
  let saved;
  stub(AiAccount, 'findOneAndUpdate', async (where, update) => {
    saved = { ...where, ...update.$set };
    return saved;
  });
  globalThis.fetch = async (url, { headers }) =>
    headers.Authorization === 'Bearer good' ? Response.json({ data: [{ id: 'm1' }] }) : new Response('who are you, bad?', { status: 401 });

  await assert.rejects(addAccount(ID, { company: 'openai', key: 'bad' }), (err) => err.status === 400 && /did not accept this key/.test(err.message));
  assert.equal(saved, undefined);
  for (const body of [{ company: 'nobody', key: 'good' }, { company: 'openai', key: '' }, { company: 'openai', key: 'two words' }, { company: 'other', key: 'good', baseUrl: 'http://ai.example' }, { company: 'other', key: 'good', baseUrl: 'ai' }]) {
    await assert.rejects(addAccount(ID, body), (err) => err.status === 400, JSON.stringify(body));
  }
  await addAccount(ID, { company: 'other', key: ' good ', baseUrl: 'https://ai.example/v1/chat/completions?x=1' });
  assert.equal(saved.auto, false, 'Auto only gets it when the user says so');
  await addAccount(ID, { company: 'other', key: 'good', baseUrl: 'https://ai.example/v1', auto: true });
  assert.equal(saved.auto, true);
  assert.equal(saved.baseUrl, 'https://ai.example/v1');
  assert.equal(saved.name, 'ai.example');
  assert.ok(saved.key && !saved.key.includes('good'));

  stub(AiAccount, 'find', () => ({ sort: async () => [{ _id: ID, ...saved }, { _id: ID, ...saved, key: 'unreadable' }] }));
  readRatings([{ id: 'maker/m1', created: 1, pricing: { completion: '0.00002' }, benchmarks: { artificial_analysis: { intelligence_index: 60 } }, reasoning: { supported_efforts: ['high'] } }]);
  const [model, ...rest] = await ownModels(ID);
  assert.deepEqual([model.id, model.apiKey, rest.length], [`own:${ID}/m1`, 'good', 0]);
  assert.deepEqual([model.auto, model.score, model.level, model.price, model.levels], [true, 60, 4, 20, ['high']], 'BolBhai knows how smart it is');
});

test('an Anthropic key is checked the way Anthropic wants it, and a refusal says why', async () => {
  stub(dns, 'lookup', async () => [{ address: '93.184.216.34' }]);
  stub(AiAccount, 'exists', async () => null);
  stub(AiAccount, 'countDocuments', async () => 0);
  stub(AiAccount, 'findOneAndUpdate', async (where, update) => update.$set);
  const add = () => addAccount(ID, { company: 'anthropic', key: 'sk-ant-1' });
  const refuse = (status, message) => Response.json({ type: 'error', error: { type: 'invalid_request_error', message } }, { status });
  globalThis.fetch = async (url, { headers }) =>
    headers['anthropic-version'] ? Response.json({ data: [{ id: 'claude-x' }] }) : refuse(400, 'anthropic-version: header is required');
  assert.deepEqual((await add()).models.map((m) => m.id), ['claude-x']);

  globalThis.fetch = async () => refuse(400, 'This organization has been disabled (sk-ant-1).');
  await assert.rejects(add(), (err) => /\(400\): This organization has been disabled/.test(err.message) && !err.message.includes('sk-ant-1'));
  globalThis.fetch = async () => refuse(400, 'This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header.');
  await assert.rejects(add(), /choose one workspace/);
  globalThis.fetch = async () => new Response('<html>Bad gateway</html>', { status: 502 });
  await assert.rejects(add(), /\(502\)\. Check the address/);
});

test('when the own models that Auto tried are resting, it goes on to the next own one', async () => {
  const own = ['rest1', 'rest2', 'rest3', 'works'].map((name, i) => mine({ id: `own:${ID}/${name}`, apiModel: name, auto: true, score: 60 - i, price: 1 }));
  let asked = [];
  globalThis.fetch = async (url, init) => {
    const { model } = JSON.parse(init.body);
    asked.push(model);
    return model.startsWith('rest') ? new Response('not for this key', { status: 404 }) : sse('hello');
  };
  await ask({ effort: 'high', own });
  assert.deepEqual(asked.slice(0, 3), ['rest1', 'rest2', 'rest3']);
  asked = [];
  await ask({ effort: 'high', own });
  assert.deepEqual(asked, ['works']);
});

test('a silent own model that Auto chose does not hold up the answer; one the user picked gets its time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const own = [mine({ id: `own:${ID}/quiet`, apiModel: 'quiet', auto: true, score: 60, price: 1 })];
  globalThis.fetch = (url, { body, signal }) =>
    JSON.parse(body).model === 'quiet' ? new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) : Promise.resolve(sse('hello'));
  const auto = ask({ effort: 'medium', own });
  await new Promise(setImmediate);
  t.mock.timers.tick(25_000);
  assert.equal((await auto).find((e) => e.type === 'text').text, 'hello');
  let over = false;
  const picked = assert.rejects(ask({ effort: 'medium', model: own[0].id, own }).finally(() => { over = true; }));
  await new Promise(setImmediate);
  t.mock.timers.tick(60_000);
  await new Promise(setImmediate);
  assert.equal(over, false, 'still waiting after a minute');
  for (let i = 0; i < 20 && !over; i += 1) {
    t.mock.timers.tick(60_000);
    await new Promise(setImmediate);
  }
  await picked;
});

test('a public answer never holds a key or an address', () => {
  const account = new AiAccount({ userId: ID, company: 'openai', name: 'OpenAI', baseUrl: 'https://ai.example/v1', key: seal('secret') });
  assert.deepEqual(Object.keys(account.toPublic()).sort(), ['auto', 'company', 'createdAt', 'id', 'modelCount', 'name']);
  assert.equal(new Set(COMPANIES.map((c) => c.id)).size, COMPANIES.length);
  for (const c of COMPANIES.filter((x) => x.id !== 'other')) assert.ok(c.baseUrl.startsWith('https://') && c.keysUrl.startsWith('https://'), c.id);
});

test('the live lists of free models: tried ones keep their text, others say they are new, and nothing that costs money or cannot use tools', () => {
  const row = (id, more) => ({ id, name: `Maker: ${id} (free)`, created: 1796000000, isFree: true, pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools'], context_length: 64_000, ...more });
  const rows = [
    row('new/model:free', { name: 'Maker: New Model (free)', architecture: { input_modalities: ['text', 'image'] } }),
    row('new/model', { name: 'Maker: New Model' }),
    row('particle-ai/particle-1:free'),
    row('paid/model:free', { pricing: { prompt: '0.001', completion: '0.002' } }),
    row('trick/model:free', { pricing: { prompt: '0', completion: '0.002' } }),
    row('nvidia/model:free'),
    row('stealth/model:free'),
    row('~maker/model-latest:free'),
    row('words/only:free', { supported_parameters: [] }),
    row('kilo/own-free'),
  ];
  const kilo = freeModelsIn(rows, 'kilo');
  assert.deepEqual(kilo.map((m) => m.id), ['kilo:new/model:free', 'kilo:particle-ai/particle-1:free', 'kilo:kilo/own-free'], 'each model once');
  assert.deepEqual([kilo[0].name, kilo[0].apiModel, kilo[0].vision, kilo[0].spare, kilo[0].context], ['New Model', 'new/model:free', true, true, 64_000]);
  assert.deepEqual([kilo[1].name, kilo[1].spare, kilo[1].context], ['Particle-1', false, 1_048_576]);
  const openRouter = freeModelsIn(rows, 'openrouter');
  assert.deepEqual(openRouter.map((m) => m.id), ['new/model:free', 'particle-ai/particle-1:free'], 'an account there may hold money, so only ":free" ids');
  assert.deepEqual(freeModelsIn(undefined, 'kilo'), []);
  assert.equal(modelChoice('ended/model:free'), 'ended/model:free', 'a saved choice that ended does not break the chat');
});
