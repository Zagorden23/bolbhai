import path from 'node:path';
import mongoose from 'mongoose';
import { Router } from 'express';
import { ROOT_DIR } from '../config.js';
import { Device } from '../models/Device.js';
import { requireAuth } from '../middleware/auth.js';
import { HttpError, asyncHandler, cleanString } from '../utils/validate.js';
import { cancelApprovalsForUser } from '../services/safetyGate.js';
import { cloudStatus } from '../services/cloudComputer.js';
import { activeDevice, addDevice, computerMode, deviceByToken, listDevices, removeDevice, selectDevice } from '../services/computers.js';
import {
  bridgeStatus,
  deliverDesktopEvents,
  deliverDesktopResult,
  pollForCommand,
  refreshEngines,
  stopRuns,
} from '../services/desktopBridge.js';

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

bridgeRouter.delete(
  '/devices/:id',
  requireAuth,
  ownDevice,
  asyncHandler(async (req, res) => {
    await removeDevice(req.user, req.params.id);
    res.json({ ok: true });
  }),
);

bridgeRouter.get(
  '/status',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await computersOf(req.user, req.query.active === '1'));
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
    req.deviceId = String(device._id);
    req.bridgeUserId = String(device.userId);
    return next();
  } catch (err) {
    return next(err);
  }
}

bridgeRouter.get('/poll', requireBridge, (req, res) => {
  const info = {
    screen: cleanString(req.query.screen, 20),
    platform: cleanString(req.query.platform, 20),
    version: cleanString(req.query.version, 20),
    boot: cleanString(req.query.boot, 40),
    agents: req.query.agents === '1', // bridge 1.1+: can run OpenCode and Antigravity
    files: req.query.files === '1', // bridge 1.2+: can find, open, move and delete files
  };
  if (bridgeStatus(req.deviceId).info?.boot !== info.boot) {
    Device.updateOne({ _id: req.deviceId }, { $set: { platform: info.platform, lastSeenAt: new Date() } }).catch(() => {}); // only for the list
  }
  pollForCommand(req.deviceId, info, res);
});

bridgeRouter.post('/result', requireBridge, (req, res) => {
  res.json({ ok: deliverDesktopResult(req.deviceId, req.body) });
});

bridgeRouter.post('/event', requireBridge, (req, res) => {
  res.json({ ok: deliverDesktopEvents(req.deviceId, req.body) });
});

bridgeRouter.post('/stop', requireBridge, (req, res) => {
  const stopped = stopRuns(req.bridgeUserId);
  cancelApprovalsForUser(req.bridgeUserId);
  res.json({ ok: true, stopped });
});
