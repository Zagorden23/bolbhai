// Agent runs live here, not in the HTTP request. A phone that locks or switches apps drops the connection, and its
// run must go on and be picked up again. Everything a run says is kept, so a reader can carry on where it stopped.
// shortcut: in this process's memory, like the desktop bridge's queue: a restart ends the runs, and it needs a
// shared store before there is a second server instance.
const HEARTBEAT_MS = 15_000;
const ORPHAN_MS = 10 * 60_000; // nobody watching for this long: nobody is there to approve or stop anything
const KEEP_ENDED_MS = 2 * 60_000; // long enough for a phone to come back for the end of the answer
const MAX_ACTIVE_PER_USER = 6;
const MAX_BUFFERED_EVENTS = 4000;

const runs = new Map(); // `${userId}:${runId}` -> run
const keyOf = (userId, runId) => `${userId}:${runId}`;

function write(res, text) {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(text);
  } catch {
    /* connection closed */
  }
}

const line = (event) => `data: ${JSON.stringify(event)}\n\n`;

/** Slims oversized tool_start payloads (e.g. 600 KB HTML artifact args) before keeping them in replay RAM. */
function slimForReplay(event) {
  if (event?.type === 'tool_start' && event.args && typeof event.args === 'object') {
    const slimArgs = {};
    let changed = false;
    for (const [k, v] of Object.entries(event.args)) {
      if (typeof v === 'string' && v.length > 4000) {
        slimArgs[k] = `${v.slice(0, 4000)}…`;
        changed = true;
      } else slimArgs[k] = v;
    }
    if (changed) return { ...event, args: slimArgs };
  }
  return event;
}

/** A new run, or null when this user already has one with this id (throws with status 429 if user cap exceeded). */
export function createRun({ userId, runId, conversationId = '', mode = '' }) {
  const key = keyOf(userId, runId);
  if (runs.has(key)) return null;
  if (running(userId).length >= MAX_ACTIVE_PER_USER) {
    return Object.assign(new Error('Too many runs are already active. Wait for one to finish or stop one first.'), { status: 429, code: 'too_many_runs', limitExceeded: true });
  }
  const events = [];
  const readers = new Map(); // res -> heartbeat timer
  let orphan = null;
  let frame = -1; // index of the newest event that carries a screenshot

  const armOrphan = () => {
    clearTimeout(orphan);
    if (readers.size || run.ended) return;
    orphan = setTimeout(() => run.ac.abort(), ORPHAN_MS);
    orphan.unref?.();
  };

  const detach = (res) => {
    clearInterval(readers.get(res));
    if (!readers.delete(res) || readers.size || run.ended) return;
    armOrphan();
  };

  const run = {
    userId: String(userId),
    runId,
    conversationId: String(conversationId),
    mode,
    ac: new AbortController(),
    ended: false,
    push(event) {
      if (event.type === 'desktop_frame' && event.image) {
        if (frame >= 0) events[frame] = { ...events[frame], image: '' };
        frame = events.length;
      }
      if (events.length < MAX_BUFFERED_EVENTS || event.type === 'done' || event.type === 'error') {
        events.push(slimForReplay(event));
      }
      for (const res of readers.keys()) write(res, line(event));
    },
    /** Sends what was said from event number `after` on, then everything new, until the run ends. */
    attach(res, after = 0) {
      for (const event of events.slice(after)) write(res, line(event));
      if (run.ended) return res.end();
      if (res.writableEnded || res.destroyed) {
        armOrphan();
        return undefined;
      }
      clearTimeout(orphan);
      const beat = setInterval(() => write(res, ': ping\n\n'), HEARTBEAT_MS);
      beat.unref?.();
      readers.set(res, beat);
      res.on('close', () => detach(res));
      return undefined;
    },
    end() {
      run.ended = true;
      clearTimeout(orphan);
      for (const [res, beat] of readers) {
        clearInterval(beat);
        if (!res.writableEnded) res.end();
      }
      readers.clear();
      // Pre-stream errors emitted 0 events: drop immediately so retries never 409 or enter reconnect loops.
      if (!events.length) {
        runs.delete(key);
        return;
      }
      setTimeout(() => runs.delete(key), KEEP_ENDED_MS).unref?.();
    },
  };
  runs.set(key, run);
  armOrphan();
  return run;
}

export const findRun = (userId, runId) => runs.get(keyOf(userId, runId));

const running = (userId) => [...runs.values()].filter((r) => r.userId === String(userId) && !r.ended);

export const activeRuns = (userId) => running(userId).map(({ runId, conversationId, mode }) => ({ runId, conversationId, mode }));

export function abortRun(userId, runId) {
  const run = findRun(userId, runId);
  if (!run || run.ended) return false;
  run.ac.abort();
  return true;
}

/** Aborts every active run owned by a user (e.g. account erasure or clearing all chats). */
export function abortUserRuns(userId) {
  let count = 0;
  for (const run of running(userId)) {
    run.ac.abort();
    count += 1;
  }
  return count;
}

/** A newer message in a chat takes over from the run that is still going there. */
export function abortConversation(userId, conversationId) {
  for (const run of running(userId)) if (run.conversationId === String(conversationId)) run.ac.abort();
}
