import {
  GEMINI_API_KEY,
  GEMINI_BASE_URL,
  DEFAULT_MODEL,
  FASTEST_MODEL,
  OPENAI_API_KEY,
  OPENAI_BASE_URL,
  OPENAI_MODEL,
} from '../config.js';

/**
 * Verified, real tool- & vision-capable model catalog.
 * Automatically fails over across tiers if any model returns 503/429.
 */
export const MODEL_CATALOG = [
  {
    id: 'gemini-3.1-flash-lite',
    provider: 'google',
    providerName: 'Google Gemini',
    name: 'Gemini 3.1 Flash Lite',
    tag: 'Fastest · Skydive',
    description: 'Sub-second multimodal vision + tool calling built for live Skydive sessions.',
    vision: true,
    tools: true,
    order: 1,
  },
  {
    id: 'gemini-3.5-flash-lite',
    provider: 'google',
    providerName: 'Google Gemini',
    name: 'Gemini 3.5 Flash Lite',
    tag: 'Balanced',
    description: 'High-speed reasoning, live screen guidance and multi-step tool orchestration.',
    vision: true,
    tools: true,
    order: 2,
  },
  {
    id: 'gemini-3-flash-preview',
    provider: 'google',
    providerName: 'Google Gemini',
    name: 'Gemini 3 Flash',
    tag: 'Deep',
    description: 'Deeper reasoning for complex research, architecture and full-app artifact builds.',
    vision: true,
    tools: true,
    order: 3,
  },
  {
    id: 'gemini-2.5-flash-lite',
    provider: 'google',
    providerName: 'Google Gemini',
    name: 'Gemini 2.5 Flash Lite',
    tag: 'Reliable Fallback',
    description: 'Battle-tested fallback model for uninterrupted availability.',
    vision: true,
    tools: true,
    order: 4,
  },
];

function extraOpenAiModels() {
  if (!OPENAI_API_KEY || !OPENAI_MODEL) return [];
  return [
    {
      id: OPENAI_MODEL,
      provider: 'openai',
      providerName: 'OpenAI Compatible',
      name: OPENAI_MODEL,
      tag: 'External',
      description: 'Configured OpenAI-compatible fallback model.',
      vision: true,
      tools: true,
      order: 20,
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
  const out = [];
  if (GEMINI_API_KEY) out.push(...MODEL_CATALOG);
  out.push(...extraOpenAiModels());
  return out
    .sort((a, b) => (a.order || 0) - (b.order || 0))
    .map(({ order, ...m }) => m);
}

export function findModel(id) {
  return allCatalogModels().find((m) => m.id === id) || null;
}

export function resolveModel(requested, { speed = 'default' } = {}) {
  const available = availableModels();
  if (!available.length) return null;
  if (requested && requested !== 'auto') {
    const exact = available.find((m) => m.id === requested);
    if (exact) return exact;
  }
  const preferredId = speed === 'fastest' ? FASTEST_MODEL : DEFAULT_MODEL;
  return available.find((m) => m.id === preferredId) || available[0];
}

function fallbackChain(primaryId, { speed = 'default' } = {}) {
  const available = availableModels();
  const primary = (primaryId && primaryId !== 'auto' ? available.find((m) => m.id === primaryId) : null) || resolveModel(primaryId, { speed });
  if (!primary) return [];
  const rest = available.filter((m) => m.id !== primary.id).sort((a, b) => {
    const ao = allCatalogModels().find((m) => m.id === a.id)?.order ?? 99;
    const bo = allCatalogModels().find((m) => m.id === b.id)?.order ?? 99;
    return ao - bo;
  });
  return [primary, ...rest];
}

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
    return new ProviderError('The AI model is rate-limited right now. Stepping over to fallback…', {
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
    return new ProviderError('The AI model is experiencing high demand. Trying next available model…', {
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
    return text;
  };

  for await (const chunk of res.body) {
    if (state.signal?.aborted) throw abortError();
    buffer += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const text = handleData(line.slice(5).trim());
      if (text) yield { type: 'text', text };
    }
  }
  buffer += decoder.decode();
  for (const line of buffer.split('\n')) {
    const clean = line.replace(/\r$/, '');
    if (!clean.startsWith('data:')) continue;
    const text = handleData(clean.slice(5).trim());
    if (text) yield { type: 'text', text };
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

export async function* streamChat({
  model,
  speed = 'default',
  messages,
  tools = [],
  temperature = 0.6,
  maxTokens = 4096,
  signal,
}) {
  const chain = fallbackChain(model, { speed });
  if (!chain.length) {
    throw new ProviderError('No AI provider is configured. Add GEMINI_API_KEY to the server environment.', {
      code: 'no_provider',
    });
  }

  let lastError = null;

  for (let ci = 0; ci < chain.length; ci += 1) {
    const candidate = chain[ci];
    const { baseUrl, apiKey } = endpointFor(candidate);
    if (!apiKey) continue;
    const attempts = ci === 0 ? 2 : 1;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (signal?.aborted) throw abortError();
      const state = { emitted: false, signal };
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
          temperature,
          max_tokens: maxTokens,
        };
        if (useTools) {
          body.tools = tools;
          body.tool_choice = 'auto';
        }

        const reqTimeout = AbortSignal.timeout(22_000);
        const fetchSignal = signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, reqTimeout]) : signal || reqTimeout;

        const res = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal: fetchSignal,
        });

        if (!res.ok) {
          const raw = await res.text().catch(() => '');
          if (process.env.DEBUG_AI) {
            console.warn('[ai error]', candidate.id, res.status, raw.slice(0, 1200));
          }
          const err = httpError(res.status, raw);
          lastError = err;
          if (err.retryable && attempt < attempts) {
            await sleepAbort(450 * attempt, signal);
            continue;
          }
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
        if (signal?.aborted || err?.name === 'AbortError') throw abortError();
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
        if (normalized.retryable && attempt < attempts) {
          await sleepAbort(450 * attempt, signal);
          continue;
        }
        break;
      }
    }
  }

  throw lastError || new ProviderError('The AI model is unavailable right now. Please try again.', { code: 'unavailable' });
}
