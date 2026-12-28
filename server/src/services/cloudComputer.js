import { AZURE } from '../config.js';
import { CloudSession, CloudUsage } from '../models/Cloud.js';
import { HttpError } from '../utils/validate.js';
import { log } from '../utils/logger.js';
import { azure, azureConfigured, runIn } from './azureSandbox.js';
import { seal, unseal } from './cloudIdentity.js';
import { actionRecords, encodeRecords } from './cloudInput.js';
import { effectiveLocation } from './location.js';

// One private Linux computer per user, in the cloud: nothing to install, and every device the user is signed
// in on sees the same one. The live picture goes straight from the cloud computer to the browser, because this
// server is far too small to carry video; the server only starts it, hands out short-lived passes, and lets the AI act.
// shortcut: `starting`, `checked` and `passes` live in memory, so this needs one server instance, like desktopBridge.js.
const DAILY_SECONDS = 60 * 60; // per user
const MONTHLY_SECONDS = 50 * 3600; // everybody together: about Azure's free monthly allowance at this size
const MAX_RUNNING = 5;
const IDLE_MS = 5 * 60_000; // paused after this long without use; paused time costs nothing
const KEEP_PAUSED_S = 24 * 3600; // then erased
const SIZE = { cpu: '1000m', memory: '2048Mi' };
const PORT = 8080;

export const cloudAvailable = () => azureConfigured() && Boolean(AZURE.imageId);

const monthKey = (now = new Date()) => `m:${now.toISOString().slice(0, 7)}`;
const dayKey = (uid, now = new Date()) => `d:${now.toISOString().slice(0, 10)}:${uid}`;
const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Stopped'), { name: 'AbortError' }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });

const starting = new Map(); // userId -> Promise of a start in progress
const checked = new Map(); // userId -> when Azure was last asked for the real state
const passes = new Map(); // userId:scope -> { token, expires }

function forget(uid) {
  checked.delete(uid);
  passes.delete(`${uid}:watch`);
  passes.delete(`${uid}:control`);
}

/* Counting time ------------------------------------------------------- */

async function usage(uid) {
  const rows = await CloudUsage.find({ _id: { $in: [monthKey(), dayKey(uid)] } }).lean();
  const of = (id) => rows.find((r) => r._id === id)?.seconds || 0;
  return { today: of(dayKey(uid)), month: of(monthKey()) };
}

/** Counts the time since the last count, once, even if two requests arrive together. */
async function meter(s, until = Date.now()) {
  const seconds = Math.round((until - s.meteredAt.getTime()) / 1000);
  if (s.state !== 'running' || seconds < 1) return;
  const mine = await CloudSession.updateOne({ _id: s._id, meteredAt: s.meteredAt, state: 'running' }, { $set: { meteredAt: new Date(until) } });
  if (!mine.modifiedCount) return;
  s.meteredAt = new Date(until);
  const expiresAt = new Date(Date.now() + 40 * 86_400_000);
  await CloudUsage.bulkWrite(
    [monthKey(), dayKey(s.userId)].map((_id) => ({ updateOne: { filter: { _id }, update: { $inc: { seconds }, $set: { expiresAt } }, upsert: true } })),
  );
}

export function limitReached({ today, month }) {
  if (month >= MONTHLY_SECONDS) {
    return "BolBhai's free cloud time for this month is used up. Everything else keeps working, and you can still connect your own computer.";
  }
  if (today >= DAILY_SECONDS) return `You have used your ${DAILY_SECONDS / 60} minutes of cloud computer time for today. It starts again tomorrow.`;
  return '';
}

/* Starting, pausing, erasing ------------------------------------------ */

const load = (uid) => CloudSession.findOne({ userId: uid }).select('+key');

/** The session as Azure sees it: it may have been paused or erased there while this server was asleep. */
async function current(uid, { maxAgeMs = 20_000 } = {}) {
  const s = await load(uid);
  if (!s || s.state === 'paused' || Date.now() - (checked.get(uid) || 0) < maxAgeMs) return s;
  let box;
  try {
    box = await azure('GET', `/sandboxes/${s.sandboxId}`);
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  checked.set(uid, Date.now());
  if (box?.state === 'Running') return s;
  // Azure paused it by itself, about IDLE_MS after its last use.
  await meter(s, Math.max(s.meteredAt.getTime(), Math.min(Date.now(), s.lastUsedAt.getTime() + IDLE_MS)));
  if (!box) {
    await s.deleteOne();
    forget(uid);
    return null;
  }
  s.state = 'paused';
  await s.save();
  return s;
}

async function relay(s, path, { method = 'GET', body, timeoutMs = 15_000 } = {}) {
  const res = await fetch(`${s.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${unseal(s.key)}`, ...(body ? { 'content-type': 'application/octet-stream' } : {}) },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({}));
    throw Object.assign(new Error(`The cloud computer answered ${res.status} ${error || ''}`.trim()), { status: res.status, reason: error });
  }
  return res;
}

async function untilReady(s) {
  for (let i = 0; ; i += 1) {
    try {
      return await relay(s, '/capabilities', { timeoutMs: 5000 });
    } catch (err) {
      if (i >= 10) throw new Error('The cloud computer did not come up in time. Please try again.', { cause: err });
      await sleep(700);
    }
  }
}

async function create(uid) {
  const box = await azure('POST', '/sandboxes', {
    labels: { app: 'bolbhai', use: 'computer' },
    sourcesRef: { diskImage: { id: AZURE.imageId, isPublic: false } },
    resources: SIZE,
    ports: [{ name: 'screen', port: PORT, auth: { anonymous: true } }], // the desktop itself asks for a pass
    // A safety net for when this server is asleep: Azure pauses and erases on its own.
    lifecycle: {
      autoSuspendPolicy: { enabled: true, interval: IDLE_MS / 1000, mode: 'Memory' },
      autoDeletePolicy: { enabled: true, deleteIntervalInSeconds: KEEP_PAUSED_S, trigger: 'AfterSuspend' },
    },
    // Web only, which stops spam and attacks on other machines. No inspection: Azure would otherwise open
    // encrypted pages on the way, passwords included.
    egressPolicy: {
      defaultAction: 'Allow',
      trafficInspection: 'None',
      transportRules: {
        defaultAction: 'Deny',
        rules: [443, 80].map((port) => ({ action: 'Allow', protocol: 'Tcp', destination: '0.0.0.0/0', port })),
      },
    },
  });
  try {
    const url = box.ports?.find((p) => p.port === PORT)?.url?.replace(/\/$/, '');
    if (!url) throw new Error('Azure did not give the cloud computer an address.');
    const key = (await runIn(box.id, '/usr/local/bin/bolbhai-desk', [url])).split('\n').pop();
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('The cloud desktop did not start.');
    const now = new Date();
    const s = new CloudSession({ userId: uid, sandboxId: box.id, url, key: seal(key), startedAt: now, lastUsedAt: now, meteredAt: now });
    await untilReady(s);
    await s.save();
    return s;
  } catch (err) {
    await azure('DELETE', `/sandboxes/${box.id}`).catch(() => {}); // the policy above erases it if this fails
    throw err;
  }
}

function alreadyDone(err) {
  if (err.status !== 409) throw err;
}

async function start(uid) {
  let s = await current(uid, { maxAgeMs: 0 });
  if (s?.state === 'running') {
    s.lastUsedAt = new Date();
    return s.save();
  }
  const reason = limitReached(await usage(uid));
  if (reason) throw new HttpError(429, reason, 'cloud_limit');
  if ((await CloudSession.countDocuments({ state: 'running' })) >= MAX_RUNNING) {
    throw new HttpError(503, 'All cloud computers are busy right now. Please try again in a few minutes.', 'cloud_busy');
  }
  if (s) {
    try {
      await azure('POST', `/sandboxes/${s.sandboxId}/resume`, undefined, { timeoutMs: 60_000 }).catch(alreadyDone);
      // Mark running immediately after Azure confirms resume so sweepCloud/current track it even if untilReady times out.
      Object.assign(s, { state: 'running', startedAt: new Date(), lastUsedAt: new Date(), meteredAt: new Date() });
      await s.save();
      await untilReady(s);
    } catch (err) {
      if (err.status !== 404) throw err;
      await s.deleteOne(); // erased after a day of pause: start a new one
      s = null;
    }
  }
  forget(uid); // passes given out before the pause have run down
  s ||= await create(uid);
  checked.set(uid, Date.now());
  return s;
}

/** Pushes the user's permitted GPS coordinates + timezone into Chrome inside their running cloud computer. */
export async function syncCloudLocation(user, rawLocation = null) {
  if (!cloudAvailable() || user?.prefs?.locationAccess === false) return false;
  const loc = effectiveLocation(user, rawLocation);
  if (!loc) return false;
  const s = await current(String(user._id)).catch(() => null);
  if (s?.state !== 'running') return false;
  try {
    await runIn(s.sandboxId, '/usr/local/bin/bolbhai-geo', [
      String(loc.lat),
      String(loc.lon),
      String(loc.accuracy ?? 50),
      loc.timezone || '',
    ]);
    return true;
  } catch (err) {
    log.warn('Cloud GPS sync skipped', err?.message);
    return false;
  }
}

/** Starts, wakes or simply returns the user's cloud computer. Two devices asking at once share one start. */
export function startCloud(user) {
  if (!cloudAvailable()) return Promise.reject(new HttpError(503, 'Cloud computers are not set up on this server.', 'cloud_off'));
  const uid = String(user._id);
  if (!starting.has(uid)) {
    starting.set(
      uid,
      start(uid)
        .then((s) => {
          syncCloudLocation(user).catch(() => {});
          return s;
        })
        .catch((err) => {
          if (err instanceof HttpError) throw err;
          log.error('Cloud computer start failed', err?.message);
          throw new HttpError(502, 'The cloud computer could not start. Please try again in a moment.', 'cloud_failed');
        })
        .finally(() => starting.delete(uid)),
    );
  }
  return starting.get(uid);
}

async function pause(s) {
  await azure('POST', `/sandboxes/${s.sandboxId}/stop`, undefined, { timeoutMs: 60_000 }).catch(alreadyDone);
  await meter(s);
  await CloudSession.updateOne({ _id: s._id }, { $set: { state: 'paused' } });
  forget(String(s.userId));
}

export async function pauseCloud(user) {
  const uid = String(user._id);
  if (starting.has(uid)) await starting.get(uid).catch(() => {});
  const s = await current(uid, { maxAgeMs: 0 });
  if (s?.state === 'running') await pause(s);
}

export async function eraseCloud(user) {
  const uid = String(user._id);
  // Wait for any in-flight start so it cannot create an orphaned sandbox after account deletion.
  if (starting.has(uid)) await starting.get(uid).catch(() => {});
  const s = await load(uid);
  if (!s) return;
  await azure('DELETE', `/sandboxes/${s.sandboxId}`).catch((err) => {
    if (err.status !== 404) throw err;
  });
  await meter(s);
  await s.deleteOne();
  forget(uid);
}

/* What the browser needs ---------------------------------------------- */

export async function cloudStatus(user, { active = false } = {}) {
  if (!cloudAvailable()) return { available: false, state: 'off' };
  const uid = String(user._id);
  const s = await current(uid).catch(() => load(uid)); // Azure unreachable for a moment: show what we know
  if (active && s?.state === 'running') await CloudSession.updateOne({ _id: s._id }, { $set: { lastUsedAt: new Date() } });
  const used = await usage(uid);
  const uncounted = s?.state === 'running' ? (Date.now() - s.meteredAt.getTime()) / 1000 : 0;
  return {
    available: true,
    state: starting.has(uid) ? 'starting' : s?.state || 'off',
    minutesLeft: Math.max(0, Math.floor((DAILY_SECONDS - used.today - uncounted) / 60)),
    minutesPerDay: DAILY_SECONDS / 60,
    limit: limitReached(used),
  };
}

/** A pass that lets one of the user's browsers watch or control the desktop directly, for up to an hour. */
export async function cloudPass(user, control) {
  const uid = String(user._id);
  const s = await current(uid);
  if (s?.state !== 'running') throw new HttpError(409, 'Your cloud computer is not running.', 'cloud_off');
  const scope = control ? 'control' : 'watch';
  let pass = passes.get(`${uid}:${scope}`);
  if (!pass || pass.expires - Date.now() < 10 * 60_000) {
    const { token, expires_in: seconds } = await (await relay(s, `/grants/${scope}?ttl=3600`, { method: 'POST' })).json();
    pass = { token, expires: Date.now() + seconds * 1000 };
    passes.set(`${uid}:${scope}`, pass);
  }
  return { url: `${s.url.replace(/^http/, 'ws')}/stream?${control ? 'take' : 'view'}=1`, token: pass.token };
}

export async function cloudScreenshot(user) {
  const s = await current(String(user._id));
  if (s?.state !== 'running') throw new HttpError(409, 'Your cloud computer is not running.', 'cloud_off');
  for (let i = 0; ; i += 1) {
    try {
      return Buffer.from(await (await relay(s, '/screenshot.png')).arrayBuffer());
    } catch (err) {
      // 503: another device is taking one right now. No status: the connection dropped on the way.
      if ((err.status && err.status !== 503) || i >= 4) throw err;
      await sleep(300);
    }
  }
}

/* What the AI does ----------------------------------------------------- */

const APPS = {
  browser: /^(google )?(chrome|browser|chromium|web browser|internet)$/i,
  files: /^(files?|file manager|thunar|explorer|folders?)$/i,
  editor: /^(text ?editor|editor|notepad|mousepad|notes?)$/i,
  terminal: /^(terminal|console|shell|xfce4?-terminal)$/i,
};
const SETTLE_MS = { screenshot: 0, move: 150, scroll: 500, type: 400, click: 900, right_click: 600, double_click: 1200, key: 900, open: 2500 };

/**
 * One desktop action on the cloud computer, or several in `steps`, which end with the first one that does not work and
 * give a picture all the same. Same input and result as sendDesktopCommand in desktopBridge.js.
 */
export async function cloudCommand(user, cmd, { signal, onStatus, picture = true } = {}) {
  let s = await current(String(user._id));
  if (s?.state !== 'running') {
    onStatus?.('Starting your cloud computer…');
    s = await startCloud(user);
  }
  signal?.throwIfAborted();
  let done = 0;
  let error = '';
  if (!cmd.steps) await cloudStep(s, cmd, signal);
  for (const step of cmd.steps || []) {
    try {
      await cloudStep(s, step, signal);
      done += 1;
    } catch (err) {
      if (signal?.aborted) throw err;
      error = err.message;
      break;
    }
  }
  await CloudSession.updateOne({ _id: s._id }, { $set: { lastUsedAt: new Date() } });
  if (!picture) return { ok: true, done, error };
  const png = await cloudScreenshot(user);
  return {
    ok: true,
    done,
    error,
    image: `data:image/png;base64,${png.toString('base64')}`,
    width: png.readUInt32BE(16), // the PNG header holds the size
    height: png.readUInt32BE(20),
  };
}

async function cloudStep(s, cmd, signal) {
  if (cmd.action === 'monitor') throw new Error('The cloud computer has one screen only.');
  let app = '';
  if (cmd.action === 'open') {
    app = /^https?:\/\//i.test(cmd.target)
      ? cmd.target.replace(/^(https?):\/\//i, (_, scheme) => `${scheme.toLowerCase()}://`)
      : Object.keys(APPS).find((k) => APPS[k].test(cmd.target.trim()));
    if (!app) throw new Error('The cloud computer has these apps: browser, files, text editor, terminal. For anything else, open its website.');
  }
  const records = actionRecords(cmd);
  for (let i = 0; i < records.length; i += 200) {
    signal?.throwIfAborted();
    await relay(s, '/input', { method: 'POST', body: encodeRecords(records.slice(i, i + 200)) }).catch((err) => {
      if (err.reason === 'busy') {
        throw new Error('The user has control of the cloud computer right now. Stop, and ask them to press "Give control back" when they are done.');
      }
      throw err;
    });
  }
  if (app) await runIn(s.sandboxId, '/usr/local/bin/bolbhai-open', [app]);
  await sleep(cmd.action === 'wait' ? cmd.ms : SETTLE_MS[cmd.action] ?? 500, signal);
}

/* Housekeeping --------------------------------------------------------- */

export async function sweepCloud(now = Date.now()) {
  for (const { userId } of await CloudSession.find({ state: 'running' }).select('userId').lean()) {
    const uid = String(userId);
    try {
      const s = await current(uid);
      if (s?.state !== 'running') continue;
      await meter(s, now);
      if (now - s.lastUsedAt.getTime() > IDLE_MS || limitReached(await usage(uid))) await pause(s);
    } catch (err) {
      log.warn(`Cloud computer check failed: ${err?.message}`);
    }
  }
}

let sweeper = null;
export function startCloudSweeper() {
  if (sweeper || !cloudAvailable()) return;
  sweeper = setInterval(sweepCloud, 60_000);
  sweeper.unref?.();
}
export function stopCloudSweeper() {
  if (sweeper) clearInterval(sweeper);
  sweeper = null;
}
