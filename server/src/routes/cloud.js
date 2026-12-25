import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth } from '../middleware/auth.js';
import { log } from '../utils/logger.js';
import { HttpError, asyncHandler } from '../utils/validate.js';
import { cloudPass, cloudScreenshot, cloudStatus, eraseCloud, pauseCloud, startCloud, syncCloudLocation } from '../services/cloudComputer.js';
import { rememberLocation } from '../services/location.js';
import { normalizeTimezone } from '../utils/scheduleUtils.js';

export const cloudRouter = Router();
cloudRouter.use(requireAuth);

const startLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user._id),
  message: { error: 'You started the cloud computer many times. Please wait a few minutes.' },
});

const reply = asyncHandler(async (req, res) => res.json(await cloudStatus(req.user)));

cloudRouter.post(
  '/start',
  startLimiter,
  asyncHandler(async (req, res, next) => {
    await startCloud(req.user);
    next();
  }),
  reply,
);

cloudRouter.post(
  '/pause',
  asyncHandler(async (req, res, next) => {
    await pauseCloud(req.user);
    next();
  }),
  reply,
);

cloudRouter.delete(
  '/',
  asyncHandler(async (req, res, next) => {
    await eraseCloud(req.user);
    next();
  }),
  reply,
);

cloudRouter.post(
  '/pass',
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await cloudPass(req.user, Boolean(req.body?.control)));
  }),
);

// Sync browser/device GPS coordinates into the user's running cloud computer Chrome session.
cloudRouter.post(
  '/location',
  asyncHandler(async (req, res) => {
    const tz = req.body?.timezone ? normalizeTimezone(req.body.timezone) : '';
    const loc = await rememberLocation(req.user, req.body, tz);
    if (!loc) throw new HttpError(400, req.user.prefs?.locationAccess === false ? 'Location access is turned off in Settings.' : 'Valid latitude and longitude are required.');
    const synced = await syncCloudLocation(req.user, loc);
    res.json({ ok: true, synced, location: loc });
  }),
);

// For browsers that cannot play the live video: one picture at a time.
cloudRouter.get(
  '/screenshot',
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.type('png').send(await cloudScreenshot(req.user));
  }),
);

// Azure or the cloud computer itself did not answer.
cloudRouter.use((err, req, res, next) => {
  if (err instanceof HttpError) return next(err);
  log.warn(`Cloud computer ${req.method} ${req.path} failed: ${err?.message} ${err?.cause?.code || ''}`);
  return next(new HttpError(502, 'The cloud computer did not answer. Please try again in a moment.', 'cloud_failed'));
});
