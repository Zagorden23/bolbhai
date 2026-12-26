/**
 * Scrubs configured environment secrets and common credential shapes from log lines,
 * provider error bodies, and Flight Recorder audit records before they are printed or stored.
 */

export const REDACT_MARK = '[redacted]';

const SECRET_ENV_SUFFIXES = ['_API_KEY', '_KEY', '_TOKEN', '_SECRET', '_PASSWORD', '_PASS'];
const MIN_SECRET_LEN = 8;

const AUTH_SCHEMES =
  '(?:Token|ApiKey|API-Key|Bridge|OAuth|Digest|Negotiate|Hawk|Mutual|HOBA|MAC|HMAC|AWS4-HMAC-SHA256|SCRAM-SHA-[0-9]+)';

const PATTERNS = [
  // Authorization: Bearer/Basic <token>
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${REDACT_MARK}`],
  // Authorization: <known scheme> <token>
  [new RegExp(`(authorization"?\\s*[:=]\\s*"?${AUTH_SCHEMES}\\s+)[^\\s"',;&}]{6,}`, 'gi'), `$1${REDACT_MARK}`],
  // Authorization: <unknown scheme or raw token>
  [
    new RegExp(
      `(authorization"?\\s*[:=]\\s*"?)(?!\\s*(?:Bearer|Basic|${AUTH_SCHEMES})\\b)[^\\r\\n"']+`,
      'gi',
    ),
    `$1${REDACT_MARK}`,
  ],
  // URL query parameters (?key=..., &token=..., &secret=..., or bare key=value)
  [/((?:^|[?&;\s])(?:key|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|token|secret|password)=)[^&\s"'<>]+/gi, `$1${REDACT_MARK}`],
  // Header / JSON key-value credentials
  [
    new RegExp(
      `((?:x-goog-api-key|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|session[_-]?token|auth[_-]?token)"?\\s*[:=]\\s*"?)(?!Bearer\\b|Basic\\b|${AUTH_SCHEMES}\\b)[^\\s"',;&}]{6,}`,
      'gi',
    ),
    `$1${REDACT_MARK}`,
  ],
  // MongoDB / URL inline user:pass@host
  [/((?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis|https?):\/\/[^/\s:@]+:)[^/\s@]+(@)/gi, `$1${REDACT_MARK}$2`],
  // Common provider keys & tokens (OpenAI, Anthropic, OpenRouter, Google, NVIDIA, GitHub, Vercel, Slack, AWS, BolBhai bridge)
  [/\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,}|nvapi-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|vck_[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|bb_[A-Za-z0-9_-]{16,})\b/g, REDACT_MARK],
  // JWTs (three base64url segments)
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g, REDACT_MARK],
  // PEM private key blocks
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, REDACT_MARK],
  // 16-digit payment card numbers
  [/\b(?:\d{4}[\s-]?){3}\d{3,4}\b/g, REDACT_MARK],
];

function configuredSecrets(env = process.env) {
  const out = new Set();
  for (const [name, raw] of Object.entries(env || {})) {
    if (typeof raw !== 'string' || raw.length < MIN_SECRET_LEN) continue;
    const upper = name.toUpperCase();
    if (SECRET_ENV_SUFFIXES.some((s) => upper.endsWith(s)) || upper === 'JWT_SECRET' || upper === 'COOKIE_SECRET') {
      out.add(raw);
    } else if (upper === 'MONGODB_URI') {
      const m = /:\/\/[^/\s:@]+:([^/\s@]+)@/.exec(raw);
      if (m?.[1] && m[1].length >= MIN_SECRET_LEN) out.add(m[1]);
    }
  }
  return [...out];
}

/**
 * Replaces configured env secrets, `extra` secret values, and known token patterns with `[redacted]`.
 * Sorts literal secret values longest-first so a short prefix never leaves a tail exposed.
 */
export function safeStringify(value) {
  if (typeof value === 'string') return value;
  const seen = new WeakSet();
  try {
    return JSON.stringify(value, (_k, v) => {
      if (typeof v === 'bigint') return v.toString();
      if (v && typeof v === 'object') {
        if (seen.has(v)) return '[Circular]';
        seen.add(v);
      }
      return v;
    });
  } catch {
    return String(value);
  }
}

export function redact(input, { extra = [], env = process.env } = {}) {
  if (input == null) return '';
  let text = typeof input === 'string' ? input : safeStringify(input);
  if (!text) return text;
  const literals = [...new Set([...configuredSecrets(env), ...extra.filter((v) => typeof v === 'string' && v.length >= MIN_SECRET_LEN)])].sort(
    (a, b) => b.length - a.length,
  );
  for (const secret of literals) {
    if (text.includes(secret)) text = text.split(secret).join(REDACT_MARK);
  }
  for (const [pattern, replacement] of PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

