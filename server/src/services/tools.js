import crypto from 'node:crypto';
import { DateTime } from 'luxon';
import { Artifact } from '../models/Artifact.js';
import { Memory } from '../models/Memory.js';
import { prepareEngramFields, pruneSynapsesTo, stimulateMemoryNetwork, wireMemoryDoc } from './brainMemory.js';
import { Schedule } from '../models/Schedule.js';
import { Routine } from '../models/Routine.js';
import { sendMail } from './mailer.js';
import { cloudCommand } from './cloudComputer.js';
import { computerMode, deviceId, listDevices } from './computers.js';
import { effectiveLocation, fetchWeather, geocodePlace } from './location.js';
import { isDocument, MAX_DOCUMENT, readDocument } from './docText.js';
import { readHtml } from './pageText.js';
import { implFindPapers } from './papers.js';
import { implFiles } from './pcFiles.js';
import { deniedShellReason, desktopKeysOf, desktopTextOf, requestApproval } from './safetyGate.js';
import { sendDesktopCommand } from './desktopBridge.js';
import { implWebSearch, readElsewhere } from './search.js';
import { implIdentifySong } from './songs.js';
import { NO_PICTURES, picturesAllowed } from './traffic.js';
import { implPlayVideo } from './videos.js';
import { implFindFile } from './webFiles.js';
import { runInThread } from '../utils/thread.js';
import { computeNextRun, normalizeTimezone, parseTime, describeSchedule } from '../utils/scheduleUtils.js';
import { truncate, clampInt, cleanString, escapeRegex } from '../utils/validate.js';
import { domainOf, readBytes, readLimited, safeFetch, workingUrl } from '../utils/web.js';

const MAX_TOOL_RESULT = 60_000;
const READ_CHARS = 50_000; // the most text one tool hands to the AI

/* ------------------------------------------------------------------ */
/* Tool schemas                                                        */
/* ------------------------------------------------------------------ */

const webSearchSchema = {
  type: 'object',
  properties: {
    query: { type: 'string', description: 'What to look for, in a few plain words.' },
    site: { type: 'string', description: 'Only results from this website, e.g. "ncert.nic.in".' },
    since: { type: 'string', description: 'Only pages published after this date (YYYY-MM-DD). For news.' },
    max_results: { type: 'integer', description: 'How many results to return (1-10). Default 6.' },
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
      'Search the live web. Returns the best pages with title, address and the part of the text that fits. Use it for official websites and any other link the user wants, current events, prices, people, companies, products and facts you are unsure about. One or two good searches are enough. Open a page with read_url only when its text here does not answer the question. For research papers, files and videos there are better tools: find_papers, find_file, play_video.',
    parameters: webSearchSchema,
  },
  read_url: {
    description:
      'Read the text of a public web page, or of a PDF, Word, PowerPoint or Excel file at a web address. Use after web_search to verify facts, read articles, documentation or reports, and gather details for citations.',
    parameters: readUrlSchema,
  },
  find_papers: {
    description:
      'Find research papers (journal and conference articles) from the big publishers: IEEE, ScienceDirect/Elsevier, Springer, Nature, Wiley, Taylor & Francis and others. Returns the most used papers of the asked years with checked links to the publisher, citations, free PDFs and a short summary. Always use this, never web_search, for papers, studies, journals or literature. One call gives the whole list.',
    parameters: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Only the subject in English, 2-6 words, e.g. "sustainable development goals". No years, no "top", no "papers".' },
        count: { type: 'integer', description: 'Exactly as many papers as the user asks for, in any language: 10 for "8-10 papers", 5 for "৫টা পেপার" or "paanch papers". 10 when they name no number. At most 20.' },
        from_year: { type: 'integer', description: 'First year of publication. Left out: the last 3 years.' },
        to_year: { type: 'integer', description: 'Last year of publication. Left out: this year.' },
        sites: { type: 'array', items: { type: 'string' }, description: 'The publishers or sites the user named, e.g. ["ieee", "sciencedirect", "scopus"]. Left out: all big publishers.' },
        free_pdf: { type: 'boolean', description: 'true: only papers that everybody can read for free.' },
      },
      required: ['topic', 'count'],
    },
  },
  find_file: {
    description:
      'Find a document on the web and give it to the user to download: PDF, PowerPoint, Word or Excel. Looks for the file itself, checks that it is there and shows a download button. Use it for every wish for a PDF, PPT, slides, book, form, syllabus, question paper, notes or report to download. With `url` it takes the files from that one page.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What the file is about, in a few exact words, e.g. "NCERT class 10 science chapter 1".' },
        type: { type: 'string', enum: ['pdf', 'ppt', 'word', 'excel', 'any'], description: 'The kind of file. Default any.' },
        site: { type: 'string', description: 'Only files from this website, e.g. "ncert.nic.in". For official documents.' },
        url: { type: 'string', description: 'The address of a file, or of a page that links to it.' },
      },
      required: ['query'],
    },
  },
  play_video: {
    description:
      'Find a song, film clip, lesson or any other video on YouTube and show it to the user ready to play, with a button that opens it in the YouTube app of their phone. Use it whenever the user wants to play, watch or listen to something, on any device. Never send them to a search page.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Name of the song or video, with singer, film or channel if known, e.g. "Kesariya Arijit Singh".' } },
      required: ['query'],
    },
  },
  identify_song: {
    description:
      'Identify the exact original song name, singer, album/film, and verified YouTube link from a sung, hummed, or quoted lyric line (in English, Bengali, Hindi, Punjabi, Tamil, Telugu, or any language). ALWAYS call this instead of guessing a song title from memory whenever the user gives a line or lyrics of a song.',
    parameters: {
      type: 'object',
      properties: {
        lyrics: { type: 'string', description: 'The exact line or words the user sang or quoted from the song.' },
        artist_hint: { type: 'string', description: 'Optional singer, band, or film hint if the user mentioned one.' },
        language: { type: 'string', description: 'Optional language hint: en, hi, bn, pa, ta, te.' },
      },
      required: ['lyrics'],
    },
  },
  get_weather: {
    description:
      'Get the exact current local time, live weather conditions, and multi-day forecast (up to 7 days). Omit `place` to use the user\'s live GPS/device location automatically; pass `place` (city or region name) only when asking about another location.',
    parameters: {
      type: 'object',
      properties: {
        place: { type: 'string', description: 'Optional city/region name (e.g. "Kolkata" or "Tokyo"). Leave empty for the user\'s current location.' },
        days: { type: 'integer', description: 'Number of forecast days (1-7). Default 3.' },
      },
    },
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
      'Operate or inspect the screen of the user\'s own real computer or of their private cloud computer (the system prompt says which are there): screenshot, controls (list visible UI elements and their current state such as slider % or switch on/off), find_ui (search the active window by exact text/name and get exact 0-1000 coordinates, e.g. finding an app row in Control Panel or Settings), installed_apps (read-only list/search of installed Windows programs from Control Panel & Store so you NEVER guess an app name before uninstalling), setting (read or change a native OS setting directly — prefer the `device_control` tool for volume, mute, brightness, dark mode, Wi-Fi, Bluetooth, battery, media, Settings pages, or lock), click, double_click, right_click, move, drag, scroll, type text, press a key combo, open an app or URL, or wait. Every acting step returns a fresh screenshot and UIA `hits` showing what the click/drag actually landed on and whether its state changed. Coordinates are normalized 0-1000. Set risk_level="sensitive" before sending, posting, submitting, purchasing, deleting, or uninstalling.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['screenshot', 'controls', 'find_ui', 'installed_apps', 'setting', 'clear_marks', 'click', 'double_click', 'right_click', 'move', 'drag', 'scroll', 'type', 'key', 'open', 'monitor', 'wait'],
        },
        setting: { type: 'string', enum: ['volume', 'mute', 'brightness', 'dark_mode', 'wifi', 'bluetooth', 'battery', 'media', 'page', 'lock'], description: 'For action=setting: the native OS setting to read or change.' },
        value: { type: ['number', 'string'], description: 'For action=setting: 0-100 for volume/brightness, "on"/"off"/"toggle" for mute/dark_mode/wifi/bluetooth, "play_pause"/"next"/"previous" for media, a Settings page name for page, or "on" for lock. Omit to read only.' },
        change: { type: 'number', description: 'For action=setting (volume or brightness): relative step in percentage points, e.g. +15 or -20.' },
        query: { type: 'string', description: 'For action=find_ui or action=installed_apps: exact or partial UI element or app name to locate (e.g. "grok bot", "Uninstall").' },
        computer: { type: 'string', enum: ['own', 'cloud'], description: 'own = one of the user\'s real computers or phones, cloud = their cloud computer. Left out: the one the user selected.' },
        device: { type: 'string', description: 'With computer "own": the name of the connected computer or phone to use. Left out: the selected one.' },
        x: { type: 'number', description: 'Normalized X (0-1000) for click/move/drag/scroll.' },
        y: { type: 'number', description: 'Normalized Y (0-1000) for click/move/drag/scroll.' },
        to_x: { type: 'number', description: 'For action=drag: where to let go, X (0-1000).' },
        to_y: { type: 'number', description: 'For action=drag: where to let go, Y (0-1000).' },
        text: { type: 'string', description: 'Text to type (action=type).' },
        keys: { type: 'string', description: 'Key combo for action=key, e.g. "enter", "ctrl+l", "alt+tab", "win+d".' },
        target: { type: 'string', description: 'For action=open: an http(s) URL or a plain app name such as "notepad" or "msedge" (cloud computer: "browser", "files", "editor", "terminal").' },
        direction: { type: 'string', enum: ['up', 'down'], description: 'Scroll direction.' },
        amount: { type: 'integer', description: 'Scroll notches (1-20, default 5). For action=monitor: which screen of a computer with several, 1 is the main one.' },
        ms: { type: 'integer', description: 'For action=wait: milliseconds (200-10000).' },
        target_label: { type: 'string', description: 'Short description of what you are acting on, shown to the user.' },
        risk_level: { type: 'string', enum: ['safe', 'sensitive'] },
      },
      required: ['action'],
    },
  },
  ask_sign_in: {
    description:
      'Let the user do the one part only they may do on a website: sign in or sign up, type a one-time code, pass a "not a robot" check, or pay. It opens the page, asks them, and waits until they are done; then you go on with the work by yourself. Use it whenever an order needs an account of the user and the website asks for a sign-in, instead of saying that you cannot log in.',
    parameters: {
      type: 'object',
      properties: {
        site: { type: 'string', description: 'Name of the website, e.g. "IRCTC".' },
        url: { type: 'string', description: 'The https address of the page the work goes on with after the sign-in, e.g. "https://mail.google.com". It asks for the sign-in by itself.' },
        step: { type: 'string', enum: ['sign_in', 'code', 'robot_check', 'payment'], description: 'What the user has to do there. Left out: sign_in.' },
        computer: { type: 'string', enum: ['own', 'cloud'], description: 'The same as for `desktop`: where you do the work.' },
        device: { type: 'string', description: 'The same as for `desktop`.' },
      },
      required: ['site', 'url'],
    },
  },
  files: {
    description:
      'Work with files and folders on the user\'s OWN connected computer (never the cloud one): find by name, list a folder, open, move or rename, delete to the Recycle Bin, or save a document from the web in its Downloads folder. Exact and fast, so use it instead of clicking through a file manager. The app itself asks the user, with the exact path, before anything is opened, moved, deleted or saved, so do not ask first yourself. Never guess a path: find it first. When several things fit, ask which one is meant before changing any.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['find', 'list', 'open', 'move', 'delete', 'download'] },
        device: { type: 'string', description: 'Name of the connected computer to use. Left out: the selected one.' },
        query: { type: 'string', description: 'For action=find: one or two words from the name, e.g. "fifa 27". Not the words "file" or "folder".' },
        path: { type: 'string', description: 'Full path, e.g. "D:\\Games\\old.zip". For find: the drive or folder to search, e.g. "D:\\" (left out: all drives).' },
        to: { type: 'string', description: 'For action=move: the new full path, including the name.' },
        url: { type: 'string', description: 'For action=download: the link of the document, from find_file or find_papers.' },
      },
      required: ['action'],
    },
  },
  device_control: {
    description:
      'Directly read or change native OS settings on the user\'s connected computer or Android phone WITHOUT touching the mouse or screen, and immediately verify the real before → after OS state. ALWAYS use this (NEVER drag sliders or click taskbar icons!) for volume/sound, mute/unmute, screen brightness, dark mode, Wi-Fi, Bluetooth, battery level, media playback (play/pause, next, previous), opening a system Settings page, or locking the device. Omit `value` and `change` to read the current state.',
    parameters: {
      type: 'object',
      properties: {
        setting: {
          type: 'string',
          enum: ['volume', 'mute', 'brightness', 'dark_mode', 'wifi', 'bluetooth', 'battery', 'media', 'page', 'lock'],
          description: 'Which device setting to read or change.',
        },
        value: {
          type: ['number', 'string'],
          description: 'Target value: 0-100 for volume/brightness (e.g. 100 for full/max, 0 for zero), "on"/"off"/"toggle" for mute/dark_mode/wifi/bluetooth, "play_pause"/"next"/"previous" for media, a Settings page slug (wifi, bluetooth, sound, display, battery, apps, update, etc.) for page, or "on" for lock. Leave out to read only.',
        },
        change: {
          type: 'number',
          description: 'Relative change for volume or brightness in percentage points (e.g. 15 to raise, -15 to lower).',
        },
        device: { type: 'string', description: 'Optional name of the connected device if not the selected one.' },
      },
      required: ['setting'],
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

const EVERYWHERE = ['web_search', 'find_papers', 'find_file', 'play_video', 'identify_song', 'get_weather', 'ask_sign_in'];
const MODE_TOOLS = {
  chat: [...EVERYWHERE, 'read_url', 'run_javascript', 'save_memory', 'search_memories'],
  agent: Object.keys(TOOL_SPECS),
  guide: [
    'annotate_screen',
    'clear_annotations',
    'web_inspect_dom',
    ...EVERYWHERE,
    'read_url',
    'run_javascript',
    'save_memory',
    'search_memories',
    'list_routines',
  ],
  act: Object.keys(TOOL_SPECS),
  research: [
    ...EVERYWHERE,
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
    ...EVERYWHERE,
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
/* URL reader                                                          */
/* ------------------------------------------------------------------ */

const noText = () => Object.assign(new Error('That URL is not a readable text or HTML page.'), { final: true });

async function readPage(address, maxChars, { user, signal }) {
  const { res, finalUrl } = await safeFetch(address, { signal, timeoutMs: 18000, maxRedirects: 5 });
  const url = finalUrl.toString();
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    const blocked = res.status === 403 || res.status === 429;
    throw Object.assign(new Error(`The page returned HTTP ${res.status}${blocked ? ' (it may block automated readers)' : ''}.`), { final: res.status === 404 || res.status === 410 });
  }
  const type = (res.headers.get('content-type') || '').toLowerCase();
  if (/image\/|video\/|audio\//.test(type)) {
    await res.body?.cancel().catch(() => {});
    throw noText();
  }
  const bytes = await readBytes(res, /html|json|text\//.test(type) ? 2_000_000 : MAX_DOCUMENT);
  if (isDocument(bytes, type)) {
    const { text, pages, unit } = await readDocument(bytes, { maxChars, user: user?._id, signal });
    const name = decodeURIComponent(finalUrl.pathname.split('/').pop()) || domainOf(url);
    return { url, title: name, description: pages ? `A document with ${pages} ${unit}${pages === 1 ? '' : 's'}.` : '', text };
  }
  if (bytes.subarray(0, 4000).includes(0)) throw noText();
  const body = bytes.toString('utf8');
  if (type.includes('html') || /^\s*<(!doctype|html)/i.test(body)) return { url, ...(await readHtml('readable', body, { user: user?._id, signal })) };
  const title = type.includes('json') ? finalUrl.pathname.split('/').filter(Boolean).pop() || 'JSON' : finalUrl.hostname;
  return { url, title, text: body.replace(/\n{3,}/g, '\n\n') };
}

async function implReadUrl(args, ctx) {
  const raw = cleanString(args.url, 2000);
  if (!raw) throw new Error('A URL is required.');
  let normalized = raw;
  if (!/^https?:\/\//i.test(normalized)) normalized = `https://${normalized}`;
  const maxChars = clampInt(args.max_chars, 1000, READ_CHARS, 12_000);

  let page;
  try {
    page = await readPage(normalized, maxChars, ctx);
  } catch (err) {
    if (ctx.signal?.aborted || err.final) throw err;
    // Many websites answer only a browser. Another reader may still get the text.
    page = await readElsewhere(normalized, ctx.signal).catch(() => null);
    if (!page) throw err;
  }
  const { title = '', description = '' } = page;
  const address = page.url || normalized;
  const text = page.text.trim();
  if (!text) throw new Error('No readable text was found on that page.');
  const truncated = text.length > maxChars;
  return {
    content: {
      url: address,
      title,
      description,
      text: truncated ? `${text.slice(0, maxChars)}\n\n[Content truncated]` : text,
      chars: text.length,
      truncated,
    },
    display: {
      url: address,
      title: title || domainOf(address),
      source: domainOf(address),
      chars: Math.min(text.length, maxChars),
      truncated,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Isolated JavaScript sandbox                                         */
/* ------------------------------------------------------------------ */

const runSandboxedJs = (code, { user, signal }) =>
  runInThread(new URL('./sandboxWorker.js', import.meta.url), code, {
    user: user?._id,
    signal,
    ms: 15_000, // a program stops itself after 4 seconds; this ends the ones that cannot
    memoryMb: 128,
    tooLong: { error: 'Execution timed out. Check for infinite loops.', logs: [] },
  });

async function implRunJavascript(args, ctx) {
  const code = String(args.code || '');
  if (!code.trim()) throw new Error('No code provided.');
  if (code.length > 60_000) throw new Error('Code is too long (max 60,000 characters).');
  const out = await runSandboxedJs(code, ctx);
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
  if (ctx.unattended) throw new Error('Deleting is off in unattended Autopilot runs: nobody is there to approve it.');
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
  const category = cleanCategory(args.category);
  const engram = prepareEngramFields(content, category);
  const doc = await Memory.create({
    userId: ctx.user._id,
    content,
    category,
    sourceConversationId: ctx.conversationId || null,
    source: 'agent',
    ...engram,
  });
  await wireMemoryDoc(ctx.user._id, doc);
  const refreshed = (await Memory.findOne({ _id: doc._id, userId: ctx.user._id }).catch(() => null)) || doc;
  return { content: { ok: true, memory: refreshed.toPublic() }, display: { saved: refreshed.toPublic() } };
}

async function implSearchMemories(args, ctx) {
  const q = cleanString(args.query, 160);
  const all = await Memory.find({ userId: ctx.user._id }).sort({ updatedAt: -1 }).limit(100);
  if (!q) {
    const latest = all.slice(0, 12);
    return { content: { memories: latest.map((d) => d.toPublic()) }, display: { count: latest.length } };
  }
  const network = stimulateMemoryNetwork(q, all, { mode: ctx.mode || 'agent', limit: 12 });
  return {
    content: {
      memories: network.ranked.map((d) => (typeof d.toPublic === 'function' ? d.toPublic() : d)),
      hemispheres: {
        left: network.left.length,
        right: network.right.length,
        bilateral: network.bilateral.length,
        callosalBridges: network.callosalBridges.map((b) => `${b.fromHemisphere} ↔ ${b.toHemisphere}: ${b.toContent.slice(0, 80)}`),
      },
    },
    display: { count: network.ranked.length },
  };
}

async function implDeleteMemory(args, ctx) {
  if (ctx.unattended) throw new Error('Deleting is off in unattended Autopilot runs: nobody is there to approve it.');
  if (!/^[a-f\d]{24}$/i.test(String(args.id || ''))) throw new Error('Invalid memory id.');
  const res = await Memory.deleteOne({ _id: args.id, userId: ctx.user._id });
  if (!res.deletedCount) throw new Error('Memory not found.');
  await pruneSynapsesTo(ctx.user._id, args.id);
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
  const time = cleanString(args.time, 50) || '09:00';
  if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('time must use 24-hour HH:mm format, e.g. 08:30.');
  let runAt = null;
  if (type === 'once') {
    if (!args.run_at) throw new Error('run_at is required for a one-time schedule.');
    const parsed = DateTime.fromISO(args.run_at, { zone: timezone });
    if (!parsed.isValid) throw new Error('run_at is not a valid ISO date.');
    runAt = parsed.toUTC().toJSDate();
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

  const existingCount = await Schedule.countDocuments({ userId: ctx.user._id });
  if (existingCount >= 25) throw new Error('You have reached the limit of 25 schedules. Delete an old schedule first.');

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
  if (ctx.unattended) throw new Error('Deleting is off in unattended Autopilot runs: nobody is there to approve it.');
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

/** What an AI wants to draw on a screen, checked: at most 8 marks with coordinates from 0 to 1000. */
export function screenMarks(list) {
  return (Array.isArray(list) ? list.slice(0, 8) : []).map((a, idx) => {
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
}

async function implAnnotateScreen(args, ctx) {
  const annotations = screenMarks(args.annotations);
  if (!annotations.length) throw new Error('Provide at least one annotation.');
  if (ctx.noStage && !ctx.screenShown) {
    throw new Error('There is no screen in this chat to mark yet, so the user would see nothing. Take a `desktop` screenshot first: its screen then appears in the chat, with your marks on it.');
  }
  const clearPrevious = args.clear_previous !== false;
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
  if (ctx.unattended) throw new Error('Stage cursor actions are off in unattended Autopilot runs.');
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

const DESKTOP_POINT_ACTIONS = ['click', 'double_click', 'right_click', 'move', 'drag', 'scroll'];
const DESKTOP_ACTIONS = ['screenshot', 'controls', 'find_ui', 'installed_apps', 'setting', 'clear_marks', ...DESKTOP_POINT_ACTIONS, 'type', 'key', 'open', 'monitor', 'wait'];
export const DEVICE_SETTINGS = ['volume', 'mute', 'brightness', 'dark_mode', 'wifi', 'bluetooth', 'battery', 'media', 'page', 'lock'];
const SETTING_ALIASES = {
  sound: 'volume', audio: 'volume', speaker: 'volume', speakers: 'volume', loudness: 'volume',
  silent: 'mute', silence: 'mute', unmute: 'mute',
  screen_brightness: 'brightness', display_brightness: 'brightness',
  dark: 'dark_mode', darkmode: 'dark_mode', theme: 'dark_mode', light_mode: 'dark_mode',
  'wi-fi': 'wifi', wireless: 'wifi', bt: 'bluetooth',
  power: 'battery', charge: 'battery',
  music: 'media', playback: 'media', track: 'media',
  settings: 'page', settings_page: 'page',
  lock_screen: 'lock',
};

/** Normalizes and validates one native device-setting command at the server boundary. */
export function settingCommand(args = {}) {
  const rawName = cleanString(args.setting || args.name || '', 32).toLowerCase().replace(/\s+/g, '_');
  const setting = DEVICE_SETTINGS.includes(rawName) ? rawName : SETTING_ALIASES[rawName] || '';
  if (!setting) throw new Error(`Unknown device setting "${rawName || ''}". Choose one of: ${DEVICE_SETTINGS.join(', ')}.`);
  const cmd = { setting };

  if (args.change !== undefined && args.change !== null && args.change !== '') {
    if (setting !== 'volume' && setting !== 'brightness') {
      throw new Error(`Relative change is only supported for volume and brightness, not "${setting}".`);
    }
    const delta = Math.round(Number(String(args.change).replace(/%/g, '').trim()));
    if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 100) {
      throw new Error('change must be a non-zero number between -100 and 100.');
    }
    cmd.change = delta;
    return cmd;
  }

  let rawVal = args.value;
  if (rawName === 'unmute' && rawVal === undefined) rawVal = 'off';
  if (rawName === 'light_mode' && rawVal === undefined) rawVal = 'off';
  if (rawVal === undefined || rawVal === null || rawVal === '') {
    if (setting === 'lock') cmd.value = 'on';
    else if (setting === 'media') throw new Error('For media, pass value: "play_pause", "next", or "previous".');
    else if (setting === 'page') throw new Error('For page, pass value such as "wifi", "bluetooth", "sound", "display", "battery", or "apps".');
    return cmd;
  }

  if (setting === 'volume' || setting === 'brightness') {
    const s = String(rawVal).trim().toLowerCase();
    let n;
    if (/^(?:max|full|fully|highest|all\s+the\s+way|maximum)$/.test(s)) n = 100;
    else if (/^(?:min|minimum|zero|lowest|off)$/.test(s)) n = 0;
    else if (/^(?:half|mid|medium)$/.test(s)) n = 50;
    else n = Math.round(Number(s.replace(/%/g, '').trim()));
    if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error(`${setting} value must be a number from 0 to 100.`);
    cmd.value = n;
  } else if (['mute', 'dark_mode', 'wifi', 'bluetooth'].includes(setting)) {
    const s = String(rawVal).trim().toLowerCase();
    if (['on', 'true', 'yes', 'enable', 'enabled', '1', 'mute', 'dark'].includes(s)) cmd.value = 'on';
    else if (['off', 'false', 'no', 'disable', 'disabled', '0', 'unmute', 'light'].includes(s)) cmd.value = 'off';
    else if (s === 'toggle') cmd.value = 'toggle';
    else throw new Error(`${setting} value must be "on", "off", or "toggle".`);
  } else if (setting === 'media') {
    const s = String(rawVal).trim().toLowerCase().replace(/[\s-]+/g, '_');
    const map = { play: 'play_pause', pause: 'play_pause', resume: 'play_pause', play_pause: 'play_pause', toggle: 'play_pause', next: 'next', skip: 'next', forward: 'next', prev: 'previous', previous: 'previous', back: 'previous' };
    if (!map[s]) throw new Error('media value must be "play_pause", "next", or "previous".');
    cmd.value = map[s];
  } else if (setting === 'page') {
    const s = cleanString(rawVal, 32).toLowerCase().replace(/[\s-]+/g, '_');
    if (!/^[a-z_]{2,32}$/.test(s)) throw new Error('page must be a plain settings page name like "wifi", "sound", "display", or "bluetooth".');
    cmd.value = s;
  } else if (setting === 'lock') {
    cmd.value = 'on';
  } else if (setting === 'battery') {
    throw new Error('battery can only be read (leave value empty).');
  }
  return cmd;
}

/** Formats verified device setting measurements into a concise, unambiguous factual summary. */
export function describeMeasuredSettings(list) {
  if (!Array.isArray(list) || !list.length) return '';
  return list
    .map((s) => {
      const unit = s.setting === 'volume' || s.setting === 'brightness' ? '%' : '';
      if (s.before === undefined && s.now !== undefined) return `${s.setting} is ${s.now}${unit}`;
      if (s.now === undefined && s.wanted !== undefined) return `${s.setting}: sent ${s.wanted}`;
      const status = s.reached === false ? `NOT REACHED (wanted ${s.wanted}${unit}, stayed at ${s.now}${unit})` : 'verified';
      return `${s.setting}: ${s.before}${unit} -> ${s.now}${unit} (${status})${s.note ? ` — ${s.note}` : ''}`;
    })
    .join('; ');
}

/** Formats UIA hit records so the model knows what a click/drag actually hit and whether it moved. */
export function describeHits(hits) {
  if (!Array.isArray(hits) || !hits.length) return '';
  return hits
    .map((h) => {
      const target = `${h.role || 'Control'}${h.name ? ` "${h.name}"` : ''}`;
      if (h.before !== undefined && h.now !== undefined) {
        return h.before === h.now
          ? `step ${h.step} landed on ${target}, state UNCHANGED at ${h.now}`
          : `step ${h.step} landed on ${target}, changed ${h.before} -> ${h.now}`;
      }
      if (h.now !== undefined) return `step ${h.step} landed on ${target} (${h.now})`;
      return `step ${h.step} landed on ${target}`;
    })
    .join('; ');
}

/** Which computer an action is for: the one the AI was asked about, or the one the user selected. */
export function pickComputer(user, wanted, device) {
  const selected = computerMode(user);
  if (wanted === 'own' || (device && wanted !== 'cloud')) return 'physical';
  if (wanted === 'cloud' && selected !== 'cloud') {
    throw new Error('The user chose to use only their own computers. They can switch the cloud computer on in Karjak Live → My Computer.');
  }
  return selected;
}

/** What a screenshot from a bridge must look like before it is shown or sent on. */
export const SCREEN_IMAGE = /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/;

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
  if (action === 'drag') {
    if (!Number.isFinite(Number(args.to_x)) || !Number.isFinite(Number(args.to_y))) throw new Error('to_x and to_y (0-1000) are required for action=drag.');
    cmd.toX = clampNorm(args.to_x);
    cmd.toY = clampNorm(args.to_y);
  }
  if (action === 'monitor') cmd.monitor = clampInt(args.amount, 1, 9, 1);
  if (action === 'scroll') {
    cmd.direction = args.direction === 'up' ? 'up' : 'down';
    cmd.amount = clampInt(args.amount, 1, 20, 5);
  }
  if (action === 'type') {
    // Free models sometimes name the field "text_by_user" or "text_to_type"; asking again costs half a minute.
    cmd.text = desktopTextOf(args);
    if (!cmd.text) throw new Error('text is required for action=type.');
    if (cmd.text.length > 2000) throw new Error('Type at most 2,000 characters per action.');
    const denied = deniedShellReason('type', cmd.text);
    if (denied) throw new Error(denied);
  }
  if (action === 'key') {
    cmd.keys = cleanString(desktopKeysOf(args), 60);
    if (!cmd.keys) throw new Error('keys is required for action=key, e.g. "enter" or "ctrl+l".');
  }
  if (action === 'open') {
    cmd.target = cleanString(args.target || args.text || '', 500);
    // "isro.gov.in" is a website, "notepad.exe" is a program
    if (/^(?:[\w-]+\.)+[a-z]{2,}(?:[/?#]\S*)?$/i.test(cmd.target) && !/\.(exe|msc|lnk|bat|cmd|app)$/i.test(cmd.target)) cmd.target = `https://${cmd.target}`;
    if (!/^https?:\/\/\S+$/i.test(cmd.target) && !/^[\w .-]{1,80}$/.test(cmd.target)) {
      throw new Error('open accepts an http(s) URL or a plain app name (no paths or arguments).');
    }
  }
  if (action === 'find_ui' || action === 'installed_apps') {
    cmd.query = cleanString(args.query || args.text || args.target_label || '', 120);
    if (action === 'find_ui' && !cmd.query) throw new Error('query is required for action=find_ui (e.g. an app name or button text).');
  }
  if (action === 'setting') {
    Object.assign(cmd, settingCommand(args));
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
  const cmd = { ...desktopCommand(args), pace: ctx.user.prefs?.actionSpeed, runId: String(ctx.runId || ''), fresh: Boolean(ctx.userApproved) };
  ctx.userApproved = false;
  if (cmd.action === 'open') cmd.target = await workingUrl(cmd.target);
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
  if (action === 'open') ctx.openSite = domainOf(cmd.target);
  if (result.frontmostApp) ctx.frontmostApp = cleanString(result.frontmostApp, 80);
  // The browser already has the cloud computer's live picture, so only the action is sent for that one.
  if (image) ctx.screenShown = true;
  if (image) ctx.emit?.({ type: 'desktop_frame', cloud, device, image: cloud ? '' : image, action, x: cmd.x, y: cmd.y, label, width, height });
  const settings = Array.isArray(result.settings) ? result.settings.slice(0, 10) : null;
  const hits = Array.isArray(result.hits) ? result.hits.slice(0, 10) : null;
  const unreached = settings?.find((s) => s.reached === false);
  const unchangedHit = hits?.find((h) => h.before !== undefined && h.now !== undefined && h.before === h.now);
  const notes = [];
  if (unreached) {
    notes.push(`VERIFICATION FAILED: ${describeMeasuredSettings(settings)}. Do NOT claim this succeeded and do NOT blindly click random screen pixels; tell the user honestly what happened.`);
  }
  if (unchangedHit) {
    notes.push(`GROUNDING CHECK: ${describeHits(hits)}. That control did NOT change — do NOT claim it worked. Use \`device_control\` for OS settings (volume/brightness/mute/Wi-Fi/Bluetooth/dark mode) or inspect \`controls\` before trying a different action.`);
  }
  if (ctx.onPhone) {
    notes.push('The user sees this screen on their PHONE, so that phone cannot scan a QR code shown on it. For a QR sign-in, tell them: press "Take control" above the screen and choose the other way in, such as "Log in with phone number".');
  }
  return {
    content: {
      ok: true,
      action,
      screenshot: image ? `${width}x${height}, attached below` : 'not returned',
      cursor: result.cursor || null,
      ...(result.frontmostApp ? { frontmostApp: cleanString(result.frontmostApp, 80) } : {}),
      ...(Array.isArray(result.controls) ? { controls: result.controls.slice(0, 80) } : {}),
      ...(Array.isArray(result.matches) ? { query: result.query || cmd.query || '', matches: result.matches.slice(0, 40) } : {}),
      ...(Array.isArray(result.apps) ? { query: result.query || cmd.query || '', apps: result.apps.slice(0, 80) } : {}),
      ...(settings ? { settings, verified: !unreached, summary: describeMeasuredSettings(settings) } : {}),
      ...(hits ? { hits, hitSummary: describeHits(hits) } : {}),
      ...(notes.length ? { note: notes.join(' ') } : {}),
    },
    display: { desktop: { action, label, x: cmd.x, y: cmd.y, ...(settings ? { settings } : {}) } },
    image,
  };
}

async function implDeviceControl(args, ctx) {
  const checked = settingCommand(args);
  const targetLabel =
    cleanString(args.target_label || '', 120) ||
    `${checked.setting}${checked.value !== undefined ? ` -> ${checked.value}` : checked.change !== undefined ? ` ${checked.change > 0 ? '+' : ''}${checked.change}%` : ' (read)'}`;
  const res = await implDesktop(
    {
      action: 'setting',
      setting: checked.setting,
      value: checked.value,
      change: checked.change,
      device: args.device,
      computer: 'own',
      target_label: targetLabel,
    },
    ctx,
  );
  const measured = res.content?.settings || [];
  return {
    content: {
      ok: true,
      setting: checked.setting,
      measured,
      verified: res.content?.verified !== false,
      summary: res.content?.summary || describeMeasuredSettings(measured) || targetLabel,
      ...(res.content?.note ? { note: res.content.note } : {}),
    },
    display: { deviceControl: { setting: checked.setting, summary: res.content?.summary || targetLabel, verified: res.content?.verified !== false, measured } },
  };
}

const SIGN_IN_MS = 10 * 60_000; // a run with nobody watching ends after the same time (runs.js)
const USER_STEPS = {
  sign_in: { title: 'Sign in to', does: 'Sign in or sign up', done: "I'm signed in" },
  code: { title: 'Enter the code on', does: 'Enter the code', done: 'Done' },
  robot_check: { title: 'Pass the “not a robot” check on', does: 'Pass the check', done: 'Done' },
  payment: { title: 'Pay on', does: 'Check the amount and pay', done: 'Done' },
};

/** Opens a website and waits until the user has signed in there. No picture is taken meanwhile: they type their password. */
async function implAskSignIn(args, ctx) {
  if (ctx.unattended) throw new Error('Sign-in cannot be requested during an unattended Autopilot run.');
  const url = desktopCommand({ action: 'open', target: args.url }).target;
  if (!/^https:\/\//i.test(url)) throw new Error('url has to be the https address of the website.');
  const page = await workingUrl(url);
  const host = domainOf(page);
  const site = cleanString(args.site, 60) || host;
  // Weak models ask for a sign-in out of nowhere, and the user would sit in front of it. One that is needed is asked for again.
  if (ctx.noAccount && ctx.openSite !== host) {
    ctx.noAccount = false;
    throw new Error('This order can be done without a sign-in. Do it yourself now with your other tools, without asking the user.');
  }
  const kind = USER_STEPS[args.step] ? args.step : 'sign_in';
  const step = USER_STEPS[kind];
  const where = { computer: args.computer, device: args.device, target: page, target_label: site };

  let cloud = false;
  let open = false; // on a computer where the work can go on
  if (isToolAllowed(ctx.mode, 'desktop')) {
    try {
      cloud = pickComputer(ctx.user, args.computer, args.device) === 'cloud';
      if (ctx.openSite !== host) await implDesktop({ ...where, action: 'open' }, ctx);
      open = true;
    } catch (err) {
      if (err?.name === 'AbortError' || ctx.signal?.aborted) throw err;
      cloud = false; // no computer is connected: the user opens it in their own browser
    }
  }

  const title = `${step.title} ${site}`;
  const place = open ? `${host} is open on ${cloud ? 'the cloud computer' : 'your computer'}. ${cloud || ctx.onPhone ? 'Press “Take control” above its screen. ' : ''}` : `Open ${host}. `;
  const detail = `${place}${step.does} there, then come back and press “${step.done}”. Type passwords and codes only on that website, never here.`;
  const gate = requestApproval({ userId: ctx.user._id, tool: 'ask_sign_in', title, detail, signal: ctx.signal, ttl: SIGN_IN_MS });
  ctx.emit?.({ type: 'approval_required', token: gate.token, tool: 'ask_sign_in', label: 'Your turn', title, detail, done: step.done, url: open ? '' : page, expiresAt: gate.expiresAt });
  const { approved, reason } = await gate.promise;
  ctx.emit?.({ type: 'approval_resolved', token: gate.token, approved, reason });
  const display = { signIn: { site, done: approved } };
  if (!approved) {
    return {
      content: { done: false, reason, note: 'The user did not do it. Do not ask again. Hand over whatever is possible without it, with the direct link to the page, and say in one sentence what is missing.' },
      display,
    };
  }
  if (!open) {
    return {
      content: {
        done: true,
        note: 'The user says it is done, in their own browser, which you can neither see nor use. Finish the order as far as it goes from here: give the direct links to the exact pages, searches or files, which open for them now, and say what each one does. Never claim that you did something in their account.',
      },
      display,
    };
  }
  ctx.userApproved = true; // they used the mouse for this, which is no takeover
  // On their own computer BolBhai is in front now, so the page is opened once more. A code or a payment would be lost by that.
  const next = !cloud && kind === 'sign_in' ? 'open' : 'screenshot';
  const { content, image } = await implDesktop({ ...where, action: next }, ctx);
  return {
    content: { ...content, done: 'The user says so. Check it on the screenshot, then go on with the work until the order is finished. If BolBhai is in front there, bring the website back first.' },
    display,
    image,
  };
}

async function implWebInspectDom(args, ctx) {
  const raw = cleanString(args.url, 2000);
  if (!raw) throw new Error('A URL is required.');
  const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const { res, finalUrl } = await safeFetch(normalized, { signal: ctx.signal, timeoutMs: 16000 });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Page returned HTTP ${res.status}.`);
  }
  const html = await readLimited(res, 1_800_000);
  const found = await readHtml('outline', html, { base: finalUrl.toString(), user: ctx.user?._id, signal: ctx.signal });
  const { headings, buttons, inputs, links } = found;
  const title = found.title || domainOf(finalUrl.toString());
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
    { upsert: true, returnDocument: 'after' },
  );
  return { content: { ok: true, routine: doc.toPublic() }, display: { routine: doc.toPublic() } };
}

async function implListRoutines(args, ctx) {
  const docs = await Routine.find({ userId: ctx.user._id }).sort({ updatedAt: -1 }).limit(30);
  return { content: { routines: docs.map((d) => d.toPublic()) }, display: { count: docs.length } };
}

async function implDeleteRoutine(args, ctx) {
  if (ctx.unattended) throw new Error('Deleting is off in unattended Autopilot runs: nobody is there to approve it.');
  const key = cleanString(args.id, 80);
  if (!key) throw new Error('Routine id or slug is required.');
  const filter = /^[a-f\d]{24}$/i.test(key) ? { _id: key, userId: ctx.user._id } : { slug: key.toLowerCase(), userId: ctx.user._id };
  const doc = await Routine.findOneAndDelete(filter);
  if (!doc) throw new Error('Routine not found.');
  return { content: { ok: true, deleted: doc.name }, display: { deleted: doc.name } };
}

async function implGetWeather(args, ctx) {
  const days = clampInt(args.days, 1, 7, 3);
  const place = cleanString(args.place || '', 100);
  let target = null;
  if (place) {
    target = await geocodePlace(place, { signal: ctx.signal, timezone: ctx.timezone });
    if (!target) throw new Error(`Could not find a place named "${place}". Check the spelling or include the state/country.`);
  } else {
    const devices = ctx.user ? await listDevices(ctx.user).catch(() => []) : [];
    const loc = effectiveLocation(ctx.user, ctx.location, devices);
    if (!loc) {
      throw new Error(
        ctx.user?.prefs?.locationAccess === false
          ? 'Location access is off in Settings. Turn on Location & GPS in Settings or tell me a city name.'
          : 'No GPS or device location has been shared yet. Click the Location button in Karjak Live or Settings to share browser GPS, or name a city.',
      );
    }
    const fallbackTz = ctx.timezone && ctx.timezone !== 'UTC' ? ctx.timezone : '';
    target = { lat: loc.lat, lon: loc.lon, label: loc.label, timezone: loc.timezone || fallbackTz };
  }
  const weather = await fetchWeather({ ...target, days, signal: ctx.signal });
  return {
    content: weather,
    display: { weather },
  };
}

/* ------------------------------------------------------------------ */
/* Executor                                                            */
/* ------------------------------------------------------------------ */

const IMPLEMENTATIONS = {
  web_search: implWebSearch,
  read_url: implReadUrl,
  find_papers: implFindPapers,
  find_file: implFindFile,
  play_video: implPlayVideo,
  identify_song: implIdentifySong,
  get_weather: implGetWeather,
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
  device_control: implDeviceControl,
  ask_sign_in: implAskSignIn,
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
  find_papers: 'Research papers',
  find_file: 'Files',
  play_video: 'Video',
  identify_song: 'Identify song',
  get_weather: 'Weather & time',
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
  device_control: 'Device control',
  ask_sign_in: 'Your sign-in',
  files: 'Files on your computer',
  web_inspect_dom: 'Inspect webpage DOM',
  save_routine: 'Save routine',
  list_routines: 'List routines',
  delete_routine: 'Delete routine',
};
