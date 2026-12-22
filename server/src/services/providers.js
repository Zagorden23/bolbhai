import crypto from 'node:crypto';
import { DateTime } from 'luxon';
import {
  GEMINI_API_KEY,
  GEMINI_BASE_URL,
  OPENAI_API_KEY,
  OPENAI_BASE_URL,
  OPENAI_MODEL,
  OPENROUTER_API_KEY,
  OPENROUTER_BASE_URL,
} from '../config.js';
import { log } from '../utils/logger.js';
import { thinkingLevel } from './effort.js';

/**
 * Free models on OpenRouter, called with the user's own free account (services/openRouter.js). Only ids that end in
 * ":free" belong here, so an account with money on it is never charged. NVIDIA's free models are left out: their
 * terms allow trials only. context = how many tokens the model reads at once.
 * shortcut: a list checked by hand on 2026-12-23; a model that is gone answers 404 and is skipped, so update it now and then.
 */
export const OPENROUTER_MODELS = [
  {
    id: 'z-ai/glm-5.3:free',
    name: 'GLM 5.3',
    tag: 'Top',
    tier: 'top',
    levels: ['low', 'high', 'max'],
    vision: false,
    context: 1_048_576,
    description: 'Deep thinking for long agent work and coding.',
  },
  {
    id: 'prime-intellect/intellect-4:free',
    name: 'INTELLECT-4',
    tag: 'Top',
    tier: 'top',
    levels: ['low', 'high', 'max'],
    vision: false,
    context: 1_048_576,
    description: 'Made for long tasks with many steps.',
  },
  {
    id: 'particle-ai/particle-1:free',
    name: 'Particle-1',
    tag: 'Fast',
    tier: 'strong',
    levels: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    vision: true,
    context: 1_048_576,
    description: 'Built on DeepSeek V4.1 Flash. Quick, and it can see pictures.',
  },
  {
    id: 'google/gemma-4-31b-it:free',
    name: 'Gemma 4 31B',
    tag: 'Backup',
    tier: 'light',
    vision: true,
    context: 262_144,
    description: "Google's open model. It can see pictures.",
  },
  {
    id: 'recursive/flint-v1.1:free',
    name: 'Flint 1.1',
    tag: 'Backup',
    tier: 'light',
    vision: false,
    context: 262_144,
    description: 'Small and quick, for code and tools. Its maker may learn from what you send.',
  },
].map((m) => ({ ...m, provider: 'openrouter', providerName: 'OpenRouter', tools: true }));

/**
 * Gemini models this app can use on the free API tier. All see images and call tools.
 * tier: "top" and "strong" do the real work (about 20 free requests a day each); "light" models have
 * 500 a day and only step in when the better ones are used up. levels = thinking levels Google documents.
 */
export const MODEL_CATALOG = [
  {
    id: 'gemini-helium',
    name: 'Gemini Helium',
    tag: 'Top',
    tier: 'top',
    levels: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    description: "Google's newest fast model. Best free choice for agents, coding and hard questions.",
  },
  {
    id: 'gemini-4-hydrogen',
    name: 'Gemini 4 Hydrogen',
    tag: 'Top',
    tier: 'top',
    levels: ['low', 'medium', 'high', 'xhigh'],
    description: 'Deep Gemini 4 reasoning for long, multi-step work.',
  },
  {
    id: 'gemini-3.8-flash',
    name: 'Gemini 3.8 Flash',
    tag: 'Strong',
    tier: 'strong',
    levels: ['low', 'medium', 'high'],
    description: 'Quick and capable. A good everyday model.',
  },
  {
    id: 'gemini-3.6-flash',
    name: 'Gemini 3.6 Flash',
    tag: 'Strong',
    tier: 'strong',
    levels: ['minimal', 'low', 'medium', 'high'],
    description: 'Balanced speed and reasoning.',
  },
  {
    id: 'gemini-3-flash-preview',
    name: 'Gemini 3 Flash',
    tag: 'Strong',
    tier: 'strong',
    levels: ['minimal', 'low', 'medium', 'high'],
    description: 'Solid reasoning for everyday agent work.',
  },
  {
    id: 'gemini-3.5-flash-lite',
    name: 'Gemini 3.5 Flash-Lite',
    tag: 'Backup',
    tier: 'light',
    levels: ['minimal', 'low', 'medium', 'high'],
    description: 'Steps in when the stronger free models reach their daily limit.',
  },
  {
    id: 'gemini-3.1-flash-lite',
    name: 'Gemini 3.1 Flash-Lite',
    tag: 'Backup',
    tier: 'light',
    levels: ['minimal', 'low', 'medium', 'high'],
    description: 'Second backup, so BolBhai keeps answering.',
  },
  // They can read a million tokens, but the free tier takes about 250,000 a minute.
].map((m) => ({ ...m, provider: 'google', providerName: 'Google Gemini', vision: true, tools: true, context: 250_000 }));

const TIER_ORDER = {
  low: ['strong', 'light', 'top'],
  medium: ['strong', 'top', 'light'],
  high: ['top', 'strong', 'light'],
};
const tierOrder = (effort) => TIER_ORDER[effort] || TIER_ORDER.high; // very_high and max want the same models as high

function extraOpenAiModels() {
  if (!OPENAI_API_KEY || !OPENAI_MODEL) return [];
  return [
    {
      id: OPENAI_MODEL,
      provider: 'openai',
      providerName: 'OpenAI Compatible',
      name: OPENAI_MODEL,
      tag: 'External',
      tier: 'light',
      description: 'Configured OpenAI-compatible fallback model.',
      vision: true,
      tools: true,
      context: 128_000,
    },
  ];
}

export function allCatalogModels() {
  return [...OPENROUTER_MODELS, ...(GEMINI_API_KEY ? MODEL_CATALOG : []), ...extraOpenAiModels()];
}

export function providerStatus() {
  const list = [
    {
      id: 'openrouter',
      name: 'OpenRouter',
      configured: Boolean(OPENROUTER_API_KEY),
      detail: OPENROUTER_API_KEY ? 'Shared by everyone who has not connected their own account' : 'Each person connects their own free account',
    },
    {
      id: 'google',
      name: 'Google Gemini',
      configured: Boolean(GEMINI_API_KEY),
      detail: GEMINI_API_KEY ? 'Connected' : 'Set GEMINI_API_KEY to enable',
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

export function findModel(id) {
  return [...OPENROUTER_MODELS, ...MODEL_CATALOG, ...extraOpenAiModels()].find((m) => m.id === id) || null;
}

/** Models that run on the user's own computer through the desktop bridge (services/pcAgent.js). */
export const isPcModel = (id) => /^(agy|opencode):[\w./:-]{1,100}$/.test(String(id || ''));

/** A model choice as it is saved: '' means Auto, null means the id is unknown. */
export function modelChoice(id) {
  if (!id || id === 'auto') return '';
  return findModel(id) || isPcModel(id) ? String(id) : null;
}

// Models that answered "limit reached" (or were down) and when to try them again.
// shortcut: kept in this process's memory, so a restart or a second instance asks each model once more;
// move it to MongoDB if the app ever runs on several instances.
const coolUntil = new Map();
// OpenRouter's limits belong to one account, so there a rest counts for that account only.
const accountOf = (key) => crypto.createHash('sha256').update(key).digest('base64url').slice(0, 12);
const restId = (m, key) => (m.provider === 'openrouter' ? `${accountOf(key)}|${m.id}` : m.id);
const restingUntil = (m, key) =>
  Math.max(coolUntil.get(restId(m, key)) || 0, (m.provider === 'openrouter' && coolUntil.get(`${accountOf(key)}|*`)) || 0);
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
 * Order in which models are tried: the user's pick first, then the free OpenRouter models, then Gemini, each by the
 * tiers that suit the effort. Resting models go last. eyes = there are pictures to look at: that needs a model that can
 * see, and starts with Gemini, which is trained to point at things on a screen in the 0-1000 coordinates we use.
 */
export function modelChain(requested, effort, { key = '', eyes = false } = {}) {
  const order = tierOrder(effort);
  const first = eyes ? 'google' : 'openrouter';
  const sorted = availableModels(key)
    .filter((m) => m.vision || !eyes)
    .sort((a, b) => (b.provider === first) - (a.provider === first) || order.indexOf(a.tier) - order.indexOf(b.tier));
  const chain = [...sorted.filter((m) => m.id === requested), ...sorted.filter((m) => m.id !== requested)];
  return [...chain.filter((m) => !isCooling(m, key)), ...chain.filter((m) => isCooling(m, key))];
}

export const resolveModel = (requested, effort, options) => modelChain(requested, effort, options)[0] || null;

const hasPictures = (messages) => messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'));

// shortcut: a token is counted as 3 bytes, a little too many for English and about right for Hindi and Bengali.
function tokensOf({ content, tool_calls: calls }) {
  const parts = Array.isArray(content) ? content : [{ text: content }];
  const bytes = parts.reduce((n, p) => n + (p.type === 'image_url' ? 4500 : Buffer.byteLength(p.text || '')), 0);
  return Math.ceil((bytes + (calls ? JSON.stringify(calls).length : 0)) / 3);
}

/** Leaves out the oldest of the `older` messages after the system prompt until the rest fits what the model can read. */
export function fitHistory(messages, context, older = 0) {
  let spare = context * 0.8 - messages.reduce((n, m) => n + tokensOf(m), 0); // the rest is room for the answer
  let drop = 0;
  while (spare < 0 && drop < older) {
    drop += 1;
    spare += tokensOf(messages[drop]);
  }
  return drop ? [messages[0], ...messages.slice(drop + 1)] : messages;
}

// Gemini refuses a tool call without the signature it gave it. This is Google's own stand-in for calls another AI made:
// https://ai.google.dev/gemini-api/docs/thought-signatures
const OTHER_AI = { google: { thought_signature: 'skip_thought_signature_validator' } };

/** One run can move between providers, so each gets the earlier tool calls the way it accepts them. */
export function toolCallsFor(provider, messages) {
  return messages.map((m) => {
    if (!m.tool_calls) return m;
    const calls = m.tool_calls.map(({ extra_content: extra, ...call }, i) => {
      if (provider !== 'google') return call;
      return extra || i === 0 ? { ...call, extra_content: extra || OTHER_AI } : call;
    });
    return { ...m, tool_calls: calls };
  });
}

function endpointFor(candidate, key) {
  if (candidate.provider === 'openrouter') return { baseUrl: OPENROUTER_BASE_URL, apiKey: key };
  if (candidate.provider === 'openai') {
    return { baseUrl: OPENAI_BASE_URL, apiKey: OPENAI_API_KEY };
  }
  return { baseUrl: GEMINI_BASE_URL, apiKey: GEMINI_API_KEY };
}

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

function httpError(status, raw, provider) {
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
    return new ProviderError('The AI provider rejected the workspace credentials. Check GEMINI_API_KEY.', {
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
      if (!entry || (Number.isInteger(tc.index) && acc.byIndex.has(tc.index) && acc.byIndex.get(tc.index) !== entry)) {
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

async function* parseSseResponse(res, candidate, messages, state) {
  const acc = { list: [], byIndex: new Map() };
  let usageRaw = null;
  let finishReason = '';
  let fullText = '';
  const decoder = new TextDecoder();
  let buffer = '';

  const handleData = (payload) => {
    if (!payload || payload === '[DONE]') return null;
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
    if (choice.finish_reason) finishReason = choice.finish_reason;
    return {
      text,
      progress: Boolean(text || delta.tool_calls?.length),
      reasoning: Boolean(delta.reasoning_content || delta.reasoning),
    };
  };

  for await (const chunk of res.body) {
    if (state.signal?.aborted) throw abortError();
    buffer += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('data:')) continue; // e.g. ": OPENROUTER PROCESSING", which only means "still in the queue"
      const out = handleData(line.slice(5).trim());
      if (out?.progress) state.onProgress?.();
      state.onChunk();
      if (out?.reasoning && !state.thinkingNoted) {
        state.thinkingNoted = true;
        yield { type: 'status', message: `${candidate.name} is thinking…` };
      }
      if (out?.text) yield { type: 'text', text: out.text };
    }
  }
  buffer += decoder.decode();
  for (const line of buffer.split('\n')) {
    const clean = line.replace(/\r$/, '');
    if (!clean.startsWith('data:')) continue;
    const out = handleData(clean.slice(5).trim());
    if (out?.progress) state.onProgress?.();
    state.onChunk();
    if (out?.reasoning && !state.thinkingNoted) {
      state.thinkingNoted = true;
      yield { type: 'status', message: `${candidate.name} is thinking…` };
    }
    if (out?.text) yield { type: 'text', text: out.text };
  }

  const toolCalls = finalizeToolCalls(acc);
  const usage = normalizeUsage(
    usageRaw,
    messages,
    fullText + toolCalls.map((c) => c.function.arguments).join(''),
  );
  yield { type: 'done', toolCalls, usage, finishReason, model: candidate.id, modelName: candidate.name };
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
  if (text || toolCalls.length) state.onProgress?.();
  const usage = normalizeUsage(j.usage, messages, text + toolCalls.map((c) => c.function.arguments).join(''));
  yield {
    type: 'done',
    toolCalls,
    usage,
    finishReason: j.choices?.[0]?.finish_reason || '',
    model: candidate.id,
    modelName: candidate.name,
  };
}

// How long a model may stay silent before the next one takes over. Easy questions are answered in seconds or not at
// all; only deep thinking may be quiet for longer. Once a model has begun to answer, it gets at least a minute.
const PATIENCE_MS = { low: 10_000, medium: 25_000, high: 90_000 };
function silenceMs(candidate, effort, begun) {
  const patience = PATIENCE_MS[effort] || 180_000;
  return Math.min(begun ? Math.max(patience, 60_000) : patience, candidate.tier === 'light' ? 60_000 : 180_000);
}

// Silence alone is not the whole story: a model can trickle reasoning-only chunks that reset the silence timer
// while producing nothing the user can see. So every attempt also has a first-content deadline (real text or a
// tool call must appear by then, whatever else arrived) and a total deadline, after which the next model answers.
const FIRST_CONTENT_MS = { low: 30_000, medium: 60_000, high: 120_000 };
export function firstContentMs(candidate, effort) {
  return Math.min(FIRST_CONTENT_MS[effort] || 240_000, candidate.tier === 'light' ? 60_000 : Number.POSITIVE_INFINITY);
}
const TOTAL_CALL_MS = { low: 180_000, medium: 300_000, high: 600_000 };
export function totalCallMs(candidate, effort) {
  return TOTAL_CALL_MS[effort] || 900_000;
}

// Google's per-minute limit frees a few places at a time and busy spells come and go, so its hints when to come back
// are no use with many people waiting. A question nobody could answer is simply asked again for this long.
const KEEP_TRYING_MS = 90_000;

// One silent model after another must not keep a question waiting for many minutes: the whole first round is bounded
// too. A model that has started answering is never cut short by this, only the wait for it to begin.
const CHAIN_WAIT_MS = { low: 45_000, medium: 90_000, high: 210_000 };
export function chainWaitMs(effort) {
  return CHAIN_WAIT_MS[effort] || 300_000;
}

/**
 * Asks the models in turn until one answers.
 * key: the OpenRouter key to use. older: how many messages after the system prompt are earlier chat, which may be left
 * out when a model cannot read that much.
 */
export async function* streamChat({ model, effort, messages, tools = [], signal, key = '', older = 0, giveUpAt = 0 }) {
  const startedAt = Date.now();
  const eyes = hasPictures(messages);
  const all = modelChain(model, effort, { key, eyes });
  if (!all.length) {
    throw new ProviderError('No AI provider is configured. Add GEMINI_API_KEY to the server environment.', {
      code: 'no_provider',
    });
  }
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
    const roundEnd = firstPass ? startedAt + chainWaitMs(effort) : 0;
    const waitUntil = Math.min(roundEnd || Number.POSITIVE_INFINITY, stopAt || Number.POSITIVE_INFINITY);

    chainLoop: for (let ci = 0; ci < chain.length; ci += 1) {
      if (signal?.aborted) throw abortError();
      if (Date.now() >= waitUntil) break;
      const candidate = chain[ci];
      const { baseUrl, apiKey } = endpointFor(candidate, key);
      if (!apiKey || (skipCooling && isCooling(candidate, key))) continue; // its account has just run out
      const attempts = ci === 0 && (model || chain.length === 1) ? 2 : 1; // on Auto the next model is the second try

      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        if (signal?.aborted) throw abortError();
        if (Date.now() >= waitUntil) break chainLoop;
        const silence = new AbortController();
        const state = {
          emitted: false,
          signal,
          onChunk: () => listen(true),
          onProgress: () => {
            state.begun = true; // text, or a tool call that is still being written
            clearTimeout(firstTimer);
          },
          thinkingNoted: false,
        };
        let silenceTimer;
        let firstTimer;
        let deadlineHit = false;
        const fireTimeout = () => {
          if (!state.begun && Date.now() >= waitUntil) deadlineHit = true;
          silence.abort(new ProviderError(`${candidate.name} took too long to answer.`, { code: 'timeout' }));
        };
        // Before the model has begun to answer, the round deadline caps its patience. Once it is answering, its own
        // budgets apply so a reply already arriving is not cut short.
        const waitMs = (ms) => (state.begun ? ms : Math.min(ms, waitUntil - Date.now()));
        const listen = (begun) => {
          clearTimeout(silenceTimer);
          const ms = waitMs(silenceMs(candidate, effort, begun));
          if (ms <= 0) {
            fireTimeout();
            return;
          }
          silenceTimer = setTimeout(fireTimeout, ms);
        };
        const firstWait = Math.max(0, waitMs(firstContentMs(candidate, effort)));
        if (firstWait > 0) firstTimer = setTimeout(fireTimeout, firstWait);
        const totalTimer = setTimeout(fireTimeout, totalCallMs(candidate, effort));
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
            model: candidate.id,
            messages: toolCallsFor(candidate.provider, fitHistory(messages, candidate.context, older)),
            stream: true,
            stream_options: { include_usage: true },
          };
          const level = thinkingLevel(candidate.levels, effort);
          if (level) body.reasoning_effort = level;
          if (useTools) {
            body.tools = tools;
            body.tool_choice = 'auto';
          }

          listen(false);
          const res = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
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
            const err = httpError(res.status, raw, candidate.provider);
            lastError = err;
            if (err.retryable && attempt < attempts) {
              const nap = stopAt ? Math.min(450 * attempt, Math.max(0, stopAt - Date.now())) : 450 * attempt;
              await sleepAbort(nap, signal);
              if (stopAt && Date.now() >= stopAt) break pass;
              continue;
            }
            const rest =
              candidate.provider === 'openrouter' ? openRouterRest(res.status, raw, res.headers) : { ms: cooldownMs(res.status, raw) };
            if (rest.ms) coolUntil.set(rest.account ? `${accountOf(key)}|*` : restId(candidate, key), Date.now() + rest.ms);
            const id = restId(candidate, key);
            if (rest.ms > 0 && rest.ms <= BUSY_REST_MS) outcome.set(id, 'transient');
            else outcome.set(id, 'dead');
            if (err.code === 'openrouter_setup') yield { type: 'status', message: err.message };
            break;
          }

          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (ct.includes('text/event-stream') && res.body) {
            yield* parseSseResponse(res, candidate, messages, state);
          } else {
            yield* parseJsonResponse(res, candidate, messages, state);
          }
          return;
        } catch (err) {
          if (signal?.aborted) throw abortError();
          if (silence.signal.aborted) {
            // Our own deadline fired (silence, first-content, total, or the round deadline): cool this model and let
            // the next one answer, even if the fetch surfaces it as a plain AbortError.
            const terr = new ProviderError(`${candidate.name} took too long to answer.`, { code: 'timeout' });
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
          if (['timeout', 'stream_error'].includes(normalized.code)) coolUntil.set(id, Date.now() + BUSY_REST_MS);
          if (normalized.code === 'timeout') {
            timedOut.add(id);
            outcome.set(id, 'timeout');
          } else if (normalized.retryable || normalized.code === 'stream_error') {
            outcome.set(id, 'transient');
          } else {
            outcome.set(id, 'dead');
          }
          break;
        } finally {
          clearTimeout(silenceTimer);
          clearTimeout(firstTimer);
          clearTimeout(totalTimer);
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
    yield { type: 'status', message: `The free AI models are busy. Trying again in ${Math.ceil(wait / 1000)} seconds…` };
    await sleepAbort(wait, signal);
    firstPass = false;
  }

  if (lastError?.code === 'rate_limited' && !key) {
    lastError.message = 'The free limit of the shared AI models is used up for now. Connect your own free OpenRouter account in Settings → Preferences to go on, or try again later.';
  }
  throw lastError || new ProviderError('The AI model is unavailable right now. Please try again.', { code: 'unavailable' });
}
