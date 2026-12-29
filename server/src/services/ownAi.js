import { isDbReady } from '../db.js';
import { AiAccount } from '../models/AiAccount.js';
import { cleanString, HttpError } from '../utils/validate.js';
import { log } from '../utils/logger.js';
import { seal, unseal } from './cloudIdentity.js';
import { levelOf, ratingOf } from './modelRatings.js';
import { assertPublicUrl, fetchPinned } from '../utils/web.js';

// Bring your own key (BYOK). BolBhai is free without any of this. Whoever has a key from an AI company can add it here
// and use that company's models for themselves. All of them answer the same kind of request, so a new company is one line in this list, and
// "other" takes any address that speaks the same language. The models are read from the company, never written here.
// free = the company gives keys that cost nothing (checked 2026-12-23).
export const COMPANIES = [
  { id: 'openai', name: 'OpenAI (ChatGPT)', baseUrl: 'https://api.openai.com/v1', keysUrl: 'https://platform.openai.com/api-keys' },
  { id: 'anthropic', name: 'Anthropic (Claude)', baseUrl: 'https://api.anthropic.com/v1', keysUrl: 'https://platform.claude.com/keys/api-keys', query: '?limit=1000', headers: { 'anthropic-version': '2026-10-21' } },
  { id: 'google', name: 'Google (Gemini)', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keysUrl: 'https://aistudio.google.com/apikey', free: true },
  { id: 'xai', name: 'xAI (Grok)', baseUrl: 'https://api.x.ai/v1', keysUrl: 'https://console.x.ai' },
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', keysUrl: 'https://platform.deepseek.com/api_keys' },
  { id: 'mistral', name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', keysUrl: 'https://console.mistral.ai/api-keys' },
  { id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', keysUrl: 'https://console.groq.com/keys', free: true },
  // Its model list is public, so only /key tells whether the key is good.
  { id: 'openrouter', name: 'OpenRouter (all companies, paid)', baseUrl: 'https://openrouter.ai/api/v1', keysUrl: 'https://openrouter.ai/settings/keys', check: '/key' },
  { id: 'moonshot', name: 'Moonshot (Kimi)', baseUrl: 'https://api.moonshot.ai/v1', keysUrl: 'https://platform.moonshot.ai/console/api-keys' },
  { id: 'zai', name: 'Z.ai (GLM)', baseUrl: 'https://api.z.ai/api/paas/v4', keysUrl: 'https://z.ai/manage-apikey/apikey-list' },
  { id: 'qwen', name: 'Alibaba (Qwen)', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', keysUrl: 'https://bailian.console.alibabacloud.com/' },
  { id: 'together', name: 'Together AI', baseUrl: 'https://api.together.xyz/v1', keysUrl: 'https://api.together.ai/settings/api-keys' },
  { id: 'fireworks', name: 'Fireworks AI', baseUrl: 'https://api.fireworks.ai/inference/v1', keysUrl: 'https://app.fireworks.ai/settings/users/api-keys' },
  { id: 'cerebras', name: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1', keysUrl: 'https://cloud.cerebras.ai' },
  { id: 'other', name: 'Another company' },
];

const MAX_ACCOUNTS = 10;
const MAX_MODELS = 600;
const MAX_ANSWER_BYTES = 50_000_000;
const DAY_MS = 24 * 3600_000;
const OWN_CACHE_TTL_MS = 2 * 60_000;
const OWN_CACHE_MAX = 200;
const ownCache = new Map(); // userId -> { at, models }

export function invalidateOwnModels(userId = null) {
  if (userId == null) ownCache.clear();
  else ownCache.delete(String(userId));
}

/**
 * fetch() for an address a user may have typed in: public https only (cleanBaseUrl), no redirects, no endless answers.
 * A name that points at a private address only after the check fails too, because its certificate cannot match.
 */
export async function publicFetch(url, init) {
  const u = new URL(url);
  const pinned = await assertPublicUrl(u);
  const res = await fetchPinned(u, pinned, { ...init, redirect: 'error' });
  if ([301, 302, 303, 307, 308].includes(res.status)) {
    await res.body?.cancel().catch(() => {});
    throw new Error('Redirects are not allowed for AI endpoints.');
  }
  let left = MAX_ANSWER_BYTES;
  const limit = new TransformStream({
    transform(chunk, out) {
      left -= chunk.byteLength;
      if (left < 0) out.error(new Error('That answer is too large.'));
      else out.enqueue(chunk);
    },
  });
  return new Response(res.body?.pipeThrough(limit), { status: res.status, headers: res.headers });
}

const NOT_CHAT =
  /embed|whisper|tts|dall-?e|image|audio|realtime|moderation|transcri|rerank|guard|davinci|babbage|imagen|lyria|speech|diarize|video|banana|gemini-omni|deep-research|antigravity|computer-use|streaming|\b(sora|veo|genie|aqa|live|ocr)\b/i;
const MODEL_ID = /^[\w./:@+~-]{1,150}$/;

/** The chat models in a company's own list, newest first. Each company names the details a little differently. */
export function chatModels(list) {
  return (Array.isArray(list) ? list : [])
    .map((m) => ({ ...m, id: String(m?.id || '').replace(/^models\//, '') }))
    .filter(
      (m) =>
        MODEL_ID.test(m.id) &&
        !NOT_CHAT.test(m.id) &&
        m.active !== false &&
        m.capabilities?.completion_chat !== false &&
        !['image', 'embedding', 'audio', 'video', 'rerank', 'moderation', 'transcribe'].includes(m.type) &&
        (m.architecture?.output_modalities || ['text']).includes('text'),
    )
    .sort((a, b) => (b.created || Date.parse(b.created_at) / 1000 || 0) - (a.created || Date.parse(a.created_at) / 1000 || 0))
    .slice(0, MAX_MODELS)
    .map((m) => ({
      id: m.id,
      name: cleanString(m.display_name || m.name || m.id, 120).split('/').pop(),
      context: Math.max(8_000, Number(m.context_length || m.context_window || m.max_context_length || m.max_input_tokens || m.max_model_len) || 128_000),
      // Left open when the company does not say; then it is simply tried.
      vision: m.architecture?.input_modalities ? m.architecture.input_modalities.includes('image') : (m.capabilities?.vision ?? m.capabilities?.image_input?.supported),
      tools: m.supported_parameters ? m.supported_parameters.includes('tools') : m.capabilities?.function_calling,
    }));
}

/** What the company itself says about an error, as one short line without the key. */
function reasonIn(text, key) {
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    return ''; // a web page, not a reason
  }
  const said = [].concat(answer)[0];
  return cleanString(said?.error?.message || said?.message || said?.error || said?.detail, 1000).replaceAll(key, '…').replace(/\s+/g, ' ').slice(0, 220);
}

async function readModels({ company, name, baseUrl }, key) {
  const { check, query = '', headers } = COMPANIES.find((c) => c.id === company) || {};
  const ask = async (path) => {
    const res = await publicFetch(`${baseUrl}${path}`, { headers: { ...headers, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) }).catch((err) => {
      throw new HttpError(400, /blocked|resolve|supported|credentials/.test(err.message) ? err.message : `${name} could not be reached. Please try again.`);
    });
    const text = await res.text().catch(() => '');
    if (res.status === 400 && /anthropic-workspace-id/.test(text)) {
      throw new HttpError(400, `This key is not tied to one workspace. On the ${name} website, create a new key, choose one workspace under "Scope", and add that key here.`);
    }
    if ([401, 403].includes(res.status) || (res.status === 400 && /key/i.test(text))) {
      throw new HttpError(400, `${name} did not accept this key. Copy the whole key and try again.`);
    }
    if (!res.ok) {
      const reason = reasonIn(text, key);
      throw new HttpError(400, `${name} answered with an error (${res.status})${reason ? `: ${reason}` : '. Check the address, or try again later.'}`);
    }
    return text;
  };
  if (check) await ask(check);
  let answer;
  try {
    answer = JSON.parse(await ask(`/models${query}`));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'That address does not answer like an AI service. It usually ends in /v1.');
  }
  const models = chatModels(answer?.data || answer);
  if (!models.length) throw new HttpError(400, `${name} lists no chat models for this key.`);
  return models;
}

function cleanBaseUrl(raw) {
  let url;
  try {
    url = new URL(cleanString(raw, 300));
  } catch {
    throw new HttpError(400, 'Enter the address the company gives for its API, for example https://api.example.com/v1.');
  }
  if (url.protocol !== 'https:') throw new HttpError(400, 'The address must start with https:// so your key travels safely.');
  return `${url.origin}${url.pathname}`.replace(/\/(chat\/completions|models)?\/?$/, '');
}

/** Checks the key by reading the company's models with it, then saves it encrypted. Adding a company again replaces its key. */
export async function addAccount(userId, body = {}) {
  const company = COMPANIES.find((c) => c.id === body.company);
  if (!company) throw new HttpError(400, 'Choose the company first.');
  const key = cleanString(body.key, 1000);
  if (!/^[\x21-\x7e]{1,1000}$/.test(key)) throw new HttpError(400, 'Paste the key from the company. It has no spaces.');
  const baseUrl = company.baseUrl || cleanBaseUrl(body.baseUrl);
  const name = company.baseUrl ? company.name.replace(/ \(all companies, paid\)$/, '') : cleanString(body.name, 60) || new URL(baseUrl).hostname;
  const known = await AiAccount.exists({ userId, baseUrl });
  if (!known && (await AiAccount.countDocuments({ userId })) >= MAX_ACCOUNTS) throw new HttpError(400, `You can add up to ${MAX_ACCOUNTS} accounts. Remove one first.`);
  const models = await readModels({ company: company.id, name, baseUrl }, key);
  const saved = await AiAccount.findOneAndUpdate(
    { userId, baseUrl },
    { $set: { company: company.id, name, key: seal(key), models, modelsAt: new Date(), auto: body.auto === true } },
    { upsert: true, returnDocument: 'after' },
  );
  invalidateOwnModels(userId);
  return saved;
}

/** Companies add and end models all the time, so the list is read again once a day, without anybody waiting for it. */
async function refresh(account) {
  await AiAccount.updateOne({ _id: account._id }, { $set: { modelsAt: new Date() } });
  const models = await readModels(account, unseal(account.key));
  await AiAccount.updateOne({ _id: account._id }, { $set: { models } });
  invalidateOwnModels(account.userId);
}

const accountsOf = (userId) => AiAccount.find({ userId }).sort({ createdAt: 1 });
const modelId = (account, m) => `own:${account._id}/${m.id}`;

/** The user's own models for the model menus: no keys and no addresses. */
export async function ownModelList(userId) {
  const accounts = await accountsOf(userId);
  for (const a of accounts) {
    if (Date.now() - a.modelsAt > DAY_MS) refresh(a).catch((err) => log.warn(`Models of an own AI account were not refreshed: ${err?.message}`));
  }
  return accounts.flatMap((a) => a.models.map((m) => ({ id: modelId(a, m), name: m.name, provider: 'own', providerName: `${a.name} · your key`, level: levelOf(ratingOf(m.id).score) })));
}

/** The user's own Google key, for voice calls. '' = none, or the user did not allow BolBhai to use it by itself. */
export async function ownGoogleKey(userId) {
  const account = await AiAccount.findOne({ userId, company: 'google', auto: true });
  try {
    return account ? unseal(account.key) : '';
  } catch {
    return ''; // JWT_SECRET changed
  }
}

/** The same models ready to be asked (services/providers.js). Holds the key: never send this to a browser. */
export async function ownModels(userId) {
  const key = String(userId || '');
  if (isDbReady() && key) {
    const hit = ownCache.get(key);
    if (hit && Date.now() - hit.at < OWN_CACHE_TTL_MS) return hit.models;
  }
  const models = (await accountsOf(userId)).flatMap((a) => {
    let apiKey;
    try {
      apiKey = unseal(a.key);
    } catch {
      return []; // JWT_SECRET changed, so the key is unreadable now: the user has to add it again
    }
    return a.models.map(({ id, name, context, vision, tools }) => {
      const { score, price, levels } = ratingOf(id);
      return {
        id: modelId(a, { id }),
        apiModel: id,
        name,
        provider: 'own',
        company: a.company,
        providerName: a.name,
        auto: a.auto,
        score,
        level: levelOf(score),
        price,
        levels, // which thinking levels to ask for; left out again if the company refuses them
        context,
        vision,
        tools,
        baseUrl: a.baseUrl,
        apiKey,
        fetch: publicFetch,
      };
    });
  });
  if (isDbReady() && key) {
    ownCache.delete(key);
    ownCache.set(key, { at: Date.now(), models });
    while (ownCache.size > OWN_CACHE_MAX) ownCache.delete(ownCache.keys().next().value);
  }
  return models;
}
