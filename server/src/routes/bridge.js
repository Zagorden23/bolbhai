import path from 'node:path';
import mongoose from 'mongoose';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { BREVO_API_KEY, GEMINI_API_KEY, KILO_API_KEY, OPENROUTER_API_KEY, ROOT_DIR } from '../config.js';
import { Device } from '../models/Device.js';
import { requireAuth } from '../middleware/auth.js';
import { HttpError, asyncHandler, cleanString } from '../utils/validate.js';
import { cancelApprovalsForUser, resolveApproval } from '../services/safetyGate.js';
import { chromeBridge } from '../services/chromeBridge.js';
import { cloudAvailable, cloudStatus } from '../services/cloudComputer.js';
import { buildDoctor, deviceDoctor } from '../services/doctor.js';
import { BRIDGE_VERSION, activeDevice, addDevice, computerMode, deviceByToken, deviceStarted, listDevices, removeDevice, renewDevice, selectDevice } from '../services/computers.js';
import {
  bridgeStatus,
  deliverDesktopEvents,
  deliverDesktopResult,
  isRetiredBoot,
  pollForCommand,
  refreshEngines,
  sendDesktopCommand,
  stopRuns,
} from '../services/desktopBridge.js';
import { User } from '../models/User.js';
import { isCoarseLocation, normalizeLocation, rememberLocation } from '../services/location.js';
import { normalizeTimezone } from '../utils/scheduleUtils.js';
import { desktopCommand, screenAnswer } from '../services/tools.js';
import { NO_PICTURES, picturesAllowed } from '../services/traffic.js';
import { transcribe } from '../services/voice.js';
import { takeMessage } from './chat.js';

export const bridgeRouter = Router();

/* Browser side (signed-in user) ------------------------------------- */

/** The selected own computer, plus the whole list, the mode and the cloud computer. */
async function computersOf(user, active) {
  const [devices, cloud] = await Promise.all([listDevices(user), cloudStatus(user, { active })]);
  return { ...bridgeStatus(activeDevice(user)), mode: computerMode(user), devices, cloud };
}

const ownDevice = asyncHandler(async (req, res, next) => {
  const found = mongoose.isValidObjectId(req.params.id) && (await Device.exists({ _id: req.params.id, userId: req.user._id }));
  if (!found) throw new HttpError(404, 'That computer is not in your list any more.');
  next();
});

bridgeRouter.post(
  '/pair',
  requireAuth,
  asyncHandler(async (req, res) => {
    const added = await addDevice(req.user, req.body?.name);
    if (!added) throw new HttpError(400, 'You have 10 computers connected already. Remove one first.');
    res.json(added);
  }),
);

bridgeRouter.patch(
  '/devices/:id',
  requireAuth,
  ownDevice,
  asyncHandler(async (req, res) => {
    const name = cleanString(req.body?.name, 40);
    if (!name) throw new HttpError(400, 'Give the computer a name.');
    await Device.updateOne({ _id: req.params.id }, { $set: { name } });
    res.json({ ok: true });
  }),
);

bridgeRouter.post(
  '/devices/:id/select',
  requireAuth,
  ownDevice,
  asyncHandler(async (req, res) => {
    await selectDevice(req.user, req.params.id);
    res.json({ ok: true });
  }),
);

// A new connect command for a computer that is already in the list, so that it keeps its name and its place.
bridgeRouter.post(
  '/devices/:id/renew',
  requireAuth,
  ownDevice,
  asyncHandler(async (req, res) => {
    res.json(await renewDevice(req.params.id));
  }),
);

// BolBhai for Chrome as a ZIP file, with the token that the browser has just got for a device.
bridgeRouter.post('/chrome', requireAuth, (req, res) => {
  const { server, token } = req.body || {};
  if (!/^https?:\/\/[\w.-]+(:\d+)?$/.test(server) || !/^bb_[\w-]{20,60}$/.test(token)) throw new HttpError(400, 'Press Connect a device again, then download it.');
  res.json({ zip: chromeBridge({ server, token, version: BRIDGE_VERSION }).toString('base64') });
});

bridgeRouter.delete(
  '/devices/:id',
  requireAuth,
  ownDevice,
  asyncHandler(async (req, res) => {
    await removeDevice(req.user, req.params.id);
    res.json({ ok: true });
  }),
);

// The user controls one of their own devices from wherever they are signed in. Pictures pass through, unstored.
bridgeRouter.post(
  '/devices/:id/control',
  requireAuth,
  ownDevice,
  asyncHandler(async (req, res) => {
    let command;
    try {
      command = desktopCommand(req.body);
    } catch (err) {
      throw new HttpError(400, err.message);
    }
    if (!bridgeStatus(req.params.id).online) throw new HttpError(409, 'That device is not connected. Press Connect again next to it.');
    if (!picturesAllowed()) throw new HttpError(429, NO_PICTURES);
    const have = cleanString(req.body.have, 60); // the picture that this browser shows now
    let result;
    try {
      // remote: the user's own action. fresh: bridges older than 2.0 do not know "remote".
      result = await sendDesktopCommand(req.params.id, { ...command, have, remote: true, fresh: true, runId: 'you' }, { timeoutMs: 30_000 });
    } catch (err) {
      throw new HttpError(504, err.message);
    }
    if (!result?.ok) throw new HttpError(409, cleanString(result?.error || 'The device could not do that.', 300));
    res.setHeader('Cache-Control', 'no-store');
    res.json(screenAnswer(result, have));
  }),
);

bridgeRouter.get(
  '/status',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await computersOf(req.user, req.query.active === '1'));
  }),
);

// One readiness snapshot: database, which keys are set (never their values), every computer with its
// bridge version and abilities, and plain-word checks for what is missing,
// all from status the server already keeps.
bridgeRouter.get(
  '/doctor',
  requireAuth,
  asyncHandler(async (req, res) => {
    const devices = await listDevices(req.user);
    const activeId = activeDevice(req.user);
    res.json(
      buildDoctor({
        version: BRIDGE_VERSION,
        database: mongoose.connection.readyState === 1 ? 'connected' : 'down',
        keys: { gemini: Boolean(GEMINI_API_KEY), openrouter: Boolean(OPENROUTER_API_KEY), kilo: Boolean(KILO_API_KEY), mail: Boolean(BREVO_API_KEY) },
        mode: computerMode(req.user),
        cloudAvailable: cloudAvailable(),
        devices: devices.map((d) => {
          const { info, lastSeen } = bridgeStatus(d.id);
          return { id: d.id, name: d.name, online: d.online, info, lastSeen, platform: d.platform, screen: d.screen, bridgeVersion: BRIDGE_VERSION };
        }),
        activeDeviceId: activeId,
        engines: bridgeStatus(activeId).engines,
      }),
    );
  }),
);

bridgeRouter.post(
  '/refresh-models',
  requireAuth,
  asyncHandler(async (req, res) => {
    await refreshEngines(activeDevice(req.user));
    res.json(await computersOf(req.user));
  }),
);

// Public: the bridge script itself (no secrets inside; the pairing token is passed on its command line).
bridgeRouter.get('/script', (req, res) => res.download(path.join(ROOT_DIR, 'bridge', 'bolbhai-bridge.mjs')));

/* Desktop side (pairing token) -------------------------------------- */

async function requireBridge(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bridge ') ? header.slice(7).trim() : '';
    if (!token || token.length > 200) return res.status(401).json({ error: 'Pairing token required.' });
    const device = await deviceByToken(token);
    if (!device) return res.status(401).json({ error: 'Pairing token is not valid. Pair again from BolBhai.' });
    req.device = device;
    req.deviceId = String(device._id);
    req.bridgeUserId = String(device.userId);
    return next();
  } catch (err) {
    return next(err);
  }
}

// The same snapshot for this one computer, with the pairing token: how the server sees this bridge.
bridgeRouter.get('/device-doctor', requireBridge, (req, res) => {
  const { online, info, lastSeen } = bridgeStatus(req.deviceId);
  res.json({
    doctor: deviceDoctor({
      id: req.deviceId,
      name: req.device.name,
      platform: req.device.platform,
      online,
      info,
      lastSeen: lastSeen || req.device.lastSeenAt,
      bridgeVersion: BRIDGE_VERSION,
    }),
  });
});

bridgeRouter.get('/poll', requireBridge, (req, res) => {
  const tz = req.query.tz ? normalizeTimezone(String(req.query.tz)) : '';
  const rawLoc =
    req.query.lat !== undefined && req.query.lon !== undefined
      ? normalizeLocation({ lat: req.query.lat, lon: req.query.lon, accuracy: req.query.acc, timezone: tz, source: 'device' })
      : null;
  // Drop coarse ISP/IP-gateway desktop fixes (> 5 km, e.g. Windows 50 km fallback) before storing on bridgeStatus.
  const loc = rawLoc && !isCoarseLocation(rawLoc) ? rawLoc : null;
  const info = {
    screen: cleanString(req.query.screen, 20),
    platform: cleanString(req.query.platform, 20),
    version: cleanString(req.query.version, 20),
    boot: cleanString(req.query.boot, 40),
    timezone: tz,
    location: loc,
    agents: req.query.agents === '1', // bridge 1.1+: can run OpenCode and Antigravity
    files: req.query.files === '1', // bridge 1.2+: can find, open, move and delete files
    steady: req.query.steady === '1', // bridge 2.1+: goes on polling while it carries out a step
    live: req.query.live === '1', // bridge 2.2+: several steps in one command, which can be taken back
    marks: req.query.marks === '1', // it can draw on its own screen
    stillguard: req.query.still === '1', // bridge 2.2+: holds back a first click at a changed place
    settings: String(req.query.settings || '')
      .split(',')
      .map((s) => cleanString(s, 24).toLowerCase())
      .filter((s) => /^[a-z_]+$/.test(s))
      .slice(0, 20),
    monitors: Math.min(9, Math.max(1, Number(req.query.monitors) || 1)),
  };
  if (!isRetiredBoot(req.deviceId, info.boot) && bridgeStatus(req.deviceId).info?.boot !== info.boot) {
    deviceStarted(req.device, info.platform).catch(() => {}); // the user can still pick it by hand
    if (loc) {
      User.findById(req.bridgeUserId)
        .then((u) => {
          if (!u || u.prefs?.locationAccess === false) return;
          const prev = u.prefs?.location;
          const prevAgeMs = prev?.updatedAt ? Date.now() - Date.parse(prev.updatedAt) : Infinity;
          const hasRecentGps = prev?.source === 'gps' && prevAgeMs < 6 * 60 * 60_000;
          const bridgeCoarse = loc.accuracy == null || loc.accuracy > 5000;
          if (!hasRecentGps && !bridgeCoarse) return rememberLocation(u, loc, tz);
        })
        .catch(() => {});
    }
  }
  pollForCommand(req.deviceId, info, res);
});

bridgeRouter.post('/result', requireBridge, (req, res) => {
  res.json({ ok: deliverDesktopResult(req.deviceId, req.body) });
});

bridgeRouter.post('/event', requireBridge, (req, res) => {
  res.json({ ok: deliverDesktopEvents(req.deviceId, req.body) });
});

const askLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 40,
  keyGenerator: (req) => req.deviceId,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'You are sending requests very quickly. Take a short breather and try again.' },
});

/** An order from the round window on this computer. Karjak works on this computer then, and Guard is always on. */
bridgeRouter.post(
  '/ask',
  requireBridge,
  askLimiter,
  asyncHandler(async (req, res, next) => {
    const { message, conversationId, runId, timezone } = req.body || {};
    if (typeof message !== 'string' || !message.trim() || message.length > 4000) throw new HttpError(400, 'Write what Karjak should do, in at most 4,000 characters.');
    req.user = await User.findById(req.bridgeUserId);
    if (!req.user) throw new HttpError(401, 'Account not found.');
    if (req.user.prefs?.computerMode !== 'physical' || req.user.prefs?.deviceId !== req.deviceId) {
      await selectDevice(req.user, req.deviceId);
      req.user.prefs = { ...(req.user.prefs?.toObject?.() || req.user.prefs || {}), computerMode: 'physical', deviceId: req.deviceId };
    }
    req.body = { message, conversationId, runId, timezone, mode: 'agent', guardMode: true, device: { kind: 'computer' } };
    return takeMessage(req, res, next);
  }),
);

/** The answer of the user there to "may I do this?". */
bridgeRouter.post('/confirm', requireBridge, (req, res) => {
  const out = resolveApproval(req.body?.token, req.bridgeUserId, req.body?.approved === true, '', (entry) => !entry.args?.steps);
  if (!out.found) return res.status(out.reason === 'forbidden' ? 403 : 404).json({ error: 'Confirmation request has expired or is no longer active.' });
  return res.json({ ok: true, approved: out.approved });
});

bridgeRouter.post('/stop', requireBridge, (req, res) => {
  const stopped = stopRuns(req.bridgeUserId);
  cancelApprovalsForUser(req.bridgeUserId);
  res.json({ ok: true, stopped });
});

/** Transcribes a short WAV clip recorded by the floating Karjak window on this PC (never stored). */
bridgeRouter.post(
  '/transcribe',
  requireBridge,
  askLimiter,
  asyncHandler(async (req, res) => {
    const rawLangs = Array.isArray(req.body?.languages) ? req.body.languages : [];
    const extra = rawLangs.map((l) => String(l || '').trim().toLowerCase().slice(0, 8)).filter((l) => /^[a-z]{2,3}$/.test(l));
    const languages = [...new Set(['en', 'bn', 'hi', ...extra])];
    res.json({ text: await transcribe(req.body?.audio, { languages }) });
  }),
);
