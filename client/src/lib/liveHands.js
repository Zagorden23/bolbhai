import { newRunId } from './api.js';
import { matchInstant } from './instantCommands.js';
import { spokenLanguageOf } from './languageId.js';

// The hands of a live talk: when the voice gets to see a picture, what it does on the screen, and what needs the user's
// own yes. No page and no timers here: the microphone drives it with tick(), because browsers slow the timers of a
// hidden tab down. The screen (liveScreen.js) and the voice line (voice.js) are handed in, so the tests run in Node.

const DONE_TALKING_MS = 700;
const FRAME_MS = 1000; // the voice takes one picture a second
const LOOK_MS = 500;
const ITS_TURN_MS = 2500; // after the user's words the voice answers them first; then it hears how the steps went
const MAX_CALLS = 40;
const MAX_IDLE = 3; // calls in a row that change nothing on the screen
const QUESTION_MS = 85_000; // the server forgets a held step after 90 seconds
const WATCH_MS = 10 * 60_000;

const set = (words) => new Set(words.split(' '));
const YES = set('yes yeah yep yup sure ok okay okey alright fine correct confirm confirmed agreed ahead do send haan han hanji ji theek thik bilkul kar karo karna bhej bhejo हाँ हां जी ठीक बिल्कुल बिलकुल कर करो भेज भेजो hyan hyaan হ্যাঁ হাঁ ঠিক কর করো করুন পাঠাও পাঠান sí si claro oui ja sim da はい 是 好 네');
const NO = set("no nope nah not don't dont never cancel stop leave nahi nahin nahi mat नहीं नही मत না naa nein non não いいえ 不 아니요");
const STOP = set("stop wait halt cancel enough no don't dont ruko ruk rukiye bas band roko रुको रुक रुकिए बस बंद रोको थांब thamo tham থামো থাম থামুন দাঁড়াও বন্ধ para alto stopp arrête やめて 停 멈춰");
const FILLER = set("please pls it that this now then just go for the a one minute second hey hmm hm um uh well oh karjak bolbhai bhai thanks thank you i'm i that's it's is hai है hain de dena दो दे देना accha acha achha अच्छा আচ্ছা দাও আছে yaar");

const wordsOf = (text) => String(text).toLowerCase().replace(/[\u200c\u200d]/g, '').replace(/’/g, "'").match(/[\p{L}\p{M}']+/gu) || [];
const only = (text, kind) => {
  const words = wordsOf(text);
  return words.length <= 6 && words.some((w) => kind.has(w)) && words.every((w) => kind.has(w) || FILLER.has(w));
};
/** A clear yes and nothing else: one word that is not known here, and it does not count. */
export const saidYes = (text) => only(text, YES);
export const saidNo = (text) => wordsOf(text).length <= 8 && wordsOf(text).some((w) => NO.has(w));
export const saidStop = (text) => only(text, STOP);
// A change of mind while steps run: "no wait, the other one". It takes the old steps back at once,
// a newer request cancels the queued ones; a plain answer to the voice is not one.
const REDIRECT = set('instead actually change changed different other');
/** The user is steering away from what is running, in their own words. */
export const saidRedirect = (text) => {
  const words = wordsOf(text);
  return words.length >= 3 && words.length <= 14 && words.some((w) => REDIRECT.has(w) || w === 'no' || w === 'not') && !saidStop(text);
};

// Recognizes Bengali (বাংলা), Banglish, Hindi (हिन्दी), Hinglish, and English accurately without letting
// Banglish slip into Hindi or letting a sudden Spanish/Chinese ASR glitch flip the call's language.
export function languageOf(text, fallbackLang = '') {
  return spokenLanguageOf(text, fallbackLang);
}

const ASKS_TO_SAVE =
  /\b(?:click|press|select|tap)\s+(?:the\s+)?["'“]?save\b|\b(?:and|then|please)\s+save\b|(?:^|[.!?]\s+)save\b|\bsave\s+(?:the|this|a|my|your|draft|file|note|document|changes?)\b|सेव\s*(?:कर|करो|करना)|সেভ\s*(?:কর|করো|করুন)/i;
const LEAVES_UNSAVED =
  /\b(?:unsaved|without saving|do not save|don['’]t save|skip (?:the )?sav(?:e|ing))\b|मत\s*सेव|সেভ\s*করবেন\s*না/i;
const SAVE_DONE = /\b(?:ctrl\+s|cmd\+s|save)\b/i;

/** Whether the user's request explicitly requires saving (and wasn't overridden by "without saving"). */
export function requiresSave(text) {
  const s = String(text || '').trim();
  return Boolean(s && ASKS_TO_SAVE.test(s) && !LEAVES_UNSAVED.test(s));
}
const DOES = { click: 'Click', double_click: 'Double-click', right_click: 'Right-click', move: 'Point at', drag: 'Drag', type: 'Type into', key: 'Press', scroll: 'Scroll', open: 'Open', wait: 'Wait', monitor: 'Look at monitor', controls: 'Read controls', find_ui: 'Find UI element', installed_apps: 'List installed apps', setting: 'Device setting' };
const describe = ({ action, target, text, setting, value, change }) => {
  if (action === 'setting' && setting) {
    if (change) return `${change > 0 ? 'Raise' : 'Lower'} ${setting.replace('_', ' ')} by ${Math.abs(change)}%`;
    if (value !== undefined) return `Set ${setting.replace('_', ' ')} to ${value}`;
    return `Check ${setting.replace('_', ' ')}`;
  }
  return `${DOES[action] || action || ''} ${(['key', 'open', 'monitor'].includes(action) && text) || target || text || ''}`.trim();
};
const RUNNING = { status: 'Running. The next picture shows the result.' };

/**
 * `say`: turn(picture, text) and frame(picture) to the voice, answer(call, response, scheduling), playing().
 * `on`: work({ device, steps, at, waiting } or null), ask(question or null), marks(annotations), stop().
 */
export function liveHands({ screen, say, on }) {
  let now = Date.now();
  let loudAt = 0; // the user makes a sound
  let wordsAt = 0; // their words arrive
  let voiceAt = 0; // the voice does something
  let making = false; // the voice is still making its answer
  let turn = {}; // of the voice: { open, spoke, used } and what it answers: { watched, told, steps, left }
  let nextTurn = null; // Google says late that a turn is over, so the answer to news can be the turn after it
  let frameAt = 0;
  let lookedAt = 0;
  let order = { run: newRunId(), said: '', did: '', calls: 0, idle: 0 };
  let latest = ''; // the user's newest sentence
  let fresh = false; // they said something since the last steps
  let active = false; // the voice is in the middle of an order
  let device = ''; // the name of the one it works on
  let busy = null; // steps are being carried out
  let news = null; // what the voice hears as soon as nobody talks: { text, picture, at, delay, watched }
  let held = null; // the step that waits for the user's yes
  let watching = null; // { what, until, at, gap }
  let moved = false; // the last steps were not done because the screen had changed
  let nudged = false;
  let lastInstant = null; // the last scroll the user asked for in plain words: { direction, amount, at }
  let redirectArmed = false; // the sentence now coming began while steps were running, so a change of mind takes them back
  let sessionLang = ''; // remembered language of this call to resist 1-word ASR drift into Spanish/Chinese
  const dryRunOn = () => (typeof on.dryRun === 'function' ? on.dryRun() : Boolean(on.dryRun)); // the user only wants to see the plan

  const working = () => active || Boolean(busy || news || held || watching);
  const tell = (text, more) => {
    const sample = wordsOf(latest).length > 2 ? latest : order.said;
    const lang = languageOf(sample, sessionLang);
    if (lang && lang !== "the language of the user's last sentence") sessionLang = lang;
    news = { text: `[${text} Speak ${lang}.]`, at: now, ...more };
  };
  // The voice forgets old pictures and steps, and after a broken line it knows nothing of them.
  const wish = () => {
    const said = order.said && ` The user said: "${order.said.trim().slice(-500)}".`;
    const did = order.did && ` Your steps so far: ${order.did.slice(-1500)}. Go on from there, and never start over.`;
    return said + did;
  };
  const ask = (question) => {
    held = question;
    on.ask(question);
  };
  const rest = () => {
    active = false;
    on.work(null);
  };

  const report = ({ did, error, failed, left, held: question, stopped, rejected, dryRun, wouldDo, matches, apps, controls, settings, settingsSummary, hits, hitSummary, unmoved }, cloud) => {
    if (did) order.did += `${order.did && '; '}${did}`;
    if (stopped) rest();
    else if (dryRun) tell(`Nothing was done, because this is a dry run. You would have done: ${wouldDo || 'the steps'}. Tell the user in one short sentence what would have happened, and ask whether to do it for real.`);
    else if (question) {
      ask({ ...question, cloud, expiresAt: now + QUESTION_MS, said: '' });
      tell(`This is the screen now. The next step has not happened, because it needs the yes of the user: ${question.title}. Ask them in one short question whether to do it, and wait for their answer.`);
    } else if (rejected) tell('The user said no, so it was not done. Ask in one short sentence what they want instead.');
    else if (error) tell(`${failed ? `"${failed}" did not work, and nothing after it was done` : 'It did not work'}: ${error} This is the screen now.${wish()} Try another way, or tell the user.`);
    else if (Array.isArray(settings) && settings.length && !left) {
      const failedSetting = settings.find((s) => s.reached === false);
      const summary = settingsSummary || settings.map((s) => `${s.setting}: ${s.before ?? '?'} -> ${s.now ?? s.wanted}`).join('; ');
      if (failedSetting) {
        order.idle += 1;
        tell(`Measured directly on the device: ${summary}. That setting did NOT reach what was asked. Tell the user honestly and do NOT claim it worked and do NOT randomly click the screen.${wish()}`, { steps: false });
      } else {
        order.idle = 0;
        tell(`Verified directly on the device: ${summary}. Tell the user this exact measured result in one short sentence and call finish.${wish()}`, { steps: false });
      }
    } else if (Array.isArray(apps)) {
      const summary = apps.length
        ? apps.slice(0, 15).map((a) => `${a.name}${a.version ? ` (${a.version})` : ''}`).join(', ')
        : 'NONE FOUND';
      tell(`Verified installed apps on this PC: ${summary}. NEVER uninstall or click a different app if the requested app is not in this verified list.${wish()}`);
    } else if (Array.isArray(matches)) {
      const summary = matches.length
        ? matches.slice(0, 12).map((m) => `[${m.role}] "${m.name}" at (x=${m.cx ?? m.x}, y=${m.cy ?? m.y})`).join('; ')
        : 'NONE VISIBLE ON SCREEN';
      tell(`Verified UI matches in the active window: ${summary}. Use ONLY these exact verified coordinates, or scroll / use the window search box if none matched.${wish()}`);
    } else if (Array.isArray(controls) && !left && !hitSummary && !hits?.length) {
      const summary = controls.length
        ? controls.slice(0, 16).map((c) => `[${c.role}] "${c.name}"${c.state ? ` (${c.state})` : ''} at (x=${Math.round(c.x + c.w / 2)}, y=${Math.round(c.y + c.h / 2)})`).join('; ')
        : 'NONE';
      tell(`Visible controls in the active window: ${summary}.${wish()}`);
    } else {
      const more = { steps: true, delay: cloud ? 600 : 0 }; // the video is a little behind
      const hitNote = hitSummary ? ` Grounding check: ${hitSummary}.` : '';
      const stuckHit = Boolean(unmoved) || (Array.isArray(hits) && hits.some((h) => h.before !== undefined && h.now !== undefined && h.before === h.now));
      if (stuckHit) order.idle += 1;
      const stuckWarn = stuckHit ? ' WARNING: that control did NOT change — do NOT claim it worked and do NOT click randomly; use device_control for OS settings or try a different verified control.' : '';
      if (left) tell(`Only the first of your steps are done, and this is the screen now.${hitNote}${stuckWarn}${wish()} Not done yet, because the screen could change before it: ${left}. If it fits this picture, do all of it now, with the places in this picture. Look at each field first: when there is text in it already, type with replace.`, { ...more, left });
      else tell(`Your steps are done, and this is the screen now.${hitNote}${stuckWarn} Check in it that they did what you wanted.${wish()} Go on, or if it is all done, call finish and say so in one short sentence.`, more);
    }
  };

  /** Runs `job` and tells the voice how it went, unless the user stopped it meanwhile. */
  const carry = async (work, cloud, job) => {
    const mine = {};
    busy = mine;
    active = true;
    news = null;
    watching = null;
    nudged = false;
    on.work(work);
    const res = await job().catch((err) => ({ error: err.message }));
    if (busy !== mine) return;
    busy = null;
    if (res.look) tell(`Nothing was done yet. ${res.look}${wish()}`);
    else report(res, cloud);
  };

  const answer = (yes) => {
    if (!held || busy) return;
    const { token, title, cloud } = held;
    ask(null);
    carry({ device, steps: yes ? [title] : [] }, cloud, () => screen.act({ run: order.run, token, approved: yes }));
  };

  const halt = () => {
    busy = null;
    news = null;
    watching = null;
    if (held) ask(null);
    rest();
  };

  const computer = (call) => {
    const { steps, device: wanted } = call.args || {};
    const no = (error, scheduling = 'WHEN_IDLE') => say.answer(call, { error: `Nothing was done. ${error}` }, scheduling);
    if (screen.covered()) return no('The user has covered the screen with the blindfold. Ask them to take it off.');
    if (busy) return no('Your last steps are still running. The next picture shows the result.', 'SILENT');
    if (held && saidYes(held.said)) {
      say.answer(call, RUNNING, 'SILENT');
      return answer(true);
    }
    // The voice cannot answer its own question, not even by clicking on the button for it.
    if (held && !held.said) return no('The step before still needs the yes of the user. Wait for their answer.', 'SILENT');
    const target = screen.aim(wanted);
    if (!target) return no(wanted ? `No connected device is called "${wanted}".` : 'No device of the user is connected. Tell them to connect one in Karjak Live, under My Computer.');
    if (fresh) Object.assign(order, { run: newRunId(), calls: 0, idle: 0 });
    fresh = false;
    order.calls += 1;
    if (order.calls > MAX_CALLS) return no('You have been at this for very long. Ask the user whether to go on.');
    if (order.idle >= MAX_IDLE) {
      order.idle = 0;
      return no(`Your last ${MAX_IDLE} tries changed nothing on the screen. Try another way, or tell the user what is in the way.`);
    }
    say.answer(call, RUNNING, 'SILENT');
    device = target.name;
    const list = Array.isArray(steps) ? steps : [];
    const withdrawn = held?.token; // they said something else than yes or no, and this is what came of it
    if (held) ask(null);
    const { run } = order;
    const place = list.find((s) => s?.x != null && s?.y != null);
    return carry({ device, steps: list.map(describe), at: place }, target.cloud, async () => {
      if (withdrawn) await screen.act({ run, token: withdrawn, approved: false }).catch(() => {});
      if (!target.seen && list.some((s) => !['open', 'wait', 'monitor', 'installed_apps', 'setting', 'controls'].includes(s?.action))) {
        await screen.open(run);
        return { look: `This is the screen of "${device}". Give your steps for this picture.` };
      }
      moved = Boolean(place) && !moved && (await screen.moved(place));
      if (moved) return { look: 'The screen has changed since your last picture. This is how it looks now.' };
      return screen.act({ run, steps: list, ...(dryRunOn() ? { dryRun: true } : {}) });
    });
  };

  const lookCloser = async (call) => {
    say.answer(call, { status: 'The next picture shows it.' }, 'SILENT');
    active = true;
    const picture = await screen.zoom(call.args || {});
    if (!active || busy) return;
    if (picture) tell('This is the part of the screen that you wanted to see. For the computer tool, use the places in the whole picture.', { picture });
    else tell('There is no picture of a screen now.');
  };

  const watch = (call) => {
    say.answer(call, { status: 'Watching. You get a new picture when the screen changes.' }, 'SILENT');
    const what = String(call.args?.what || '').slice(0, 300).replace(/[.\s]+$/, '');
    active = true;
    turn.watched = false;
    watching = watching ? { ...watching, what } : { what, until: now + WATCH_MS, at: now, gap: 4000 };
    on.work({ waiting: what });
  };

  const finish = (call) => {
    // Goal-completion save guard: if the user explicitly asked to save and no save step was done yet, ask once.
    if (active && !nudged && requiresSave(order.said) && !SAVE_DONE.test(order.did)) {
      nudged = true;
      say.answer(call, { error: 'Not finished yet: the user asked to save, and no save step has been carried out yet. Save first, check the screen, then call finish.' }, 'WHEN_IDLE');
      return;
    }
    say.answer(call, { status: 'ok' }, 'SILENT');
    if (!busy && !news && !held) halt();
  };

  const deviceControl = (call) => {
    const { setting, value, change, device: wanted } = call.args || {};
    const step = { action: 'setting', setting, ...(value !== undefined ? { value } : {}), ...(change !== undefined ? { change } : {}), target: setting || 'device setting' };
    return computer({ ...call, args: { steps: [step], ...(wanted ? { device: wanted } : {}) } });
  };

  const TOOLS = { computer, device_control: deviceControl, look_closer: lookCloser, wait_for: watch, finish };

  const checkQuestion = () => {
    if (now > held.expiresAt) {
      ask(null);
      tell('The user did not answer in time, so it was not done. Say so in one short sentence.');
    } else if (held.said && now - Math.max(wordsAt, loudAt) > DONE_TALKING_MS) {
      if (saidYes(held.said)) answer(true);
      else if (saidNo(held.said)) answer(false);
    }
  };

  const checkWatch = () => {
    if (now > watching.until) {
      tell(`10 minutes have passed, and you are still waiting for this: ${watching.what}. Tell the user in one short sentence.`);
      watching = null;
    } else if (now - watching.at > watching.gap && now - lookedAt >= LOOK_MS) {
      lookedAt = now;
      if (!screen.news()) return;
      Object.assign(watching, { at: now, gap: Math.min(30_000, watching.gap * 1.5) });
      tell(`You are waiting for this: ${watching.what}. The screen has changed, and this is how it looks now. If it has happened, tell the user or go on with what they asked. If not, say nothing at all and call wait_for again.`, { watched: true });
    }
  };

  const deliver = () => {
    // A noisy room must not keep the voice waiting, so after a while only real words count.
    const talking = now - loudAt < DONE_TALKING_MS && (now - news.at < 4000 || now - wordsAt < 1500);
    const itsTurn = loudAt > news.at && voiceAt < loudAt && now - loudAt < ITS_TURN_MS;
    if (talking || itsTurn || (making && now - voiceAt < 1500) || now - news.at < (news.delay || 0)) return;
    const { text, picture, watched, steps, left } = news;
    const same = steps && !screen.news() ? ' [Hardly anything has changed on it. If something is still opening, use a wait step. Never repeat a click that may have worked.]' : '';
    if (steps) order.idle = same ? order.idle + 1 : 0;
    news = null;
    const answers = { watched, steps, left, told: true };
    if (turn.open) nextTurn = answers;
    else turn = answers;
    if (held) held.told = true;
    say.turn(picture || screen.take(), text + same);
  };

  /** A sentence of the user in writing, with the screen they see. */
  const write = (text) => say.turn(screen.take(), `${text} [Speak ${languageOf(text)}.]`);

  /**
   * A plain wish typed in the talk ("scroll down", "open Notepad"): done at once through the same
   * server gate as model steps, with no model round-trip. False when it is not one known action,
   * or something is already running or waiting: then the words go to the voice as before.
   */
  const instant = (text) => {
    if (held || busy || screen.covered()) return false;
    const target = screen.aim();
    if (!target) return false;
    const hit = matchInstant(text, { lastScroll: lastInstant, now });
    if (!hit) return false;
    if (fresh) Object.assign(order, { run: newRunId(), calls: 0, idle: 0 });
    fresh = false;
    order.calls += 1;
    device = target.name;
    const scrolled = hit.steps.find((s) => s.action === 'scroll');
    if (scrolled) lastInstant = { direction: scrolled.direction, amount: scrolled.amount, at: now };
    const dry = dryRunOn();
    carry({ device, steps: hit.steps.map(describe) }, target.cloud, async () => {
      if (!target.seen && hit.steps.some((s) => !['open', 'wait', 'monitor', 'setting'].includes(s.action))) {
        await screen.open(order.run);
        return { look: `This is the screen of "${device}". Nothing was done yet, because nobody had seen it. The wish can be said or typed again now.` };
      }
      return screen.act({ run: order.run, steps: hit.steps, ...(dry ? { dryRun: true } : {}) });
    });
    return true;
  };

  /** What the user says or types. */
  const heard = (piece) => {
    const isNew = voiceAt >= wordsAt;
    latest = isNew ? piece : latest + piece;
    if (isNew && !active) Object.assign(order, { said: piece, did: '' });
    else order.said += `${isNew && order.said ? ' … ' : ''}${piece}`;
    wordsAt = now;
    fresh = true;
    if (isNew) redirectArmed = Boolean(busy) && !held;
    if (working() && !held && saidStop(latest)) {
      halt();
      on.stop();
    } else if (redirectArmed && busy && !held && saidRedirect(latest)) {
      redirectArmed = false;
      halt();
      on.stop();
    }
  };

  return {
    /** Every 40 ms. `loud`: the user makes a sound, and the voice does not. */
    tick(time, loud) {
      now = time;
      const began = loud && now - loudAt > DONE_TALKING_MS;
      if (loud) loudAt = now;
      screen.tick(now, began);
      // A picture that comes while the user talks belongs to their words. In between, the voice would not look at it.
      if (now - loudAt < 400 && now - frameAt >= FRAME_MS && now - lookedAt >= LOOK_MS) {
        lookedAt = now;
        if (screen.news()) {
          frameAt = now;
          say.frame(screen.take());
        }
      }
      if (held && !busy) checkQuestion();
      if (watching && !busy && !news) checkWatch();
      if (news) deliver();
    },
    /** A tool call of the voice. False when it is not for the hands. */
    call(call) {
      voiceAt = now;
      making = true;
      if (!Object.hasOwn(TOOLS, call.name)) return false;
      Object.assign(turn, { open: true, used: true });
      TOOLS[call.name](call);
      return true;
    },
    async show({ marks }) {
      const { annotations, onScreen } = await screen.mark(marks);
      on.marks(annotations);
      return { shown: annotations.length, where: onScreen ? 'on the screen of the device' : 'on the picture of the screen in BolBhai' };
    },
    heard(piece) {
      heard(piece);
      // Only what comes after the voice has asked, and never its own words from the loudspeaker.
      if (held?.asked && !say.playing()) held.said += piece;
    },
    typed(text) {
      if (held && (saidYes(text) || saidNo(text))) {
        answer(saidYes(text));
        return;
      }
      voiceAt = now; // typing is always a sentence of its own
      heard(text);
      if (held) held.said += ` ${text}`;
      if (instant(text)) return;
      write(text);
    },
    write,
    /** What the voice does: 'speaks', 'made' its whole answer (it may still be speaking it), or its turn is 'over'. */
    voice(does) {
      if (does === 'speaks') {
        voiceAt = now;
        making = true;
        Object.assign(turn, { open: true, spoke: true });
        if (held?.told) held.asked = true;
        return;
      }
      making = false;
      if (does === 'made') return;
      const { spoke, used, watched, told, steps, left } = turn;
      turn = nextTurn || {};
      nextTurn = null;
      if (watched && spoke) watching = null; // it told the user
      if (used || busy || news || held || watching || !active) return;
      if (told && !nudged && (steps || !spoke)) {
        nudged = true;
        // Now and then it only says what comes next, and does nothing.
        if (left) tell(`You have still not done this: ${left}. If it fits the screen, do it now with the computer tool.`);
        else tell('You called no tool, so nothing more was done. If a part of what the user asked for is still missing, do it now with the computer tool. If everything is done, only call finish.');
      } else rest();
    },
    /** The line broke and is back: the new voice knows only what was said. */
    resume() {
      screen.forget();
      turn = {};
      nextTurn = null;
      making = false;
      if (held) tell(`This is the screen now.${wish()} One step has not happened, because it needs the yes of the user: ${held.title}. Ask them again whether to do it.`);
      else if (active && !busy) tell(`This is the screen now.${wish()} Go on where you were.`);
    },
    answer,
    halt,
    working,
  };
}
