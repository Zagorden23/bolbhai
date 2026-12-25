import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.GEMINI_API_KEY = 'test-key';
process.env.OPENROUTER_API_KEY = '';
process.env.KILO_API_KEY = '';
const { ModelRecord } = await import('../models/ModelRecord.js');
const { loadRecords, noteModel, recordOf, standing } = await import('./modelRecords.js');
const { tryNewModels } = await import('./newModels.js');
const { allCatalogModels, findModel, modelChain, refreshFreeModels } = await import('./providers.js');

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const rowsOf = (rows) => ({ lean: async () => rows });
const NEW = Date.parse('2099-01-01') / 1000;
const model = (id, score, more) => ({
  id,
  name: `Lab: ${id.split('/')[1]} (free)`,
  created: NEW,
  isFree: true,
  pricing: { prompt: '0', completion: '0' },
  supported_parameters: ['tools'],
  context_length: 1_000_000,
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  benchmarks: { artificial_analysis: { intelligence_index: score } },
  ...more,
});
const gemini = (name, price, more) => model(`google/${name}`, 58, { name: `Google: ${name}`, isFree: false, pricing: { prompt: '0.000001', completion: String(price / 1e6) }, ...more });
const KILO = [model('lab/smart:free', 30), model('lab/light:free', 20), model('lab/newcomer:free', null)];
const LIST = [model('lab/champion', 65, { isFree: false }), ...KILO, gemini('gemini-9-open', 7.5), gemini('gemini-9-paid', 11), gemini('gemini-9-dear', 40), gemini('gemini-9-painter', 7.5, { architecture: { output_modalities: ['image', 'text'] } })];
const order = (effort) => modelChain('', effort).map((m) => m.id.replace(/^kilo:lab\/|:free$/g, '')).filter((id) => !id.startsWith('gemini'));

const tool = (name, args) => ({ tool_calls: [{ index: 0, id: 'c', function: { name, arguments: JSON.stringify(args) } }] });
/** A model that does every task of the exam right. */
function knowsAll(messages) {
  const said = messages.findLast((m) => m.role === 'user').content;
  if (/IEEE/.test(said)) return tool('find_papers', { topic: 'crop disease detection', count: 5, from_year: 2024, to_year: 2026, sites: ['ieee'] });
  if (/kesariya/.test(said)) return tool('play_video', { query: 'Kesariya' });
  if (/NCERT/.test(said)) return tool('find_file', { query: 'NCERT class 10 science' });
  if (/৮টায়/.test(said)) return tool('create_schedule', { schedule_type: 'daily', time: '08:00' });
  if (/2340/.test(said)) return { content: '397.8' };
  if (/leaflet/.test(said)) return { content: `Here: ${/https:[^"]+\.gov\.in[^"]+/.exec(messages.at(-1).content)[0]}` };
  return { content: /Thank/.test(said) ? 'You are welcome.' : 'মিতা' };
}

test('a model that fails here often comes later, a limit is no fault, and nothing is counted without a database', async (t) => {
  globalThis.fetch = async (url) => Response.json({ data: String(url).includes('kilo') ? KILO : LIST });
  await refreshFreeModels();
  assert.deepEqual(order('low'), ['light', 'smart', 'newcomer']);
  noteModel('kilo:lab/light:free', { asked: 1, failed: 1 });
  assert.equal(standing('kilo:lab/light:free'), 1);

  const now = new Date().toISOString().slice(0, 7);
  t.mock.method(ModelRecord, 'find', () => rowsOf([{ _id: 'light', counts: { [now]: { asked: 60, failed: 30 }, '2020-01': { asked: 9, failed: 9 } } }]));
  await loadRecords();
  assert.equal(standing('kilo:lab/light:free').toFixed(2), '0.66');
  assert.deepEqual(order('low'), ['smart', 'light', 'newcomer'], 'half of its answers never came');

  t.mock.method(ModelRecord, 'find', () => rowsOf([{ _id: 'light', counts: { [now]: { asked: 500, runs: 100, calls: 300 } } }]));
  await loadRecords();
  assert.equal(standing('lab/light:free'), 1.1, 'nothing went wrong');
  assert.equal(standing('nobody/knows'), 1);
});

test('BolBhai finds a new free Gemini model, and gives a new model work once it has passed the exam', async (t) => {
  t.mock.method(ModelRecord, 'find', () => rowsOf([]));
  await loadRecords();
  const saved = [];
  t.mock.method(ModelRecord, 'updateOne', async (where, what) => saved.push([where._id, what.$set]));
  const probed = [];
  globalThis.fetch = async (url, init) => {
    if (!init?.body) return Response.json({ data: String(url).includes('kilo') ? KILO : LIST });
    const { model: id, messages } = JSON.parse(init.body);
    if (/^gemini/.test(id)) {
      probed.push(id);
      const limit = id === 'gemini-9-open' ? 20 : 0; // its answers of today are used up, but there are some every day
      return new Response(`Quota exceeded for metric: generate_content_free_tier_requests, limit: ${limit}`, { status: 429 });
    }
    assert.equal(id, 'lab/newcomer:free', 'only the one nobody has rated is examined');
    return Response.json({ choices: [{ message: knowsAll(messages) }] });
  };
  assert.equal(order('low').at(-1), 'newcomer');
  await tryNewModels(await refreshFreeModels());
  assert.deepEqual(probed, ['gemini-9-open', 'gemini-9-paid'], 'not the dear one, and not the one that paints');
  assert.equal(findModel('gemini-9-open').score, 58);
  assert.equal(findModel('gemini-9-paid'), null);
  assert.deepEqual([recordOf('lab/newcomer').exam.right, recordOf('lab/newcomer').exam.of], [8, 8]);
  assert.deepEqual(saved.map(([id]) => id), ['gemini-9-open', 'gemini-9-paid', 'newcomer']);
  const now = allCatalogModels().find((m) => m.id === 'kilo:lab/newcomer:free');
  assert.deepEqual([now.spare, now.level, now.description], [false, 2, "New from Lab. 8 of 8 right in BolBhai's own test."]);
  assert.deepEqual(order('medium'), ['smart', 'newcomer', 'light'], 'after the smart one, before the light one');

  probed.length = 0;
  await tryNewModels(await refreshFreeModels());
  assert.deepEqual(probed, [], 'it remembers what it found out');
});
