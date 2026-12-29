import { DateTime } from 'luxon';
import { Schedule, ScheduleRun } from '../models/Schedule.js';
import { Conversation } from '../models/Conversation.js';
import { Message } from '../models/Message.js';
import { User } from '../models/User.js';
import { runAgent, extractFinalText } from './agent.js';
import { isPcModel } from './providers.js';
import { computeNextRun, normalizeTimezone } from '../utils/scheduleUtils.js';
import { log } from '../utils/logger.js';
import { forgetUnused } from './forget.js';
import { truncate } from '../utils/validate.js';
import { mailConfigured, sendScheduleEmail, logMailFailure } from './mailer.js';

const STALE_LOCK_MS = 12 * 60 * 1000;
const RUN_TIMEOUT_MS = STALE_LOCK_MS - 60_000;
const runningIds = new Set();
const activeControllers = new Map(); // userId -> Set<AbortController>
let timer = null;
let bootTimer = null;
let ticking = false;
let tidiedAt = 0;

/** Aborts any in-flight Autopilot runs for a user (used during account deletion). */
export function abortUserScheduleRuns(userId) {
  const set = activeControllers.get(String(userId));
  if (!set) return 0;
  for (const ac of set) ac.abort();
  return set.size;
}

function claimFilter(id, now) {
  return {
    _id: id,
    enabled: true,
    nextRunAt: { $lte: now },
    $or: [{ lockedAt: null }, { lockedAt: { $lt: new Date(now.getTime() - STALE_LOCK_MS) } }],
  };
}

async function executeClaimed(schedule, run, trigger) {
  const startedAt = new Date();
  const uid = String(schedule.userId);
  const ac = new AbortController();
  if (!activeControllers.has(uid)) activeControllers.set(uid, new Set());
  activeControllers.get(uid).add(ac);
  let user = null;
  try {
    await ScheduleRun.updateOne({ _id: run._id }, { $set: { status: 'running', startedAt } });
    await Schedule.updateOne({ _id: schedule._id }, { $set: { lastStatus: 'running', lastRunAt: startedAt } });

    user = await User.findById(schedule.userId);
    if (!user) throw new Error('The schedule owner no longer exists.');

    const mode = schedule.mode || 'agent';
    // Autopilot must run while the user's computer is off, so a saved "your computer" model falls back to Auto.
    const saved = schedule.model || user.prefs?.defaultModel || '';
    const model = isPcModel(saved) ? '' : saved;
    const effort = user.prefs?.effort || 'auto';
    const title = `Autopilot · ${schedule.title}`.slice(0, 110);

    const conversation = await Conversation.create({
      userId: user._id,
      title,
      mode,
      model,
      effort,
      messageCount: 1,
      lastMessageAt: new Date(),
    });
    await Message.create({
      conversationId: conversation._id,
      userId: user._id,
      role: 'user',
      content: schedule.prompt,
      mode,
      model,
      status: 'done',
      runId: `autopilot_${run._id}`, // not typed by the user, so it never counts as a habit
    });

    const emit = () => {};
    const runSignal = typeof AbortSignal.any === 'function' ? AbortSignal.any([ac.signal, AbortSignal.timeout(RUN_TIMEOUT_MS)]) : ac.signal;
    const result = await runAgent({
      user,
      conversationId: conversation._id,
      mode,
      model,
      effort,
      history: [],
      userText: schedule.prompt,
      assets: [],
      timezone: schedule.timezone || 'UTC',
      unattended: true,
      signal: runSignal,
      emit,
    });

    // Skip persistence if the user deleted their account while this automation ran.
    if (ac.signal.aborted || !(await User.exists({ _id: user._id }))) return;

    const finalText = extractFinalText(result.blocks);
    const messageStatus = result.status === 'error' ? 'error' : result.status === 'stopped' ? 'stopped' : 'done';
    const assistant = await Message.create({
      conversationId: conversation._id,
      userId: user._id,
      role: 'assistant',
      content: finalText || (result.error ? `Automation failed: ${result.error}` : ''),
      blocks: result.blocks || [],
      mode,
      model: result.model || model,
      usage: result.usage || {},
      durationMs: result.durationMs || 0,
      status: messageStatus,
      error: result.error || '',
      runId: `autopilot_${run._id}`,
    });

    await Conversation.updateOne(
      { _id: conversation._id },
      { $set: { messageCount: 2, lastMessageAt: new Date() } },
    );

    const failed = result.status === 'error';
    await ScheduleRun.updateOne(
      { _id: run._id },
      {
        $set: {
          status: failed ? 'failed' : 'done',
          conversationId: conversation._id,
          messageId: assistant._id,
          summary: truncate(finalText || result.error || 'Completed', 900),
          error: result.error || '',
          usage: result.usage || {},
          finishedAt: new Date(),
        },
      },
    );
    await Schedule.updateOne(
      { _id: schedule._id },
      { $set: { lastStatus: failed ? 'failed' : 'done', lockedAt: null }, $inc: { runCount: 1 } },
    );

    if (schedule.notifyEmail && mailConfigured()) {
      try {
        await sendScheduleEmail({
          to: user.email,
          name: user.name,
          scheduleTitle: schedule.title,
          summary: truncate(finalText || result.error || 'Completed with no text output.', 1800),
          conversationId: String(conversation._id),
        });
      } catch (mailErr) {
        logMailFailure('autopilot notification', mailErr);
      }
    }
  } catch (err) {
    const message = err?.message || 'The automation failed.';
    log.error(`Autopilot run failed for schedule ${schedule._id}: ${message}`);
    await ScheduleRun.updateOne(
      { _id: run._id },
      { $set: { status: 'failed', error: message, finishedAt: new Date() } },
    ).catch(() => {});
    await Schedule.updateOne(
      { _id: schedule._id },
      { $set: { lastStatus: 'failed', lockedAt: null, lastRunAt: startedAt } },
    ).catch(() => {});
  } finally {
    runningIds.delete(String(schedule._id));
    activeControllers.get(uid)?.delete(ac);
    if (!activeControllers.get(uid)?.size) activeControllers.delete(uid);
  }
}

export async function triggerManualRun(schedule) {
  if (runningIds.has(String(schedule._id))) {
    const err = new Error('This automation is already running.');
    err.status = 409;
    throw err;
  }
  const now = new Date();
  const claimed = await Schedule.findOneAndUpdate(
    { _id: schedule._id, $or: [{ lockedAt: null }, { lockedAt: { $lt: new Date(now.getTime() - STALE_LOCK_MS) } }] },
    { $set: { lockedAt: now, lastStatus: 'queued' } },
    { returnDocument: 'after' },
  );
  if (!claimed) {
    const err = new Error('This automation is already running.');
    err.status = 409;
    throw err;
  }
  runningIds.add(String(claimed._id));
  let run;
  try {
    run = await ScheduleRun.create({
      scheduleId: claimed._id,
      userId: claimed.userId,
      trigger: 'manual',
      status: 'queued',
    });
  } catch (err) {
    runningIds.delete(String(claimed._id));
    await Schedule.findOneAndUpdate({ _id: claimed._id }, { $set: { lockedAt: null, lastStatus: 'failed' } }).catch(() => {});
    throw err;
  }
  setImmediate(() => {
    executeClaimed(claimed, run, 'manual').catch((e) => log.error('Manual autopilot run error', e?.message));
  });
  return run;
}

/** Runs cut off by a server restart would show "running" for ever; after the lock time they are marked failed. */
async function failInterruptedRuns(now) {
  const cutoff = new Date(now.getTime() - STALE_LOCK_MS);
  const stuck = await ScheduleRun.find({
    status: { $in: ['queued', 'running'] },
    createdAt: { $lt: cutoff },
    scheduleId: { $nin: [...runningIds] },
  }).select('scheduleId');
  if (!stuck.length) return;
  await ScheduleRun.updateMany(
    { _id: { $in: stuck.map((r) => r._id) } },
    { $set: { status: 'failed', error: 'The server restarted during this run. Press Run now to try again.', finishedAt: now } },
  );
  await Schedule.updateMany(
    { _id: { $in: stuck.map((r) => r.scheduleId) }, lastStatus: { $in: ['queued', 'running'] }, lockedAt: { $lt: cutoff } },
    { $set: { lastStatus: 'failed', lockedAt: null } },
  );
}

export async function tickScheduler() {
  if (ticking) return;
  ticking = true;
  try {
    const now = new Date();
    await failInterruptedRuns(now);
    if (now - tidiedAt > 86_400_000) {
      tidiedAt = now.getTime();
      forgetUnused(now).then((n) => n && log.info(`Forgot ${n} notes that were unused for months`), (err) => log.warn(`Tidying memories failed: ${err.message}`));
    }
    const due = await Schedule.find({
      enabled: true,
      _id: { $nin: [...runningIds] },
      nextRunAt: { $lte: now },
      $or: [{ lockedAt: null }, { lockedAt: { $lt: new Date(now.getTime() - STALE_LOCK_MS) } }],
    })
      .sort({ nextRunAt: 1 })
      .limit(3);

    for (const schedule of due) {
      if (runningIds.has(String(schedule._id))) continue;
      const claimTime = new Date();
      const isOnce = schedule.type === 'once';
      const tz = normalizeTimezone(schedule.timezone);
      const firedDay = schedule.nextRunAt ? DateTime.fromJSDate(new Date(schedule.nextRunAt), { zone: 'utc' }).setZone(tz).toISODate() : '';
      const next = isOnce ? null : computeNextRun(schedule, claimTime, { afterLocalDate: firedDay });
      const claimed = await Schedule.findOneAndUpdate(
        claimFilter(schedule._id, claimTime),
        {
          $set: {
            lockedAt: claimTime,
            lastStatus: 'queued',
            ...(isOnce ? { enabled: false, nextRunAt: null } : { nextRunAt: next }),
          },
        },
        { returnDocument: 'after' },
      );
      if (!claimed) continue;
      runningIds.add(String(claimed._id));
      let run;
      try {
        run = await ScheduleRun.create({
          scheduleId: claimed._id,
          userId: claimed.userId,
          trigger: 'scheduled',
          status: 'queued',
        });
      } catch (err) {
        // The claim is ours but the run row could not be written: free the slot and restore the schedule
        // so the next tick can try again instead of showing "already running" for ever.
        runningIds.delete(String(claimed._id));
        await Schedule.findOneAndUpdate(
          { _id: claimed._id },
          { $set: { lockedAt: null, lastStatus: 'failed', enabled: schedule.enabled, nextRunAt: schedule.nextRunAt } },
        ).catch(() => {});
        log.error('Scheduled autopilot run creation failed', err?.message);
        continue;
      }
      // Run in background so other schedules and requests are not blocked.
      executeClaimed(claimed, run, 'scheduled').catch((e) => log.error('Scheduled autopilot run error', e?.message));
    }
  } catch (err) {
    log.error('Scheduler tick failed', err?.message);
  } finally {
    ticking = false;
  }
}

export function startScheduler() {
  if (timer) return;
  timer = setInterval(() => {
    tickScheduler().catch(() => {});
  }, 25_000);
  timer.unref?.();
  bootTimer = setTimeout(() => {
    bootTimer = null;
    tickScheduler().catch(() => {});
  }, 2500);
  bootTimer.unref?.();
  log.info('Autopilot scheduler started (25s tick)');
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
  if (bootTimer) clearTimeout(bootTimer);
  timer = null;
  bootTimer = null;
}
