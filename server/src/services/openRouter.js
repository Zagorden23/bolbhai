import crypto from 'node:crypto';
import { APP_URL, OPENROUTER_API_KEY, OPENROUTER_BASE_URL } from '../config.js';
import { HttpError } from '../utils/validate.js';
import { seal, unseal } from './cloudIdentity.js';
import { forgetRests } from './providers.js';

// Every user can connect their own free OpenRouter account, so everybody has their own free requests per day.
// OpenRouter's sign-in (OAuth with PKCE) hands BolBhai a key without the user ever copying one:
// https://openrouter.ai/docs/guides/overview/auth/oauth

const ask = (path, init) => fetch(`${OPENROUTER_BASE_URL}${path}`, { ...init, signal: AbortSignal.timeout(15_000) });

function ownKey(user) {
  if (!user?.openRouterKey) return '';
  try {
    return unseal(user.openRouterKey);
  } catch {
    return ''; // JWT_SECRET changed, so it is unreadable now: the user has to connect again
  }
}

/** The key for this user's questions: their own, else the server's shared one, else none. */
export const openRouterKey = (user) => ownKey(user) || OPENROUTER_API_KEY;

/** Where to send the user, and the secret to keep (in an httpOnly cookie) until they come back. */
export function startConnect() {
  const state = crypto.randomBytes(16).toString('base64url');
  const verifier = crypto.randomBytes(32).toString('base64url');
  const url = new URL('/auth', OPENROUTER_BASE_URL);
  url.search = new URLSearchParams({
    callback_url: `${APP_URL}/api/openrouter/callback`,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state,
    key_label: 'BolBhai',
    limit: '1', // dollars. Only free models are ever asked, so this is a safety net for accounts with money on them
  });
  return { url: String(url), secret: `${state}.${verifier}` };
}

/** Trades the code OpenRouter sent back for the user's key and saves it encrypted. */
export async function finishConnect(user, { code, state, secret }) {
  const [wanted, verifier] = String(secret || '').split('.');
  if (!code || !verifier || state !== wanted) throw new HttpError(400, 'This sign-in is not valid any more. Please connect again.');
  const res = await ask('/auth/keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
  });
  const { key } = await res.json().catch(() => ({}));
  if (!res.ok || typeof key !== 'string' || !key) throw new HttpError(502, 'OpenRouter did not finish the sign-in.');
  user.openRouterKey = seal(key);
  await user.save();
  forgetRests(key);
}

/** Whether this user's account works, and how many free requests it has left today. */
export async function connectionStatus(user) {
  const key = ownKey(user);
  if (!key) return { connected: false, shared: Boolean(OPENROUTER_API_KEY) };
  const res = await ask('/key', { headers: { Authorization: `Bearer ${key}` } }).catch(() => null);
  if (res?.status === 401) return { connected: true, problem: 'OpenRouter refused this connection. Please connect it again.' };
  const today = (await res?.json().catch(() => null))?.data?.free_model_daily_requests;
  return today ? { connected: true, left: Number(today.remaining) || 0, limit: Number(today.limit) || 0 } : { connected: true };
}
