// The Flight Recorder as a replayable log: one JSON object per line, oldest first, so a run can be
// read back step by step (when, what kind, how long, which verdict) instead of only as a table.
// Frames and typed secrets are never in the audit trail (see routes/karjak.js), so a line holds
// only the record that was already kept: time, kind, mode, status, duration, title and detail.

const META_KEYS = ['steps', 'tokens', 'model', 'effort'];

function metaOf(meta) {
  if (!meta || typeof meta !== 'object') return {};
  const picked = {};
  for (const key of META_KEYS) if (meta[key] !== undefined) picked[key] = meta[key];
  return picked;
}

/** Audit rows (lean objects or documents' public shape) as JSONL text, in the order given. */
export function auditJsonl(events = []) {
  const rows = (Array.isArray(events) ? events : []).map((ev) => ({
    t: ev?.createdAt ? new Date(ev.createdAt).toISOString() : null,
    kind: String(ev?.kind || ''),
    mode: String(ev?.mode || ''),
    status: String(ev?.status || ''),
    runId: String(ev?.runId || ''),
    conversationId: ev?.conversationId ? String(ev.conversationId) : null,
    durationMs: Number(ev?.durationMs) || 0,
    title: String(ev?.title || '').slice(0, 180),
    detail: String(ev?.detail || '').slice(0, 600),
    meta: metaOf(ev?.meta),
  }));
  return rows.length ? `${rows.map((r) => JSON.stringify(r)).join('\n')}\n` : '';
}
