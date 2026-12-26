// Agent runs live here, not in the HTTP request. A phone that locks or switches apps drops the connection, and its
// run must go on and be picked up again. Everything a run says is kept, so a reader can carry on where it stopped.
// shortcut: in this process's memory, like the desktop bridge's queue: a restart ends the runs, and it needs a
// shared store before there is a second server instance.
const HEARTBEAT_MS = 15_000;
const ORPHAN_MS = 10 * 60_000; // nobody watching for this long: nobody is there to approve or stop anything
const KEEP_ENDED_MS = 2 * 60_000; // long enough for a phone to come back for the end of the answer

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

/** A new run, or null when this user already has one with this id. */
export function createRun({ userId, runId, conversationId = '', mode = '' }) {
  const key = keyOf(userId, runId);
  if (runs.has(key)) return null;
  const events = [];
  const readers = new Map(); // res -> heartbeat timer
  let orphan = null;
  let frame = -1; // index of the newest event that carries a screenshot

  const detach = (res) => {
    clearInterval(readers.get(res));
    if (!readers.delete(res) || readers.size || run.ended) return;
    orphan = setTimeout(() => run.ac.abort(), ORPHAN_MS);
    orphan.unref?.();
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
      events.push(event);
      for (const res of readers.keys()) write(res, line(event));
    },
    /** Sends what was said from event number `after` on, then everything new, until the run ends. */
    attach(res, after = 0) {
      for (const event of events.slice(after)) write(res, line(event));
      if (run.ended) return res.end();
      if (res.writableEnded || res.destroyed) return undefined;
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
      setTimeout(() => runs.delete(key), KEEP_ENDED_MS).unref?.();
    },
  };
  runs.set(key, run);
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

/** A newer message in a chat takes over from the run that is still going there. */
export function abortConversation(userId, conversationId) {
  for (const run of running(userId)) if (run.conversationId === String(conversationId)) run.ac.abort();
}
