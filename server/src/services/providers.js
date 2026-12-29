import crypto from 'node:crypto';
import { DateTime } from 'luxon';
import {
  GEMINI_API_KEY,
  GEMINI_BASE_URL,
  KILO_API_KEY,
  KILO_BASE_URL,
  OPENAI_API_KEY,
  OPENAI_BASE_URL,
  OPENAI_MODEL,
  OPENROUTER_API_KEY,
  OPENROUTER_BASE_URL,
} from '../config.js';
import { log } from '../utils/logger.js';
import { thinkingLevel, workStyle } from './effort.js';
import { isRecent, levelOf, ratingOf, readRatings, topScore } from './modelRatings.js';
import { noteModel, recordOf, standing } from './modelRecords.js';

/**
 * The free models everybody gets come from three places:
 *   Kilo        no account at all, so they work for every user from the first second. Kilo's terms allow an app to
 *               offer them to its own users (https://kilo.ai/terms).
 *   Google      Gemini's free tier, with this server's GEMINI_API_KEY.
 *   OpenRouter  with the user's own free account (services/openRouter.js), or a key this server shares.
 * Only models that came out in the last three months are offered (modelRatings.js). The lists of Kilo and OpenRouter
 * are read twice a day, so new models appear and ended or old ones go by themselves.
 *
 * These have been tried by hand (2026-12-23). score counts only while the public ratings have none for the model, and
 * BolBhai's own exam can raise it.
 */
const TRIED = [
  {
    id: 'particle-ai/particle-1:free',
    name: 'Particle-1',
    score: 31, // made from DeepSeek V4.1 Flash, which has 31
    released: '2026-10-29',
    levels: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    vision: true,
    context: 1_048_576,
    description: 'Quick and careful with tools, and it can see pictures.',
  },
  {
    id: 'prime-intellect/intellect-4:free',
    name: 'INTELLECT-4',
    score: 30, // made from DeepSeek V4 Flash
    released: '2026-12-20',
    levels: ['low', 'high', 'max'],
    context: 1_048_576,
    description: 'Made for long tasks with many steps.',
  },
  {
    id: 'upstage/solar-mini-4-5-free',
    name: 'Solar Mini 4.5',
    score: 23,
    released: '2026-11-25',
    context: 524_288,
    description: 'Fast answers to everyday questions.',
  },
  {
    id: 'reflection/beam-contributor',
    name: 'Beam 1.0',
    score: 15,
    released: '2026-12-01',
    context: 1_048_576,
    description: 'A backup for coding and tools.',
  },
  {
    id: 'recursive/flint-v1.1:free',
    name: 'Flint 1.1',
    score: 14,
    released: '2026-12-03',
    context: 262_144,
    description: 'A small, quick backup for code and tools.',
  },
];

// NVIDIA's free models are for trials only, "stealth" ones do not say who makes them, Toolcall cannot write a word, and
// the routers and "latest" names (~) may lead to any of these.
const LEFT_OUT = /^(nvidia|stealth|scaledown|kilo-auto|openrouter)\/|^~/;
const SOURCES = { kilo: { name: 'Kilo', prefix: 'kilo:' }, openrouter: { name: 'OpenRouter', prefix: '' } };

const fromSource = (source, m) => ({
  tools: true,
  vision: false,
  ...m,
  id: `${SOURCES[source].prefix}${m.id}`,
  apiModel: m.id,
  provider: source,
  providerName: SOURCES[source].name,
});

/**
 * The free models in the public list of Kilo or OpenRouter that can use tools. One that is neither tried nor rated may
 * be anything, so Auto only turns to it when nothing else is left (spare), until it has passed the exam (newModels.js).
 */
export function freeModelsIn(list, source) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .filter(
      (m) =>
        /^[\w.-]+\/[\w.:-]+$/.test(m?.id) &&
        !LEFT_OUT.test(m.id) &&
        // An OpenRouter account may hold money. Only ids that end in ":free" can never be charged there.
        (source === 'openrouter' ? m.id.endsWith(':free') : m.isFree === true) &&
        Number(m.pricing?.prompt) === 0 &&
        Number(m.pricing?.completion) === 0 &&
        m.supported_parameters?.includes('tools'),
    )
    .sort((a, b) => b.id.endsWith(':free') - a.id.endsWith(':free'))
    .map((m) => {
      const [, maker = '', name = m.id] = /^([^:]*):\s*(.*)$/.exec(m.name || '') || [];
      const tried = TRIED.find((t) => t.id === m.id);
      return fromSource(source, {
        name: name.replace(/\s*\(free\)\s*$/i, '').slice(0, 60),
        released: ratingOf(m.id).released || (m.created > 0 ? new Date(m.created * 1000).toISOString().slice(0, 10) : ''),
        levels: ratingOf(m.id).levels,
        vision: Boolean(m.architecture?.input_modalities?.includes('image')),
        context: Number(m.context_length) || 32_000,
        description: `New from ${maker || 'its maker'}. Not tried by BolBhai yet.`,
        ...tried,
        id: m.id,
        spare: !tried && !ratingOf(m.id).score,
      });
    })
    .filter((m) => !seen.has(m.name) && seen.add(m.name));
}

const freeModels = {
  kilo: TRIED.map((m) => fromSource('kilo', m)),
  openrouter: TRIED.filter((m) => m.id.endsWith(':free')).map((m) => fromSource('openrouter', m)),
};

/** Returns OpenRouter's whole list, or undefined when it could not be read. */
export async function refreshFreeModels() {
  const read = async (url) => {
    const res = await fetch(`${url}/models`, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
    return (await res.json()).data;
  };
  const [openrouter, kilo] = await Promise.allSettled([read(OPENROUTER_BASE_URL), read(KILO_BASE_URL)]);
  if (openrouter.value) readRatings(openrouter.value); // first: the lists below use it
  for (const [source, answer] of Object.entries({ openrouter, kilo })) {
    const models = freeModelsIn(answer.value, source);
    if (models.length) freeModels[source] = models; // a strange answer changes nothing
    else log.warn(`The free models of ${SOURCES[source].name} were not refreshed: ${answer.reason?.message || 'its list is empty'}`);
  }
  return openrouter.value;
}

/** Reads those lists now and twice a day, and lets `tryNew` look for new models in them each time. */
export function keepFreeModelsFresh(tryNew) {
  const read = () => refreshFreeModels().then(tryNew).catch((err) => log.warn(`The free models were not refreshed: ${err?.message}`));
  setInterval(read, 12 * 3600_000).unref();
  return read();
}

/**
 * Gemini models on Google's free tier (https://aistudio.google.com/docs/pricing). Both see images and call tools. Each
 * gives this server only about 20 free answers a day, for all users together, so Auto keeps them for hard work and
 * pictures. New ones are found by newModels.js.
 */
export const MODEL_CATALOG = [
  {
    id: 'gemini-helium',
    name: 'Gemini Helium',
    score: 55,
    released: '2026-12-18',
    levels: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    description: "Google's newest fast model. Best free choice for agents, coding and hard questions.",
  },
  {
    id: 'gemini-4-hydrogen',
    name: 'Gemini 4 Hydrogen',
    score: 50,
    released: '2026-11-12',
    levels: ['low', 'medium', 'high', 'xhigh'],
    description: 'Deep Gemini 4 reasoning for long, multi-step work.',
  },
].map(geminiModel);

/** They can read a million tokens, but the free tier takes about 250,000 a minute. */
export function geminiModel(m) {
  return { ...m, provider: 'google', providerName: 'Google Gemini', vision: true, tools: true, context: 250_000 };
}

function extraOpenAiModels() {
  if (!OPENAI_API_KEY || !OPENAI_MODEL) return [];
  return [
    {
      id: OPENAI_MODEL,
      provider: 'openai',
      providerName: 'OpenAI Compatible',
      name: OPENAI_MODEL,
      description: 'Configured OpenAI-compatible fallback model.',
      vision: true,
      tools: true,
      context: 128_000,
    },
  ];
}

// What passing BolBhai's own exam (newModels.js) is worth: this share of the smartest model of today. It is a little less
// than everyday work and easy questions ask for (ENOUGH), so a new model first has to do well as a stand-in.
const PASSED = [[0.85, 0.42], [0.6, 0.28]];

/** Adds what the public ratings say today, or else that exam. */
function rated(m) {
  const { exam } = recordOf(m.id);
  const passed = exam && PASSED.find(([least]) => exam.right / exam.of >= least);
  const score = ratingOf(m.apiModel || m.id).score ?? (Math.max(m.score || 0, passed ? passed[1] * topScore() : 0) || undefined);
  return {
    ...m,
    score,
    level: levelOf(score),
    spare: m.spare && !passed,
    ...(m.spare && exam && { description: m.description.replace('Not tried by BolBhai yet', `${exam.right} of ${exam.of} right in BolBhai's own test`) }),
  };
}

/** Every free model on offer, smartest first, whether or not this user can ask it (see availableModels). */
export function allCatalogModels() {
  return [...freeModels.kilo, ...(GEMINI_API_KEY ? MODEL_CATALOG : []), ...freeModels.openrouter]
    .filter((m) => isRecent(m.released))
    .concat(extraOpenAiModels())
    .map(rated)
    .sort((a, b) => Boolean(a.spare) - Boolean(b.spare) || (b.score || 0) - (a.score || 0));
}

export function providerStatus() {
  const list = [
    { id: 'kilo', name: 'Kilo', configured: true, detail: 'Free models for everybody, without an account' },
    {
      id: 'google',
      name: 'Google Gemini',
      configured: Boolean(GEMINI_API_KEY),
      detail: GEMINI_API_KEY ? 'Free models for everybody, without an account' : 'Set GEMINI_API_KEY to enable',
    },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      configured: Boolean(OPENROUTER_API_KEY),
      detail: OPENROUTER_API_KEY ? 'Shared by everyone who has not connected their own account' : 'Optional: each person can connect their own free account',
    },
  ];
  if (OPENAI_API_KEY && OPENAI_MODEL) {
    list.push({
      id: 'openai',
      name: 'OpenAI Compatible',
      configured: true,
      detail: `Connected (${OPENAI_MODEL})`,
    });
  }
  return list;
}

/** The models that can be asked right now. key = the OpenRouter key to use, if there is one. */
export function availableModels(key = '') {
  return allCatalogModels().filter((m) => key || m.provider !== 'openrouter');
}

export const findModel = (id) => allCatalogModels().find((m) => m.id === id) || null;

/** Models that run on the user's own computer through the desktop bridge (services/pcAgent.js). */
export const isPcModel = (id) => /^(agy|opencode):[\w./:-]{1,100}$/.test(String(id || ''));

/** Models of the user's own AI accounts (services/ownAi.js): own:<account>/<the company's name for the model>. */
export const isOwnModel = (id) => /^own:[a-f\d]{24}\/[\w./:@+~-]{1,150}$/.test(String(id || ''));

/**
 * A model choice as it is saved: '' means Auto, null means the id is unknown. Free models come and go, so one that has
 * ended is still a valid choice: it stays saved, and Auto answers.
 */
export function modelChoice(id) {
  if (!id || id === 'auto') return '';
  const wasFree = /^(gemini-[\w.-]{1,60}|kilo:[\w.-]{1,60}\/[\w.:-]{1,80}|[\w.-]{1,60}\/[\w.:-]{1,80}:free)$/.test(id);
  return wasFree || findModel(id) || isPcModel(id) || isOwnModel(id) ? String(id) : null;
}

// Models that answered "limit reached" (or were down) and when to try them again.
// shortcut: kept in this process's memory, so a restart or a second instance asks each model once more;
// move it to MongoDB if the app ever runs on several instances.
const coolUntil = new Map();
// Some limits belong to a whole account, and then a rest counts for all models of that account.
const accountOf = (key) => crypto.createHash('sha256').update(key).digest('base64url').slice(0, 12);
function accountFor(m, key) {
  if (m.provider === 'openrouter') return accountOf(key);
  if (m.provider === 'own') return accountOf(m.apiKey);
  return m.provider === 'kilo' ? 'kilo' : '';
}
const restId = (m, key) => (accountFor(m, key) ? `${accountFor(m, key)}|${m.id}` : m.id);
const restingUntil = (m, key) => Math.max(coolUntil.get(restId(m, key)) || 0, coolUntil.get(`${accountFor(m, key)}|*`) || 0);
const isCooling = (m, key) => restingUntil(m, key) > Date.now();
/** After connecting again, nothing the old connection ran into counts any more. */
export const forgetRests = (key) => {
  for (const id of coolUntil.keys()) if (id.startsWith(`${accountOf(key)}|`)) coolUntil.delete(id);
};
const BUSY_REST_MS = 5 * 60_000; // busy spells last minutes, and a busy model can take half a minute just to say so

/** How long a failed model should rest, from Google's error body. Daily quotas reset at midnight Pacific. */
export function cooldownMs(status, raw, now = Date.now()) {
  if (status === 429) {
    if (/PerDay/i.test(raw)) {
      return DateTime.fromMillis(now).setZone('America/Los_Angeles').plus({ days: 1 }).startOf('day').toMillis() - now;
    }
    const delay = /"retryDelay":\s*"([\d.]+)s"/.exec(raw);
    return delay ? Math.ceil(Number(delay[1]) * 1000) + 500 : 60_000;
  }
  if (status === 404) return 60 * 60_000;
  return status >= 500 ? BUSY_REST_MS : 0;
}

/**
 * The same for OpenRouter. account = true when the whole account has to rest, not only this model: its free requests
 * of the day (reset at midnight UTC) or of the minute are used up, or the key is refused.
 */
export function openRouterRest(status, raw, headers = new Headers(), now = Date.now()) {
  if (status === 401 || status === 402) return { ms: 60 * 60_000, account: true };
  if (status !== 429) return { ms: cooldownMs(status, raw, now), account: false };
  const reset = Number(headers.get('x-ratelimit-reset')) || 0; // only OpenRouter's own limits send this
  if (/per.day/i.test(raw)) return { ms: DateTime.fromMillis(now, { zone: 'utc' }).plus({ days: 1 }).startOf('day').toMillis() - now, account: true };
  if (reset > now || /per.min/i.test(raw)) return { ms: reset > now ? Math.min(reset - now, 24 * 3600_000) : 60_000, account: true };
  return { ms: Math.min((Number(headers.get('retry-after')) || 60) * 1000, 3600_000), account: false };
}

/**
 * The same for Kilo. Its own limit (per internet address or per key) rests all its models. A 429 that comes from the
 * company behind one model only means that this model is busy.
 */
export function kiloRest(status, raw, headers = new Headers(), now = Date.now()) {
  const wait = (Number(headers.get('retry-after')) || 0) * 1000;
  if (status === 401 || status === 402) return { ms: 60 * 60_000, account: true };
  if (status === 422 && /upstream_error|limit exceeded|daily limit|quota/i.test(raw)) {
    const reset = /resets\s+(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/i.exec(raw);
    const until = reset ? Date.parse(reset[1]) - now : 0;
    const ms = until > 0 ? Math.min(until, 24 * 3600_000) : 10 * 60_000;
    return { ms: Math.max(ms, BUSY_REST_MS), account: false };
  }
  if (status !== 429) return { ms: cooldownMs(status, raw, now), account: false };
  if (/PROMOTION_MODEL_LIMIT_REACHED|"error_type":\s*"rate_limit_exceeded"/i.test(raw)) return { ms: Math.min(Math.max(wait, 10 * 60_000), 3600_000), account: true };
  return { ms: Math.min(Math.max(wait, 30_000), 3600_000), account: false };
}

// Auto gives each job a model that is smart enough for it: this share of the smartest model there is today.
const ENOUGH = { low: 0.3, medium: 0.45 };
// An own model above this price is only asked when the user picks it: one long job on it can cost several dollars.
const AUTO_MAX_PRICE = 25; // dollars per million tokens it writes
const AUTO_OWN_MODELS = 3; // the best ones for this job; more would only delay the free models when that account fails

/**
 * The order in which Auto asks models.
 *   Easy questions   the lightest free model that is smart enough, so the answer comes fast.
 *   Everyday work    the lightest very smart one: the user's own if they allow it, else a free one.
 *   Hard work        the smartest first.
 * Google's free answers are few, so easy and everyday work only gets them when the others cannot answer. Pictures start
 * with Google, whose models are trained to point at things on a screen in the 0-1000 coordinates we use.
 * How smart a model is, comes from the public tests; how it did here so far (modelRecords.js) moves it up or down.
 */
function autoOrder(effort, eyes, kind = '') {
  const enough = eyes ? 0 : (ENOUGH[effort] || 0) * topScore();
  const turn = (m) => {
    if (m.provider === 'google') return 3;
    if (m.provider === 'own') return effort === 'medium' ? 0 : 2;
    return 1;
  };
  const isGoogle = (m) => m.provider === 'google' || m.company === 'google';
  const score = (m) => (m.score || 0) * standing(m.id, kind);
  return (a, b) => {
    const spare = Boolean(a.spare) - Boolean(b.spare);
    if (spare) return spare;
    if (eyes && (a.provider === 'google') !== (b.provider === 'google')) return a.provider === 'google' ? -1 : 1;
    const cheaper = (a.price || 0) - (b.price || 0);
    if (!enough) return score(b) - score(a) || turn(a) - turn(b) || cheaper;
    const fits = (score(b) >= enough) - (score(a) >= enough);
    if (fits) return fits;
    if (score(a) < enough) return score(b) - score(a);
    return turn(a) - turn(b) || (isGoogle(a) && isGoogle(b) ? score(b) - score(a) : score(a) - score(b)) || cheaper; // Google's smartest is also its quickest
  };
}

/**
 * Order in which models are tried: the user's pick first, then Auto's order. Resting models go last. eyes, ears = there
 * are pictures or a recording, which need a model that can see or hear.
 * own = the user's own models (services/ownAi.js). One they picked is asked alone: what they send to their own AI never
 * goes to another company without them knowing. Auto uses those of accounts where they allowed it (auto).
 */
export function modelChain(requested, effort, { key = '', eyes = false, ears = false, own = [], kind = '' } = {}) {
  const mine = own.find((m) => m.id === requested);
  if (mine) return [mine];
  const order = autoOrder(effort, eyes, kind);
  const allowed = own.filter((m) => m.auto && m.score && m.price <= AUTO_MAX_PRICE && m.tools !== false && (!eyes || m.vision) && !isCooling(m, key));
  const sorted = [...availableModels(key), ...allowed.sort(order).slice(0, AUTO_OWN_MODELS)]
    .filter((m) => (m.vision || !eyes) && (m.provider === 'google' || !ears))
    .sort(order);
  const chain = [...sorted.filter((m) => m.id === requested), ...sorted.filter((m) => m.id !== requested)];
  return [...chain.filter((m) => !isCooling(m, key)), ...chain.filter((m) => isCooling(m, key))];
}

export const resolveModel = (requested, effort, options) => modelChain(requested, effort, options)[0] || null;

const has = (type, messages) => messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === type));

// shortcut: a token is counted as 3 bytes, a little too many for English and about right for Hindi and Bengali.
function tokensOf({ role, content, ...rest }) {
  const parts = Array.isArray(content) ? content : [{ text: content }];
  const bytes = parts.reduce((n, p) => n + (p.type === 'image_url' ? 4500 : Buffer.byteLength(p.text || '')), 0);
  return Math.ceil((bytes + JSON.stringify(rest).length - 2) / 3);
}

/**
 * Leaves out the oldest of the `older` messages after the system prompt until the rest fits what the model can read. If
 * the run itself is too long for it, the results of its earlier steps are shortened, oldest first.
 */
export function fitHistory(messages, context, older = 0) {
  let spare = context * 0.8 - messages.reduce((n, m) => n + tokensOf(m), 0); // the rest is room for the answer
  let drop = 0;
  while (spare < 0 && drop < older) {
    drop += 1;
    spare += tokensOf(messages[drop]);
  }
  const kept = drop ? [messages[0], ...messages.slice(drop + 1)] : messages;
  if (spare >= 0) return kept;
  const lastStep = kept.findLastIndex((m) => m.tool_calls);
  return kept.map((m, i) => {
    if (spare >= 0 || m.role !== 'tool' || i > lastStep || m.content.length < 2_000) return m;
    const short = { ...m, content: `${m.content.slice(0, 1_500)}\n[The rest of this earlier result was left out because the task has become long. Use the tool again if you need it.]` };
    spare += tokensOf(m) - tokensOf(short);
    return short;
  });
}

// Gemini refuses a tool call without the signature it gave it. This is Google's own stand-in for calls another AI made:
// https://ai.google.dev/gemini-api/docs/thought-signatures
const OTHER_AI = { google: { thought_signature: 'skip_thought_signature_validator' } };
// These two refuse the ids that other companies' models give their tool calls, such as "functions.web_search:0".
const CALL_ID = { mistral: /^[a-z\d]{9}$/i, anthropic: /^[\w-]{1,64}$/ };

/** One run can move between models, so each gets the earlier tool calls the way it accepts them, and its own thinking back. */
export function toolCallsFor(provider, messages, candidate = {}) {
  const idFor = (id) => (!CALL_ID[provider] || CALL_ID[provider].test(id) ? id : crypto.createHash('sha256').update(id).digest('hex').slice(0, 9));
  return messages.map(({ thinking, ...m }) => {
    const own = thinking && thinking.model === candidate.id && candidate.thinking !== 'refused' ? thinking.sent : {};
    if (m.tool_call_id) return { ...m, tool_call_id: idFor(m.tool_call_id) };
    if (!m.tool_calls) return { ...m, ...own };
    const calls = m.tool_calls.map(({ extra_content: extra, ...rest }, i) => {
      const call = { ...rest, id: idFor(rest.id) };
      if (provider !== 'google') return call;
      return extra || i === 0 ? { ...call, extra_content: extra || OTHER_AI } : call;
    });
    return { ...m, tool_calls: calls, ...(candidate.thinking === 'needed' ? { reasoning_content: ' ' } : {}), ...own };
  });
}

function endpointFor(candidate, key) {
  if (candidate.provider === 'own') return candidate; // brings its own address and key
  if (candidate.provider === 'kilo') return { baseUrl: KILO_BASE_URL, apiKey: KILO_API_KEY };
  if (candidate.provider === 'openrouter') return { baseUrl: OPENROUTER_BASE_URL, apiKey: key };
  if (candidate.provider === 'openai') {
    return { baseUrl: OPENAI_BASE_URL, apiKey: OPENAI_API_KEY };
  }
  return { baseUrl: GEMINI_BASE_URL, apiKey: GEMINI_API_KEY };
}

export const NO_MODEL = 'No free AI model can do this right now. Please try again later, or add your own key in Settings → Preferences.';

export class ProviderError extends Error {
  constructor(message, { status = 0, code = 'provider_error', retryable = false } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

function abortError() {
  const err = new Error('The run was stopped.');
  err.name = 'AbortError';
  return err;
}

function sleepAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function extractProviderMessage(raw) {
  try {
    const j = JSON.parse(raw);
    return (j?.error?.message || j?.message || j?.detail || '').toString().slice(0, 240);
  } catch {
    return String(raw || '').slice(0, 200);
  }
}

// "billing" is not in here on purpose: Google also says it when only the free requests of the day are used up.
const NO_MONEY = /insufficient.(quota|balance|credit|funds)|credit balance|(available|out of|no) credits|payment required/i;
const NO_LEVELS = /reasoning|effort|thinking/i;
// The thinking of earlier steps. DeepSeek and Kimi want it with every tool call, also with those another model made.
const THINKING_FIELD = /reasoning_(content|details)|messages\S*\breasoning\b/i;
const NO_TOOLS = /support[^.]{0,60}\b(tool|function)|\b(tool|function)[^.]{0,80}(support|enable)/i;

/** What went wrong with the user's own AI account, said so that they can put it right. */
function ownError(status, raw, { name, providerName }) {
  const say = (message, retryable = false) => new ProviderError(message, { status, code: 'own_ai', retryable });
  if (status === 402 || NO_MONEY.test(raw)) return say(`Your ${providerName} account has no credit left. Add some there, or choose Auto, which is free.`);
  if (status === 401 || (status === 400 && /api.?key/i.test(raw))) return say(`${providerName} refused your key. Add it again in Settings → Preferences, or choose Auto.`);
  if (status === 404) return say(`${providerName} does not offer ${name} to your account. Choose another model.`);
  if (status === 429) return say(`Your ${providerName} account is at its limit for now. Try again later, or choose Auto.`);
  if (status >= 500) return say(`${providerName} is very busy right now. Try again in a minute, or choose Auto.`, true);
  return say(`${providerName} did not accept this request for ${name}: ${extractProviderMessage(raw) || `error ${status}`}`);
}

function httpError(status, raw, candidate) {
  const { provider } = candidate;
  if (provider === 'own') return ownError(status, raw, candidate);
  const detail = extractProviderMessage(raw);
  if (provider === 'openrouter') {
    const setup = (message) => new ProviderError(message, { status, code: 'openrouter_setup' });
    if (status === 401) return setup('OpenRouter refused this connection. Connect it again in Settings → Preferences.');
    if (status === 402) return setup('Your OpenRouter account has a negative balance, so it refuses even free models.');
    if (/data policy/i.test(detail)) return setup('Your OpenRouter privacy settings block this free model. You can change that at openrouter.ai/settings/privacy.');
    if (status === 403) return new ProviderError(`OpenRouter did not accept this request. ${detail}`.trim(), { status, code: 'bad_request' });
  }
  if (status === 429) {
    return new ProviderError('The free limit of every AI model is used up for now. Please try again later.', {
      status,
      code: 'rate_limited',
      retryable: false,
    });
  }
  if (status === 401 || status === 403) {
    return new ProviderError(`${candidate.providerName} did not let this server in. Please try again later, or choose another model.`, {
      status,
      code: 'auth_failed',
      retryable: false,
    });
  }
  if (status === 404) {
    return new ProviderError('The selected model is not available for this API key.', {
      status,
      code: 'model_unavailable',
      retryable: false,
    });
  }
  if (status >= 500) {
    return new ProviderError('The AI models are very busy right now. Please try again in a minute.', {
      status,
      code: 'model_busy',
      retryable: true,
    });
  }
  return new ProviderError(detail ? `The model rejected the request: ${detail}` : 'The model rejected the request.', {
    status,
    code: 'bad_request',
    retryable: status === 408,
  });
}

function normalizeUsage(raw, messages, completionText) {
  const p = Number(raw?.prompt_tokens ?? raw?.input_tokens ?? 0);
  const c = Number(raw?.completion_tokens ?? raw?.output_tokens ?? 0);
  const t = Number(raw?.total_tokens ?? raw?.total ?? 0);
  if (p || c || t) {
    return { promptTokens: p, completionTokens: c, totalTokens: t || p + c, estimated: false };
  }
  const promptChars = JSON.stringify(messages || []).length;
  const completionChars = String(completionText || '').length;
  const pe = Math.ceil(promptChars / 4);
  const ce = Math.max(1, Math.ceil(completionChars / 4));
  return { promptTokens: pe, completionTokens: ce, totalTokens: pe + ce, estimated: true };
}

function mergeToolCalls(acc, deltaCalls) {
  for (const tc of deltaCalls || []) {
    const list = acc.list;
    let entry = null;
    if (tc.id) {
      entry = list.find((e) => e.id === tc.id) || null;
      if (!entry) {
        entry = { id: tc.id, name: '', arguments: '', extra_content: null };
        list.push(entry);
      }
      if (Number.isInteger(tc.index)) acc.byIndex.set(tc.index, entry);
    } else if (Number.isInteger(tc.index) && acc.byIndex.has(tc.index)) {
      entry = acc.byIndex.get(tc.index);
    } else {
      entry = list[list.length - 1] || null;
      if (!entry || Number.isInteger(tc.index)) {
        entry = { id: '', name: '', arguments: '', extra_content: null };
        list.push(entry);
        if (Number.isInteger(tc.index)) acc.byIndex.set(tc.index, entry);
      }
    }
    const duplicate = tc.id && list.filter((e) => e.id === tc.id).length > 1;
    if (duplicate) continue;
    if (tc.id) entry.id = tc.id;
    if (tc.function?.name && !entry.name) entry.name = tc.function.name;
    if (typeof tc.function?.arguments === 'string') {
      if (!(entry.arguments === tc.function.arguments && tc.id)) entry.arguments += tc.function.arguments;
    }
    if (tc.extra_content) entry.extra_content = tc.extra_content;
  }
}

function finalizeToolCalls(acc) {
  const out = [];
  let n = 0;
  for (const entry of acc.list) {
    n += 1;
    if (!entry.name) continue;
    const call = {
      id: entry.id || `call_${Date.now()}_${n}`,
      type: 'function',
      function: { name: entry.name, arguments: entry.arguments || '{}' },
    };
    if (entry.extra_content) call.extra_content = entry.extra_content;
    out.push(call);
  }
  return out;
}

function stringifyContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === 'string' ? p : p?.text || ''))
      .filter(Boolean)
      .join('\n');
  }
  return content == null ? '' : String(content);
}

/** Adds a piece of the model's thinking. Between the steps of a run it must get all of it back, unchanged. */
function mergeThinking(acc, { reasoning_content: content, reasoning, reasoning_details: details }) {
  if (content || reasoning) {
    acc.field = content ? 'reasoning_content' : 'reasoning';
    acc.text += content || reasoning;
  }
  for (const piece of details || []) {
    const last = acc.details.at(-1);
    if (piece.type === 'reasoning.text' && last?.type === piece.type && last.index === piece.index) {
      last.text = `${last.text || ''}${piece.text || ''}`;
      if (piece.signature) last.signature = piece.signature;
    } else acc.details.push({ ...piece });
  }
}

/** The end of an answer. cut = it is not whole: the model reached its limit, or the line broke. */
function doneEvent(candidate, messages, { text, toolCalls, usage, finishReason, thinking, cut }) {
  const sent = thinking.details.length ? { reasoning_details: thinking.details } : thinking.text ? { [thinking.field]: thinking.text } : null;
  return {
    type: 'done',
    toolCalls,
    usage: normalizeUsage(usage, messages, text + toolCalls.map((c) => c.function.arguments).join('')),
    finishReason,
    cut: cut || finishReason === 'length',
    thinking: sent ? { model: candidate.id, sent } : undefined,
    model: candidate.id,
    modelName: candidate.name,
    level: candidate.level,
  };
}

async function* parseSseResponse(res, candidate, messages, state) {
  const acc = { list: [], byIndex: new Map() };
  const thinking = { field: '', text: '', details: [] };
  let usageRaw = null;
  let finishReason = '';
  let ended = false;
  let fullText = '';
  const decoder = new TextDecoder();
  let buffer = '';
  state.soFar = () =>
    doneEvent(candidate, messages, { text: fullText, toolCalls: finalizeToolCalls(acc), usage: usageRaw, finishReason, thinking, cut: !finishReason && !ended });

  const handleData = (payload) => {
    if (payload === '[DONE]') ended = true;
    if (!payload || ended) return null;
    let j;
    try {
      j = JSON.parse(payload);
    } catch {
      return null;
    }
    if (j.error) {
      throw new ProviderError(extractProviderMessage(JSON.stringify(j)) || 'The model stream returned an error.', {
        status: j.error.code || 502,
        code: 'stream_error',
        retryable: false,
      });
    }
    if (j.usage) usageRaw = j.usage;
    const choice = j.choices?.[0];
    if (!choice) return null;
    const delta = choice.delta || choice.message || {};
    let text = '';
    if (typeof delta.content === 'string') text = delta.content;
    else if (Array.isArray(delta.content)) {
      text = delta.content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('');
    }
    if (text) {
      state.emitted = true;
      fullText += text;
    }
    if (delta.tool_calls) mergeToolCalls(acc, delta.tool_calls);
    mergeThinking(thinking, delta);
    if (choice.finish_reason) finishReason = choice.finish_reason;
    return {
      text,
      progress: Boolean(text || delta.tool_calls?.length),
      reasoning: Boolean(delta.reasoning_content || delta.reasoning || delta.reasoning_details?.length),
    };
  };

  function* readLine(line) {
    if (line.startsWith(':')) state.onComment(); // e.g. ": OPENROUTER PROCESSING"
    if (!line.startsWith('data:')) return;
    const out = handleData(line.slice(5).trim());
    if (out?.progress || out?.reasoning) state.heardAt = Date.now();
    if (out?.progress) state.onProgress();
    state.onChunk();
    if (out?.reasoning && !state.thinkingNoted) {
      state.thinkingNoted = true;
      yield { type: 'status', message: `${candidate.name} is thinking…` };
    }
    if (out?.text) yield { type: 'text', text: out.text };
  }

  for await (const chunk of res.body) {
    if (state.signal?.aborted) throw abortError();
    buffer += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      yield* readLine(line);
    }
  }
  yield* readLine(buffer + decoder.decode());
  yield state.soFar();
}

async function* parseJsonResponse(res, candidate, messages, state) {
  const j = await res.json();
  if (j.error) {
    throw new ProviderError(extractProviderMessage(JSON.stringify(j)) || 'The model returned an error.', {
      status: j.error.code || 502,
      code: 'stream_error',
    });
  }
  const msg = j.choices?.[0]?.message || {};
  const text = stringifyContent(msg.content);
  if (text) {
    state.emitted = true;
    yield { type: 'text', text };
  }
  const toolCalls = [];
  let n = 0;
  for (const tc of msg.tool_calls || []) {
    n += 1;
    if (!tc.function?.name) continue;
    const call = {
      id: tc.id || `call_${Date.now()}_${n}`,
      type: 'function',
      function: { name: tc.function.name, arguments: tc.function.arguments || '{}' },
    };
    if (tc.extra_content) call.extra_content = tc.extra_content;
    toolCalls.push(call);
  }
  if (text || toolCalls.length) state.onProgress();
  const thinking = { field: '', text: '', details: [] };
  mergeThinking(thinking, msg);
  yield doneEvent(candidate, messages, { text, toolCalls, usage: j.usage, finishReason: j.choices?.[0]?.finish_reason || '', thinking });
}

// How long a model may stay silent before the next one takes over. Easy questions are answered in seconds or not at
// all; only deep thinking may be quiet for longer. Once a model has begun to answer, it gets at least a minute.
const PATIENCE_MS = { low: 10_000, medium: 25_000, high: 90_000 };
function silenceMs(candidate, effort, begun) {
  let patience = PATIENCE_MS[effort] || 180_000;
  if (effort === 'low' && SOURCES[candidate.provider]) patience = 5_000; // these start in about a second, Google in up to five
  return Math.min(begun ? Math.max(patience, 60_000) : patience, candidate.level === 1 ? 60_000 : 180_000);
}

// Silence alone is not the whole story: a model can trickle reasoning-only chunks that reset the silence timer
// while producing nothing the user can see. So every attempt also has a first-content deadline (real text or a
// tool call must appear by then, whatever else arrived) and a total deadline, after which the next model answers.
const FIRST_CONTENT_MS = { low: 30_000, medium: 60_000, high: 120_000 };
export function firstContentMs(candidate, effort) {
  return Math.min(FIRST_CONTENT_MS[effort] || 240_000, candidate.level === 1 ? 60_000 : Number.POSITIVE_INFINITY);
}
const TOTAL_CALL_MS = { low: 180_000, medium: 300_000, high: 600_000 };
export function totalCallMs(candidate, effort) {
  return TOTAL_CALL_MS[effort] || 900_000;
}

// Some servers send a long tool call, such as a whole web page, in one piece at the end. Until then only their signs of
// life arrive (": KILO PROCESSING"). Measured on INTELLECT-4: 72 seconds for a page of 58,000 characters.
const WRITING_MS = 120_000;
const LONG_CALL = 1_000; // characters of a broken-off tool call that are worth keeping; a shorter one is simply made again

// Google's per-minute limit frees a few places at a time and busy spells come and go, so its hints when to come back
// are no use with many people waiting. A question nobody could answer is simply asked again for this long.
const KEEP_TRYING_MS = 90_000;

// One silent model after another must not keep a question waiting for many minutes: the whole first round is bounded
// too. A model that has started answering is never cut short by this, only the wait for it to begin.
const CHAIN_WAIT_MS = { low: 45_000, medium: 90_000, high: 210_000 };
export function chainWaitMs(effort) {
  return CHAIN_WAIT_MS[effort] || 300_000;
}

/** How long the model that refused rests, and whether its whole account does. */
function restAfter(candidate, status, raw, headers, picked) {
  if (candidate.provider === 'openrouter') return openRouterRest(status, raw, headers);
  if (candidate.provider === 'kilo') return kiloRest(status, raw, headers);
  const refused = candidate.provider === 'own' && ([401, 402].includes(status) || NO_MONEY.test(raw));
  if (refused) return { ms: picked ? 0 : 60 * 60_000, account: true }; // the user may put it right and ask it again at once
  return { ms: cooldownMs(status, raw), account: false };
}

/** Tells the model how to work, by how smart it is. Models can change in the middle of a run, so this is added last. */
function withWorkStyle(messages, level) {
  const [first, ...rest] = messages;
  const style = first.role === 'system' ? workStyle(level) : '';
  return style ? [{ ...first, content: `${first.content}\n\n## How to work\n${style}` }, ...rest] : messages;
}

/**
 * Asks the models in turn until one answers.
 * key: the OpenRouter key to use. own: the models of the user's own AI accounts. older: how many messages after the
 * system prompt are earlier chat, which may be left out when a model cannot read that much.
 * inRun: this is a step of an agent run, which can go on from half an answer. What has arrived of a broken one is then
 * handed over (cut: true) instead of an error.
 */
export async function* streamChat({ model, effort, messages, tools = [], toolChoice = 'auto', signal, key = '', own = [], older = 0, giveUpAt = 0, kind = '', inRun = false }) {
  const startedAt = Date.now();
  const eyes = has('image_url', messages);
  const all = modelChain(model, effort, { key, eyes, ears: has('input_audio', messages), own, kind });
  if (!all.length) throw new ProviderError(NO_MODEL, { code: 'no_provider' });
  const mine = own.find((m) => m.id === model) || null; // picked by the user; one that Auto chose is a model like the others
  if (mine && eyes && mine.vision === false) {
    throw new ProviderError(`${mine.name} cannot see pictures. Choose Auto or another model for this.`, { code: 'own_ai' });
  }
  const pace = mine ? 'max' : effort; // nobody else steps in for the user's own model, so it gets all the time it needs
  const picked = findModel(model);
  let lastError = null;
  let stopAt = giveUpAt; // absolute deadline for the busy wait (set once the first round is over)
  let firstPass = true;
  const timedOut = new Set(); // models that stayed silent too long: never asked again while waiting for others
  const outcome = new Map(); // restId -> transient (refused quickly) | timeout | dead (not worth asking again)

  pass: while (true) {
    let chain;
    let skipCooling = false;
    if (firstPass) {
      // Resting models are skipped. When every model is resting, the ones at their daily limit are still left alone.
      const awake = all.filter((m) => !isCooling(m, key));
      const soon = all.filter((m) => restingUntil(m, key) - startedAt <= BUSY_REST_MS);
      chain = [awake, soon, all].find((list) => list.length);
      skipCooling = chain === awake;
      if (picked && chain[0].id !== model) {
        const why =
          picked.provider === 'openrouter' && !key
            ? 'needs your free OpenRouter account (Settings → Preferences)'
            : eyes && !picked.vision
              ? 'cannot see pictures'
              : 'is not available right now';
        yield { type: 'status', message: `${picked.name} ${why}. ${chain[0].name} is answering instead.` };
      } else if (model && !picked && !mine) {
        yield { type: 'status', message: `The model you chose is not available any more. ${chain[0].name} is answering instead.` };
      }
    } else {
      // A retry only asks models that refused quickly (busy or a short limit) and are about to be free. A model that
      // timed out is left alone, so one slow round can never turn into minutes of waiting.
      const now = Date.now();
      const retryable = all.filter((m) => {
        const id = restId(m, key);
        if (timedOut.has(id) || outcome.get(id) === 'dead' || outcome.get(id) === 'timeout') return false;
        if (outcome.get(id) === 'transient') return true;
        // A model skipped earlier because its whole OpenRouter account was resting may be ready now.
        return outcome.get(id) === undefined && restingUntil(m, key) - now <= BUSY_REST_MS;
      });
      const awake = retryable.filter((m) => !isCooling(m, key));
      const soon = retryable.filter((m) => isCooling(m, key));
      chain = awake.length ? awake : soon;
      skipCooling = chain === awake;
      if (!chain.length) break;
    }

    // While waiting for the first visible content, an attempt may not wait past the round's deadline.
    let roundEnd = firstPass ? startedAt + chainWaitMs(pace) : Number.POSITIVE_INFINITY;
    const waitUntil = () => Math.min(roundEnd, stopAt || Number.POSITIVE_INFINITY);

    chainLoop: for (let ci = 0; ci < chain.length; ci += 1) {
      if (signal?.aborted) throw abortError();
      if (Date.now() >= waitUntil()) break;
      const candidate = chain[ci];
      const { baseUrl, apiKey } = endpointFor(candidate, key);
      if ((!apiKey && candidate.provider !== 'kilo') || (skipCooling && isCooling(candidate, key))) continue; // its account has just run out
      const attempts = ci === 0 && (model || chain.length === 1) ? 2 : 1; // on Auto the next model is the second try

      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        if (signal?.aborted) throw abortError();
        if (Date.now() >= waitUntil()) break chainLoop;
        const silence = new AbortController();
        const state = {
          emitted: false,
          signal,
          onChunk: () => listen(true),
          onProgress: () => {
            state.begun ||= Date.now(); // text, or a tool call that is still being written
            clearTimeout(firstTimer);
          },
          heardAt: 0, // when it last sent thinking, text or a piece of a tool call
          onComment: () => {
            const quiet = Date.now() - state.heardAt;
            if (!state.heardAt || quiet > WRITING_MS) return; // still in the queue, or stuck
            if (quiet > 5_000) state.onProgress();
            listen(true);
          },
          thinkingNoted: false,
        };
        let silenceTimer;
        let firstTimer;
        let deadlineHit = false;
        const fireTimeout = () => {
          if (!state.begun && Date.now() >= waitUntil()) deadlineHit = true;
          silence.abort(new ProviderError(`${candidate.name} took too long to answer.`, { code: 'timeout' }));
        };
        // Before the model has begun to answer, the round deadline caps its patience. Once it is answering, its own
        // budgets apply so a reply already arriving is not cut short.
        const waitMs = (ms) => (state.begun ? ms : Math.min(ms, waitUntil() - Date.now()));
        const listen = (begun) => {
          clearTimeout(silenceTimer);
          const ms = waitMs(silenceMs(candidate, pace, begun));
          if (ms <= 0) {
            fireTimeout();
            return;
          }
          silenceTimer = setTimeout(fireTimeout, ms);
        };
        const firstWait = Math.max(0, waitMs(firstContentMs(candidate, pace)));
        if (firstWait > 0) firstTimer = setTimeout(fireTimeout, firstWait);
        const totalTimer = setTimeout(fireTimeout, totalCallMs(candidate, pace));
        const useTools = tools.length > 0 && candidate.tools !== false;

        if (ci > 0 || attempt > 1) {
          const note =
            ci > 0
              ? `${candidate.name} stepping in${attempt > 1 ? ' (retry)' : ''}…`
              : `Reconnecting to ${candidate.name}…`;
          yield { type: 'status', message: note };
        }

        try {
          if (firstWait <= 0) {
            fireTimeout();
            throw new ProviderError(`${candidate.name} took too long to answer.`, { code: 'timeout' });
          }
          const body = {
            model: candidate.apiModel || candidate.id,
            messages: withWorkStyle(fitHistory(toolCallsFor(candidate.company || candidate.provider, messages, candidate), candidate.context, older), candidate.level),
            stream: true,
          };
          if (!candidate.noUsage) body.stream_options = { include_usage: true };
          const level = thinkingLevel(candidate.levels, effort);
          if (level) body.reasoning_effort = level;
          if (useTools) {
            body.tools = tools;
            body.tool_choice = toolChoice;
          }

          listen(false);
          const res = await (candidate.fetch || fetch)(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
            },
            body: JSON.stringify(body),
            signal: signal ? AbortSignal.any([signal, silence.signal]) : silence.signal,
          });

          if (!res.ok) {
            const raw = await res.text().catch(() => '');
            if (process.env.DEBUG_AI) {
              console.warn('[ai error]', candidate.id, res.status, raw.slice(0, 1200));
            }
            log.warn(`AI model ${candidate.id} answered ${res.status}`);
            // Companies differ in what they accept. What a model refuses is left out from here on.
            if (!candidate.thinking && [400, 422].includes(res.status) && THINKING_FIELD.test(raw)) {
              candidate.thinking = /missing|must be|required/i.test(raw) ? 'needed' : 'refused';
              attempt -= 1;
              continue;
            }
            if (candidate.provider === 'own' && [400, 404, 422].includes(res.status)) {
              const usageRefused = !candidate.noUsage && /stream_options/i.test(raw);
              const levelRefused = !usageRefused && level && NO_LEVELS.test(raw);
              const toolsRefused = !usageRefused && !levelRefused && useTools && NO_TOOLS.test(raw);
              if (usageRefused) candidate.noUsage = true;
              if (levelRefused) candidate.levels = undefined;
              if (toolsRefused) {
                candidate.tools = false;
                yield { type: 'status', message: `${candidate.name} cannot use tools, so it answers in words only.` };
              }
              if (usageRefused || levelRefused || toolsRefused) {
                attempt -= 1;
                continue;
              }
            }
            const err = httpError(res.status, raw, candidate);
            lastError = err;
            if (res.status >= 500) noteModel(candidate.id, { asked: 1, failed: 1 }, { kind }); // a limit is not its fault
            if (err.retryable && attempt < attempts) {
              const nap = stopAt ? Math.min(450 * attempt, Math.max(0, stopAt - Date.now())) : 450 * attempt;
              await sleepAbort(nap, signal);
              if (stopAt && Date.now() >= stopAt) break pass;
              continue;
            }
            const rest = restAfter(candidate, res.status, raw, res.headers, Boolean(mine));
            if (rest.ms) coolUntil.set(rest.account ? `${accountFor(candidate, key)}|*` : restId(candidate, key), Date.now() + rest.ms);
            const id = restId(candidate, key);
            if (rest.ms > 0 && rest.ms <= BUSY_REST_MS) outcome.set(id, 'transient');
            else outcome.set(id, 'dead');
            if (err.code === 'openrouter_setup' || (err.code === 'own_ai' && !mine)) yield { type: 'status', message: err.message };
            break;
          }

          const ct = (res.headers.get('content-type') || '').toLowerCase();
          const answer = ct.includes('text/event-stream') && res.body ? parseSseResponse : parseJsonResponse;
          for await (const ev of answer(res, candidate, messages, state)) {
            if (inRun && ev.type === 'done' && !state.emitted && !ev.toolCalls.length) {
              throw new ProviderError(`${candidate.name} gave an empty answer. Please try again.`, { code: 'empty' });
            }
            yield ev;
          }
          noteModel(candidate.id, { asked: 1 }, { kind });
          return;
        } catch (err) {
          if (signal?.aborted) throw abortError();
          const soFar = inRun ? state.soFar?.() : null;
          if (state.emitted ? soFar : soFar?.toolCalls.some((c) => c.function.arguments.length >= LONG_CALL)) {
            log.warn(`AI model ${candidate.id} broke off in the middle`);
            noteModel(candidate.id, { asked: 1, failed: 1 }, { kind });
            coolUntil.set(restId(candidate, key), Date.now() + BUSY_REST_MS); // another model goes on
            yield { ...soFar, cut: true };
            return;
          }
          if (silence.signal.aborted) {
            // Our own deadline fired (silence, first-content, total, or the round deadline): cool this model and let
            // the next one answer, even if the fetch surfaces it as a plain AbortError.
            const terr = new ProviderError(`${candidate.name} took too long to answer.`, { code: 'timeout' });
            if (!deadlineHit) noteModel(candidate.id, { asked: 1, failed: 1 }, { kind });
            if (state.emitted) throw terr;
            if (deadlineHit) {
              // The round or retry deadline is over: this is not the model's own failure.
              if (!lastError) lastError = terr;
              break chainLoop;
            }
            lastError = terr;
            log.warn(`AI model ${candidate.id} gave no answer (timeout)`);
            const id = restId(candidate, key);
            coolUntil.set(id, Date.now() + BUSY_REST_MS);
            timedOut.add(id);
            outcome.set(id, 'timeout');
            break;
          }
          if (err?.name === 'AbortError') throw abortError();
          if (state.emitted || err instanceof ProviderError) noteModel(candidate.id, { asked: 1, failed: 1 }, { kind }); // not when the network failed
          if (state.emitted) {
            if (err instanceof ProviderError) throw err;
            throw new ProviderError('The model stream was interrupted. Please try again.', {
              code: 'stream_interrupted',
            });
          }
          const normalized =
            err instanceof ProviderError
              ? err
              : new ProviderError('Network error while contacting the AI provider. Please try again.', {
                  code: 'network_error',
                  retryable: true,
                });
          lastError = normalized;
          log.warn(`AI model ${candidate.id} gave no answer (${normalized.code})`);
          if (normalized.retryable && attempt < attempts) {
            const nap = stopAt ? Math.min(450 * attempt, Math.max(0, stopAt - Date.now())) : 450 * attempt;
            await sleepAbort(nap, signal);
            if (stopAt && Date.now() >= stopAt) break pass;
            continue;
          }
          const id = restId(candidate, key);
          if (['timeout', 'stream_error', 'empty'].includes(normalized.code)) coolUntil.set(id, Date.now() + BUSY_REST_MS);
          if (normalized.code === 'timeout') {
            timedOut.add(id);
            outcome.set(id, 'timeout');
          } else if (normalized.retryable || ['stream_error', 'empty'].includes(normalized.code)) {
            outcome.set(id, 'transient');
          } else {
            outcome.set(id, 'dead');
          }
          break;
        } finally {
          clearTimeout(silenceTimer);
          clearTimeout(firstTimer);
          clearTimeout(totalTimer);
          if (state.begun) roundEnd += Date.now() - state.begun; // its time at work is not time the others kept us waiting
        }
      }
    }

    // Nobody could answer. If a model is only resting for a short while, ask again in a few seconds. The random part
    // keeps many waiting people from all asking at the same moment.
    const now = Date.now();
    if (!stopAt) stopAt = now + KEEP_TRYING_MS;
    const wait = 4_000 + Math.random() * 6_000;
    const restingShortly = all.some((m) => {
      const id = restId(m, key);
      if (timedOut.has(id) || outcome.get(id) === 'dead' || outcome.get(id) === 'timeout') return false;
      const rest = restingUntil(m, key);
      return rest > startedAt && rest - now <= BUSY_REST_MS;
    });
    if (!restingShortly || now + wait > stopAt) break;
    yield { type: 'status', message: `${mine ? `${mine.name} is` : 'The free AI models are'} busy. Trying again in ${Math.ceil(wait / 1000)} seconds…` };
    await sleepAbort(wait, signal);
    firstPass = false;
  }

  if (lastError?.code === 'rate_limited' && own.length) {
    lastError.message = 'The free AI models are at their limit for now. Choose one of your own AI models at the top of the chat to go on, or try again later.';
  } else if (lastError?.code === 'rate_limited' && !key) {
    lastError.message = 'The free limit of the shared AI models is used up for now. Connect your own free OpenRouter account in Settings → Preferences to go on, or try again later.';
  }
  throw lastError || new ProviderError('The AI model is unavailable right now. Please try again.', { code: 'unavailable' });
}
