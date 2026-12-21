/** Minimal structured logger. Never log request bodies, cookies or provider keys. */
function line(level, msg, extra) {
  const base = `[${new Date().toISOString()}] ${level.toUpperCase()} ${msg}`;
  if (extra !== undefined) {
    console[level === 'error' ? 'error' : 'log'](base, typeof extra === 'string' ? extra : JSON.stringify(extra));
  } else {
    console[level === 'error' ? 'error' : 'log'](base);
  }
}

export const log = {
  info: (msg, extra) => line('info', msg, extra),
  warn: (msg, extra) => line('warn', msg, extra),
  error: (msg, extra) => line('error', msg, extra),
};
