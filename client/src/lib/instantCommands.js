// Plain requests that need no model at all, done at once:
// "scroll down", "next tab", "open Notepad" run at once, through the same safety gate as model steps.
// Anything with a second job in it ("open the mail and read it") is left to the voice or the chat model:
// one known action, or nothing. The steps returned here are the live talk's: liveCommands() on the
// server checks and gates them exactly like steps the model asked for.

const FILLER = /^(please|pls|hey|ok|okay|just|now|can you|could you|karjak|bolbhai|bhai)[ ,]+/i;
const TASKY = /\b(and|then|also|after|before|because|so that|while)\b/i;
const ARTICLE = /^(a|an|the|my|our|your)$/i;
const KEY_WORDS = new Set([
  'enter', 'return', 'tab', 'esc', 'escape', 'space', 'backspace', 'delete', 'del', 'home', 'end',
  'pageup', 'pagedown', 'up', 'down', 'left', 'right', 'ctrl', 'control', 'alt', 'shift', 'cmd', 'meta', 'win', 'windows',
]);

const step = (say, ...steps) => ({ steps, say });
const key = (say, keys) => step(say, { action: 'key', target: say, keys });
const scroll = (say, direction, amount) => step(say, { action: 'scroll', target: say, direction, amount });
const setDevice = (say, setting, extra = {}) => step(say, { action: 'setting', target: say, setting, ...extra });

const toDigits = (t) =>
  String(t || '').replace(/[\u0966-\u096F\u09E6-\u09EF]/g, (ch) => {
    const c = ch.charCodeAt(0);
    return String(c >= 0x09e6 ? c - 0x09e6 : c - 0x0966);
  });

const TYPO_FIXES = [
  [/\bincre+s[ei]?d?\b|\bincrase\b|\bincreaz\b/gi, 'increase'],
  [/\bdecre+s[ei]?d?\b|\bdecrase\b/gi, 'decrease'],
  [/\b(?:sevice|devce|devic|deivce)\b/gi, 'device'],
  [/\b(?:volum|volme|valume|voulme)\b/gi, 'volume'],
  [/\b(?:soud|soung|sond)\b/gi, 'sound'],
  [/\b(?:brightnes|brigtness|brighness|bightness)\b/gi, 'brightness'],
  [/\b(?:blutooth|bluethooth|bluetoth)\b/gi, 'bluetooth'],
  [/\b(?:batery|battary|battry)\b/gi, 'battery'],
  [/\b(?:fuly|fullly|maxium|maximun)\b/gi, 'fully'],
  [/\b(?:unmut|unmutee)\b/gi, 'unmute'],
  [/\b(?:thr|teh)\b/gi, 'the'],
];

function normDeviceText(text) {
  let s = toDigits(String(text || '').normalize('NFC').toLowerCase()).trim().replace(/\s+/g, ' ').replace(/[.?!]+$/, '');
  for (const [re, to] of TYPO_FIXES) s = s.replace(re, to);
  return s;
}

const MAX_RE = /\b(?:full|fully|max|maximum|100\s*%|100|highest|all\s+the\s+way|top|ekdom\s+full|pura|poora)\b|ফুল|একদম\s*ফুল|ফুলে|पूरा|फुल/iu;
const MIN_RE = /\b(?:min|minimum|zero|lowest|0\s*%)\b|জিরো|শূন্য|ज़ीरो|शून्य/iu;
const UP_RE = /\b(?:up|increase|raise|boost|higher|louder|turn\s+up|crank\s+up|brighter|more|badha|badhao|badao|barao|barano|bariye)\b|বাড়াও|বাড়িয়ে|बढ़ाओ|बढ़ा\s*दो|ज्यादा/iu;
const DOWN_RE = /\b(?:down|decrease|lower|reduce|quieter|softer|dim|dimmer|turn\s+down|less|kam|komao|komiye|ghatao)\b|কমাও|কমিয়ে|कम\s*कर|घटाओ/iu;
const ON_RE = /\b(?:on|enable|activate|turn\s+on|switch\s+on|chalu|chalao|start)\b|চালু|অন|ऑन|चालू/iu;
const OFF_RE = /\b(?:off|disable|deactivate|turn\s+off|switch\s+off|band|bondho|stop)\b|বন্ধ|অফ|ऑफ|बंद/iu;
const VOL_RE = /\b(?:volume|sound|audio|speaker|speakers|awaz|aawaz|awaaz|loudness)\b|সাউন্ড|ভলিউম|আওয়াজ|आवाज़|आवाज|वॉल्यूम|साउंड/iu;
const BRIGHT_RE = /\b(?:brightness|screen\s+brightness|display\s+brightness|backlight)\b|\bdim\s+(?:the\s+|my\s+)?screen\b|ব্রাইটনেস|আলো|ब्राइटनेस|रोशनी/iu;
const SETTINGS_PAGES = {
  wifi: 'wifi', 'wi-fi': 'wifi', bluetooth: 'bluetooth', sound: 'sound', audio: 'sound', volume: 'sound',
  display: 'display', screen: 'display', brightness: 'display', battery: 'battery', power: 'power',
  storage: 'storage', apps: 'apps', notifications: 'notifications', update: 'update', updates: 'update',
  network: 'network', mouse: 'mouse', touchpad: 'touchpad', camera: 'camera', language: 'language',
  'date and time': 'date_time', time: 'date_time', about: 'about', personalization: 'themes', themes: 'themes',
};

/** Deterministic native OS device-setting match (typo- & multilingual-tolerant), or null. */
export function matchDeviceSetting(raw) {
  const s = normDeviceText(raw);
  if (!s || s.length > 120) return null;

  // Open specific OS settings page ("open bluetooth settings", "sound settings")
  const pageMatch = /^(?:open\s+)?(?:the\s+|my\s+)?(?:device\s+|system\s+|windows\s+|pc\s+)?(wi-?fi|bluetooth|sound|audio|volume|display|screen|brightness|battery|power|storage|apps|notifications|updates?|network|mouse|touchpad|camera|language|date and time|time|about|personalization|themes)\s+settings?$/i.exec(s);
  if (pageMatch) {
    const page = SETTINGS_PAGES[pageMatch[1].toLowerCase()];
    if (page) return setDevice(`Open ${page.replace('_', ' ')} settings`, 'page', { value: page });
  }

  // Unmute / Mute
  if (/\b(?:unmute|sound\s+on|volume\s+on|audio\s+on)\b|আনমিউট|अनम्यूट/iu.test(s)) {
    return setDevice('Unmute sound', 'mute', { value: 'off' });
  }
  if (/^(?:mute(?:\s+(?:the\s+|my\s+)?(?:device|pc|laptop|computer|system|sound|volume|audio|speakers?))?|silence(?:\s+(?:the\s+|my\s+)?(?:device|pc|laptop|sound|volume))?|(?:turn\s+off|off|band\s+karo?|bondho\s+koro?)\s+(?:the\s+|my\s+)?(?:sound|volume|audio|awaz)|(?:sound|volume|awaz)\s+(?:mute|band\s+karo?|bondho\s+koro?)|(?:সাউন্ড|ভলিউম|আওয়াজ)\s*(?:মিউট|বন্ধ)\s*(?:করো|করে\s*দাও)?|মিউট\s*(?:করো|করে\s*দাও)?|(?:आवाज़|आवाज|साउंड|वॉल्यूम)\s*(?:म्यूट|बंद)\s*(?:करो|कर\s*दो)?|म्यूट\s*(?:करो|कर\s*दो)?)$/iu.test(s)) {
    return setDevice('Mute sound', 'mute', { value: 'on' });
  }

  // Volume / Sound
  if (VOL_RE.test(s) && !/\b(?:play|youtube|spotify|lyrics?|song\s+name|which\s+song|record|microphone|mic)\b/iu.test(s)) {
    const pct = /\b(\d{1,3})\s*%?/.exec(s);
    const byDelta = /\b(?:by|plus|\+)\s*(\d{1,3})\b/.exec(s);
    if (MAX_RE.test(s) && !DOWN_RE.test(s)) return setDevice('Set volume to 100%', 'volume', { value: 100 });
    if (MIN_RE.test(s) && !UP_RE.test(s)) return setDevice('Set volume to 0%', 'volume', { value: 0 });
    if (byDelta && (UP_RE.test(s) || DOWN_RE.test(s))) {
      const d = Math.max(1, Math.min(100, Number(byDelta[1])));
      const change = DOWN_RE.test(s) ? -d : d;
      return setDevice(`${change > 0 ? 'Raise' : 'Lower'} volume by ${d}%`, 'volume', { change });
    }
    if (pct && !/\b(?:by|plus)\b/.test(s)) {
      const val = Math.max(0, Math.min(100, Number(pct[1])));
      return setDevice(`Set volume to ${val}%`, 'volume', { value: val });
    }
    if (/\b(?:half|50)\b|আধা|आधा/iu.test(s)) return setDevice('Set volume to 50%', 'volume', { value: 50 });
    if (UP_RE.test(s)) return setDevice('Raise volume by 15%', 'volume', { change: 15 });
    if (DOWN_RE.test(s)) return setDevice('Lower volume by 15%', 'volume', { change: -15 });
    if (/\b(?:check|what|current|level|status|koto|kitna)\b|কত|कितना/iu.test(s)) return setDevice('Check volume', 'volume');
  }

  // Brightness
  if (BRIGHT_RE.test(s)) {
    const pct = /\b(\d{1,3})\s*%?/.exec(s);
    const byDelta = /\b(?:by|plus|\+)\s*(\d{1,3})\b/.exec(s);
    if (MAX_RE.test(s) && !DOWN_RE.test(s)) return setDevice('Set brightness to 100%', 'brightness', { value: 100 });
    if (MIN_RE.test(s) && !UP_RE.test(s)) return setDevice('Set brightness to 10%', 'brightness', { value: 10 });
    if (byDelta && (UP_RE.test(s) || DOWN_RE.test(s))) {
      const d = Math.max(1, Math.min(100, Number(byDelta[1])));
      const change = DOWN_RE.test(s) ? -d : d;
      return setDevice(`${change > 0 ? 'Raise' : 'Lower'} brightness by ${d}%`, 'brightness', { change });
    }
    if (pct && !/\b(?:by|plus)\b/.test(s)) {
      const val = Math.max(0, Math.min(100, Number(pct[1])));
      return setDevice(`Set brightness to ${val}%`, 'brightness', { value: val });
    }
    if (/\bhalf\b/iu.test(s)) return setDevice('Set brightness to 50%', 'brightness', { value: 50 });
    if (UP_RE.test(s)) return setDevice('Raise brightness by 15%', 'brightness', { change: 15 });
    if (DOWN_RE.test(s)) return setDevice('Lower brightness by 15%', 'brightness', { change: -15 });
    if (/\b(?:check|what|current|level|status|koto|kitna)\b|কত|कितना/iu.test(s)) return setDevice('Check brightness', 'brightness');
  }

  // Dark / Light mode
  if (/\b(?:dark\s*mode|dark\s+theme)\b|ডার্ক\s*মোড|डार्क\s*मोड/iu.test(s)) {
    if (OFF_RE.test(s)) return setDevice('Turn dark mode off', 'dark_mode', { value: 'off' });
    if (/\btoggle\b|\bswitch\b/iu.test(s) && !ON_RE.test(s)) return setDevice('Toggle dark mode', 'dark_mode', { value: 'toggle' });
    return setDevice('Turn dark mode on', 'dark_mode', { value: 'on' });
  }
  if (/\b(?:light\s*mode|light\s+theme)\b|লাইট\s*মোড|लाइट\s*मोड/iu.test(s) && !OFF_RE.test(s)) {
    return setDevice('Turn dark mode off', 'dark_mode', { value: 'off' });
  }

  // Wi-Fi & Bluetooth switches
  if (/\bwi-?fi\b|ওয়াইফাই|वाईफाई/iu.test(s) && !/\bpassword\b/iu.test(s)) {
    if (OFF_RE.test(s)) return setDevice('Turn Wi-Fi off', 'wifi', { value: 'off' });
    if (ON_RE.test(s)) return setDevice('Turn Wi-Fi on', 'wifi', { value: 'on' });
    if (/\b(?:status|check|is)\b/iu.test(s)) return setDevice('Check Wi-Fi', 'wifi');
  }
  if (/\bbluetooth\b|ব্লুটুথ|ब्लूटूथ/iu.test(s)) {
    if (OFF_RE.test(s)) return setDevice('Turn Bluetooth off', 'bluetooth', { value: 'off' });
    if (ON_RE.test(s)) return setDevice('Turn Bluetooth on', 'bluetooth', { value: 'on' });
    if (/\b(?:status|check|is)\b/iu.test(s)) return setDevice('Check Bluetooth', 'bluetooth');
  }

  // Battery check
  if (/\bbattery\b|ব্যাটারি|बैटरी/iu.test(s) && /\b(?:check|how\s+much|level|percent|percentage|status|left|charging|koto|kitna|kitni)\b|কত|कितन/iu.test(s)) {
    return setDevice('Check battery', 'battery');
  }

  // Media playback controls (never hijack "play <song name>")
  if (/^(?:(?:pause|resume|play\s*\/?\s*pause|toggle)\s+(?:the\s+)?(?:music|song|video|media|audio|playback|track)|play\s*pause)$/iu.test(s)) {
    return setDevice('Play/pause media', 'media', { value: 'play_pause' });
  }
  if (/^(?:next|skip)\s+(?:the\s+)?(?:song|track|music|video)$/iu.test(s) || /^skip\s+this\s+song$/iu.test(s)) {
    return setDevice('Next track', 'media', { value: 'next' });
  }
  if (/^(?:previous|prev|last)\s+(?:the\s+)?(?:song|track|music|video)$/iu.test(s)) {
    return setDevice('Previous track', 'media', { value: 'previous' });
  }

  // Lock screen / PC
  if (/^(?:lock\s+(?:the\s+|my\s+)?(?:pc|laptop|computer|screen|device|system)|(?:pc|laptop|computer|screen)\s+lock\s*(?:karo?|koro?|kar\s*do|kore\s*dao)?)$/iu.test(s)) {
    return setDevice('Lock device', 'lock', { value: 'on' });
  }

  return null;
}

/**
 * One known action for `text`, or null when the model should have it. `lastScroll` ({ direction,
 * amount, at }) and `pointer` ({ x, y } in 0-1000) are the caller's newest knowledge; `now` is its clock.
 */
export function matchInstant(text, { lastScroll = null, pointer = null, now = Date.now() } = {}) {
  let s = String(text || '').toLowerCase().trim().replace(/\s+/g, ' ').replace(/[.?!]+$/, '');
  for (let i = 0; i < 3; i += 1) {
    const cut = s.replace(FILLER, '');
    if (cut === s) break;
    s = cut;
  }
  if (!s || /[,;]/.test(s) || TASKY.test(s)) return null;
  if (s.includes(':') && !/^open https?:\/\//.test(s)) return null;

  const deviceHit = matchDeviceSetting(s);
  if (deviceHit) return deviceHit;

  const words = s.split(' ');

  // "again" / "one more": the last scroll, while it is still recent. A little more is half of it.
  if (/^(scroll )?(again|one more|another|a little more|keep going)$/.test(s)) {
    if (!lastScroll || now - lastScroll.at > 30_000) return null;
    const little = s.includes('little');
    const amount = little ? Math.max(1, Math.ceil(lastScroll.amount / 2)) : lastScroll.amount;
    return scroll(`Scroll ${lastScroll.direction} again`, lastScroll.direction, amount);
  }

  // "scroll back" / "undo scroll" / "undo": reverse the last scroll while it is still fresh.
  if (/^(?:scroll back|undo scroll|undo last scroll|undo)$/.test(s)) {
    if (!lastScroll || now - lastScroll.at > 30_000) return null;
    const opposite = lastScroll.direction === 'up' ? 'down' : 'up';
    return scroll(`Undo scroll (${opposite})`, opposite, lastScroll.amount);
  }

  // "page down", "next page", "go to the next screen"
  const pageDir = /^(page (up|down)|next page|previous page|another page|one more page|(go|move|scroll) (up|down) (a |one |half |full |the )?(page|screen)|(go|move|scroll) (up|down) page)$/;
  const page = pageDir.exec(s);
  if (page) {
    const up = /\bup\b|previous/.test(s);
    return key(up ? 'Page up' : 'Page down', up ? 'pageup' : 'pagedown');
  }

  const scrolled = /^scroll (up|down)( (a bit|a little|a lot|more|(\d+)))?$/.exec(s);
  if (scrolled) {
    const how = scrolled[3];
    const amount = /^\d+$/.test(how || '') ? Math.min(20, Math.max(1, Number(how))) : how === 'a lot' || how === 'more' ? 10 : how ? 2 : 5;
    return scroll(`Scroll ${scrolled[1]}`, scrolled[1], amount);
  }

  const tab = /^(next|previous|prev) tab$/.exec(s);
  if (tab) return key(tab[1] === 'next' ? 'Next tab' : 'Previous tab', tab[1] === 'next' ? 'ctrl+tab' : 'ctrl+shift+tab');

  const zoom = /^zoom (in|out)$/.exec(s);
  if (zoom) return key(zoom[1] === 'in' ? 'Zoom in' : 'Zoom out', zoom[1] === 'in' ? 'ctrl+=' : 'ctrl+-');

  const waited = /^wait(?: (\d+) ?(seconds?|secs?|minutes?|mins?))?$|^(?:pause)(?: (\d+) ?(seconds?|secs?|minutes?|mins?))?$/.exec(s);
  if (waited) {
    const n = Number(waited[1] || waited[3]) || 0;
    const unit = waited[2] || waited[4] || '';
    const ms = Math.max(200, Math.min(10_000, n ? n * (unit.startsWith('min') ? 60_000 : 1000) : 2000));
    return step(`Wait ${Math.round(ms / 1000)}s`, { action: 'wait', target: 'Wait', text: String(Math.round(ms / 1000)), ms });
  }

  if (/^(go )?back$/.test(s)) return key('Go back', 'alt+left');
  if (/^(go )?forward$/.test(s)) return key('Go forward', 'alt+right');

  const pressed = /^press (.+)$/.exec(s);
  if (pressed) {
    const tokens = pressed[1].split(/[\s+]+/).filter(Boolean);
    const ok = tokens.length >= 1 && tokens.length <= 5 && tokens.every((t) => /^[a-z0-9]$/.test(t) || KEY_WORDS.has(t) || /^f([1-9]|1[0-2])$/.test(t));
    if (!ok) return null;
    return key(`Press ${tokens.join('+')}`, tokens.join('+'));
  }

  const typedQuoted = /^type\s+["'](.+)["']$/.exec(s);
  if (typedQuoted) return step('Type', { action: 'type', target: 'Type', text: typedQuoted[1].slice(0, 2000) });
  const typedBare = /^type\s+(\S+(?:\s+\S+){0,2})$/.exec(s);
  if (typedBare && !ARTICLE.test(typedBare[1].split(' ')[0])) {
    return step('Type', { action: 'type', target: 'Type', text: typedBare[1].slice(0, 2000) });
  }

  // Clicking needs a place the caller actually knows; without one there is nothing safe to click.
  const clicked = /^(double |right )?(click|tap)( here| there| it| that)?$/.exec(s);
  if (clicked && pointer && Number.isFinite(pointer.x) && Number.isFinite(pointer.y)) {
    const action = clicked[1]?.includes('double') ? 'double_click' : clicked[1]?.includes('right') ? 'right_click' : 'click';
    const say = `${action === 'double_click' ? 'Double-click' : action === 'right_click' ? 'Right-click' : 'Click'} here`;
    return step(say, { action, target: say, x: pointer.x, y: pointer.y });
  }

  const opened = /^open\s+(.+)$/.exec(s);
  if (opened) {
    const rest = opened[1].replace(/^["']|["']$/g, '').trim();
    const restWords = rest.split(' ');
    if (rest.length > 60 || restWords.length > 4 || ARTICLE.test(restWords[0])) return null;
    return step(`Open ${rest}`, { action: 'open', target: `Open ${rest}`, text: rest });
  }

  return null;
}

// "then open YouTube", "uske baad gaana chalao", "তারপর ...": an order for after the running one. "fir se" means "again".
const LATER =
  /^(?:(?:and |aur |ar |और |আর )?(?:then|after (?:that|this|it)|afterwards|once (?:that|this|it)(?:'s| is) done|when (?:you are|you're|that is|that's|it is|it's) (?:done|finished)|(?:us|is) ?ke ba+d|(?:ph|f)ir(?! se(?![\p{L}\p{M}]))|tar ?por|er ?por|उसके बाद|इसके बाद|फिर(?! से(?![\p{L}\p{M}]))|তার ?পর|এর ?পর))(?![\p{L}\p{M}])[\s,:-]*/iu;

/** The order in "then ...", which waits until the running task is done. '' when it is an order for right now. */
export function laterOrder(text) {
  const said = String(text || '').normalize('NFC').trim();
  const start = LATER.exec(said);
  return start ? said.slice(start[0].length).trim() : '';
}
