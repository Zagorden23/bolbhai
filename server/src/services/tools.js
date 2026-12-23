import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { once } from 'node:events';
import net from 'node:net';
import { Worker } from 'node:worker_threads';
import * as cheerio from 'cheerio';
import { XMLParser } from 'fast-xml-parser';
import { DateTime } from 'luxon';
import { Artifact } from '../models/Artifact.js';
import { Memory } from '../models/Memory.js';
import { Schedule } from '../models/Schedule.js';
import { Routine } from '../models/Routine.js';
import { sendMail } from './mailer.js';
import { cloudCommand } from './cloudComputer.js';
import { computerMode, deviceId } from './computers.js';
import { implFiles } from './pcFiles.js';
import { sendDesktopCommand } from './desktopBridge.js';
import { NO_PICTURES, picturesAllowed } from './traffic.js';
import { computeNextRun, normalizeTimezone, parseTime, describeSchedule } from '../utils/scheduleUtils.js';
import { truncate, clampInt, cleanString, escapeRegex } from '../utils/validate.js';

const MAX_TOOL_RESULT = 60_000;
const READ_CHARS = 50_000; // the most text one tool hands to the AI

/* ------------------------------------------------------------------ */
/* Tool schemas                                                        */
/* ------------------------------------------------------------------ */

const webSearchSchema = {
  type: 'object',
  properties: {
    query: { type: 'string', description: 'A focused web search query.' },
    max_results: { type: 'integer', description: 'How many results to return (1-8). Default 5.' },
  },
  required: ['query'],
};

const readUrlSchema = {
  type: 'object',
  properties: {
    url: { type: 'string', description: 'Full http(s) URL to read.' },
    max_chars: { type: 'integer', description: 'Maximum characters of page text to return (1000-50000). Default 12000.' },
  },
  required: ['url'],
};

const artifactSchema = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Short, human-friendly title.' },
    kind: {
      type: 'string',
      enum: ['html', 'markdown', 'code', 'svg', 'json', 'csv', 'text'],
      description: 'Artifact format. Use html for complete interactive pages/dashboards.',
    },
    content: { type: 'string', description: 'Full artifact content.' },
    description: { type: 'string', description: 'One-line summary shown on artifact cards.' },
    language: { type: 'string', description: 'For code artifacts: javascript, python, jsx, etc.' },
  },
  required: ['title', 'kind', 'content'],
};

export const TOOL_SPECS = {
  web_search: {
    description:
      'Search the live web. Returns ranked results with titles, URLs and snippets. Use for current events, facts you are unsure about, prices, people, companies, products, and research. Follow up with read_url on the best sources.',
    parameters: webSearchSchema,
  },
  read_url: {
    description:
      'Open a public webpage and extract its readable text and title. Use after web_search to verify facts, read articles, documentation or reports, and gather details for citations.',
    parameters: readUrlSchema,
  },
  run_javascript: {
    description:
      'Run JavaScript in a secure isolated sandbox (no network, no filesystem, 4s limit). Use for calculations, data analysis, statistics, transformations, regex, date math, or validating logic. Use console.log to print values; the final expression value is also returned.',
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'JavaScript source. Example: const xs=[1,2,3]; console.log(xs.reduce((a,b)=>a+b,0));',
        },
        description: { type: 'string', description: 'Short label for what this code does.' },
      },
      required: ['code'],
    },
  },
  create_artifact: {
    description:
      'Create a persistent artifact in the user\'s Library. Use for dashboards, complete HTML pages/apps, reports, documents, diagrams, charts, code files, CSV datasets, or any deliverable the user will want to open, preview or download again. HTML must be a complete self-contained file (inline CSS/JS, responsive, polished) with no build step.',
    parameters: artifactSchema,
  },
  list_artifacts: {
    description: 'List the user\'s existing Library artifacts (metadata only).',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'integer', description: 'Max items (1-30). Default 15.' } },
    },
  },
  read_artifact: {
    description: 'Read the full content of an existing Library artifact by id or title.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Artifact id.' },
        title: { type: 'string', description: 'Artifact title (partial match) when id is unknown.' },
      },
    },
  },
  update_artifact: {
    description: 'Update an existing Library artifact\'s content, title or description. Use when revising a deliverable.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Artifact id.' },
        content: { type: 'string', description: 'New full content.' },
        title: { type: 'string', description: 'New title.' },
        description: { type: 'string', description: 'New one-line description.' },
      },
      required: ['id'],
    },
  },
  delete_artifact: {
    description: 'Delete a Library artifact by id. Only use when the user explicitly asks to delete it.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Artifact id.' } },
      required: ['id'],
    },
  },
  save_memory: {
    description:
      'Save a durable fact or preference about the user for future conversations. Use when the user shares lasting context (their role, stack, preferences, ongoing projects, goals). Never save secrets, passwords, API keys or sensitive financial data.',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'A concise, standalone fact or instruction (max 400 chars).' },
        category: { type: 'string', enum: ['fact', 'preference', 'context', 'instruction'] },
      },
      required: ['content'],
    },
  },
  search_memories: {
    description: 'Search the user\'s saved memories for relevant context.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Keywords to search for.' } },
      required: ['query'],
    },
  },
  delete_memory: {
    description: 'Delete a saved memory by id when the user asks to forget something.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  create_schedule: {
    description:
      'Create an autopilot schedule that runs a prompt automatically on a recurring basis or once in the future. The result appears in the user\'s Autopilot page. Always tell the user the exact schedule, next run time and timezone.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short name for the automation.' },
        prompt: { type: 'string', description: 'Complete self-contained task prompt to run each time.' },
        schedule_type: { type: 'string', enum: ['once', 'daily', 'weekdays', 'weekly', 'hourly'] },
        run_at: { type: 'string', description: 'For once: ISO 8601 date-time with timezone offset, e.g. 2026-12-22T09:00:00+05:30.' },
        time: { type: 'string', description: 'For daily/weekdays/weekly: local 24h time HH:mm, e.g. 08:30.' },
        weekday: { type: 'integer', description: 'For weekly: 0=Sunday … 6=Saturday.' },
        timezone: { type: 'string', description: 'IANA timezone, e.g. Asia/Kolkata. Defaults to the user\'s timezone.' },
        mode: { type: 'string', enum: ['agent', 'research', 'create', 'chat'], description: 'Run mode. Default agent.' },
        notify_email: { type: 'boolean', description: 'Email the user a summary when the run finishes.' },
      },
      required: ['title', 'prompt', 'schedule_type'],
    },
  },
  list_schedules: {
    description: 'List the user\'s autopilot schedules with next run times and status.',
    parameters: { type: 'object', properties: {} },
  },
  delete_schedule: {
    description: 'Delete an autopilot schedule by id.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  send_email: {
    description:
      'Send a polished email to the user\'s own registered email address (only their own inbox). Use when the user asks to email themselves a report, summary, reminder or result.',
    parameters: {
      type: 'object',
      properties: {
        subject: { type: 'string', description: 'Email subject line.' },
        body: { type: 'string', description: 'Email body in Markdown or plain text.' },
      },
      required: ['subject', 'body'],
    },
  },
  annotate_screen: {
    description:
      'Project real-time interactive Karjak visual annotations directly onto the user\'s live screen stream or sandbox stage. Coordinates use a 0-1000 normalized grid (x=0 left, x=1000 right, y=0 top, y=1000 bottom). Use in Guide (Show) or Act (Do) mode to highlight UI controls, point with arrows, place numbered walkthrough steps, or explain screen regions without touching controls.',
    parameters: {
      type: 'object',
      properties: {
        clear_previous: { type: 'boolean', description: 'Clear older overlays first (default true).' },
        annotations: {
          type: 'array',
          description: 'List of 1-8 visual annotations to draw over the live stage.',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['box', 'highlight', 'circle', 'arrow', 'step', 'callout', 'pointer'] },
              x: { type: 'number', description: 'Normalized X coordinate (0-1000).' },
              y: { type: 'number', description: 'Normalized Y coordinate (0-1000).' },
              width: { type: 'number', description: 'Normalized width (0-1000) for box/highlight/circle.' },
              height: { type: 'number', description: 'Normalized height (0-1000) for box/highlight/circle.' },
              to_x: { type: 'number', description: 'Normalized target X (0-1000) for arrow.' },
              to_y: { type: 'number', description: 'Normalized target Y (0-1000) for arrow.' },
              label: { type: 'string', description: 'Short concise label or guidance callout text.' },
              step_number: { type: 'integer', description: 'Optional step number (1..9) for step badges.' },
              color: { type: 'string', description: 'Optional accent color: amber, cyan, mint, violet, rose.' },
            },
            required: ['kind', 'x', 'y'],
          },
        },
      },
      required: ['annotations'],
    },
  },
  clear_annotations: {
    description: 'Clear all currently visible Karjak screen annotations.',
    parameters: { type: 'object', properties: {} },
  },
  karjak_cursor_action: {
    description:
      'Move BolBhai\'s dedicated AI Companion Cursor and execute an interactive UI action on the active Karjak stage (click, type, scroll, hover, focus, select, press). Use in Act (Do) mode. Set risk_level="sensitive" for destructive, submission, purchase, or external-send actions so the Human-in-the-Loop Safety Gate pauses for user approval.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['click', 'type', 'scroll', 'hover', 'focus', 'select', 'press'] },
        x: { type: 'number', description: 'Normalized target X coordinate (0-1000).' },
        y: { type: 'number', description: 'Normalized target Y coordinate (0-1000).' },
        selector: { type: 'string', description: 'Optional CSS selector or element label inside the interactive stage.' },
        text: { type: 'string', description: 'Text to type or key/option value for type/select/press.' },
        target_label: { type: 'string', description: 'Short human-readable description of what the cursor is acting on.' },
        risk_level: { type: 'string', enum: ['safe', 'sensitive'], description: 'Use sensitive for irreversible, external, or form-submit actions.' },
      },
      required: ['action', 'x', 'y', 'target_label'],
    },
  },
  desktop: {
    description:
      'Operate the screen of the user\'s own real computer or of their private cloud computer (the system prompt says which are there): screenshot, click, double_click, right_click, move, scroll, type text, press a key combo, open an app or URL, or wait. Every action returns a fresh screenshot so you can verify the result. Coordinates are normalized 0-1000 relative to the latest screenshot (x from the left edge, y from the top). Set risk_level="sensitive" before sending, posting, submitting, purchasing, deleting or anything irreversible.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['screenshot', 'click', 'double_click', 'right_click', 'move', 'scroll', 'type', 'key', 'open', 'wait'],
        },
        computer: { type: 'string', enum: ['own', 'cloud'], description: 'own = one of the user\'s real computers or phones, cloud = their cloud computer. Left out: the one the user selected.' },
        device: { type: 'string', description: 'With computer "own": the name of the connected computer or phone to use. Left out: the selected one.' },
        x: { type: 'number', description: 'Normalized X (0-1000) for click/move/scroll.' },
        y: { type: 'number', description: 'Normalized Y (0-1000) for click/move/scroll.' },
        text: { type: 'string', description: 'Text to type (action=type).' },
        keys: { type: 'string', description: 'Key combo for action=key, e.g. "enter", "ctrl+l", "alt+tab", "win+d".' },
        target: { type: 'string', description: 'For action=open: an http(s) URL or a plain app name such as "notepad" or "msedge" (cloud computer: "browser", "files", "editor", "terminal").' },
        direction: { type: 'string', enum: ['up', 'down'], description: 'Scroll direction.' },
        amount: { type: 'integer', description: 'Scroll notches (1-20). Default 5.' },
        ms: { type: 'integer', description: 'For action=wait: milliseconds (200-10000).' },
        target_label: { type: 'string', description: 'Short description of what you are acting on, shown to the user.' },
        risk_level: { type: 'string', enum: ['safe', 'sensitive'] },
      },
      required: ['action'],
    },
  },
  files: {
    description:
      'Work with files and folders on the user\'s OWN connected computer (never the cloud one): find by name, list a folder, open, move or rename, or delete to the Recycle Bin. Exact and fast, so use it instead of clicking through a file manager. The app itself asks the user, with the exact path, before anything is opened, moved or deleted, so do not ask first yourself. Never guess a path: find it first. When several things fit, ask which one is meant before changing any.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['find', 'list', 'open', 'move', 'delete'] },
        device: { type: 'string', description: 'Name of the connected computer to use. Left out: the selected one.' },
        query: { type: 'string', description: 'For action=find: one or two words from the name, e.g. "fifa 27". Not the words "file" or "folder".' },
        path: { type: 'string', description: 'Full path, e.g. "D:\\Games\\old.zip". For find: the drive or folder to search, e.g. "D:\\" (left out: all drives).' },
        to: { type: 'string', description: 'For action=move: the new full path, including the name.' },
      },
      required: ['action'],
    },
  },
  web_inspect_dom: {
    description:
      'Inspect a live public webpage\'s interactive DOM structure: title, headings, buttons, links, form inputs, and navigation controls. Useful for diagnosing UI flows or guiding users through web apps.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public http(s) URL to inspect.' },
      },
      required: ['url'],
    },
  },
  save_routine: {
    description: 'Save a reusable one-click Karjak Routine so the user can replay a multi-step workflow anytime with /run <slug>.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short memorable name for the routine.' },
        prompt: { type: 'string', description: 'Complete instructions executed when this routine runs.' },
        description: { type: 'string', description: 'One-line summary of what the routine does.' },
        mode: { type: 'string', enum: ['agent', 'research', 'create', 'guide', 'act', 'chat'] },
      },
      required: ['name', 'prompt'],
    },
  },
  list_routines: {
    description: 'List the user\'s saved one-click Karjak routines.',
    parameters: { type: 'object', properties: {} },
  },
  delete_routine: {
    description: 'Delete a saved Karjak routine by id or slug.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Routine id or slug.' },
      },
      required: ['id'],
    },
  },
};

const MODE_TOOLS = {
  chat: ['web_search', 'read_url', 'run_javascript', 'save_memory', 'search_memories'],
  agent: Object.keys(TOOL_SPECS),
  guide: [
    'annotate_screen',
    'clear_annotations',
    'web_inspect_dom',
    'web_search',
    'read_url',
    'run_javascript',
    'save_memory',
    'search_memories',
    'list_routines',
  ],
  act: Object.keys(TOOL_SPECS),
  research: [
    'web_search',
    'read_url',
    'web_inspect_dom',
    'run_javascript',
    'create_artifact',
    'list_artifacts',
    'read_artifact',
    'update_artifact',
    'save_memory',
    'search_memories',
  ],
  create: [
    'web_search',
    'read_url',
    'web_inspect_dom',
    'run_javascript',
    'create_artifact',
    'list_artifacts',
    'read_artifact',
    'update_artifact',
    'delete_artifact',
    'annotate_screen',
    'save_memory',
    'search_memories',
    'save_routine',
  ],
};

export function toolsForMode(mode) {
  const names = MODE_TOOLS[mode] || MODE_TOOLS.agent;
  return names.map((name) => ({
    type: 'function',
    function: { name, description: TOOL_SPECS[name].description, parameters: TOOL_SPECS[name].parameters },
  }));
}

export function isToolAllowed(mode, name) {
  return (MODE_TOOLS[mode] || MODE_TOOLS.agent).includes(name);
}

/* ------------------------------------------------------------------ */
/* SSRF-safe, size-limited fetcher                                     */
/* ------------------------------------------------------------------ */

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  if ((a === 198 && b === 51) || (a === 203 && b === 0)) return true;
  return false;
}

function isPrivateIp(ip) {
  const addr = String(ip || '').toLowerCase().split('%')[0];
  if (net.isIPv4(addr)) return isPrivateIPv4(addr);
  if (net.isIPv6(addr)) {
    if (addr === '::' || addr === '::1') return true;
    if (addr.startsWith('fc') || addr.startsWith('fd') || addr.startsWith('fe8') || addr.startsWith('fe9') || addr.startsWith('fea') || addr.startsWith('feb')) return true;
    if (addr.startsWith('ff')) return true;
    const mapped = addr.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIPv4(mapped[1]);
    return false;
  }
  return true;
}

export async function assertPublicUrl(urlObj) {
  if (!['http:', 'https:'].includes(urlObj.protocol)) throw new Error('Only http and https URLs are supported.');
  if (urlObj.username || urlObj.password) throw new Error('URLs with embedded credentials are not allowed.');
  const host = urlObj.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local and private network addresses are blocked.');
  }
  let records;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`Could not resolve host: ${host}`);
  }
  if (!records.length) throw new Error(`Could not resolve host: ${host}`);
  for (const rec of records) {
    if (isPrivateIp(rec.address)) throw new Error('Local and private network addresses are blocked.');
  }
}

function combineSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout]);
  return timeout;
}

async function readLimited(res, maxBytes) {
  const len = Number(res.headers.get('content-length') || 0);
  if (len && len > maxBytes) {
    throw new Error(`Page is too large (${Math.round(len / 1024)} KB).`);
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('Page is too large to read.');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 BolBhai/1.0';

async function safeFetch(url, { signal, timeoutMs = 16000, headers = {}, maxRedirects = 3 } = {}) {
  let current;
  try {
    current = new URL(url);
  } catch {
    throw new Error('That does not look like a valid URL.');
  }
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    await assertPublicUrl(current);
    let res;
    try {
      res = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        signal: combineSignal(signal, timeoutMs),
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,application/json,text/plain,application/xml;q=0.9,*/*;q=0.5',
          'Accept-Language': 'en-US,en;q=0.9',
          ...headers,
        },
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw new Error('The website took too long to respond.');
      throw new Error('Could not reach that website.');
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) return { res, finalUrl: current };
      if (hop === maxRedirects) throw new Error('Too many redirects.');
      current = new URL(loc, current);
      continue;
    }
    return { res, finalUrl: current };
  }
  throw new Error('Too many redirects.');
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

const xmlParser = new XMLParser({ ignoreAttributes: false, processEntities: true, trimValues: true });

function decodeEntities(str) {
  const s = String(str || '');
  if (!s) return '';
  try {
    return cheerio.load(`<div>${s}</div>`)('div').text().replace(/\s+/g, ' ').trim();
  } catch {
    return s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  }
}

function cleanUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|mc_|ref_|ref$)/i.test(key)) u.searchParams.delete(key);
    }
    return u.toString();
  } catch {
    return String(raw || '').trim();
  }
}

function domainOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function asArray(v) {
  if (!v) return [];
  return Array.isArray(v) ? v : [v];
}

const SEARCH_FILLER = new Set(
  'the and for how who what when where why which are was were can does did best way new with from into about between this that you your current currently now today latest'.split(' '),
);

function searchWords(text) {
  const all = String(text).toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  const key = all.filter((w) => w.length > 2 && !SEARCH_FILLER.has(w));
  return key.length ? key : all;
}

/** Keeps the pages that share enough words with the question. One word is not enough: "current" also finds electricity. */
function onTopic(results, words) {
  const need = Math.max(1, Math.round(words.length / 2.5));
  return results.filter((r) => {
    const text = `${r.title} ${r.snippet} ${r.url}`.toLowerCase();
    const tokens = new Set(text.match(/[\p{L}\p{M}\p{N}]+/gu));
    return words.filter((w) => (w.length > 3 ? text.includes(w) : tokens.has(w))).length >= need;
  });
}

/** 'hi' or 'bn' when the text is written in that script, else 'en'. */
function searchLanguage(text) {
  if (/\p{Script=Devanagari}/u.test(text)) return 'hi';
  if (/\p{Script=Bengali}/u.test(text)) return 'bn';
  return 'en';
}

async function searchBing(query, limit, signal) {
  const url = `https://www.bing.com/search?format=rss&count=${Math.min(10, limit + 2)}&q=${encodeURIComponent(query)}`;
  const { res } = await safeFetch(url, { signal, timeoutMs: 12000 });
  if (!res.ok) throw new Error(`Bing returned ${res.status}`);
  const xml = await readLimited(res, 1_200_000);
  const parsed = xmlParser.parse(xml);
  const items = asArray(parsed?.rss?.channel?.item);
  return items.slice(0, limit).map((it) => ({
    title: decodeEntities(it.title),
    url: cleanUrl(it.link),
    snippet: decodeEntities(it.description),
    source: domainOf(it.link),
    published: it.pubDate ? String(it.pubDate) : undefined,
  }));
}

async function searchGoogleNews(query, limit, signal, timezone) {
  const lang = searchLanguage(query);
  const india = lang !== 'en' || /^Asia\/(Kolkata|Calcutta)$/.test(timezone || '');
  const edition = india ? `hl=${lang === 'en' ? 'en-IN' : lang}&gl=IN&ceid=IN:${lang}` : 'hl=en-US&gl=US&ceid=US:en';
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&${edition}`;
  const { res } = await safeFetch(url, { signal, timeoutMs: 12000 });
  if (!res.ok) throw new Error(`Google News returned ${res.status}`);
  const xml = await readLimited(res, 1_500_000);
  const parsed = xmlParser.parse(xml);
  const items = asArray(parsed?.rss?.channel?.item);
  return items.slice(0, limit).map((it) => {
    const title = decodeEntities(it.title);
    return {
      title,
      url: cleanUrl(it.link),
      snippet: decodeEntities(it.description).slice(0, 300),
      source: it.source ? decodeEntities(typeof it.source === 'string' ? it.source : it.source['#text'] || '') || domainOf(it.link) : domainOf(it.link),
      published: it.pubDate ? String(it.pubDate) : undefined,
    };
  });
}

/** Who holds an office now, from the fact box of its article. Empty when the page is not about an office. */
function currentHolder(page) {
  const { timestamp = '', slots } = page.revisions?.[0] || {};
  const field = (name) => {
    const raw = new RegExp(`^\\s*\\|\\s*${name}\\s*=[ \\t]*([^|\\s].*)$`, 'm').exec(slots?.main?.content || '')?.[1] || '';
    const text = raw.replace(/<ref.*?(<\/ref>|\/>)/g, '').replace(/\{\{.*?\}\}/g, '').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1');
    return decodeEntities(text).slice(0, 160);
  };
  const who = field('incumbent');
  const since = field('incumbent_?since');
  return who ? `Current holder: ${who}${since ? `, since ${since}` : ''} (page updated ${timestamp.slice(0, 10)}). ` : '';
}

async function searchWikipedia(query, limit, signal) {
  const host = `${searchLanguage(query)}.wikipedia.org`;
  // The introduction of each article says who, what and until when; the plain search only returns scraps of text.
  const url = `https://${host}/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(searchWords(query).join(' '))}&gsrlimit=${limit}&prop=extracts%7Crevisions&rvprop=content%7Ctimestamp&rvslots=main&rvsection=0&exintro=1&explaintext=1&exchars=600&exlimit=max&format=json&formatversion=2`;
  const { res } = await safeFetch(url, { signal, timeoutMs: 6000, headers: { Accept: 'application/json', 'User-Agent': 'AssistantWebSearch/2.0 (server-side; low volume)' } });
  if (!res.ok) throw new Error(`Wikipedia returned ${res.status}`);
  const j = await res.json();
  return asArray(j?.query?.pages)
    .sort((a, b) => a.index - b.index)
    .map((it) => ({
      title: it.title,
      url: `https://${host}/wiki/${encodeURIComponent(String(it.title).replace(/ /g, '_'))}`,
      snippet: currentHolder(it) + cleanString(it.extract, 600).replace(/\s+/g, ' '),
      source: host,
    }));
}

/** Bing's free feed answers some wordings with random pages. The key words alone, or in reverse, usually work. */
async function searchWebPages(query, limit, signal) {
  const words = searchWords(query);
  const pages = [];
  const look = async (wording) => pages.push(...onTopic(await searchBing(wording, limit, signal), words));
  await look(query);
  if (pages.length < Math.min(3, limit)) await Promise.all([words.join(' '), [...words].reverse().join(' ')].map(look));
  return pages;
}

async function implWebSearch(args, ctx) {
  const query = cleanString(args.query, 300);
  if (!query) throw new Error('A search query is required.');
  const limit = clampInt(args.max_results, 1, 8, 5);
  const errors = [];
  const ask = (name, job) =>
    job.catch((e) => {
      if (ctx.signal?.aborted) throw e;
      errors.push(`${name}: ${e.message}`);
      return [];
    });
  const fresh =
    /news|latest|today|this week|breaking|202[5-9]|update|launch|released|market|stock|price|score|election|weather|current|right now|who is|who's|who won|result/i.test(query);
  const [web, wiki, news] = await Promise.all([
    ask('web index', searchWebPages(query, limit, ctx.signal)),
    ask('encyclopedia', searchWikipedia(query, 2, ctx.signal)),
    ask('news index', searchGoogleNews(fresh ? `${query} when:30d` : query, fresh ? 4 : 1, ctx.signal, ctx.timezone)),
  ]);

  // Each source gets a place before the remaining web pages fill up the list.
  const first = Math.max(1, limit - 2);
  const results = [...new Map([...web.slice(0, first), ...wiki, ...news, ...web.slice(first)].map((r) => [r.url, r])).values()];
  const final = results.slice(0, limit + (fresh ? 2 : 0));
  if (!final.length) {
    throw new Error(`Web search returned no results${errors.length ? ` (${errors.join('; ')})` : ''}.`);
  }
  return {
    content: {
      query,
      note: `Today is ${new Date().toISOString().slice(0, 10)}. Where these results disagree with what you remember, the results are right.`,
      results: final,
      ...(errors.length ? { warnings: errors } : {}),
    },
    display: {
      query,
      count: final.length,
      sources: final.slice(0, 6).map((r) => ({ title: r.title, url: r.url, source: r.source })),
    },
  };
}

/* ------------------------------------------------------------------ */
/* URL reader                                                          */
/* ------------------------------------------------------------------ */

function extractReadable(html) {
  const $ = cheerio.load(html);
  $('script, style, noscript, svg, iframe, canvas, template, form, button, input, select, textarea, nav, footer, aside, [aria-hidden="true"]').remove();
  const title =
    cleanString($('meta[property="og:title"]').attr('content') || '', 200) ||
    cleanString($('title').first().text(), 200) ||
    cleanString($('h1').first().text(), 200);
  const description =
    cleanString($('meta[name="description"]').attr('content') || $('meta[property="og:description"]').attr('content') || '', 400);
  const siteName = cleanString($('meta[property="og:site_name"]').attr('content') || '', 100);

  let root = $('article').first();
  if (!root.length || root.text().trim().length < 200) {
    const main = $('main').first();
    root = main.length && main.text().trim().length > 200 ? main : $('body');
  }
  root.find('h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,tr,section,div,br').each((_, el) => {
    $(el).append('\n');
  });
  const raw = root.text().replace(/\r/g, '');
  const lines = raw
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean);
  // Deduplicate consecutive identical lines.
  const deduped = [];
  for (const l of lines) {
    if (deduped[deduped.length - 1] !== l) deduped.push(l);
  }
  return { title, description, siteName, text: deduped.join('\n') };
}

async function implReadUrl(args, ctx) {
  const raw = cleanString(args.url, 2000);
  if (!raw) throw new Error('A URL is required.');
  let normalized = raw;
  if (!/^https?:\/\//i.test(normalized)) normalized = `https://${normalized}`;
  const maxChars = clampInt(args.max_chars, 1000, READ_CHARS, 12_000);

  const { res, finalUrl } = await safeFetch(normalized, { signal: ctx.signal, timeoutMs: 18000 });
  if (!res.ok) {
    throw new Error(`The page returned HTTP ${res.status}${res.status === 403 || res.status === 429 ? ' (it may block automated readers)' : ''}.`);
  }
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (/application\/pdf|application\/octet-stream|image\/|video\/|audio\/|application\/zip/.test(contentType)) {
    throw new Error('That URL is not a readable text or HTML page.');
  }
  const body = await readLimited(res, 2_000_000);
  let title = '';
  let text = '';
  let description = '';
  if (contentType.includes('html') || /^\s*<(!doctype|html)/i.test(body)) {
    const ex = extractReadable(body);
    title = ex.title;
    description = ex.description;
    text = ex.text;
  } else if (contentType.includes('json')) {
    title = finalUrl.pathname.split('/').filter(Boolean).pop() || 'JSON';
    text = body;
  } else {
    title = finalUrl.hostname;
    text = body;
  }
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new Error('No readable text was found on that page.');
  const truncated = text.length > maxChars;
  return {
    content: {
      url: finalUrl.toString(),
      title,
      description,
      text: truncated ? `${text.slice(0, maxChars)}\n\n[Content truncated]` : text,
      chars: text.length,
      truncated,
    },
    display: {
      url: finalUrl.toString(),
      title: title || domainOf(finalUrl.toString()),
      source: domainOf(finalUrl.toString()),
      chars: Math.min(text.length, maxChars),
      truncated,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Isolated JavaScript sandbox                                         */
/* ------------------------------------------------------------------ */

const SANDBOX_KILL_MS = 15_000; // a program stops itself after 4 seconds; this ends the ones that cannot

let sandboxLine = Promise.resolve();
/** One program at a time, because each may need 64 MB and more. */
function runSandboxedJs(code, signal) {
  const run = sandboxLine.then(() => runInThread(code, signal));
  sandboxLine = run.catch(() => {});
  return run;
}

// In a thread of its own, so a program that hangs cannot hold up the server for everyone else.
async function runInThread(code, signal) {
  const tooLong = AbortSignal.timeout(SANDBOX_KILL_MS);
  const worker = new Worker(new URL('./sandboxWorker.js', import.meta.url), {
    workerData: code,
    env: {}, // no keys or passwords in there
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  });
  worker.on('error', () => {}); // reported below while we wait; one that comes later must not stop the server
  try {
    const [out] = await once(worker, 'message', { signal: signal ? AbortSignal.any([signal, tooLong]) : tooLong });
    return out;
  } catch (err) {
    if (tooLong.aborted && !signal?.aborted) return { error: 'Execution timed out. Check for infinite loops.', logs: [] };
    throw err;
  } finally {
    await worker.terminate();
  }
}
async function implRunJavascript(args, ctx) {
  const code = String(args.code || '');
  if (!code.trim()) throw new Error('No code provided.');
  if (code.length > 60_000) throw new Error('Code is too long (max 60,000 characters).');
  const out = await runSandboxedJs(code, ctx.signal);
  if (out.error) {
    return {
      content: { error: out.error, logs: out.logs },
      display: { language: 'javascript', description: cleanString(args.description, 100), error: out.error.slice(0, 300), output: '' },
      isError: true,
    };
  }
  const resultStr = truncate(out.result, 5000);
  const logsStr = truncate(out.logs.join('\n'), 5000);
  return {
    content: { result: resultStr, logs: out.logs },
    display: {
      language: 'javascript',
      description: cleanString(args.description, 100) || 'Ran JavaScript',
      output: truncate([logsStr, resultStr !== 'undefined' ? `=> ${resultStr}` : ''].filter(Boolean).join('\n'), 800),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Artifacts                                                           */
/* ------------------------------------------------------------------ */

function artifactDisplay(doc) {
  return {
    artifact: {
      id: String(doc._id),
      title: doc.title,
      kind: doc.kind,
      description: doc.description,
      language: doc.language,
      chars: (doc.content || '').length,
      updatedAt: doc.updatedAt,
    },
  };
}

function cleanArtifactKind(raw) {
  const k = String(raw || 'markdown').toLowerCase().trim();
  return ['html', 'markdown', 'code', 'svg', 'json', 'csv', 'text'].includes(k) ? k : 'markdown';
}

async function findArtifact(ctx, args) {
  if (args.id && /^[a-f\d]{24}$/i.test(String(args.id))) {
    const doc = await Artifact.findOne({ _id: args.id, userId: ctx.user._id });
    if (doc) return doc;
  }
  if (args.title) {
    const byTitle = await Artifact.findOne({
      userId: ctx.user._id,
      title: new RegExp(escapeRegex(String(args.title).slice(0, 80)), 'i'),
    }).sort({ updatedAt: -1 });
    if (byTitle) return byTitle;
  }
  return null;
}

async function implCreateArtifact(args, ctx) {
  const title = cleanString(args.title, 130) || 'Untitled artifact';
  const kind = cleanArtifactKind(args.kind);
  const content = String(args.content ?? '');
  if (!content.trim()) throw new Error('Artifact content is empty.');
  if (content.length > 700_000) throw new Error('Artifact is too large (max 700,000 characters).');
  const doc = await Artifact.create({
    userId: ctx.user._id,
    conversationId: ctx.conversationId || null,
    title,
    kind,
    content,
    description: cleanString(args.description, 280),
    language: cleanString(args.language, 24),
    source: 'agent',
  });
  return {
    content: { ok: true, artifact: doc.toPublic() },
    display: artifactDisplay(doc),
  };
}

async function implListArtifacts(args, ctx) {
  const limit = clampInt(args.limit, 1, 30, 15);
  const docs = await Artifact.find({ userId: ctx.user._id }).sort({ updatedAt: -1 }).limit(limit);
  const items = docs.map((d) => d.toPublic());
  return { content: { artifacts: items }, display: { count: items.length } };
}

async function implReadArtifact(args, ctx) {
  const doc = await findArtifact(ctx, args);
  if (!doc) throw new Error('Artifact not found.');
  const full = doc.content || '';
  return {
    content: {
      id: String(doc._id),
      title: doc.title,
      kind: doc.kind,
      description: doc.description,
      language: doc.language,
      content: truncate(full, READ_CHARS),
    },
    display: { artifact: doc.toPublic(), readOnly: true },
  };
}

async function implUpdateArtifact(args, ctx) {
  const doc = await findArtifact(ctx, { id: args.id });
  if (!doc) throw new Error('Artifact not found.');
  if (typeof args.content === 'string' && args.content.trim()) {
    if (args.content.length > 700_000) throw new Error('Artifact is too large (max 700,000 characters).');
    doc.content = args.content;
  }
  if (typeof args.title === 'string' && args.title.trim()) doc.title = cleanString(args.title, 130);
  if (typeof args.description === 'string') doc.description = cleanString(args.description, 280);
  await doc.save();
  return { content: { ok: true, artifact: doc.toPublic() }, display: artifactDisplay(doc) };
}

async function implDeleteArtifact(args, ctx) {
  const doc = await findArtifact(ctx, { id: args.id });
  if (!doc) throw new Error('Artifact not found.');
  const info = { id: String(doc._id), title: doc.title };
  await Artifact.deleteOne({ _id: doc._id, userId: ctx.user._id });
  return { content: { ok: true, deleted: info }, display: { deleted: info } };
}

/* ------------------------------------------------------------------ */
/* Memory                                                              */
/* ------------------------------------------------------------------ */

function cleanCategory(raw) {
  const c = String(raw || 'fact').toLowerCase();
  return ['fact', 'preference', 'context', 'instruction'].includes(c) ? c : 'fact';
}

async function implSaveMemory(args, ctx) {
  if (ctx.user?.prefs?.memoryEnabled === false) throw new Error('Memory is turned off in the user\'s settings.');
  const content = cleanString(args.content, 400);
  if (!content) throw new Error('Memory content is empty.');
  // Avoid duplicates (case-insensitive exact match)
  const existing = await Memory.findOne({
    userId: ctx.user._id,
    content: new RegExp(`^${escapeRegex(content)}$`, 'i'),
  });
  if (existing) {
    return { content: { ok: true, memory: existing.toPublic(), duplicate: true }, display: { duplicate: true, category: existing.category } };
  }
  const count = await Memory.countDocuments({ userId: ctx.user._id });
  if (count >= 100) throw new Error('Memory is full (100 items). Ask the user to remove old memories first.');
  const doc = await Memory.create({
    userId: ctx.user._id,
    content,
    category: cleanCategory(args.category),
    sourceConversationId: ctx.conversationId || null,
    source: 'agent',
  });
  return { content: { ok: true, memory: doc.toPublic() }, display: { saved: doc.toPublic() } };
}

async function implSearchMemories(args, ctx) {
  const q = cleanString(args.query, 160);
  const tokens = q.split(/\s+/).filter((t) => t.length > 1).slice(0, 6);
  const filter = { userId: ctx.user._id };
  if (tokens.length) {
    filter.$or = tokens.map((t) => ({ content: new RegExp(escapeRegex(t), 'i') }));
  }
  const docs = await Memory.find(filter).sort({ updatedAt: -1 }).limit(12);
  return { content: { memories: docs.map((d) => d.toPublic()) }, display: { count: docs.length } };
}

async function implDeleteMemory(args, ctx) {
  if (!/^[a-f\d]{24}$/i.test(String(args.id || ''))) throw new Error('Invalid memory id.');
  const res = await Memory.deleteOne({ _id: args.id, userId: ctx.user._id });
  if (!res.deletedCount) throw new Error('Memory not found.');
  return { content: { ok: true }, display: { deleted: true } };
}

/* ------------------------------------------------------------------ */
/* Schedules                                                           */
/* ------------------------------------------------------------------ */

function scheduleDisplay(doc) {
  return {
    schedule: {
      id: String(doc._id),
      title: doc.title,
      type: doc.type,
      nextRunAt: doc.nextRunAt,
      timezone: doc.timezone,
      human: describeSchedule(doc),
    },
  };
}

async function implCreateSchedule(args, ctx) {
  const title = cleanString(args.title, 100) || 'Autopilot task';
  const prompt = cleanString(args.prompt, 3500);
  if (!prompt) throw new Error('The scheduled prompt is required.');
  const type = ['once', 'daily', 'weekdays', 'weekly', 'hourly'].includes(args.schedule_type) ? args.schedule_type : null;
  if (!type) throw new Error('schedule_type must be once, daily, weekdays, weekly or hourly.');
  const tzRaw = args.timezone || ctx.timezone || 'UTC';
  const timezone = normalizeTimezone(tzRaw);
  if (args.timezone && timezone !== args.timezone && !/^etc\//i.test(args.timezone)) {
    // normalizeTimezone falls back to UTC for invalid input; detect explicit bad input.
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: args.timezone });
    } catch {
      throw new Error(`Unknown timezone: ${args.timezone}`);
    }
  }
  const time = cleanString(args.time, 5) || '09:00';
  if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('time must use 24-hour HH:mm format, e.g. 08:30.');
  let runAt = null;
  if (type === 'once') {
    if (!args.run_at) throw new Error('run_at is required for a one-time schedule.');
    runAt = new Date(args.run_at);
    if (Number.isNaN(runAt.getTime())) throw new Error('run_at is not a valid ISO date.');
    if (runAt.getTime() <= Date.now()) throw new Error('run_at must be in the future.');
  }
  const weekday = Number.isInteger(Number(args.weekday)) ? Math.min(6, Math.max(0, Number(args.weekday))) : 1;
  const mode = ['chat', 'agent', 'research', 'create'].includes(args.mode) ? args.mode : 'agent';

  const draft = {
    type,
    time,
    weekday,
    timezone,
    runAt,
  };
  const nextRunAt = computeNextRun(draft, new Date());
  if (!nextRunAt) throw new Error('Could not compute the next run time. Check the date and timezone.');

  const doc = await Schedule.create({
    userId: ctx.user._id,
    title,
    prompt,
    mode,
    model: ctx.model || '',
    type,
    runAt,
    time,
    weekday,
    timezone,
    notifyEmail: Boolean(args.notify_email),
    nextRunAt,
    createdBy: 'agent',
  });
  return {
    content: {
      ok: true,
      schedule: { ...scheduleDisplay(doc).schedule, human: describeSchedule(doc), prompt, enabled: true },
    },
    display: scheduleDisplay(doc),
  };
}

async function implListSchedules(args, ctx) {
  const docs = await Schedule.find({ userId: ctx.user._id }).sort({ createdAt: -1 }).limit(30);
  const items = docs.map((d) => ({
    id: String(d._id),
    title: d.title,
    human: describeSchedule(d),
    type: d.type,
    enabled: d.enabled,
    nextRunAt: d.nextRunAt,
    lastStatus: d.lastStatus,
    timezone: d.timezone,
  }));
  return { content: { schedules: items }, display: { count: items.length } };
}

async function implDeleteSchedule(args, ctx) {
  if (!/^[a-f\d]{24}$/i.test(String(args.id || ''))) throw new Error('Invalid schedule id.');
  const doc = await Schedule.findOneAndDelete({ _id: args.id, userId: ctx.user._id });
  if (!doc) throw new Error('Schedule not found.');
  return { content: { ok: true, deleted: doc.title }, display: { deleted: doc.title } };
}

/* ------------------------------------------------------------------ */
/* Email                                                               */
/* ------------------------------------------------------------------ */

function textToHtml(text) {
  const blocks = String(text || '')
    .replace(/\r/g, '')
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = blocks
    .map((b) => `<p style="margin:0 0 14px;line-height:1.65;color:#dfe5f0">${esc(b).replace(/\n/g, '<br>')}</p>`)
    .join('');
  return `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;font-size:15px">${body}</div>`;
}

async function implSendEmail(args, ctx) {
  const subject = cleanString(args.subject, 160);
  const body = String(args.body || '').trim();
  if (!subject) throw new Error('Email subject is required.');
  if (!body) throw new Error('Email body is required.');
  if (body.length > 12000) throw new Error('Email body is too long (max 12,000 characters).');
  await sendMail({
    to: ctx.user.email,
    toName: ctx.user.name,
    subject: subject.slice(0, 150),
    html: textToHtml(body),
    text: body,
  });
  return {
    content: { ok: true, to: ctx.user.email, subject },
    display: { email: { to: ctx.user.email, subject } },
  };
}

/* ------------------------------------------------------------------ */
/* Karjak visual overlay, cursor operator, DOM inspector & routines   */
/* ------------------------------------------------------------------ */

const OVERLAY_KINDS = new Set(['box', 'highlight', 'circle', 'arrow', 'step', 'callout', 'pointer']);
const OVERLAY_COLORS = new Set(['amber', 'cyan', 'mint', 'violet', 'rose']);

function clampNorm(v, fallback = 500) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1000, Math.round(n)));
}

async function implAnnotateScreen(args, ctx) {
  const rawList = Array.isArray(args.annotations) ? args.annotations.slice(0, 8) : [];
  if (!rawList.length) throw new Error('Provide at least one annotation.');
  if (ctx.noStage && !ctx.screenShown) {
    throw new Error('There is no screen in this chat to mark yet, so the user would see nothing. Take a `desktop` screenshot first: its screen then appears in the chat, with your marks on it.');
  }
  const clearPrevious = args.clear_previous !== false;
  const annotations = rawList.map((a, idx) => {
    const kind = OVERLAY_KINDS.has(a?.kind) ? a.kind : 'box';
    const color = OVERLAY_COLORS.has(a?.color) ? a.color : kind === 'step' ? 'cyan' : 'amber';
    return {
      id: `ov_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      kind,
      x: clampNorm(a?.x, 500),
      y: clampNorm(a?.y, 500),
      width: a?.width !== undefined ? clampNorm(a.width, 160) : kind === 'box' || kind === 'highlight' ? 180 : 70,
      height: a?.height !== undefined ? clampNorm(a.height, 80) : kind === 'box' || kind === 'highlight' ? 75 : 70,
      toX: a?.to_x !== undefined ? clampNorm(a.to_x, 500) : undefined,
      toY: a?.to_y !== undefined ? clampNorm(a.to_y, 500) : undefined,
      label: cleanString(a?.label || '', 160),
      stepNumber: Number.isInteger(Number(a?.step_number)) ? Math.max(1, Math.min(99, Number(a.step_number))) : idx + 1,
      color,
    };
  });
  ctx.emit?.({ type: 'overlay', clearPrevious, annotations });
  return {
    content: { ok: true, count: annotations.length, annotations },
    display: { count: annotations.length, clearPrevious, annotations },
  };
}

async function implClearAnnotations(args, ctx) {
  ctx.emit?.({ type: 'clear_overlays' });
  return { content: { ok: true }, display: { cleared: true } };
}

async function implKarjakCursorAction(args, ctx) {
  const action = ['click', 'type', 'scroll', 'hover', 'focus', 'select', 'press'].includes(args.action) ? args.action : null;
  if (!action) throw new Error('Invalid cursor action.');
  const targetLabel = cleanString(args.target_label || args.selector || action, 120);
  const payload = {
    id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    action,
    x: clampNorm(args.x, 500),
    y: clampNorm(args.y, 500),
    selector: cleanString(args.selector || '', 200),
    text: typeof args.text === 'string' ? args.text.slice(0, 1000) : '',
    targetLabel,
    riskLevel: args.risk_level === 'sensitive' ? 'sensitive' : 'safe',
  };
  ctx.emit?.({ type: 'cursor_action', cursorAction: payload });
  return {
    content: {
      ok: true,
      dispatched: payload,
      note: 'Dispatched to the live Karjak stage companion cursor and interactive sandbox bridge.',
    },
    display: { cursorAction: payload },
  };
}

const DESKTOP_POINT_ACTIONS = ['click', 'double_click', 'right_click', 'move', 'scroll'];
const DESKTOP_ACTIONS = ['screenshot', ...DESKTOP_POINT_ACTIONS, 'type', 'key', 'open', 'wait'];

/** Which computer an action is for: the one the AI was asked about, or the one the user selected. */
function pickComputer(user, wanted, device) {
  const selected = computerMode(user);
  if (wanted === 'own' || (device && wanted !== 'cloud')) return 'physical';
  if (wanted === 'cloud' && selected !== 'cloud') {
    throw new Error('The user chose to use only their own computers. They can switch the cloud computer on in Karjak Live → My Computer.');
  }
  return selected;
}

/** What a screenshot from a bridge must look like before it is shown or sent on. */
const SCREEN_IMAGE = /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/;

/** A screen action as the bridge takes it, checked: the same for the AI and for the user's remote control. */
export function desktopCommand(args = {}) {
  const action = DESKTOP_ACTIONS.includes(args.action) ? args.action : null;
  if (!action) throw new Error(`Invalid desktop action. Use one of: ${DESKTOP_ACTIONS.join(', ')}.`);
  const cmd = { action, label: cleanString(args.target_label || '', 120) };
  const at = action === 'scroll' && args.x == null && args.y == null ? { x: 500, y: 500 } : args; // the middle of the screen
  if (DESKTOP_POINT_ACTIONS.includes(action)) {
    if (!Number.isFinite(Number(at.x)) || !Number.isFinite(Number(at.y))) {
      throw new Error('x and y (0-1000, from the latest screenshot) are required for this action.');
    }
    cmd.x = clampNorm(at.x);
    cmd.y = clampNorm(at.y);
  }
  if (action === 'scroll') {
    cmd.direction = args.direction === 'up' ? 'up' : 'down';
    cmd.amount = clampInt(args.amount, 1, 20, 5);
  }
  if (action === 'type') {
    // Free models sometimes name the field "text_by_user" or "text_to_type"; asking again costs half a minute.
    cmd.text = [args.text, ...Object.keys(args).filter((k) => k.startsWith('text_')).map((k) => args[k])].find((t) => t && typeof t === 'string') || '';
    if (!cmd.text) throw new Error('text is required for action=type.');
    if (cmd.text.length > 2000) throw new Error('Type at most 2,000 characters per action.');
  }
  if (action === 'key') {
    cmd.keys = cleanString(args.keys || args.text || '', 60);
    if (!cmd.keys) throw new Error('keys is required for action=key, e.g. "enter" or "ctrl+l".');
  }
  if (action === 'open') {
    cmd.target = cleanString(args.target || args.text || '', 500);
    if (!/^https?:\/\/\S+$/i.test(cmd.target) && !/^[\w .-]{1,80}$/.test(cmd.target)) {
      throw new Error('open accepts an http(s) URL or a plain app name (no paths or arguments).');
    }
  }
  if (action === 'wait') cmd.ms = clampInt(args.ms, 200, 10000, 1000);
  return cmd;
}

/**
 * What the user's remote control gets back: a whole picture, or the `parts` that changed since the one it has (`have`),
 * because the host allows 5 GB a month. Bridges that cannot name their pictures (older ones, and Macs) always send a
 * whole one, which is left out when the browser has it already.
 */
export function screenAnswer(result, have) {
  const size = { width: Number(result.width) || 0, height: Number(result.height) || 0 };
  if (Array.isArray(result.parts)) {
    const parts = result.parts.slice(0, 100).map((p) => ({ image: String(p?.image), x: clampInt(p?.x, 0, 10000, 0), y: clampInt(p?.y, 0, 10000, 0) }));
    // Without a tag the browser asks for a whole picture next time.
    return parts.every((p) => SCREEN_IMAGE.test(p.image)) ? { image: '', parts, tag: cleanString(result.tag, 60), ...size } : { image: '', parts: [], tag: '', ...size };
  }
  const image = SCREEN_IMAGE.test(result.image) ? result.image : '';
  const tag = cleanString(result.tag, 60) || crypto.createHash('sha1').update(image).digest('base64url');
  return { image: tag === have ? '' : image, parts: [], tag, ...size };
}

async function implDesktop(args, ctx) {
  if (ctx.unattended) throw new Error('Desktop control is off in unattended Autopilot runs: nobody is there to watch or stop it.');
  if (!picturesAllowed()) throw new Error(NO_PICTURES);
  // runId + fresh let the bridge tell "the user took over" apart from "a new run started" or "the user just approved".
  const cmd = { ...desktopCommand(args), runId: String(ctx.runId || ''), fresh: Boolean(ctx.userApproved) };
  ctx.userApproved = false;
  const { action, label } = cmd;

  const cloud = pickComputer(ctx.user, args.computer, args.device) === 'cloud';
  const device = cloud ? '' : await deviceId(ctx.user, args.device);
  const result = cloud
    ? await cloudCommand(ctx.user, cmd, { signal: ctx.signal, onStatus: (message) => ctx.emit?.({ type: 'status', message }) })
    : await sendDesktopCommand(device, cmd, { signal: ctx.signal });
  if (!result?.ok) throw new Error(cleanString(result?.error || 'The desktop action failed.', 300));
  const image = typeof result.image === 'string' && SCREEN_IMAGE.test(result.image) ? result.image : null;
  const width = clampInt(result.width, 1, 10000, 0);
  const height = clampInt(result.height, 1, 10000, 0);
  // The browser already has the cloud computer's live picture, so only the action is sent for that one.
  if (image) ctx.screenShown = true;
  if (image) ctx.emit?.({ type: 'desktop_frame', cloud, device, image: cloud ? '' : image, action, x: cmd.x, y: cmd.y, label, width, height });
  return {
    content: {
      ok: true,
      action,
      screenshot: image ? `${width}x${height}, attached below` : 'not returned',
      cursor: result.cursor || null,
      // Said again here because small models forget the same rule in their instructions.
      note: ctx.onPhone
        ? 'The user sees this screen on their PHONE, so that phone cannot scan a QR code shown on it. For a QR sign-in, tell them: press "Take control" above the screen and choose the other way in, such as "Log in with phone number".'
        : undefined,
    },
    display: { desktop: { action, label, x: cmd.x, y: cmd.y } },
    image,
  };
}

async function implWebInspectDom(args, ctx) {
  const raw = cleanString(args.url, 2000);
  if (!raw) throw new Error('A URL is required.');
  const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const { res, finalUrl } = await safeFetch(normalized, { signal: ctx.signal, timeoutMs: 16000 });
  if (!res.ok) throw new Error(`Page returned HTTP ${res.status}.`);
  const html = await readLimited(res, 1_800_000);
  const $ = cheerio.load(html);
  const title = cleanString($('title').first().text(), 180) || domainOf(finalUrl.toString());
  const headings = [];
  $('h1, h2, h3').slice(0, 16).each((_, el) => {
    const t = cleanString($(el).text(), 120);
    if (t) headings.push({ tag: el.tagName.toLowerCase(), text: t });
  });
  const buttons = [];
  $('button, [role="button"], input[type="submit"]').slice(0, 20).each((_, el) => {
    const text = cleanString($(el).text() || $(el).attr('aria-label') || $(el).attr('value') || '', 80);
    if (text) buttons.push({ text, id: $(el).attr('id') || '', type: $(el).attr('type') || '' });
  });
  const inputs = [];
  $('input:not([type="hidden"]), textarea, select').slice(0, 18).each((_, el) => {
    inputs.push({
      tag: el.tagName.toLowerCase(),
      type: $(el).attr('type') || '',
      name: $(el).attr('name') || '',
      placeholder: cleanString($(el).attr('placeholder') || $(el).attr('aria-label') || '', 80),
    });
  });
  const links = [];
  $('a[href]').slice(0, 20).each((_, el) => {
    const text = cleanString($(el).text(), 80);
    const href = $(el).attr('href') || '';
    if (text && href && !href.startsWith('javascript:')) {
      try {
        links.push({ text, href: new URL(href, finalUrl).toString() });
      } catch {
        /* skip malformed href */
      }
    }
  });
  return {
    content: { url: finalUrl.toString(), title, headings, buttons, inputs, links },
    display: { url: finalUrl.toString(), title, counts: { headings: headings.length, buttons: buttons.length, inputs: inputs.length, links: links.length } },
  };
}

function slugifyRoutine(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || `routine-${Date.now()}`;
}

async function implSaveRoutine(args, ctx) {
  const name = cleanString(args.name, 80);
  const prompt = cleanString(args.prompt, 3800);
  if (!name || !prompt) throw new Error('Routine name and prompt are required.');
  const slug = slugifyRoutine(name);
  const mode = ['chat', 'agent', 'research', 'create', 'guide', 'act'].includes(args.mode) ? args.mode : 'act';
  const doc = await Routine.findOneAndUpdate(
    { userId: ctx.user._id, slug },
    {
      $set: {
        name,
        slug,
        prompt,
        description: cleanString(args.description || '', 240),
        mode,
      },
    },
    { upsert: true, new: true },
  );
  return { content: { ok: true, routine: doc.toPublic() }, display: { routine: doc.toPublic() } };
}

async function implListRoutines(args, ctx) {
  const docs = await Routine.find({ userId: ctx.user._id }).sort({ updatedAt: -1 }).limit(30);
  return { content: { routines: docs.map((d) => d.toPublic()) }, display: { count: docs.length } };
}

async function implDeleteRoutine(args, ctx) {
  const key = cleanString(args.id, 80);
  if (!key) throw new Error('Routine id or slug is required.');
  const filter = /^[a-f\d]{24}$/i.test(key) ? { _id: key, userId: ctx.user._id } : { slug: key.toLowerCase(), userId: ctx.user._id };
  const doc = await Routine.findOneAndDelete(filter);
  if (!doc) throw new Error('Routine not found.');
  return { content: { ok: true, deleted: doc.name }, display: { deleted: doc.name } };
}

/* ------------------------------------------------------------------ */
/* Executor                                                            */
/* ------------------------------------------------------------------ */

const IMPLEMENTATIONS = {
  web_search: implWebSearch,
  read_url: implReadUrl,
  run_javascript: implRunJavascript,
  create_artifact: implCreateArtifact,
  list_artifacts: implListArtifacts,
  read_artifact: implReadArtifact,
  update_artifact: implUpdateArtifact,
  delete_artifact: implDeleteArtifact,
  save_memory: implSaveMemory,
  search_memories: implSearchMemories,
  delete_memory: implDeleteMemory,
  create_schedule: implCreateSchedule,
  list_schedules: implListSchedules,
  delete_schedule: implDeleteSchedule,
  send_email: implSendEmail,
  annotate_screen: implAnnotateScreen,
  clear_annotations: implClearAnnotations,
  karjak_cursor_action: implKarjakCursorAction,
  desktop: implDesktop,
  files: implFiles,
  web_inspect_dom: implWebInspectDom,
  save_routine: implSaveRoutine,
  list_routines: implListRoutines,
  delete_routine: implDeleteRoutine,
};

export async function executeTool(name, rawArgs, ctx) {
  const impl = IMPLEMENTATIONS[name];
  if (!impl) {
    return {
      content: JSON.stringify({ error: `Unknown tool: ${name}` }),
      display: { error: `Unknown tool: ${name}` },
      isError: true,
    };
  }
  if (!isToolAllowed(ctx.mode, name)) {
    return {
      content: JSON.stringify({ error: `Tool "${name}" is not available in ${ctx.mode} mode.` }),
      display: { error: 'Tool not available in this mode' },
      isError: true,
    };
  }
  let args = rawArgs;
  if (typeof rawArgs === 'string') {
    try {
      args = rawArgs.trim() ? JSON.parse(rawArgs) : {};
    } catch {
      return {
        content: JSON.stringify({ error: 'The tool arguments were not valid JSON. Please retry with valid JSON.' }),
        display: { error: 'Invalid tool arguments' },
        isError: true,
      };
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};

  try {
    const result = await impl(args, ctx);
    const serialized = JSON.stringify(result.content);
    return {
      content: serialized.length > MAX_TOOL_RESULT ? `${serialized.slice(0, MAX_TOOL_RESULT)}…[truncated]` : serialized,
      display: result.display || {},
      isError: Boolean(result.isError),
      image: result.image || null,
    };
  } catch (err) {
    if (err?.name === 'AbortError' || ctx.signal?.aborted) throw err;
    const message = err?.message || 'The tool could not complete.';
    return {
      content: JSON.stringify({ error: message }),
      display: { error: message.slice(0, 300) },
      isError: true,
    };
  }
}

export const TOOL_LABELS = {
  web_search: 'Web search',
  read_url: 'Read page',
  run_javascript: 'Code sandbox',
  create_artifact: 'Create artifact',
  list_artifacts: 'List artifacts',
  read_artifact: 'Read artifact',
  update_artifact: 'Update artifact',
  delete_artifact: 'Delete artifact',
  save_memory: 'Save memory',
  search_memories: 'Search memories',
  delete_memory: 'Delete memory',
  create_schedule: 'Create automation',
  list_schedules: 'List automations',
  delete_schedule: 'Delete automation',
  send_email: 'Send email',
  annotate_screen: 'Screen overlay',
  clear_annotations: 'Clear overlays',
  karjak_cursor_action: 'AI cursor action',
  desktop: 'Desktop control',
  files: 'Files on your computer',
  web_inspect_dom: 'Inspect webpage DOM',
  save_routine: 'Save routine',
  list_routines: 'List routines',
  delete_routine: 'Delete routine',
};
