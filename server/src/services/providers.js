import { DateTime } from 'luxon';
import { GEMINI_API_KEY, GEMINI_BASE_URL, OPENAI_API_KEY, OPENAI_BASE_URL, OPENAI_MODEL } from '../config.js';
import { log } from '../utils/logger.js';
import { thinkingLevel } from './effort.js';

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
].map((m) => ({ ...m, provider: 'google', providerName: 'Google Gemini', vision: true, tools: true }));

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
    },
  ];
}

function allCatalogModels() {
  return [...MODEL_CATALOG, ...extraOpenAiModels()];
}

export function providerStatus() {
  const list = [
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

export function availableModels() {
  return [...(GEMINI_API_KEY ? MODEL_CATALOG : []), ...extraOpenAiModels()];
}

export function findModel(id) {
  return allCatalogModels().find((m) => m.id === id) || null;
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
const isCooling = (id) => (coolUntil.get(id) || 0) > Date.now();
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

/** Order in which models are tried: the user's pick first, then the tiers that suit the effort. Resting models go last. */
export function modelChain(requested, effort) {
  const order = tierOrder(effort);
  const byTier = [...availableModels()].sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier));
  const chain = [...byTier.filter((m) => m.id === requested), ...byTier.filter((m) => m.id !== requested)];
  return [...chain.filter((m) => !isCooling(m.id)), ...chain.filter((m) => isCooling(m.id))];
}

export const resolveModel = (requested, effort) => modelChain(requested, effort)[0] || null;

function endpointFor(candidate) {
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

function httpError(status, raw) {
  const detail = extractProviderMessage(raw);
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
    state.onChunk();
    buffer += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const out = handleData(line.slice(5).trim());
      if (out?.progress) state.onProgress?.();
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

export async function* streamChat({ model, effort, messages, tools = [], signal, giveUpAt = 0 }) {
  const startedAt = Date.now();
  const all = modelChain(model, effort);
  if (!all.length) {
    throw new ProviderError('No AI provider is configured. Add GEMINI_API_KEY to the server environment.', {
      code: 'no_provider',
    });
  }
  // Resting models are skipped. When every model is resting, the ones at their daily limit are still left alone.
  const awake = all.filter((m) => !isCooling(m.id));
  const soon = all.filter((m) => (coolUntil.get(m.id) || 0) - startedAt <= BUSY_REST_MS);
  const chain = [awake, soon, all].find((list) => list.length);
  if (model && chain[0].id !== model && findModel(model)) {
    yield { type: 'status', message: `${findModel(model).name} is not available right now. ${chain[0].name} is answering instead.` };
  }

  let lastError = null;

  for (let ci = 0; ci < chain.length; ci += 1) {
    const candidate = chain[ci];
    const { baseUrl, apiKey } = endpointFor(candidate);
    if (!apiKey) continue;
    const attempts = ci === 0 && (model || chain.length === 1) ? 2 : 1; // on Auto the next model is the second try

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (signal?.aborted) throw abortError();
      const silence = new AbortController();
      let silenceTimer;
      const fireTimeout = () => silence.abort(new ProviderError(`${candidate.name} took too long to answer.`, { code: 'timeout' }));
      const listen = (begun) => {
        clearTimeout(silenceTimer);
        silenceTimer = setTimeout(fireTimeout, silenceMs(candidate, effort, begun));
      };
      const firstTimer = setTimeout(fireTimeout, firstContentMs(candidate, effort));
      const totalTimer = setTimeout(fireTimeout, totalCallMs(candidate, effort));
      const state = {
        emitted: false,
        signal,
        onChunk: () => listen(true),
        onProgress: () => clearTimeout(firstTimer),
        thinkingNoted: false,
      };
      const useTools = tools.length > 0 && candidate.tools !== false;

      if (ci > 0 || attempt > 1) {
        const note =
          ci > 0
            ? `${candidate.name} stepping in${attempt > 1 ? ' (retry)' : ''}…`
            : `Reconnecting to ${candidate.name}…`;
        yield { type: 'status', message: note };
      }

      try {
        const body = {
          model: candidate.id,
          messages,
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
          const err = httpError(res.status, raw);
          lastError = err;
          if (err.retryable && attempt < attempts) {
            await sleepAbort(450 * attempt, signal);
            continue;
          }
          const rest = cooldownMs(res.status, raw);
          if (rest) coolUntil.set(candidate.id, Date.now() + rest);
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
          // Our own deadline fired (silence, first-content, or total): cool this model and let the next one answer,
          // even if the fetch surfaces it as a plain AbortError.
          const terr = new ProviderError(`${candidate.name} took too long to answer.`, { code: 'timeout' });
          if (state.emitted) throw terr;
          lastError = terr;
          log.warn(`AI model ${candidate.id} gave no answer (timeout)`);
          coolUntil.set(candidate.id, Date.now() + BUSY_REST_MS);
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
        if (normalized.code === 'timeout') coolUntil.set(candidate.id, Date.now() + BUSY_REST_MS);
        if (normalized.retryable && attempt < attempts) {
          await sleepAbort(450 * attempt, signal);
          continue;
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
  const stopAt = giveUpAt || now + KEEP_TRYING_MS;
  const wait = 4_000 + Math.random() * 6_000;
  const restingShortly = all.some((m) => coolUntil.get(m.id) > startedAt && coolUntil.get(m.id) - now <= BUSY_REST_MS);
  if (restingShortly && now + wait <= stopAt) {
    yield { type: 'status', message: `The free AI models are busy. Trying again in ${Math.ceil(wait / 1000)} seconds…` };
    await sleepAbort(wait, signal);
    yield* streamChat({ model, effort, messages, tools, signal, giveUpAt: stopAt });
    return;
  }

  throw lastError || new ProviderError('The AI model is unavailable right now. Please try again.', { code: 'unavailable' });
}
