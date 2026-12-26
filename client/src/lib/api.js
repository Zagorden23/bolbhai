import { heldDevice } from './deviceControl.js';

export class ApiError extends Error {
  constructor(message, status = 0, code = '') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function emitUnauthorized(path, reason = '') {
  if (typeof window === 'undefined') return;
  if (path.startsWith('/auth/login') || path.startsWith('/auth/register') || path.startsWith('/auth/me')) return;
  window.dispatchEvent(new CustomEvent('bb:unauthorized', { detail: reason }));
}

async function parseResponse(res, path) {
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    if (res.status === 401) emitUnauthorized(path, data?.error);
    const message =
      (typeof data === 'object' && data?.error) ||
      (res.status === 413 ? 'That file is too large.' : `Request failed (${res.status}).`);
    throw new ApiError(message, res.status, data?.code || '');
  }
  return data;
}

async function request(path, { method = 'GET', body, form, signal } = {}) {
  const headers = { Accept: 'application/json' };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: payload, credentials: 'include', signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError('Cannot reach the BolBhai server. Check your connection and try again.', 0, 'network');
  }
  return parseResponse(res, path);
}

export const api = {
  get: (path, opts = {}) => request(path, { ...opts, method: 'GET' }),
  post: (path, body, opts = {}) => request(path, { ...opts, method: 'POST', body }),
  patch: (path, body, opts = {}) => request(path, { ...opts, method: 'PATCH', body }),
  delete: (path, body, opts = {}) => request(path, { ...opts, method: 'DELETE', body }),
  upload(path, file, fields = {}) {
    const form = new FormData();
    form.append('file', file, file.name || 'upload');
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    return request(path, { method: 'POST', form });
  },
};

/* Runs -------------------------------------------------------------------
   A run goes on at the server when the connection drops (a locked phone, another app, a lost signal), so the
   browser only has to come back and carry on from the last event it got. */

const SILENCE_MS = 40_000; // the server says something at least every 15 s
const WOKE_SILENCE_MS = 16_000; // back on screen: a connection this quiet died while the device slept

export const newRunId = () => crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

const stopped = () => Object.assign(new Error('Stopped'), { name: 'AbortError' });

async function openRun(url, options) {
  let res;
  try {
    res = await fetch(url, { credentials: 'include', ...options, headers: { Accept: 'text/event-stream', ...options.headers } });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError('Cannot reach the BolBhai server. Check your connection and try again.', 0, 'network');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    if (res.status === 401) emitUnauthorized('/chat', data?.error);
    throw new ApiError(data?.error || `The run could not start (${res.status}).`, res.status, data?.code || '');
  }
  if (!res.body) throw new ApiError('Streaming is not supported by this browser.', 0, 'no_stream');
  return res;
}

/** Reads until the stream closes. A stream that goes quiet is closed here, so that it is opened again. */
async function readEvents(res, onEvent) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let heard = Date.now();
  let timer;
  const hangUp = () => reader.cancel().catch(() => {});
  const listening = () => {
    heard = Date.now();
    clearTimeout(timer);
    timer = setTimeout(hangUp, SILENCE_MS);
  };
  const onWake = () => {
    if (document.visibilityState === 'visible' && Date.now() - heard > WOKE_SILENCE_MS) hangUp();
  };
  const dispatchBlock = (block) => {
    for (const line of block.split('\n')) {
      if (!line.startsWith('data:')) continue;
      let event;
      try {
        event = JSON.parse(line.slice(5));
      } catch {
        continue; // ignore a malformed event
      }
      onEvent(event);
    }
  };

  document.addEventListener('visibilitychange', onWake);
  listening();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      listening();
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let idx;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        dispatchBlock(block);
      }
    }
  } finally {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onWake);
  }
}

/** Resolves after `ms`, but not before the page is on screen and online again. */
function untilAwake(ms, signal) {
  return new Promise((resolve, reject) => {
    let due = false;
    const clean = () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('online', check);
      signal?.removeEventListener('abort', onAbort);
    };
    function check() {
      if (!due || document.visibilityState === 'hidden' || globalThis.navigator?.onLine === false) return;
      clean();
      resolve();
    }
    function onAbort() {
      clean();
      reject(stopped());
    }
    const timer = setTimeout(() => {
      due = true;
      check();
    }, ms);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('online', check);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

/**
 * Follows a run until its last event, reconnecting as often as needed. `signal` only stops the watching; to end the
 * run itself, post to /chat/stop. `first` is the already opened stream, `unsent` the error of a message that may
 * never have arrived.
 */
export async function followRun(runId, { signal, onEvent, first = null, unsent = null } = {}) {
  let res = first;
  let seen = 0;
  let done = false;
  let failures = 0;
  const take = (event) => {
    seen += 1;
    failures = 0;
    if (event.type === 'done') done = true;
    onEvent?.(event);
  };

  while (true) {
    if (res) {
      const before = seen;
      try {
        await readEvents(res, take);
      } catch {
        /* a broken connection: come back below */
      }
      if (signal?.aborted) throw stopped();
      if (done) return;
      res = null;
      if (seen === before) {
        failures += 1;
        if (failures > (unsent ? 2 : 20)) throw unsent || new ApiError('The live connection was lost. Please try again.', 0, 'stream_interrupted');
      }
      onEvent?.({ type: 'status', message: 'Reconnecting…' });
    }
    await untilAwake(Math.min(8000, 500 * 2 ** failures), signal);
    try {
      res = await openRun(`/api/chat/runs/${runId}?after=${seen}`, { signal });
      onEvent?.({ type: 'status', message: '' });
    } catch (err) {
      if (err.name === 'AbortError' || err.status === 401) throw err;
      if (err.status === 404) throw unsent || new ApiError('That answer is finished. Open the chat again to read it.', 404, 'run_gone');
      failures += 1;
      if (failures > (unsent ? 2 : 20)) throw unsent || new ApiError('The live connection was lost. Please try again.', 0, 'stream_interrupted');
    }
  }
}

/**
 * Starts a chat run and follows it. Calls onEvent for every event.
 */
export async function streamChat(payload, { signal, onEvent } = {}) {
  window.dispatchEvent(new Event('bb:activity')); // a request by voice or shortcut counts as activity too
  const runId = payload.runId || newRunId();
  let first = null;
  let unsent = null;
  try {
    first = await openRun('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, runId, device: heldDevice() }), signal });
  } catch (err) {
    if (err.code !== 'network') throw err;
    unsent = err; // the server may have the message all the same: look for the run
  }
  await followRun(runId, { signal, onEvent, first, unsent });
}
