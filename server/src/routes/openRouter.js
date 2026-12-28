import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { isProd, OPENROUTER_API_KEY } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import { connectionStatus, finishConnect, startConnect } from '../services/openRouter.js';
import { findModel } from '../services/providers.js';
import { asyncHandler } from '../utils/validate.js';
import { log } from '../utils/logger.js';

export const openRouterRouter = Router();
openRouterRouter.use(requireAuth);
openRouterRouter.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    keyGenerator: (req) => String(req.user._id),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many tries. Please wait a few minutes.' },
  }),
);

const COOKIE = 'bb_openrouter';
const cookie = { httpOnly: true, sameSite: 'lax', secure: isProd, path: '/api/openrouter' };

openRouterRouter.get('/', asyncHandler(async (req, res) => res.json(await connectionStatus(req.user))));

openRouterRouter.post('/connect', (req, res) => {
  const { url, secret } = startConnect();
  res.cookie(COOKIE, secret, { ...cookie, maxAge: 10 * 60 * 1000 }); // OpenRouter's code is good for 10 minutes too
  res.json({ url });
});

// OpenRouter sends the browser back here.
openRouterRouter.get(
  '/callback',
  asyncHandler(async (req, res) => {
    res.clearCookie(COOKIE, cookie);
    let result = 'connected';
    try {
      await finishConnect(req.user, { code: String(req.query.code || ''), state: req.query.state, secret: req.cookies?.[COOKIE] });
    } catch (err) {
      log.warn(`OpenRouter sign-in failed: ${err.message}`);
      result = 'failed';
    }
    res.redirect(`/settings?openrouter=${result}`);
  }),
);

openRouterRouter.delete(
  '/',
  asyncHandler(async (req, res) => {
    req.user.openRouterKey = undefined;
    if (!OPENROUTER_API_KEY && findModel(req.user.prefs?.defaultModel)?.provider === 'openrouter') {
      req.user.prefs.defaultModel = '';
    }
    await req.user.save();
    res.json({ user: req.user.toPublic() });
  }),
);
