import { cleanString } from '../utils/validate.js';

// What a device can read and set by itself, exactly and without its screen (bridge 2.4+), and what it measured, in words.
const SPOKEN = { volume: 'volume', mute: 'mute', brightness: 'brightness', dark_mode: 'dark mode', wifi: 'Wi-Fi', bluetooth: 'Bluetooth', battery: 'battery', media: 'the player', page: 'settings page', lock: 'screen lock' };
export const SETTINGS = Object.keys(SPOKEN);

const NAMED = [
  ['mute', /mute/], ['volume', /volume|sound|audio|speaker/], ['brightness', /bright/], ['dark_mode', /dark|theme|lightmode/], ['wifi', /wifi|wlan/], ['bluetooth', /bluetooth/],
  ['battery', /battery/], ['media', /media|player|music/], ['page', /page|settings/], ['lock', /^(screen)?lock(screen)?$/],
];
function nameOf(said) {
  const key = String(said ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return NAMED.find(([, as]) => as.test(key))?.[0];
}

const UP = /\b(up|increase|raise|more|higher|louder|brighter)\b|\+\s*\d/;
const DOWN = /\b(down|decrease|reduce|lower|less|quieter|softer|dimmer|darker)\b|-\s*\d/;
const LEVEL = 'Give a number from 0 to 100, "max", "min", or "+20" or "-20" to go up or down.';

/** A level as an AI writes it: a number, "max", "+20", "down by 10" or "a little lower". */
function level(said) {
  const text = said.replace(/[−–]/g, '-');
  const way = UP.test(text) ? 1 : DOWN.test(text) ? -1 : 0;
  const negAfterTo = /\bto\s*-\s*\d/.test(text);
  if (negAfterTo) throw new Error(LEVEL);
  const number = /\d+(\.\d+)?(?!.*\d)/.exec(text);
  if (number) {
    const n = Math.round(Number(number[0]));
    if (n > 100) throw new Error(LEVEL);
    if (way && !/\bto\b/.test(text)) {
      if (n === 0) throw new Error(LEVEL);
      return { change: way * n };
    }
    return { value: n };
  }
  if (/\b(max\w*|full\w*|highest|loudest|brightest|all the way)\b/.test(text)) return { value: way < 0 ? 0 : 100 };
  if (/\b(min\w*|lowest|zero)\b/.test(text)) return { value: 0 };
  if (/\bhalf\b/.test(text)) return { value: 50 };
  if (way) return { change: way * (/\b(little|bit|slightly)\b/.test(text) ? 10 : 20) };
  throw new Error(LEVEL);
}

const ON = /^((turn(ed)? |switch(ed)? )?on|true|yes|1|enabled?|connect(ed)?)$/;
const OFF = /^((turn(ed)? |switch(ed)? )?off|false|no|0|disabled?|disconnect(ed)?)$/;
const PLAYER = [['next', /next|skip|forward/], ['previous', /prev|back/], ['play_pause', /play|pause|resume|stop|toggle/]];

/** An AI's order as the devices take it: { setting } reads it, and `value` or `change` (up or down by so much) sets it. */
export function settingCommand(rawArgs = {}) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const named = [args.setting, args.target, args.target_label, args.query].find(nameOf);
  const setting = nameOf(named);
  if (!setting) throw new Error(`Say which setting: ${SETTINGS.join(', ')}.`);
  const change = Math.round(Number.parseFloat(String(args.change ?? '').replace(/[−–]/g, '-')));
  if (change) {
    if (setting !== 'volume' && setting !== 'brightness') throw new Error(`Only volume and brightness go up or down. Give a value for ${SPOKEN[setting]}.`);
    return { setting, change: Math.max(-100, Math.min(100, change)) };
  }
  const rawGiven = [args.value, args.text, args.amount].find((v) => v != null && v !== '');
  if (rawGiven !== undefined && typeof rawGiven === 'object') throw new Error(`Invalid value for ${SPOKEN[setting]}.`);
  const inverted = /unmute|light/i.test(String(named || ''));
  const given = rawGiven ?? (inverted ? 'off' : '');
  const said = String(given).trim().toLowerCase();
  if (setting === 'lock') {
    if (said && !ON.test(said) && said !== 'lock') throw new Error('Screen lock can only be turned on (leave value empty or say "on").');
    return { setting, value: 'on' };
  }
  if (setting === 'battery') {
    if (/\d/.test(said)) throw new Error('The battery can only be read. Leave the value out.');
    return { setting };
  }
  if (setting === 'page') {
    const value = said.replace(/ (settings|page)$/, '').replace(/[\s-]+/g, '_');
    if (!/^[a-z_]{2,40}$/.test(value)) throw new Error('Name a plain settings page, such as sound, display, wifi or bluetooth.');
    return { setting, value };
  }
  if (setting === 'media') {
    const value = PLAYER.find(([, as]) => as.test(said))?.[0];
    if (!value) throw new Error('For the player say play_pause, next or previous.');
    return { setting, value };
  }
  if (!said || /^(read|get|check|status)$/.test(said)) return { setting };
  let on = ON.test(said) || /^(?:mute\s+on|dark(?:\s+mode)?)$/.test(said) || said === { volume: 'unmute', mute: 'mute', dark_mode: 'dark' }[setting];
  let off = OFF.test(said) || /^(?:mute\s+off|light(?:\s+mode)?|dark\s+mode\s+light)$/.test(said) || said === { volume: 'mute', mute: 'unmute', dark_mode: 'light' }[setting];
  if (inverted && rawGiven !== undefined && (ON.test(said) || OFF.test(said))) [on, off] = [off, on]; // "unmute: on" -> mute off; "light_mode: on" -> dark_mode off
  if (setting === 'volume' && /[a-z]/.test(said) && (on || off)) return { setting: 'mute', value: on ? 'off' : 'on' }; // "sound off"
  if (setting === 'volume' || setting === 'brightness') return { setting, ...level(said) };
  if (/^(toggle|switch|flip)$/.test(said)) return { setting, value: 'toggle' };
  if (!on && !off) throw new Error(`Say on or off for ${SPOKEN[setting]}.`);
  return { setting, value: on ? 'on' : 'off' };
}

/** Whether this can cut the device off, so that nobody can take it back from here. The user is asked first, like before deleting. */
export const cutsOff = ({ setting, value }) => setting === 'lock' || (['wifi', 'bluetooth'].includes(setting) && ['off', 'toggle'].includes(value));

/** An order in words, for the user and the history. */
export function settingOrder({ setting, value, change }) {
  const name = SPOKEN[setting];
  if (setting === 'lock') return 'Lock the screen';
  if (change) return `Turn ${name} ${change > 0 ? 'up' : 'down'} by ${Math.abs(change)}`;
  if (value == null) return `Check ${name}`;
  if (setting === 'media') return `Player: ${value.replace('_', '/')}`;
  if (setting === 'page') return `Open settings: ${value.replaceAll('_', ' ')}`;
  if (value === 'toggle') return `Switch ${name}`;
  return typeof value === 'number' ? `Set ${name} to ${value}%` : `Turn ${name} ${value}`;
}

const shown = (v) => (typeof v === 'number' ? `${Math.round(v)}%` : v == null ? undefined : cleanString(v, 60));

function measured(result) {
  if (!Object.hasOwn(SPOKEN, result?.setting)) return '';
  const name = SPOKEN[result.setting];
  const [before, now, wanted] = [result.before, result.now, result.wanted].map(shown);
  const note = result.note ? ` (${cleanString(result.note, 160)})` : '';
  if (now === undefined) return `${name}: ${String(wanted).replaceAll('_', ' ')} was sent, but what came of it cannot be measured`;
  if (wanted === undefined) return `${name} is ${now}`;
  if (result.reached !== true) return `${name}: NOT REACHED, wanted ${wanted}, but it is ${before === now ? 'still' : 'now'} ${now}${note}`;
  return before === now ? `${name}: already ${now}, nothing had to be changed${note}` : `${name}: ${before} -> ${now} (verified)${note}`;
}

/** What a device measured before and after, as the AI is told it. */
export const describeMeasuredSettings = (list) => (Array.isArray(list) ? list : []).slice(0, 10).map(measured).filter(Boolean).join('; ');

const KINDS = {
  Button: 'button', Hyperlink: 'link', TabItem: 'tab', MenuItem: 'menu item', CheckBox: 'switch', RadioButton: 'option', Edit: 'text field', ComboBox: 'list',
  Slider: 'slider', ListItem: 'list item', DataItem: 'row', TreeItem: 'item', Text: 'text', 'password field': 'password field',
};
const known = (hits) => (Array.isArray(hits) ? hits : []).slice(0, 10).filter((hit) => Object.hasOwn(KINDS, hit?.role));
// A tab that was open already stays selected, and that says nothing. A slider or a switch has to move.
const stuck = ({ before, now }) => before === now && /^(\d+%|on|off|indeterminate)$/.test(now);

/** Whether a slider or switch that was clicked or dragged stands as it did before. */
export const unmoved = (hits) => known(hits).some(stuck);

/** What clicks, drags and typed text really landed on. Programs that tell nothing about a place are left out. */
export const describeHits = (hits) =>
  known(hits)
    .map((hit) => {
      const [name, before, now] = [hit.name, hit.before, hit.now].map((v) => cleanString(v, 100));
      const state = stuck(hit) ? `, state UNCHANGED at ${now}` : now === 'gone' ? ', which is gone now' : before && now && before !== now ? `, ${before} -> ${now}` : now ? `, ${now}` : '';
      return `step ${Number(hit.step) || 1} landed on the ${KINDS[hit.role]}${name ? ` "${name}"` : ''}${state}`;
    })
    .join('; ');

const OF_AN_APP = /\b(youtube|video|player|spotify|vlc|music|song|tab|app|zoom|meet|teams|discord|game|mixer|chrome|edge|firefox|browser|mic|microphone)\b/i;

/** 'volume' or 'brightness' when a step aims at that slider of the device itself, else ''. */
export function ownSlider({ action, label = '' }) {
  if (!['click', 'double_click', 'drag'].includes(action) || OF_AN_APP.test(label)) return '';
  if (action !== 'drag' && !/\b(slider|bar|level|track|handle|knob)\b/i.test(label)) return '';
  return /bright/i.test(label) ? 'brightness' : /\b(volume|sound|audio|speakers?)\b/i.test(label) ? 'volume' : '';
}

/** Why a device of the user cannot do this, or '' when it can. */
export function cannotSet(name, info) {
  if (info?.platform === 'chromeos') return `"${name}" is only a Chrome browser for BolBhai, which cannot change the volume or other settings of the device. Tell the user so.`;
  if (info?.settings?.length) return '';
  return `"${name}" still runs an older BolBhai program that cannot do that, so nothing was done. It has to be updated once: in Karjak Live, My Computer, disconnect it, press Connect again and run the new command there. Tell the user exactly that.`;
}

/** Why these steps are not for this device, or ''. A slider that it sets by itself is one of them: a drag often misses it. */
export function notForDevice(name, info, commands) {
  const blocked = commands.some(({ action }) => action === 'setting') && cannotSet(name, info);
  if (blocked) return blocked;
  const unsupported = info?.settings?.length && commands.find((c) => c.action === 'setting' && c.setting && !info.settings.includes(c.setting));
  if (unsupported) {
    return `Nothing was done. "${name}" does not support changing ${SPOKEN[unsupported.setting] || unsupported.setting} directly (it supports: ${info.settings.join(', ')}). Use the screen for it, or tell the user.`;
  }
  const slider = commands.map(ownSlider).find((setting) => info?.settings?.includes(setting));
  return slider ? `Nothing was done. The mouse often misses the ${slider} slider, and this device sets it exactly by itself: call device_control with setting "${slider}" and a value from 0 to 100, or with change.` : '';
}

/* ---- Wrong-target click & wrong-window app verification ---- */

const TARGET_NOISE = new Set([
  'click', 'double', 'right', 'tap', 'press', 'open', 'launch', 'start', 'select', 'hit',
  'icon', 'button', 'app', 'apps', 'application', 'program', 'software', 'windows', 'window',
  'tab', 'item', 'entry', 'row', 'tile', 'shortcut', 'taskbar', 'tray', 'desktop', 'menu',
  'bar', 'panel', 'field', 'box', 'input', 'link', 'switch', 'slider', 'control', 'area',
  'pinned', 'running', 'active', 'current', 'selected', 'from', 'on', 'in', 'at', 'of', 'to',
  'the', 'my', 'this', 'that', 'a', 'an', 'for', 'with', 'next', 'first', 'second', 'last', 'one',
]);

const APP_ALIASES = {
  code: ['visual', 'studio', 'vscode', 'code'],
  vscode: ['visual', 'studio', 'code'],
  msedge: ['edge', 'microsoft'],
  edge: ['msedge', 'microsoft'],
  chrome: ['google', 'chrome'],
  explorer: ['file', 'explorer', 'files'],
  winword: ['word', 'microsoft'],
  powerpnt: ['powerpoint', 'microsoft'],
  calc: ['calculator', 'calculatorapp'],
  calculatorapp: ['calculator', 'calc'],
  cmd: ['command', 'prompt', 'terminal', 'windowsterminal'],
  windowsterminal: ['terminal', 'powershell', 'cmd'],
  wt: ['terminal', 'windowsterminal'],
  notepad: ['notepad'],
  whatsapp: ['whatsapp'],
  youtube: ['youtube'],
  spotify: ['spotify'],
};

function identityTokens(text) {
  const words = String(text || '')
    .toLowerCase()
    .replace(/\b\d+\s+running\s+windows?\b/gi, ' ')
    .match(/[\p{L}\p{N}]+/gu) || [];
  return words.filter((w) => w.length >= 2 && !TARGET_NOISE.has(w) && !/^\d+$/.test(w));
}

function tokensMatch(wantTokens, gotTokens) {
  if (!wantTokens.length || !gotTokens.length) return true;
  const expandedWant = new Set(wantTokens);
  for (const t of wantTokens) for (const a of APP_ALIASES[t] || []) expandedWant.add(a);
  const expandedGot = new Set(gotTokens);
  for (const t of gotTokens) for (const a of APP_ALIASES[t] || []) expandedGot.add(a);
  const wantJoined = wantTokens.join('');
  const gotJoined = gotTokens.join('');
  if (gotJoined.includes(wantJoined) || wantJoined.includes(gotJoined)) return true;
  for (const w of expandedWant) {
    for (const g of expandedGot) {
      if (w === g || (w.length >= 3 && g.startsWith(w)) || (g.length >= 3 && w.startsWith(g))) return true;
    }
  }
  return false;
}

/**
 * Detects when a click/double-click aimed at one named icon/button (e.g. "YouTube pinned") actually landed on
 * a completely different UIA control (e.g. "Google Chrome pinned" or "WhatsApp pinned").
 */
export function misclickedHit(hits) {
  for (const hit of known(hits)) {
    const wanted = cleanString(hit.wanted || '', 120);
    const actual = cleanString(hit.name || '', 120);
    if (!wanted || !actual) continue;
    const wantToks = identityTokens(wanted);
    const gotToks = identityTokens(actual);
    if (!wantToks.length || !gotToks.length) continue;
    if (!tokensMatch(wantToks, gotToks)) {
      return { step: Number(hit.step) || 1, wanted, actual, role: KINDS[hit.role] || hit.role };
    }
  }
  return null;
}

/**
 * Detects when opening an app by name (not a web URL) left a different app/window in front
 * (e.g. wanted "YouTube app" but "New Tab - Google Chrome" or "WhatsApp" came to the front).
 */
export function wrongWindowOpened(target, { openedApp = '', frontmostApp = '', frontmostTitle = '' } = {}) {
  const raw = cleanString(target || '', 160);
  if (!raw || /^https?:\/\//i.test(raw)) return null;
  const wantToks = identityTokens(raw);
  if (!wantToks.length) return null;
  const titleToks = identityTokens(frontmostTitle);
  const appToks = identityTokens(frontmostApp);
  if (!titleToks.length && !appToks.length) return null;
  if (titleToks.length && tokensMatch(wantToks, titleToks)) return null;
  if (appToks.length && tokensMatch(wantToks, appToks)) return null;
  // If we opened a known installed app AND the OS just hadn't focused its window yet (still showing BolBhai), only warn plainly.
  const actual = cleanString(frontmostTitle || frontmostApp, 120);
  return { wanted: raw, actual, openedApp: cleanString(openedApp, 100) };
}
