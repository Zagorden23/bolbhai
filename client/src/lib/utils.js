export function cn(...parts) {
  return parts.filter(Boolean).join(' ');
}

/** How many tools the AI has, for the public pages. server/src/services/tools.test.js compares it with the real list. */
export const TOOL_COUNT = 32;

export function initials(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'B';
  return (parts[0][0] + (parts[1]?.[0] || '')).toUpperCase();
}

export function formatBytes(bytes = 0) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

export function formatNumber(n = 0) {
  const value = Number(n) || 0;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${(value / 1000).toFixed(1)}k`;
  return value.toLocaleString('en-US');
}

export function timeAgo(input) {
  if (!input) return '';
  const date = new Date(input);
  const diff = Date.now() - date.getTime();
  if (Number.isNaN(diff)) return '';
  const sec = Math.round(diff / 1000);
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.round(hr / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function formatDateTime(input, opts = {}) {
  if (!input) return '—';
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...opts,
  });
}

export function formatDuration(ms = 0) {
  if (!ms) return '0s';
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`;
  const min = Math.floor(sec / 60);
  return `${min}m ${Math.round(sec % 60)}s`;
}

export function localTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function timezoneList() {
  try {
    if (typeof Intl.supportedValuesOf === 'function') return Intl.supportedValuesOf('timeZone');
  } catch {
    /* fall through */
  }
  return [
    'UTC',
    'Asia/Kolkata',
    'Asia/Dubai',
    'Asia/Singapore',
    'Asia/Tokyo',
    'Europe/London',
    'Europe/Berlin',
    'Europe/Paris',
    'America/New_York',
    'America/Chicago',
    'America/Los_Angeles',
    'Australia/Sydney',
  ];
}

function tzParts(date, zone) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone || 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const out = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== 'literal') out[part.type] = part.value;
  }
  if (out.hour === '24') out.hour = '00';
  return out;
}

/** ISO timestamp -> wall-clock { date: 'YYYY-MM-DD', time: 'HH:mm' } in a timezone. */
export function isoToZonedInputs(iso, tz) {
  const zone = tz || localTimezone();
  let date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) date = new Date();
  try {
    const p = tzParts(date, zone);
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  } catch {
    const pad = (n) => String(n).padStart(2, '0');
    return {
      date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
      time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
    };
  }
}

/** Wall-clock date + time in a timezone -> UTC ISO timestamp. Returns '' if invalid. */
export function zonedWallToIso(dateStr, timeStr, tz) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  const tm = /^(\d{2}):(\d{2})$/.exec(String(timeStr || '').trim());
  if (!dm || !tm) return '';
  const year = Number(dm[1]);
  const month = Number(dm[2]);
  const day = Number(dm[3]);
  const hour = Number(tm[1]);
  const minute = Number(tm[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return '';
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return '';
  const zone = tz || localTimezone();
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  try {
    let ts = guess;
    for (let i = 0; i < 3; i += 1) {
      const p = tzParts(new Date(ts), zone);
      const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
      const diff = guess - asUtc;
      if (diff === 0) break;
      ts += diff;
    }
    return new Date(ts).toISOString();
  } catch {
    return new Date(year, month - 1, day, hour, minute, 0).toISOString();
  }
}

export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(String(text ?? ''));
      return true;
    }
  } catch {
    /* fall back */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = String(text ?? '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function artifactExtension(kind, language = '') {
  const map = { html: 'html', markdown: 'md', svg: 'svg', json: 'json', csv: 'csv', text: 'txt' };
  if (kind === 'code') {
    const lang = String(language || '').toLowerCase();
    const ext = { javascript: 'js', js: 'js', jsx: 'jsx', typescript: 'ts', ts: 'ts', python: 'py', py: 'py', css: 'css', html: 'html', bash: 'sh', sql: 'sql', java: 'java', go: 'go', rust: 'rs', cpp: 'cpp', c: 'c' };
    return ext[lang] || 'txt';
  }
  return map[kind] || 'txt';
}

export function artifactMime(kind, language = '') {
  if (kind === 'html') return 'text/html';
  if (kind === 'markdown') return 'text/markdown';
  if (kind === 'svg') return 'image/svg+xml';
  if (kind === 'json') return 'application/json';
  if (kind === 'csv') return 'text/csv';
  if (kind === 'code' && ['javascript', 'js', 'jsx'].includes(String(language).toLowerCase())) return 'text/javascript';
  return 'text/plain';
}

export function safeFilename(name = 'artifact') {
  return (
    String(name)
      .trim()
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, ' ')
      .slice(0, 90) || 'artifact'
  );
}

export function downloadBlob(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

/** A title in an answer becomes a link when the AI only wrote its name, although a card of the same answer has the address. */
export function linkTitles(blocks) {
  const items = blocks.flatMap(({ display }) => [
    ...(Array.isArray(display?.papers) ? display.papers : []),
    ...(Array.isArray(display?.files) ? display.files : []),
  ]);
  if (!items.length) return blocks;
  const link = (text, { title = '', link: url }) => {
    if (!url || text.includes(url)) return text;
    // "The SDGs of the United Nations: A midterm review" is often written without its second half.
    for (const name of [title, title.split(':')[0]]) {
      const at = name.length > 24 ? text.toLowerCase().indexOf(name.toLowerCase()) : -1;
      if (at < 0) continue;
      const end = at + name.length;
      return text[at - 1] === '[' ? text : `${text.slice(0, at)}[${text.slice(at, end)}](${url.replace(/\(/g, '%28').replace(/\)/g, '%29')})${text.slice(end)}`;
    }
    return text;
  };
  return blocks.map((block) => (block.type === 'text' ? { ...block, text: items.reduce(link, block.text || '') } : block));
}

export function stripMarkdown(text = '') {
  return String(text)
    .replace(/```[\s\S]*?```/g, ' code block. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~|-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// `on` is true during a live voice call: nothing else may talk then. `gender` follows the user's setting.
export const voiceCall = { on: false, gender: 'female' };

// Browsers do not say whether a voice is male or female, so the names have to tell.
const VOICE_NAMES = {
  male: /\bmale\b|david|mark|george|ravi|hemant|prabhat|madhur|bashkar|guy|ryan|daniel|rishi|james|thomas/i,
  female: /female|zira|hazel|susan|heera|kalpana|neerja|swara|tanishaa|samantha|karen|moira|tessa|veena|lekha|aria|jenny|sonia|libby|google (us english|हिन्दी|বাংলা)/i,
};

let currentUtterance = null;
export function speakText(text, { onEnd } = {}) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || voiceCall.on) return false;
  try {
    window.speechSynthesis.cancel();
    const spoken = stripMarkdown(text).slice(0, 4500);
    const utter = new SpeechSynthesisUtterance(spoken);
    const lang = /[\u0900-\u097F]/.test(spoken) ? 'hi' : /[\u0980-\u09FF]/.test(spoken) ? 'bn' : 'en';
    const voices = window.speechSynthesis
      .getVoices()
      .filter((v) => v.lang.toLowerCase().startsWith(lang))
      .sort((a, b) => /google|natural|online/i.test(b.name) - /google|natural|online/i.test(a.name));
    const match = voices.find((v) => VOICE_NAMES[voiceCall.gender].test(v.name));
    utter.lang = lang === 'en' ? 'en-US' : `${lang}-IN`;
    if (match || voices[0]) utter.voice = match || voices[0];
    utter.rate = 1.03;
    utter.pitch = match ? 1 : voiceCall.gender === 'male' ? 0.8 : 1.15; // no such voice on this device: get closer by pitch
    utter.onend = () => {
      currentUtterance = null;
      onEnd?.();
    };
    utter.onerror = () => {
      currentUtterance = null;
      onEnd?.();
    };
    currentUtterance = utter;
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    return false;
  }
}

export function stopSpeaking() {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }
  currentUtterance = null;
}

export function validateAttachmentFile(file) {
  const MAX = 12 * 1024 * 1024;
  if (!file) return 'No file selected.';
  if (file.size > MAX) return `${file.name} is larger than 12 MB.`;
  if (file.size === 0) return `${file.name} is empty.`;
  return '';
}

export function modeIconName(mode) {
  return { chat: 'MessageSquare', agent: 'Zap', research: 'Compass', create: 'Sparkles' }[mode] || 'Zap';
}

export const MODE_ACCENT = {
  chat: '#aac9f0',
  agent: '#bf9274',
  research: '#9de8b8',
  create: '#d8bdf5',
};
