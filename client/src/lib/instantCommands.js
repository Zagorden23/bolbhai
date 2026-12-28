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
    let rest = opened[1].replace(/^["']|["']$/g, '').trim();
    // Strip natural app/taskbar location phrases ("open youtube app from the taskbar" -> "youtube").
    if (!/^https?:\/\//i.test(rest)) {
      const stripped = rest
        .replace(/\s+(?:from|on|in)\s+(?:the\s+|my\s+)?(?:taskbar|start\s+menu|desktop|windows)\s*$/i, '')
        .replace(/\s+(?:windows|desktop)?\s*(?:app|application|icon|shortcut)\s*$/i, '')
        .trim();
      if (stripped && stripped !== rest) rest = stripped.replace(/^(?:the|my)\s+/i, '').trim();
    }
    const restWords = rest.split(' ');
    if (!rest || rest.length > 60 || restWords.length > 4 || ARTICLE.test(restWords[0])) return null;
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
