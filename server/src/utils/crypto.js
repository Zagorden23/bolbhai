import crypto from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { JWT_SECRET, JWT_EXPIRES_DAYS, SESSION_IDLE_MS } from '../config.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT_KEYLEN = 64;

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scrypt(password, salt, SCRYPT_KEYLEN, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt}$${Buffer.from(derived).toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [scheme, n, r, p, salt, hash] = String(stored || '').split('$');
    if (scheme !== 'scrypt' || !salt || !hash) return false;
    const expected = Buffer.from(hash, 'hex');
    const derived = await scrypt(password, salt, expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
    });
    const actual = Buffer.from(derived);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function otpDigest(email, purpose, code) {
  return crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${String(email).toLowerCase()}|${purpose}|${code}`)
    .digest('hex');
}

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** `exp` (in seconds) keeps the end date of a session that is only being kept alive. */
export function signSession(user, exp = Math.floor(Date.now() / 1000) + JWT_EXPIRES_DAYS * 24 * 60 * 60) {
  return jwt.sign({ sub: String(user._id), email: user.email, sv: user.sessionVersion || 0, exp }, JWT_SECRET, { issuer: 'bolbhai' });
}

export function verifySession(token) {
  try {
    return jwt.verify(token, JWT_SECRET, { issuer: 'bolbhai' });
  } catch {
    return null;
  }
}

/** Stands for a right password while the code from the email is still missing. Its own issuer: it never opens a session. */
export function signTicket(user) {
  return jwt.sign({ sub: String(user._id), email: user.email, sv: user.sessionVersion || 0 }, JWT_SECRET, { issuer: 'bolbhai-signin', expiresIn: '10m' });
}

export function readTicket(token) {
  try {
    return jwt.verify(token, JWT_SECRET, { issuer: 'bolbhai-signin' });
  } catch {
    return null;
  }
}

/** True when nobody used the session for 30 minutes: every activity signs it again with a new `iat`. */
export function isIdle(payload, now = Date.now()) {
  return now - (payload.iat || 0) * 1000 > SESSION_IDLE_MS;
}

export function otpCode() {
  return String(crypto.randomInt(100000, 1000000));
}
