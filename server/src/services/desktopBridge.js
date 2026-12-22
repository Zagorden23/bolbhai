import crypto from 'node:crypto';

// Relay between agent runs and each user's paired desktop bridge (bridge/bolbhai-bridge.mjs).
// shortcut: state lives in this process's memory, so it works with one server instance only;
// move the queue to a shared pub/sub (e.g. Redis) before running more than one instance.
const ONLINE_MS = 45_000;
const POLL_MS = 25_000;
const bridges = new Map(); // userId -> { lastSeen, info, waiter, queue, pending }
const runs = new Map(); // userId -> Set<AbortController>

export const hashBridgeToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

export function newBridgeToken() {
  const token = `bb_${crypto.randomBytes(24).toString('base64url')}`;
  return { token, hash: hashBridgeToken(token) };
}

function stateFor(userId) {
  const uid = String(userId);
  let s = bridges.get(uid);
  if (!s) {
    s = { lastSeen: 0, info: null, waiter: null, queue: [], pending: new Map() };
    bridges.set(uid, s);
  }
  return s;
}

const isOnline = (s) => Boolean(s && Date.now() - s.lastSeen < ONLINE_MS);

export function bridgeStatus(userId) {
  const s = bridges.get(String(userId));
  const online = isOnline(s);
  return { online, lastSeen: s?.lastSeen ? new Date(s.lastSeen).toISOString() : null, info: online ? s.info : null };
}

/** Long-poll from the bridge: answers with the next command, or 204 after POLL_MS. */
export function pollForCommand(userId, info, res) {
  const s = stateFor(userId);
  s.lastSeen = Date.now();
  s.info = info;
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

/** Sends one action to the user's bridge and resolves with its result (screenshot included). */
export function sendDesktopCommand(userId, command, { signal, timeoutMs = 45_000 } = {}) {
  const s = bridges.get(String(userId));
  if (!isOnline(s)) {
    return Promise.reject(
      new Error('No computer is connected. Ask the user to open Skydive Studio → Act → "Connect this computer" and run the bridge command.'),
    );
  }
  const msg = { id: crypto.randomUUID(), ...command };
  return new Promise((resolve, reject) => {
    const finish = (fn, value) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      s.pending.delete(msg.id);
      const queued = s.queue.indexOf(msg);
      if (queued >= 0) s.queue.splice(queued, 1);
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('The desktop bridge did not answer in time.')), timeoutMs);
    const onAbort = () => finish(reject, Object.assign(new Error('Stopped'), { name: 'AbortError' }));
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    s.pending.set(msg.id, (body) => finish(resolve, body));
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

export function deliverDesktopResult(userId, body) {
  const s = bridges.get(String(userId));
  if (!s) return false;
  s.lastSeen = Date.now();
  const resolve = s.pending.get(String(body?.id || ''));
  if (!resolve) return false;
  resolve(body);
  return true;
}

export function forgetBridge(userId) {
  const s = bridges.get(String(userId));
  if (s?.waiter && !s.waiter.res.headersSent) s.waiter.res.status(204).end();
  bridges.delete(String(userId));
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
