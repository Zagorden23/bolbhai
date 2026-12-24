import { once } from 'node:events';
import { Worker } from 'node:worker_threads';

/** Jobs that are done one after the other. Users take turns, so that one with a lot of work does not hold up the others. */
function createLine(most, mostEach) {
  const waiting = [];
  let running = null;
  let last = '';
  const next = () => {
    if (running || !waiting.length) return;
    [running] = waiting.splice(Math.max(0, waiting.findIndex((job) => job.user !== last)), 1);
    last = running.user;
    const { start, resolve, reject, signal, leave } = running;
    signal?.removeEventListener('abort', leave);
    const over = (tell) => (out) => {
      running = null;
      tell(out);
      next();
    };
    start().then(over(resolve), over(reject));
  };
  return (start, { user, signal }) =>
    new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const job = { start, user: String(user || ''), signal, resolve, reject };
      const mine = [running, ...waiting].filter((other) => other?.user === job.user).length;
      if (waiting.length >= most || mine >= mostEach) throw new Error('Too much is being read or computed right now. Try again in a moment.');
      job.leave = () => {
        waiting.splice(waiting.indexOf(job), 1);
        reject(signal.reason);
      };
      signal?.addEventListener('abort', job.leave, { once: true });
      waiting.push(job);
      next();
    });
}

const heavy = createLine(8, 3); // each job can hold a document of 25 MB and may need 64 MB and more
const light = createLine(40, 10); // web pages, of which one search opens several at once

/**
 * Runs one of our worker files and gives what it sends back. In a thread of its own, so that a hanging program or a
 * broken document cannot hold up the server for everyone else. `keep` leaves the thread open for the next job, which it
 * gets as a message, because starting one takes longer than reading a web page.
 */
export const runInThread = (file, data, options) => (options.keep ? light : heavy)(() => inThread(file, data, options), options);

const kept = new Map(); // worker file -> its open thread

async function inThread(file, data, { signal, ms, memoryMb, tooLong, keep }) {
  const late = AbortSignal.timeout(ms);
  let worker = kept.get(file);
  if (!worker) {
    worker = new Worker(file, {
      workerData: keep ? null : data,
      env: {}, // no keys or passwords in there
      resourceLimits: { maxOldGenerationSizeMb: memoryMb },
    });
    worker.on('error', () => {}); // reported below while we wait; one that comes later must not stop the server
    worker.on('exit', () => kept.delete(file));
  }
  let good = false;
  try {
    if (keep) {
      kept.set(file, worker);
      worker.ref();
      worker.postMessage(data);
    }
    const [out] = await once(worker, 'message', { signal: signal ? AbortSignal.any([signal, late]) : late });
    good = true;
    return out;
  } catch (err) {
    if (late.aborted && !signal?.aborted) return tooLong;
    throw err;
  } finally {
    if (keep && good) worker.unref();
    else await worker.terminate();
  }
}
