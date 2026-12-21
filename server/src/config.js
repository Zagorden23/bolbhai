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

export const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/bolbhai';

export const APP_URL = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || (isProd ? '' : 'http://localhost:5173')).replace(/\/$/, '');

// --- AI providers ---
export const GEMINI_API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
export const GEMINI_BASE_URL = (
  process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai'
).replace(/\/$/, '');
export const DEFAULT_MODEL = process.env.DEFAULT_MODEL || 'gemini-3.5-flash-lite';
export const FASTEST_MODEL = process.env.FASTEST_MODEL || 'gemini-3.1-flash-lite';

export const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
export const OPENAI_BASE_URL = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
export const OPENAI_MODEL = process.env.OPENAI_MODEL || '';

// --- Email (Brevo) ---
export const BREVO_API_KEY = process.env.BREVO_API_KEY || '';
export const BREVO_SENDER_EMAIL = process.env.BREVO_SENDER_EMAIL || '';
export const BREVO_SENDER_NAME = process.env.BREVO_SENDER_NAME || 'BolBhai';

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
    providerConfigured: Boolean(GEMINI_API_KEY || (OPENAI_API_KEY && OPENAI_MODEL)),
  };
}
