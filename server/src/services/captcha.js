import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { JWT_SECRET } from '../config.js';
import { safeEqual } from '../utils/crypto.js';
import { HttpError } from '../utils/validate.js';

// The work behind the “I’m not a robot” box: the browser finds a hidden number by trying them all, which takes a PC a
// fraction of a second. A person does not notice it, but a bot pays it again for every password it guesses and every
// mail it causes. It slows bots down; it does not prove that a person is there.
const ROUNDS = 5000;
const MAX = 600;
const LIFE_MS = 10 * 60 * 1000;

const pbkdf2 = promisify(crypto.pbkdf2);
const sign = (salt, expires, n) => crypto.createHmac('sha256', JWT_SECRET).update(`captcha|${salt}|${expires}|${n}`).digest('hex');

// shortcut: this process alone remembers the used answers; keep them in the database once there is a second server.
const used = new Map(); // salt → when it runs out

export async function newCaptcha() {
  const salt = crypto.randomBytes(16).toString('hex');
  const expires = Date.now() + LIFE_MS;
  const n = crypto.randomInt(MAX);
  const challenge = (await pbkdf2(String(n), salt, ROUNDS, 32, 'sha256')).toString('hex');
  return { salt, expires, challenge, rounds: ROUNDS, max: MAX, signature: sign(salt, expires, n) };
}

/** Lets a request through only with a right answer that nobody used before. */
export function requireCaptcha(req, res, next) {
  const { expires, signature, n, ...rest } = req.body?.captcha || {};
  const salt = String(rest.salt);
  const now = Date.now();
  for (const [old, until] of used) if (until < now) used.delete(old);
  if (!(expires > now) || used.has(salt) || !safeEqual(signature, sign(salt, expires, n))) {
    return next(new HttpError(400, 'Please tick “I’m not a robot” again.', 'captcha'));
  }
  used.set(salt, expires);
  return next();
}
