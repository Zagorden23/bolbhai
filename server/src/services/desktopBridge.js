import crypto from 'node:crypto';
import { cleanString } from '../utils/validate.js';
import { isRecent, ratingOf } from './modelRatings.js';
import { isPcModel } from './providers.js';

// Relay between agent runs and the desktop bridge (bridge/bolbhai-bridge.mjs) on each connected computer.
// A user can have several computers; services/computers.js knows which one is selected.
// shortcut: state lives in this process's memory, so it works with one server instance only;
// move the queue to a shared pub/sub (e.g. Redis) before running more than one instance.
const POLL_MS = 25_000;
const GRACE_MS = 6_000; // between two polls. A bridge that runs asks again at once, or a second after a network problem
const BUSY_MS = 45_000; // bridges before 2.1 do not poll while they carry out a step
const AWAY_MS = 10_000; // how long a step waits for a device that has just gone: it may only have lost its network for a moment
const RECENT_MS = 60_000;
const bridges = new Map(); // deviceId -> { lastSeen, info, waiter, queue, pending, engines, retired }
const runs = new Map(); // userId -> Set<AbortController>

export const hashBridgeToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

export function newBridgeToken() {
  const token = `bb_${crypto.randomBytes(24).toString('base64url')}`;
  return { token, hash: hashBridgeToken(token) };
}

function stateFor(deviceId) {
  const id = String(deviceId);
  let s = bridges.get(id);
  if (!s) {
    s = { lastSeen: 0, info: null, waiter: null, queue: [], pending: new Map(), engines: null, loadingEngines: null, retired: new Set() };
    bridges.set(id, s);
  }
  return s;
}

/** An open poll is the proof that the bridge runs. `lastSeen` alone said "connected" long after its window was closed. */
function isOnline(s) {
  if (!s) return false;
  const busy = !s.info?.steady && [...s.pending.values()].some((p) => p.sent);
  return Boolean(s.waiter) || Date.now() - s.lastSeen < (busy ? BUSY_MS : GRACE_MS);
}

export function bridgeStatus(deviceId) {
  const s = bridges.get(String(deviceId));
  const online = isOnline(s);
  return {
    online,
    lastSeen: s?.lastSeen ? new Date(s.lastSeen).toISOString() : null,
    info: online ? s.info : null,
    engines: online ? s.engines : null, // null = not known yet
  };
}

/** Long-poll from the bridge: answers with the next command, or 204 after POLL_MS. */
export function pollForCommand(deviceId, info, res) {
  const s = stateFor(deviceId);
  // Two bridges with one token would push each other out without end: the one that started last stays.
  if (info.boot && s.retired.has(info.boot)) return res.status(409).json({ error: 'This device has been connected again since.' });
  const restarted = s.info?.boot !== info.boot;
  if (restarted && s.info?.boot) {
    s.retired.add(s.info.boot);
    while (s.retired.size > 50) s.retired.delete(s.retired.values().next().value);
  }
  s.lastSeen = Date.now();
  s.info = info;
  if (restarted) {
    s.engines = null;
    s.loadingEngines = null;
    s.queue.length = 0;
    // Nobody will answer what the bridge before this one was doing.
    for (const p of [...s.pending.values()]) {
      p.fail(new Error('The BolBhai program on that computer was started again during this step. Take a new screenshot, then go on.'));
    }
    if (info.agents) loadEngines(deviceId, s);
  }
  if (s.waiter) {
    clearTimeout(s.waiter.timer);
    if (!s.waiter.res.headersSent) s.waiter.res.status(204).end();
    s.waiter = null;
  }
  if (s.queue.length) return hand(s, s.queue.shift(), res);
  if (restarted && info.boot) return res.status(204).end(); // so that it can say at once that it is connected
  const waiter = { res, timer: null };
  const over = () => {
    clearTimeout(waiter.timer);
    if (s.waiter !== waiter) return;
    s.waiter = null;
    s.lastSeen = Date.now();
  };
  waiter.timer = setTimeout(() => {
    over();
    if (!res.headersSent) res.status(204).end();
  }, POLL_MS);
  s.waiter = waiter;
  res.on('close', over);
  return undefined;
}

function hand(s, msg, res) {
  const entry = s.pending.get(msg.id);
  if (entry) entry.sent = true;
  s.lastSeen = Date.now();
  res.json(msg);
}

/** Gives a message to the bridge now, or with its next poll. */
function pass(s, msg) {
  if (!s.waiter) {
    s.queue.push(msg);
    return;
  }
  const { res, timer } = s.waiter;
  clearTimeout(timer);
  s.waiter = null;
  hand(s, msg, res);
}

// Asks the bridge which AI programs (OpenCode, Antigravity) and models this computer has.
function loadEngines(deviceId, s, { retry = true } = {}) {
  if (s.loadingEngines) return s.loadingEngines;
  const task = sendDesktopCommand(deviceId, { action: 'models' }, { timeoutMs: 120_000 })
    .then((body) => {
      s.engines = cleanEngines(body.engines);
      return s.engines;
    })
    .catch(() => {
      if (retry && isOnline(s)) {
        s.loadingEngines = null;
        return new Promise((resolve) => {
          setTimeout(() => {
            if (isOnline(s)) loadEngines(deviceId, s, { retry: false }).then(resolve);
            else resolve([]);
          }, 2500);
        });
      }
      s.engines = [];
      return s.engines;
    })
    .finally(() => {
      if (s.loadingEngines === task) s.loadingEngines = null;
    });
  s.loadingEngines = task;
  return task;
}

export function refreshEngines(deviceId) {
  const s = bridges.get(String(deviceId));
  if (!isOnline(s) || !s.info?.agents) return Promise.resolve([]);
  s.engines = null;
  return loadEngines(deviceId, s, { retry: false });
}

const AGY_TOP_GEMINI = ['agy:gemini-4-neon', 'agy:gemini-4-carbon', 'agy:gemini-helium', 'agy:gemini-4-hydrogen'];
const agyOrder = (id) => {
  const idx = AGY_TOP_GEMINI.indexOf(id);
  return idx >= 0 ? idx : AGY_TOP_GEMINI.length;
};

export function cleanEngines(engines) {
  if (!Array.isArray(engines)) return [];
  return engines
    .filter((e) => ['opencode', 'agy'].includes(e?.id))
    .map((e) => {
      const models = (Array.isArray(e.models) ? e.models : [])
        .slice(0, 80)
        .map((m) => ({ id: `${e.id}:${cleanString(m?.id, 100)}`, name: cleanString(m?.name, 80), free: Boolean(m?.free) }))
        .filter((m) => isPcModel(m.id) && !(m.free && ratingOf(m.id).released && !isRecent(ratingOf(m.id).released)));
      if (e.id === 'agy') models.sort((a, b) => agyOrder(a.id) - agyOrder(b.id));
      return {
        id: e.id,
        name: cleanString(e.name, 40),
        error: cleanString(e.error, 200),
        models,
      };
    });
}

const NOT_CONNECTED =
  'No computer is connected right now: the BolBhai program on it is not running, or the computer is off or offline. Ask the user to open Karjak Live → My Computer → My own computers, press "Connect again" next to that computer and paste the command there, or to pick another computer.';

/**
 * Sends one action to a computer's bridge and resolves with its result (screenshot included).
 * onEvent receives progress the bridge posts while a long action (an AI run) is still going.
 */
export function sendDesktopCommand(deviceId, command, { signal, timeoutMs = 45_000, onEvent } = {}) {
  const s = bridges.get(String(deviceId));
  if (!isOnline(s) && !(s && Date.now() - s.lastSeen < RECENT_MS)) return Promise.reject(new Error(NOT_CONNECTED));
  const msg = { id: crypto.randomUUID(), ...command };
  return new Promise((resolve, reject) => {
    const finish = (fn, value) => {
      clearTimeout(timer);
      clearInterval(watch);
      signal?.removeEventListener('abort', onAbort);
      s.pending.delete(msg.id);
      const queued = s.queue.indexOf(msg);
      if (queued >= 0) s.queue.splice(queued, 1);
      fn(value);
    };
    // Nobody waits for it any more. A bridge that has begun with it drops the rest, which would else happen later.
    const giveUp = (err) => {
      if (s.info?.live && s.pending.get(msg.id)?.sent && s.queue.length < 32) pass(s, { id: crypto.randomUUID(), action: 'take_back', of: msg.id });
      finish(reject, err);
    };
    const timer = setTimeout(() => giveUp(new Error('The desktop bridge did not answer in time. Part of it may be done, so check before you try again.')), timeoutMs);
    let awaySince = 0;
    const watch = setInterval(() => {
      if (isOnline(s)) awaySince = 0;
      else if (!awaySince) awaySince = Date.now();
      else if (Date.now() - awaySince > AWAY_MS) {
        giveUp(new Error(s.pending.get(msg.id)?.sent ? 'The connection to that computer was lost during this step. Part of it may be done, so check before you try again.' : NOT_CONNECTED));
      }
    }, 1000);
    const onAbort = () => giveUp(Object.assign(new Error('Stopped'), { name: 'AbortError' }));
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    s.pending.set(msg.id, { resolve: (body) => finish(resolve, body), fail: (err) => finish(reject, err), onEvent, seq: 0, sent: false });
    pass(s, msg);
    return undefined;
  });
}

export function deliverDesktopResult(deviceId, body) {
  const s = bridges.get(String(deviceId));
  if (!s) return false;
  s.lastSeen = Date.now();
  const entry = s.pending.get(String(body?.id || ''));
  if (!entry) return false;
  entry.resolve(body);
  return true;
}

/** Progress of a running action. A batch the bridge had to resend is ignored (same seq). */
export function deliverDesktopEvents(deviceId, body) {
  const s = bridges.get(String(deviceId));
  if (!s) return false;
  s.lastSeen = Date.now();
  const entry = s.pending.get(String(body?.id || ''));
  if (!entry?.onEvent) return false;
  if (!(body.seq > entry.seq) || !Array.isArray(body.events)) return true;
  entry.seq = body.seq;
  for (const event of body.events) entry.onEvent(event);
  return true;
}

export function isRetiredBoot(deviceId, boot) {
  if (!boot) return false;
  return Boolean(bridges.get(String(deviceId))?.retired.has(boot));
}

export function forgetBridge(deviceId) {
  const s = bridges.get(String(deviceId));
  if (s) {
    if (s.waiter) {
      clearTimeout(s.waiter.timer);
      if (!s.waiter.res.headersSent) s.waiter.res.status(204).end();
      s.waiter = null;
    }
    for (const p of [...s.pending.values()]) {
      p.fail(new Error('That computer was disconnected.'));
    }
    s.queue.length = 0;
  }
  bridges.delete(String(deviceId));
}

/** Registers a running agent turn so Esc×2 / takeover on the desktop can stop it. Returns an unregister fn. */
export function trackRun(userId, controller) {
  const uid = String(userId);
  if (!runs.has(uid)) runs.set(uid, new Set());
  runs.get(uid).add(controller);
  return () => {
    runs.get(uid)?.delete(controller);
    if (!runs.get(uid)?.size) runs.delete(uid);
  };
}

export function stopRuns(userId) {
  const set = runs.get(String(userId));
  if (!set) return 0;
  for (const controller of set) controller.abort();
  return set.size;
}
