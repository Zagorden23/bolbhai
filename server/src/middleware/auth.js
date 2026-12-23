import { User } from '../models/User.js';
import { SESSION_COOKIE } from '../config.js';
import { isIdle, verifySession } from '../utils/crypto.js';

/** Who is asking: { user, exp }, or { error, code } when nobody is signed in. */
async function whoIs(req) {
  const header = req.headers.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const token = bearer || req.cookies?.[SESSION_COOKIE] || '';
  if (!token) return { error: 'Sign in to continue.', code: 'unauthorized' };
  const payload = verifySession(token);
  if (!payload?.sub) return { error: 'Your session has expired. Please sign in again.', code: 'unauthorized' };
  if (isIdle(payload)) return { error: 'You were signed out after 30 minutes without activity. Please sign in again.', code: 'idle' };
  const user = await User.findById(payload.sub);
  if (!user) return { error: 'Account not found.', code: 'unauthorized' };
  if ((payload.sv || 0) !== (user.sessionVersion || 0)) return { error: 'Your password was changed. Please sign in again.', code: 'unauthorized' };
  return { user, exp: payload.exp };
}

/** The signed-in user or null, for a route that also works signed out. */
export const maybeUser = async (req) => (await whoIs(req)).user || null;

export async function requireAuth(req, res, next) {
  try {
    const { user, exp, ...refused } = await whoIs(req);
    if (!user) return res.status(401).json(refused);
    req.user = user;
    req.sessionExp = exp;
    return next();
  } catch (err) {
    return next(err);
  }
}

export function requireJson(req, res, next) {
  if (!req.is('application/json')) {
    return res.status(415).json({ error: 'Expected a JSON request body.' });
  }
  return next();
}
