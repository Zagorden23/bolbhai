/** Minimal structured logger. Never log request bodies, cookies or provider keys. */
import { redact } from './redact.js';

// Whoever read the log is gone: go on without it. Unheard, that error comes back as an uncaught exception, which index.js
// logs, which fails again, and the server does nothing else any more.
for (const out of [process.stdout, process.stderr]) out.on('error', () => {});

function line(level, msg, extra) {
  const base = `[${new Date().toISOString()}] ${level.toUpperCase()} ${redact(String(msg ?? ''))}`;
  if (extra !== undefined) {
    console[level === 'error' ? 'error' : 'log'](base, redact(typeof extra === 'string' ? extra : JSON.stringify(extra)));
  } else {
    console[level === 'error' ? 'error' : 'log'](base);
  }
}

export const log = {
  info: (msg, extra) => line('info', msg, extra),
  warn: (msg, extra) => line('warn', msg, extra),
  error: (msg, extra) => line('error', msg, extra),
};
