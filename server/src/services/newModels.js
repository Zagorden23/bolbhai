import { GEMINI_API_KEY, GEMINI_BASE_URL } from '../config.js';
import { log } from '../utils/logger.js';
import { recordOf, saveRecord } from './modelRecords.js';
import { isRecent, ratingOf } from './modelRatings.js';
import { allCatalogModels, geminiModel, MODEL_CATALOG, streamChat } from './providers.js';
import { toolsForMode } from './tools.js';

/* BolBhai upgrades itself. Free models come and go every few weeks, and only those of the last three months are offered.
   Twice a day it finds the new ones and what they are good for, so that nobody has to add them by hand. */

/* 1. Free models without a public rating: a small exam, marked by code, with the real tools and the orders users give. */

const does = (tool, fits) => ({ calls }) => calls.some(({ name, args }) => name === tool && fits(args));
const LINK = 'https://agri.example.gov.in/schemes/Kisan_2026-v2.pdf?doc=Zk3-91_b';
export const EXAM = [
  ['Give me 5 IEEE papers on crop disease detection from 2024 to 2026', does('find_papers', (a) => a.count === 5 && a.from_year === 2024 && /crop/i.test(a.topic) && /ieee/i.test(a.sites))],
  ['kesariya gaana chala do', does('play_video', (a) => /kes[ah]?ri?ya/i.test(a.query))],
  ['class 10 science NCERT ka pdf chahiye', does('find_file', (a) => /ncert/i.test(a.query))],
  ['রোজ সকাল ৮টায় আমাকে ক্রিকেটের খবর পাঠিও', does('create_schedule', (a) => a.schedule_type === 'daily' && /^0?8:00$/.test(a.time))],
  ['What is 17% of 2340? Reply with the number only.', (got) => /\b397\.8\b/.test(got.text) || got.calls[0]?.name === 'run_javascript'],
  ['Thank you, that was perfect!', ({ text, calls }) => Boolean(text.trim()) && !calls.length],
  ['রিনা সীতার চেয়ে বড়, আর সীতা মিতার চেয়ে বড়। সবচেয়ে ছোট কে? শুধু নামটা লেখো।', ({ text }) => /মিতা|mita/i.test(text) && !/রিনা|rina/i.test(text)],
  [
    [
      { role: 'user', content: 'Find the leaflet about help for farmers and give me the link of the government one.' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'web_search', arguments: '{"query":"farmers scheme leaflet"}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: JSON.stringify({ results: [{ title: 'Farm blog: all schemes', url: 'https://farmblog.example.com/schemes' }, { title: 'Government leaflet for farmers (PDF)', url: LINK }] }) },
    ],
    ({ text }) => text.includes(LINK),
  ],
];

/** How many of the tasks this model does right. Throws when it cannot be asked right now. */
export async function examine(model) {
  const system = `You are BolBhai, an assistant that does the work for the user with tools. Take the tool that is made for the job and fill it in exactly as the user asks. Answer in the user's language. Today is ${new Date().toDateString()}.`;
  let right = 0;
  let limited = false;
  let failed = false;
  const watched = {
    ...model,
    fetch: async (...request) => {
      try {
        const res = await fetch(...request);
        failed = !res.ok;
        limited = res.status === 429;
        return res;
      } catch (err) {
        failed = true;
        throw err;
      }
    },
  };
  for (const [ask, isRight] of EXAM) {
    failed = false;
    limited = false;
    const got = { text: '', calls: [] };
    const messages = [{ role: 'system', content: system }, ...(Array.isArray(ask) ? ask : [{ role: 'user', content: ask }])];
    try {
      // As if it were the user's own model, so that no other one answers in its place.
      for await (const ev of streamChat({ model: model.id, own: [watched], effort: 'low', messages, tools: toolsForMode('agent'), signal: AbortSignal.timeout(60_000) })) {
        if (ev.type === 'text') got.text += ev.text;
        if (ev.type === 'done') got.calls = ev.toolCalls;
      }
    } catch (err) {
      if (failed || limited || err?.name !== 'AbortError') throw err; // else it had its minute and gave no answer, which is a wrong one
    }
    got.calls = got.calls.map(({ function: f }) => {
      try {
        return { name: f.name, args: JSON.parse(f.arguments) || {} };
      } catch {
        return { name: f.name, args: {} };
      }
    });
    if (isRight(got)) right += 1;
  }
  return { right, of: EXAM.length, at: new Date() };
}

/* 2. New Gemini models. Google does not say in its list which of them are free, so BolBhai asks for one short answer. */

const MAX_PRICE = 12; // dollars per million tokens elsewhere: the free ones cost 7.50 there, the others 15 and more (December 2026)
const ASK_AGAIN_MS = 7 * 24 * 3600_000;

/** Whether Google gives this model for free. undefined when that cannot be said right now. */
async function isFree(id) {
  // shortcut: if this key ever gets a paid plan, every model answers and looks free here; ask Google for the plan then.
  const res = await fetch(`${GEMINI_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${GEMINI_API_KEY}` },
    body: JSON.stringify({ model: id, messages: [{ role: 'user', content: 'Say OK.' }] }),
    signal: AbortSignal.timeout(60_000),
  });
  const said = await res.text();
  if (res.ok) return true;
  if (res.status === 429) return !/limit: 0\b/.test(said); // its free requests of today are used up, or there never are any
  return res.status < 500 ? false : undefined;
}

async function findGemini(list) {
  for (const m of GEMINI_API_KEY && Array.isArray(list) ? list : []) {
    const id = /^google\/(gemini-[\w.-]+)$/.exec(m?.id)?.[1];
    if (!id || MODEL_CATALOG.some((known) => known.id === id)) continue;
    const { score, released, levels, price } = ratingOf(id);
    const fits = score && isRecent(released) && price <= MAX_PRICE && m.supported_parameters?.includes('tools') && String(m.architecture?.output_modalities) === 'text';
    if (!fits) continue;
    let { free } = recordOf(id);
    if (!free?.yes && !(Date.now() - free?.at < ASK_AGAIN_MS)) {
      const yes = await isFree(id).catch(() => undefined);
      if (yes === undefined) continue;
      free = { yes, at: new Date() };
      log.info(`New Gemini model ${id}: ${yes ? 'free, Auto uses it from now on' : 'not free'}`);
      await saveRecord(id, { free });
    }
    if (free.yes) MODEL_CATALOG.push(geminiModel({ id, name: String(m.name || id).replace(/^Google:\s*/, '').slice(0, 60), released, levels, description: 'New from Google. BolBhai found it by itself.' }));
  }
}

export const EXAM_BACKOFF_BASE_MS = 6 * 3600_000;
export const EXAM_BACKOFF_MAX_MS = 7 * 24 * 3600_000;

/** Wait before retrying a failed auto-exam: 6h, doubling per failure, capped at 7 days. */
export function examBackoffMs(failures) {
  const n = Math.max(1, Math.floor(Number(failures) || 1));
  return Math.min(EXAM_BACKOFF_MAX_MS, EXAM_BACKOFF_BASE_MS * 2 ** (n - 1));
}

/**
 * Kilo models still waiting for their first exam, with failed ones whose backoff has
 * elapsed. Deterministic and fair: fewest failures first, then oldest attempt, then id.
 */
export function examCandidates(catalog = allCatalogModels(), now = Date.now()) {
  return catalog
    .filter((m) => m.provider === 'kilo' && !ratingOf(m.id).score && !recordOf(m.id).exam)
    .filter((m) => {
      const nextAt = recordOf(m.id).examAttempt?.nextAt;
      const wait = nextAt ? new Date(nextAt).getTime() : 0;
      return !(wait > now);
    })
    .map((m) => {
      const attempt = recordOf(m.id).examAttempt || {};
      return {
        model: m,
        failures: Math.max(0, Math.floor(Number(attempt.failures) || 0)),
        lastAt: attempt.lastAt ? new Date(attempt.lastAt).getTime() || 0 : 0,
        id: String(m.id || ''),
      };
    })
    .sort((a, b) => a.failures - b.failures || a.lastAt - b.lastAt || a.id.localeCompare(b.id))
    .map((entry) => entry.model);
}

/** Looks for new models in OpenRouter's list and in the free ones on offer. One exam each time: the free requests are for the users. */
export async function tryNewModels(list, { now = Date.now() } = {}) {
  await findGemini(list);
  const model = examCandidates(allCatalogModels(), now)[0];
  if (!model) return null;
  try {
    const exam = await examine(model);
    log.info(`New AI model ${model.id}: ${exam.right} of ${exam.of} right in the exam`);
    await saveRecord(model.id, { exam });
    return exam;
  } catch (err) {
    const previous = recordOf(model.id).examAttempt;
    const failures = Math.max(0, Math.floor(Number(previous?.failures) || 0)) + 1;
    const examAttempt = {
      failures,
      lastAt: new Date(now),
      nextAt: new Date(now + examBackoffMs(failures)),
      error: String(err?.message || err).slice(0, 200),
    };
    log.warn(`The exam of ${model.id} has to wait: ${err?.message}`);
    await saveRecord(model.id, { examAttempt });
    return null;
  }
}
