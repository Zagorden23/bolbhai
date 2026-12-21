import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { User } from '../models/User.js';
import { Conversation } from '../models/Conversation.js';
import { Message } from '../models/Message.js';
import { Asset } from '../models/Asset.js';
import { Artifact } from '../models/Artifact.js';
import { Memory } from '../models/Memory.js';
import { Schedule, ScheduleRun } from '../models/Schedule.js';
import { Routine } from '../models/Routine.js';
import { AuditEvent } from '../models/AuditEvent.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, cleanString, HttpError } from '../utils/validate.js';
import { hashPassword, verifyPassword } from '../utils/crypto.js';
import { resolveModel, MODEL_CATALOG } from '../services/providers.js';
import { isProd, SESSION_COOKIE } from '../config.js';

export const accountRouter = Router();
accountRouter.use(requireAuth);

const MODES = ['chat', 'agent', 'research', 'create', 'guide', 'act'];
const passwordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many password attempts. Please wait a few minutes.' },
});

function validatePassword(password) {
  const pw = String(password || '');
  if (pw.length < 8) throw new HttpError(400, 'Password must be at least 8 characters.');
  if (pw.length > 128) throw new HttpError(400, 'Password is too long.');
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) {
    throw new HttpError(400, 'Password must include at least one letter and one number.');
  }
  return pw;
}

accountRouter.patch(
  '/profile',
  asyncHandler(async (req, res) => {
    if (req.body?.name !== undefined) {
      const name = cleanString(req.body.name, 60);
      if (name.length < 2) throw new HttpError(400, 'Name must be at least 2 characters.');
      req.user.name = name;
    }
    if (req.body?.avatarColor !== undefined) {
      const color = String(req.body.avatarColor);
      if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new HttpError(400, 'Pick a valid hex color.');
      req.user.avatarColor = color;
    }
    await req.user.save();
    res.json({ user: req.user.toPublic() });
  }),
);

accountRouter.patch(
  '/prefs',
  asyncHandler(async (req, res) => {
    const prefs = req.user.prefs || {};
    const b = req.body || {};
    if (b.defaultMode !== undefined) {
      if (!MODES.includes(b.defaultMode)) throw new HttpError(400, 'Unknown default mode.');
      prefs.defaultMode = b.defaultMode;
    }
    if (b.defaultModel !== undefined) {
      if (!b.defaultModel) prefs.defaultModel = '';
      else {
        const resolved = resolveModel(String(b.defaultModel));
        if (!resolved) throw new HttpError(400, 'Unknown model.');
        prefs.defaultModel = resolved.id;
      }
    }
    if (b.speedTier !== undefined) {
      if (!['default', 'fastest'].includes(b.speedTier)) throw new HttpError(400, 'Unknown speed tier.');
      prefs.speedTier = b.speedTier;
    }
    for (const key of ['voiceOutput', 'memoryEnabled', 'autoScreenContext', 'guardMode']) {
      if (b[key] !== undefined) prefs[key] = Boolean(b[key]);
    }
    req.user.prefs = prefs;
    req.user.markModified('prefs');
    await req.user.save();
    res.json({ user: req.user.toPublic() });
  }),
);

accountRouter.post(
  '/password',
  passwordLimiter,
  asyncHandler(async (req, res) => {
    const current = String(req.body?.currentPassword || '');
    const next = validatePassword(req.body?.newPassword);
    const ok = await verifyPassword(current, req.user.passwordHash);
    if (!ok) throw new HttpError(400, 'Current password is incorrect.');
    if (current === next) throw new HttpError(400, 'Choose a password different from your current one.');
    req.user.passwordHash = await hashPassword(next);
    req.user.otp = { digest: '', purpose: '', expiresAt: null, attempts: 0, lastSentAt: null };
    await req.user.save();
    res.json({ ok: true });
  }),
);

accountRouter.get(
  '/export',
  asyncHandler(async (req, res) => {
    const uid = req.user._id;
    const [conversations, messages, artifacts, memories, schedules, scheduleRuns, routines, auditEvents] = await Promise.all([
      Conversation.find({ userId: uid }).lean(),
      Message.find({ userId: uid }).lean(),
      Artifact.find({ userId: uid }).lean(),
      Memory.find({ userId: uid }).lean(),
      Schedule.find({ userId: uid }).lean(),
      ScheduleRun.find({ userId: uid }).lean(),
      Routine.find({ userId: uid }).lean(),
      AuditEvent.find({ userId: uid }).sort({ createdAt: -1 }).limit(300).lean(),
    ]);
    const payload = {
      exportedAt: new Date().toISOString(),
      user: req.user.toPublic(),
      conversations,
      messages,
      artifacts,
      memories,
      schedules,
      scheduleRuns,
      routines,
      auditEvents,
      models: MODEL_CATALOG.map(({ order, ...m }) => m),
    };
    res.setHeader('Content-Disposition', `attachment; filename="bolbhai-export-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json(payload);
  }),
);

accountRouter.delete(
  '/',
  passwordLimiter,
  asyncHandler(async (req, res) => {
    const password = String(req.body?.password || '');
    const ok = await verifyPassword(password, req.user.passwordHash);
    if (!ok) throw new HttpError(400, 'Password is incorrect. Account was not deleted.');
    if (String(req.body?.confirm || '').trim().toUpperCase() !== 'DELETE') {
      throw new HttpError(400, 'Type DELETE to confirm erasing your account.');
    }
    const uid = req.user._id;
    await Promise.all([
      Message.deleteMany({ userId: uid }),
      Conversation.deleteMany({ userId: uid }),
      Asset.deleteMany({ userId: uid }),
      Artifact.deleteMany({ userId: uid }),
      Memory.deleteMany({ userId: uid }),
      Schedule.deleteMany({ userId: uid }),
      ScheduleRun.deleteMany({ userId: uid }),
      Routine.deleteMany({ userId: uid }),
      AuditEvent.deleteMany({ userId: uid }),
      User.deleteOne({ _id: uid }),
    ]);
    res.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: isProd });
    res.json({ ok: true });
  }),
);
