import { User } from '../models/User.js';
import { SESSION_COOKIE } from '../config.js';
import { isIdle, verifySession } from '../utils/crypto.js';

export async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const token = bearer || req.cookies?.[SESSION_COOKIE] || '';
    if (!token) return res.status(401).json({ error: 'Sign in to continue.', code: 'unauthorized' });
    const payload = verifySession(token);
    if (!payload?.sub) return res.status(401).json({ error: 'Your session has expired. Please sign in again.', code: 'unauthorized' });
    if (isIdle(payload)) {
      return res.status(401).json({ error: 'You were signed out after 30 minutes without activity. Please sign in again.', code: 'idle' });
    }
    const user = await User.findById(payload.sub);
    if (!user) return res.status(401).json({ error: 'Account not found.', code: 'unauthorized' });
    if ((payload.sv || 0) !== (user.sessionVersion || 0)) {
      return res.status(401).json({ error: 'Your password was changed. Please sign in again.', code: 'unauthorized' });
    }
    req.user = user;
    req.sessionExp = payload.exp;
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
