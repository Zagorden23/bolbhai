import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '../..');
export const SERVER_DIR = path.resolve(__dirname, '..');
export const CLIENT_DIST = path.join(ROOT_DIR, 'client', 'dist');

const nodeEnv = process.env.NODE_ENV || 'development';
export const isProd = nodeEnv === 'production';

const rawPort = Number(process.env.PORT || 5000);
export const PORT = Number.isFinite(rawPort) ? rawPort : 5000;

// In production a missing JWT secret must never silently fall back to a known value.
const generatedSecret = crypto.randomBytes(48).toString('hex');
if (isProd && !process.env.JWT_SECRET) {
  console.warn('[config] JWT_SECRET is not set. Using an ephemeral secret; sessions will reset on restart.');
}
export const JWT_SECRET = process.env.JWT_SECRET || generatedSecret;
export const JWT_EXPIRES_DAYS = 30;
export const SESSION_COOKIE = 'bb_session';
// Signed out after 30 minutes without activity (IDLE_MS in the client's IdleGuard.jsx). The browser reports
// activity at most once a minute, so the server waits 2 minutes longer before it refuses the session itself.
export const SESSION_IDLE_MS = 32 * 60 * 1000;

export const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/bolbhai';

export const APP_URL = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || (isProd ? '' : 'http://localhost:5173')).replace(/\/$/, '');

// --- AI providers ---
export const GEMINI_API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
export const GEMINI_BASE_URL = (
  process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai'
).replace(/\/$/, '');

// Optional: one OpenRouter key for everybody who has not connected their own free account.
export const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY || '';
export const OPENROUTER_BASE_URL = (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, '');

// Free models for everybody, without any account. A key is optional: without one Kilo counts the free requests per
// internet address, and a hosted server may share its address with others.
export const KILO_API_KEY = process.env.KILO_API_KEY || '';
export const KILO_BASE_URL = (process.env.KILO_BASE_URL || 'https://api.kilo.ai/api/gateway').replace(/\/$/, '');

export const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
export const OPENAI_BASE_URL = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
export const OPENAI_MODEL = process.env.OPENAI_MODEL || '';

// --- Finding things on the web ---
// Both work without a key. A free one (no card) only raises the limit, which else counts for the whole internet address.
export const KEENABLE_API_KEY = process.env.KEENABLE_API_KEY || ''; // web search, https://keenable.ai
export const OPENALEX_API_KEY = process.env.OPENALEX_API_KEY || ''; // research papers, https://openalex.org

// --- Email (Brevo) ---
export const BREVO_API_KEY = process.env.BREVO_API_KEY || '';
export const BREVO_SENDER_EMAIL = process.env.BREVO_SENDER_EMAIL || '';
export const BREVO_SENDER_NAME = process.env.BREVO_SENDER_NAME || 'BolBhai';

// --- Cloud computers (Azure Container Apps Sandboxes) ---
// None of these is a secret: BolBhai signs in with its own key (services/cloudIdentity.js).
export const AZURE = {
  endpoint: (process.env.AZURE_SANDBOX_ENDPOINT || '').replace(/\/$/, ''),
  group: process.env.AZURE_SANDBOX_GROUP || '', // /subscriptions/…/resourceGroups/…/sandboxGroups/…
  tenantId: process.env.AZURE_TENANT_ID || '',
  clientId: process.env.AZURE_CLIENT_ID || '',
  subject: 'bolbhai-server',
  imageId: process.env.CLOUD_IMAGE_ID || '',
  useCli: process.env.AZURE_USE_CLI === '1',
};

// Optional: disable OTP dev echo even outside production
export const EXPOSE_DEV_OTP = !isProd && process.env.EXPOSE_DEV_OTP !== 'false';
export const MAIL_CONFIGURED = Boolean(BREVO_API_KEY);

export const APP_VERSION = '2.0.0';

export function publicConfig() {
  return {
    appName: 'BolBhai',
    version: APP_VERSION,
    env: nodeEnv,
    mailConfigured: MAIL_CONFIGURED,
    providerConfigured: true, // Kilo's free models need no key
  };
}
