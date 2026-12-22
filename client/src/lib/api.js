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

/**
 * Streams a chat run from the server's SSE endpoint.
 * Calls onEvent for every parsed JSON event.
 */
export async function streamChat(payload, { signal, onEvent } = {}) {
  window.dispatchEvent(new Event('bb:activity')); // a request by voice or shortcut counts as activity too
  let res;
  try {
    res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      credentials: 'include',
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError('Cannot reach the BolBhai server. Check your connection and try again.', 0, 'network');
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      /* ignore */
    }
    if (res.status === 401) emitUnauthorized('/chat', data?.error);
    throw new ApiError(data?.error || `The run could not start (${res.status}).`, res.status, data?.code || '');
  }
  if (!res.body) throw new ApiError('Streaming is not supported by this browser.', 0, 'no_stream');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchBlock = (block) => {
    for (const line of block.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      try {
        onEvent?.(JSON.parse(raw));
      } catch {
        /* ignore malformed event */
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let idx;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        dispatchBlock(block);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) dispatchBlock(buffer);
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      const abortErr = new Error('Stopped');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    throw new ApiError('The live connection was interrupted. Please try again.', 0, 'stream_interrupted');
  }
}
