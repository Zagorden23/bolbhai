import crypto from 'node:crypto';
import { cleanString } from '../utils/validate.js';
import { isRecent, ratingOf } from './modelRatings.js';
import { isPcModel } from './providers.js';

// Relay between agent runs and the desktop bridge (bridge/bolbhai-bridge.mjs) on each connected computer.
// A user can have several computers; services/computers.js knows which one is selected.
// shortcut: state lives in this process's memory, so it works with one server instance only;
// move the queue to a shared pub/sub (e.g. Redis) before running more than one instance.
const ONLINE_MS = 45_000;
const POLL_MS = 25_000;
const bridges = new Map(); // deviceId -> { lastSeen, info, waiter, queue, pending, engines }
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
    s = { lastSeen: 0, info: null, waiter: null, queue: [], pending: new Map(), engines: null, loadingEngines: null };
    bridges.set(id, s);
  }
  return s;
}

const isOnline = (s) => Boolean(s && Date.now() - s.lastSeen < ONLINE_MS);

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
  const restarted = s.info?.boot !== info.boot;
  s.lastSeen = Date.now();
  s.info = info;
  if (restarted) {
    s.engines = null;
    if (info.agents) loadEngines(deviceId, s);
  }
  if (s.waiter) {
    clearTimeout(s.waiter.timer);
    if (!s.waiter.res.headersSent) s.waiter.res.status(204).end();
    s.waiter = null;
  }
  if (s.queue.length) return res.json(s.queue.shift());
  const waiter = { res, timer: null };
  waiter.timer = setTimeout(() => {
    if (s.waiter === waiter) s.waiter = null;
    if (!res.headersSent) res.status(204).end();
  }, POLL_MS);
  s.waiter = waiter;
  res.on('close', () => {
    clearTimeout(waiter.timer);
    if (s.waiter === waiter) s.waiter = null;
  });
  return undefined;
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

export function cleanEngines(engines) {
  if (!Array.isArray(engines)) return [];
  return engines
    .filter((e) => ['opencode', 'agy'].includes(e?.id))
    .map((e) => ({
      id: e.id,
      name: cleanString(e.name, 40),
      error: cleanString(e.error, 200),
      models: (Array.isArray(e.models) ? e.models : [])
        .slice(0, 80)
        .map((m) => ({ id: `${e.id}:${cleanString(m?.id, 100)}`, name: cleanString(m?.name, 80), free: Boolean(m?.free) }))
        .filter((m) => isPcModel(m.id) && !(m.free && ratingOf(m.id).released && !isRecent(ratingOf(m.id).released))),
    }));
}

/**
 * Sends one action to a computer's bridge and resolves with its result (screenshot included).
 * onEvent receives progress the bridge posts while a long action (an AI run) is still going.
 */
export function sendDesktopCommand(deviceId, command, { signal, timeoutMs = 45_000, onEvent } = {}) {
  const s = bridges.get(String(deviceId));
  if (!isOnline(s)) {
    return Promise.reject(
      new Error('No computer is connected right now. Ask the user to open Karjak Live → My Computer and run the bridge command on their computer, or to pick another computer there.'),
    );
  }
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
    const timer = setTimeout(() => finish(reject, new Error('The desktop bridge did not answer in time.')), timeoutMs);
    const watch = onEvent
      ? setInterval(() => {
          if (!isOnline(s)) finish(reject, new Error('The connection to your computer was lost.'));
        }, 5000)
      : undefined;
    const onAbort = () => finish(reject, Object.assign(new Error('Stopped'), { name: 'AbortError' }));
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    s.pending.set(msg.id, { resolve: (body) => finish(resolve, body), onEvent, seq: 0 });
    if (s.waiter) {
      const { res, timer: pollTimer } = s.waiter;
      clearTimeout(pollTimer);
      s.waiter = null;
      res.json(msg);
    } else {
      s.queue.push(msg);
    }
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

export function forgetBridge(deviceId) {
  const s = bridges.get(String(deviceId));
  if (s?.waiter && !s.waiter.res.headersSent) s.waiter.res.status(204).end();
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
