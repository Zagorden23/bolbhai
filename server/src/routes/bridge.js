import path from 'node:path';
import { Router } from 'express';
import { ROOT_DIR } from '../config.js';
import { User } from '../models/User.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, cleanString } from '../utils/validate.js';
import { cancelApprovalsForUser } from '../services/safetyGate.js';
import {
  bridgeStatus,
  deliverDesktopEvents,
  deliverDesktopResult,
  forgetBridge,
  hashBridgeToken,
  newBridgeToken,
  pollForCommand,
  refreshEngines,
  stopRuns,
} from '../services/desktopBridge.js';

export const bridgeRouter = Router();

/* Browser side (signed-in user) ------------------------------------- */

bridgeRouter.post(
  '/pair',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { token, hash } = newBridgeToken();
    // One pairing per account: a new token revokes the previous one.
    await User.updateOne({ _id: req.user._id }, { $set: { bridgeTokenHash: hash } });
    forgetBridge(req.user._id);
    res.json({ token });
  }),
);

bridgeRouter.delete(
  '/pair',
  requireAuth,
  asyncHandler(async (req, res) => {
    await User.updateOne({ _id: req.user._id }, { $unset: { bridgeTokenHash: 1 } });
    forgetBridge(req.user._id);
    res.json({ ok: true });
  }),
);

bridgeRouter.get('/status', requireAuth, (req, res) => res.json(bridgeStatus(req.user._id)));

bridgeRouter.post(
  '/refresh-models',
  requireAuth,
  asyncHandler(async (req, res) => {
    await refreshEngines(req.user._id);
    res.json(bridgeStatus(req.user._id));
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
    const user = await User.findOne({ bridgeTokenHash: hashBridgeToken(token) }).select('_id').lean();
    if (!user) return res.status(401).json({ error: 'Pairing token is not valid. Pair again from BolBhai.' });
    req.bridgeUserId = String(user._id);
    return next();
  } catch (err) {
    return next(err);
  }
}

bridgeRouter.get('/poll', requireBridge, (req, res) => {
  pollForCommand(
    req.bridgeUserId,
    {
      screen: cleanString(req.query.screen, 20),
      platform: cleanString(req.query.platform, 20),
      version: cleanString(req.query.version, 20),
      boot: cleanString(req.query.boot, 40),
      agents: req.query.agents === '1', // bridge 1.1+: can run OpenCode and Antigravity
    },
    res,
  );
});

bridgeRouter.post('/result', requireBridge, (req, res) => {
  res.json({ ok: deliverDesktopResult(req.bridgeUserId, req.body) });
});

bridgeRouter.post('/event', requireBridge, (req, res) => {
  res.json({ ok: deliverDesktopEvents(req.bridgeUserId, req.body) });
});

bridgeRouter.post('/stop', requireBridge, (req, res) => {
  const stopped = stopRuns(req.bridgeUserId);
  cancelApprovalsForUser(req.bridgeUserId);
  res.json({ ok: true, stopped });
});
