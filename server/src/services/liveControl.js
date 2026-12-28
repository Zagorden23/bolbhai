import mongoose from 'mongoose';
import { Device } from '../models/Device.js';
import { HttpError, cleanString } from '../utils/validate.js';
import { workingUrl } from '../utils/web.js';
import { recordAudit } from './agent.js';
import { cloudCommand } from './cloudComputer.js';
import { activeDevice } from './computers.js';
import { bridgeStatus, sendDesktopCommand, trackRun } from './desktopBridge.js';
import { describeHits, describeMeasuredSettings, misclickedHit, notForDevice, settingOrder, unmoved, wrongWindowOpened } from './deviceSettings.js';
import { activeRuns } from './runs.js';
import { isRisky, looksLikeSecretText, isSensitiveLabel, requestApproval, resolveApproval } from './safetyGate.js';
import { desktopCommand, pickComputer, screenAnswer, screenMarks } from './tools.js';
import { NO_PICTURES, picturesAllowed } from './traffic.js';

// The hands of a live talk. The AI hears the user and sees the screen in the user's browser (client/src/lib/liveScreen.js),
// and what it wants to do comes here: a few steps at once, for one of the user's own devices or their cloud computer.
const MAX_STEPS = 8;
const ORDER_MS = 10 * 60_000;
const MARKS_MS = 12_000;

const lastFrontmost = new Map(); // device -> frontmostApp from last screen step

/** The steps of one call as the computers take them, checked. Text with a place is a click there first, and with `replace` the old text goes. */
export function liveCommands(steps, { frontmostApp = '' } = {}) {
  if (!Array.isArray(steps) || !steps.length) throw new Error('Give the steps to do.');
  if (steps.length > MAX_STEPS) throw new Error(`Nothing was done: give at most ${MAX_STEPS} steps at once, then look at the new picture.`);
  return steps.flatMap((given, i) => {
    const replace = String(given?.replace) === 'true';
    // The model also puts it this way: a click with the text that has to replace the old one there.
    const step = replace && given.action === 'click' && given.text ? { ...given, action: 'type' } : given;
    const label = cleanString(step?.target, 120);
    const text = String(step?.text ?? '');
    const number = Number(/\d+/.exec(text)?.[0]);
    const cmd = desktopCommand({
      ...step,
      target_label: label,
      ...(step?.action === 'open' ? { target: text || label } : {}),
      query: step?.query || text || label, // find_ui / installed_apps
      text: step?.action === 'type' ? text.replace(/[\r\n]+$/, '') : text, // Enter can send something, so it is a step of its own
      direction: step?.direction === 'up' || step?.direction === 'down' ? step.direction : /up/i.test(text) ? 'up' : 'down',
      amount: Number(step?.amount) || number || undefined,
      ms: Number(step?.ms) || number * 1000,
    });
    const clickWasRisky = given?.action === 'click' && isRisky('click', label, { frontmostApp });
    const named = clickWasRisky || isRisky(cmd.action, label, { keys: cmd.keys, text: cmd.action === 'open' ? cmd.target : cmd.text, frontmostApp, setting: cmd.setting, value: cmd.value });
    const sensitiveTarget = cmd.action !== 'screenshot' && isSensitiveLabel(label);
    const unwaivable = (cmd.action === 'type' && looksLikeSecretText(cmd.text)) || sensitiveTarget;
    const risky = named || (String(step.risky) === 'true' && !/\bsave\b/i.test(label)); // the AI calls saving risky now and then
    const before = steps[i - 1];
    if (cmd.action === 'type' && replace && step.x == null && (!before || before.action === 'type')) {
      throw new Error(`Nothing was done: "${label}" has no place, so the text could go anywhere. Give x and y of the field with every text that replaces the old one.`);
    }
    const there = before?.action === 'click' && Math.hypot(before.x - step.x, before.y - step.y) < 15; // clicked already
    const atRisky = clickWasRisky || isRisky('click', label, { frontmostApp });
    const at = cmd.action === 'type' && step.x != null && step.y != null && !there ? [{ ...desktopCommand({ action: 'click', x: step.x, y: step.y, target_label: label }), risky: atRisky, unwaivable: sensitiveTarget, _forType: true }] : [];
    const old = cmd.action === 'type' && replace ? [{ ...desktopCommand({ action: 'key', keys: 'ctrl+a', target_label: label }), risky: atRisky, unwaivable: sensitiveTarget, _forType: true }] : [];
    return [...at, ...old, { ...cmd, risky, unwaivable }];
  });
}

const AIMED = ['click', 'double_click', 'right_click', 'drag'];
const OPENS_MORE = /\b(button|link|menu|icon)$/i;
const CHANGES_NOTHING = /^((ctrl|cmd)\+a|tab)$/i;
const PASSIVE_ACTIONS = new Set(['controls', 'taskbar', 'find_ui', 'installed_apps', 'wait', 'move', 'screenshot']);

/**
 * The steps up to the first one that can change the screen. The AI aimed what comes after it at a picture that is old by
 * then: a form that is not there yet takes no text, and the next click saves the text of the one before again.
 */
export function foreseeable(commands) {
  const end = commands.findIndex((c, i) => {
    const before = commands.slice(0, i);
    if (before.some(({ action, setting }) => action === 'open' || (action === 'setting' && (setting === 'page' || setting === 'lock')))) {
      return c.action !== 'wait';
    }
    const last = before.findLast((b) => !CHANGES_NOTHING.test(b.keys || '') && !PASSIVE_ACTIONS.has(b.action) && !(b.action === 'setting' && b.setting !== 'page' && b.setting !== 'lock'));
    if (!last) return false;
    if (AIMED.includes(c.action)) return last.action !== 'type';
    if (c.action === 'type' && last._forType) return false; // synthetic click+ctrl+a generated for this very type step
    if (c.action === 'type' && last.action === 'key' && /\b(enter|return)\b/i.test(last.keys || '')) return true;
    return c.action === 'type' && AIMED.includes(last.action) && OPENS_MORE.test(last.label);
  });
  return end < 0 ? commands : commands.slice(0, end);
}

const DOES = { click: 'Click', double_click: 'Double-click', right_click: 'Right-click', drag: 'Drag', key: 'Press', open: 'Open', type: 'Type', taskbar: 'Read taskbar icons', find_ui: 'Find on screen', installed_apps: 'Check installed apps', controls: 'Read screen controls' };

/** A step in words, for the question to the user. */
export const describeStep = ({ action, label, keys, target, ...step }) =>
  action === 'setting' ? settingOrder(step) : `${DOES[action] || action} ${action === 'key' ? `${keys}${label ? ` (${label})` : ''}` : label || target || ''}`.trim();

/** Steps in words, for the AI. The click into a field is left out when its text follows. */
const inWords = (commands, longest = Infinity) =>
  commands
    .filter(({ action, label }, i) => action === 'type' || !commands.slice(i + 1).some((next) => next.action === 'type' && next.label === label))
    .map((c) => `${describeStep(c)}${c.text ? ` "${c.text.slice(0, longest)}${c.text.length > longest ? '…' : ''}"` : ''}`)
    .join('; ');

const orders = new Map(); // userId -> the order the user gave last in a talk: { run, stop, forget }

/** The switch that ends everything of one order: Stop, Esc twice, the user's own mouse, or their next order. */
function orderOf(userId, run) {
  const key = String(userId);
  const last = orders.get(key);
  if (run && last?.run === run) return last.stop;
  last?.stop.abort();
  last?.forget();
  const stop = new AbortController();
  const untrack = trackRun(userId, stop);
  stop.signal.addEventListener('abort', untrack, { once: true });
  const forget = () => {
    clearTimeout(timer);
    untrack();
    if (orders.get(key)?.stop === stop) orders.delete(key);
  };
  const timer = setTimeout(forget, ORDER_MS);
  timer.unref();
  orders.set(key, { run, stop, forget });
  return stop;
}

/** The device a talk is about: 'cloud', or the id of one of the user's own. */
async function targetOf(user, device) {
  if (device === 'cloud') {
    pickComputer(user, 'cloud');
    return { cloud: true, name: 'the cloud computer' };
  }
  const own = mongoose.isObjectIdOrHexString(device) && (await Device.findOne({ _id: device, userId: user._id }).lean());
  if (!own) throw new Error('No device is connected that you could use. Tell the user how to connect one.');
  const { online, info } = bridgeStatus(own._id);
  if (!online) throw new Error(`"${own.name}" is not connected right now. Ask the user to press Connect again next to it in Karjak Live, under My Computer.`);
  return { cloud: false, id: String(own._id), name: own.name, info };
}

async function carryOut(user, target, commands, { pace, have, run, fresh, signal }) {
  const mac = target.info?.platform === 'darwin';
  const steps = await Promise.all(
    commands.map(async ({ risky, unwaivable, _forType, ...step }) => {
      if (step.action === 'open') return { ...step, target: await workingUrl(step.target) };
      return mac && step.keys === 'ctrl+a' ? { ...step, keys: 'cmd+a' } : step;
    }),
  );
  if (target.cloud) return cloudCommand(user, { steps }, { signal, picture: false }); // the browser has its live picture
  if (steps.length === 1 && ['find_ui', 'installed_apps', 'controls', 'taskbar', 'setting'].includes(steps[0].action)) {
    const res = await sendDesktopCommand(target.id, { ...steps[0], runId: run, fresh }, { signal, timeoutMs: 25_000 });
    return { ...res, done: res?.ok ? 1 : 0, error: res?.ok ? '' : res?.error || 'Could not complete that device command.' };
  }
  if (target.info.live) return sendDesktopCommand(target.id, { steps, pace, have, runId: run, fresh }, { signal, timeoutMs: 90_000 });
  // Bridges before 2.2 take one step at a time, and each gives a picture.
  let result = {};
  for (const [done, step] of steps.entries()) {
    const next = await sendDesktopCommand(target.id, { ...step, runId: run, fresh: fresh && !done }, { signal });
    if (!next.ok) return { ...result, done, error: next.error || 'The step did not work.' };
    result = next;
  }
  return { ...result, done: steps.length, error: '' };
}

/**
 * Carries out what the AI asked for in a talk, and answers with { did, error, failed, left, held, stopped } and the new
 * picture. `failed` is the step that did not work, and `left` what the AI has to look at the new picture for first.
 * With Guard on, a step that sends, pays or deletes is held back, and so is everything after it: `held` is the question
 * for the user, and the same function with its token goes on after their yes.
 */
export async function liveAct(user, body, gone) {
  if (!picturesAllowed()) throw new HttpError(429, NO_PICTURES);
  const run = cleanString(body.run, 60);
  const have = cleanString(body.have, 60);
  let { device } = body;
  let commands;
  let left = '';
  let agreed = false;
  if (body.token) {
    const answer = resolveApproval(body.token, user._id, body.approved === true, '', (entry) => Boolean(entry.args?.steps));
    if (!answer.found || !answer.args?.steps) throw new HttpError(404, 'That question has expired. Ask BolBhai again.');
    recordAudit(user._id, { kind: 'approval', mode: 'act', title: `${answer.approved ? 'Approved' : 'Rejected'}: ${answer.title}`.slice(0, 180), status: answer.approved ? 'approved' : 'rejected' });
    if (!answer.approved) return { rejected: true };
    agreed = true;
    ({ device, steps: commands, left } = answer.args);
  }

  const frontmostKey = `${user._id}:${device || ''}`;
  const frontmostApp = cleanString(lastFrontmost.get(frontmostKey) || body.frontmostApp || '', 80);

  // A dry run only shows the plan: the same checks as a real call, but nothing is carried out,
  // held, or rotated away, so previewing can never cancel the talk it previews.
  if (!body.token && body.dryRun === true && Array.isArray(body.steps)) {
    try {
      const all = liveCommands(body.steps, { frontmostApp });
      const cmds = foreseeable(all);
      recordAudit(user._id, {
        runId: run,
        kind: 'cursor',
        mode: 'act',
        title: `Dry run: ${cmds.map(describeStep).join(', ') || 'steps'}`.slice(0, 180),
        detail: inWords(cmds).slice(0, 600),
        status: 'ok',
      });
      return { dryRun: true, wouldDo: inWords(cmds, 60), steps: cmds.map(describeStep) };
    } catch (err) {
      return { dryRun: true, error: cleanString(err.message, 400) };
    }
  }

  const { signal } = orderOf(user._id, run);
  if (signal.aborted) return { stopped: true };
  const startedAt = Date.now();
  let target;
  let all;
  let result = { done: 0, error: '' };
  let held = null;
  try {
    if (!commands) {
      all = liveCommands(body.steps, { frontmostApp });
      commands = foreseeable(all);
      left = inWords(all.slice(commands.length));
    }
    const settings = commands.every(({ action }) => action === 'setting'); // nothing on the screen is touched
    if (!settings && activeRuns(user._id).some((r) => r.mode === 'act' || r.mode === 'guide')) throw new Error('A task is running in Karjak Live now and may use the same screen. Wait for its report, or end it with stop_task.');
    if (settings && (!device || device === 'cloud')) device = activeDevice(user); // the cloud computer has no sound and no battery
    target = await targetOf(user, device);
    const blocked = !target.cloud && notForDevice(target.name, target.info, all || commands);
    if (blocked) throw new Error(blocked);
    const first = commands.findIndex((c, i) => (c.unwaivable || (user.prefs?.guardMode !== false && c.risky)) && !(agreed && i === 0));
    const now = first < 0 ? commands : commands.slice(0, first);
    if (now.length) {
      result = await carryOut(user, target, now, { pace: user.prefs?.actionSpeed, have, run, fresh: agreed, signal: AbortSignal.any([signal, gone]) });
      if (result?.frontmostApp) {
        if (lastFrontmost.size > 200) lastFrontmost.clear();
        lastFrontmost.set(frontmostKey, cleanString(result.frontmostApp, 80));
      }
    }
    if (first >= 0 && !result.error) {
      const steps = commands.slice(first);
      const title = describeStep(steps[0]);
      const gate = requestApproval({ userId: user._id, tool: 'desktop', title, detail: `On ${target.name}`, args: { device, steps, left }, signal });
      held = { token: gate.token, title, detail: `On ${target.name}`, expiresAt: gate.expiresAt };
    }
  } catch (err) {
    if (signal.aborted || gone.aborted) return { stopped: true };
    result = { done: 0, error: err.message };
  }
  const error = cleanString(result.error, 400);
  recordAudit(user._id, {
    runId: run,
    kind: held ? 'approval' : 'cursor',
    mode: 'act',
    title: `By voice: ${(commands || []).map(describeStep).join(', ') || 'steps'}`.slice(0, 180),
    detail: held ? `Awaiting confirmation: ${held.title}` : error,
    status: held ? 'pending' : error ? 'error' : 'ok',
    durationMs: Date.now() - startedAt,
  });
  const done = result.done ?? 0; // a device that failed as a whole may not say it
  const seen = result.image || Array.isArray(result.parts) ? { ...screenAnswer(result, have), cursor: result.cursor || null } : {};
  const openedStep = (commands || []).slice(0, done).findLast((c) => c.action === 'open');
  const misclick = misclickedHit(result.hits);
  const wrongApp = openedStep ? wrongWindowOpened(openedStep.target, result) : null;
  return {
    did: inWords((commands || []).slice(0, done), 60),
    error,
    failed: error && commands?.[done] ? describeStep(commands[done]) : '',
    left: held || error ? '' : left,
    held,
    ...(result.frontmostApp ? { frontmostApp: cleanString(result.frontmostApp, 80) } : {}),
    ...(result.frontmostTitle ? { frontmostTitle: cleanString(result.frontmostTitle, 160) } : {}),
    ...(result.openedApp ? { openedApp: cleanString(result.openedApp, 100) } : {}),
    ...(Array.isArray(result.taskbar) ? { taskbar: result.taskbar.slice(0, 50) } : {}),
    ...(Array.isArray(result.matches) ? { matches: result.matches.slice(0, 40) } : {}),
    ...(Array.isArray(result.apps) ? { apps: result.apps.slice(0, 80) } : {}),
    ...(Array.isArray(result.controls) ? { controls: result.controls.slice(0, 80) } : {}),
    ...(Array.isArray(result.settings) ? { settings: result.settings.slice(0, 10), settingsSummary: describeMeasuredSettings(result.settings) } : {}),
    ...(Array.isArray(result.hits) ? { hitSummary: describeHits(result.hits), unmoved: unmoved(result.hits) } : {}),
    ...(misclick ? { misclicked: misclick } : {}),
    ...(wrongApp ? { wrongApp } : {}),
    ...seen,
  };
}

/** A part of the screen in full sharpness. Only the Windows program can do that; the browser cuts it out for the others. */
export async function liveZoom(user, { device, x, y, width, height } = {}) {
  if (!picturesAllowed()) throw new HttpError(429, NO_PICTURES);
  const target = await targetOf(user, device).catch(() => null);
  if (!target?.info?.live) return { image: '' };
  const [zx, zy, zw, zh] = [x, y, width, height].map((n) => Math.max(0, Math.min(1000, Number(n) || 0)));
  const result = await sendDesktopCommand(target.id, { action: 'zoom', x: zx, y: zy, width: zw, height: zh }, { timeoutMs: 8000 }).catch(() => null);
  return { image: result?.ok ? screenAnswer(result, '').image : '' };
}

/** Marks for the picture in the browser, drawn on the device's real screen too when it can do that. */
export async function liveMarks(user, { device, marks } = {}) {
  // The live models give the middle of a box, whatever they are told; the picture and the devices take its corner.
  const corner = (m) => (m?.kind === 'box' ? { ...m, x: Math.max(0, m.x - (m.width || 0) / 2), y: Math.max(0, m.y - (m.height || 0) / 2) } : m);
  const annotations = screenMarks(Array.isArray(marks) ? marks.map(corner) : marks);
  const target = await targetOf(user, device).catch(() => null);
  const drawn = target?.info?.marks ? await sendDesktopCommand(target.id, { action: 'draw', marks: annotations, ms: MARKS_MS }, { timeoutMs: 8000 }).catch(() => null) : null;
  return { annotations, onScreen: Boolean(drawn?.ok) };
}
