import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { User } from '../models/User.js';
import { Conversation } from '../models/Conversation.js';
import { Message } from '../models/Message.js';
import { Asset } from '../models/Asset.js';
import { Artifact } from '../models/Artifact.js';
import { Memory } from '../models/Memory.js';
import { WikiKnowledge } from '../models/WikiKnowledge.js';
import { Schedule, ScheduleRun } from '../models/Schedule.js';
import { Routine } from '../models/Routine.js';
import { AuditEvent } from '../models/AuditEvent.js';
import { Activity } from '../models/Activity.js';
import { CloudSession } from '../models/Cloud.js';
import { Device } from '../models/Device.js';
import { AiAccount } from '../models/AiAccount.js';
import { UserCognition } from '../models/UserCognition.js';
import { requireAuth } from '../middleware/auth.js';
import { setSession } from './auth.js';
import { asyncHandler, cleanString, HttpError } from '../utils/validate.js';
import { hashPassword, verifyPassword } from '../utils/crypto.js';
import { allCatalogModels, modelChoice } from '../services/providers.js';
import { EFFORTS, SPEEDS } from '../services/effort.js';
import { VOICES } from '../services/voice.js';
import { cloudAvailable, eraseCloud, syncCloudLocation } from '../services/cloudComputer.js';
import { forgetBridge, stopRuns } from '../services/desktopBridge.js';
import { abortUserRuns } from '../services/runs.js';
import { abortUserScheduleRuns } from '../services/scheduler.js';
import { cancelApprovalsForUser } from '../services/safetyGate.js';
import { geocodePlace, isCoarseLocation, normalizeLocation, reverseGeocode } from '../services/location.js';
import { COMPUTER_MODES } from '../services/computers.js';
import { log } from '../utils/logger.js';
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
      const choice = modelChoice(b.defaultModel);
      if (choice === null) throw new HttpError(400, 'Unknown model.');
      prefs.defaultModel = choice;
    }
    if (b.effort !== undefined) {
      if (!EFFORTS.includes(b.effort)) throw new HttpError(400, 'Unknown effort level.');
      prefs.effort = b.effort;
    }
    if (b.voice !== undefined) {
      if (!VOICES.includes(b.voice)) throw new HttpError(400, 'Unknown voice.');
      prefs.voice = b.voice;
    }
    if (b.computerMode !== undefined) {
      if (!COMPUTER_MODES.includes(b.computerMode)) throw new HttpError(400, 'Unknown computer mode.');
      if (b.computerMode === 'cloud' && !cloudAvailable()) throw new HttpError(503, 'Cloud computers are not set up on this server.');
      prefs.computerMode = b.computerMode;
    }
    if (b.actionSpeed !== undefined) {
      if (!SPEEDS.includes(b.actionSpeed)) throw new HttpError(400, 'Unknown speed.');
      prefs.actionSpeed = b.actionSpeed;
    }
    if (b.instructions !== undefined) prefs.instructions = cleanString(b.instructions, 1500);
    for (const key of ['voiceOutput', 'memoryEnabled', 'autoScreenContext', 'guardMode', 'locationAccess']) {
      if (b[key] !== undefined) prefs[key] = Boolean(b[key]);
    }
    if (prefs.locationAccess === false) {
      prefs.location = null;
    } else if (typeof b.locationQuery === 'string' && b.locationQuery.trim()) {
      const hit = await geocodePlace(b.locationQuery.trim(), { timezone: cleanString(b.timezone || '', 60) });
      if (!hit) throw new HttpError(400, `Could not find "${cleanString(b.locationQuery, 80)}". Try adding the district or state.`);
      prefs.location = normalizeLocation({ ...hit, accuracy: 0, source: 'manual', updatedAt: new Date().toISOString() }, hit.timezone);
    } else if (b.location !== undefined) {
      if (b.location === null) {
        prefs.location = null;
      } else {
        const loc = normalizeLocation(b.location);
        if (!loc) throw new HttpError(400, 'Invalid location coordinates.');
        if (isCoarseLocation(loc)) {
          const km = Math.round(loc.accuracy / 1000);
          throw new HttpError(
            400,
            `Your device only reported a rough network estimate (±${km} km), not real GPS. Enter your town or city manually instead.`,
          );
        }
        if (!loc.label) loc.label = await reverseGeocode(loc.lat, loc.lon);
        prefs.location = loc;
      }
    }
    req.user.prefs = prefs;
    req.user.markModified('prefs');
    await req.user.save();
    if (prefs.locationAccess !== false && prefs.location) {
      syncCloudLocation(req.user, prefs.location).catch(() => {});
    }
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
    req.user.sessionVersion = (req.user.sessionVersion || 0) + 1;
    req.user.otp = {};
    await req.user.save();
    setSession(res, req.user); // every other device is signed out; this one stays signed in
    res.json({ ok: true });
  }),
);

accountRouter.get(
  '/export',
  asyncHandler(async (req, res) => {
    const uid = req.user._id;
    const [conversations, messages, artifacts, memories, schedules, scheduleRuns, routines, auditEvents, activity, devices, aiAccounts] = await Promise.all([
      Conversation.find({ userId: uid }).lean(),
      Message.find({ userId: uid }).lean(),
      Artifact.find({ userId: uid }).lean(),
      Memory.find({ userId: uid }).lean(),
      Schedule.find({ userId: uid }).lean(),
      ScheduleRun.find({ userId: uid }).lean(),
      Routine.find({ userId: uid }).lean(),
      AuditEvent.find({ userId: uid }).sort({ createdAt: -1 }).limit(300).lean(),
      Activity.find({ userId: uid }).sort({ slot: 1 }).lean(),
      Device.find({ userId: uid }).lean(),
      AiAccount.find({ userId: uid }),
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
      activity,
      devices,
      aiAccounts: aiAccounts.map((a) => a.toPublic()), // without the keys
      models: allCatalogModels(),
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
    abortUserRuns(uid);
    abortUserScheduleRuns(uid);
    stopRuns(uid);
    cancelApprovalsForUser(uid);
    const ownedDevices = await Device.find({ userId: uid }).select('_id').lean();
    for (const d of ownedDevices) forgetBridge(d._id);
    // If Azure cannot be reached right now, its own rules still pause and then erase that computer.
    await eraseCloud(req.user).catch((err) => log.warn(`Cloud computer not erased with its account: ${err?.message}`));
    await Promise.all([
      CloudSession.deleteMany({ userId: uid }),
      Device.deleteMany({ userId: uid }),
      AiAccount.deleteMany({ userId: uid }),
      Message.deleteMany({ userId: uid }),
      Conversation.deleteMany({ userId: uid }),
      Asset.deleteMany({ userId: uid }),
      Artifact.deleteMany({ userId: uid }),
      Memory.deleteMany({ userId: uid }),
      WikiKnowledge.deleteMany({ userId: uid }),
      Schedule.deleteMany({ userId: uid }),
      ScheduleRun.deleteMany({ userId: uid }),
      Routine.deleteMany({ userId: uid }),
      AuditEvent.deleteMany({ userId: uid }),
      Activity.deleteMany({ userId: uid }),
      UserCognition.deleteMany({ userId: uid }),
      User.deleteOne({ _id: uid }),
    ]);
    res.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: isProd });
    res.json({ ok: true });
  }),
);
