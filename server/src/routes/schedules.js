import { Router } from 'express';
import mongoose from 'mongoose';
import { Schedule, ScheduleRun, scheduleToPublic, scheduleRunToPublic } from '../models/Schedule.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, HttpError, cleanString } from '../utils/validate.js';
import { normalizeTimezone, isValidTimezone, computeNextRun, describeSchedule } from '../utils/scheduleUtils.js';
import { isPcModel, modelChoice } from '../services/providers.js';
import { triggerManualRun } from '../services/scheduler.js';

export const schedulesRouter = Router();
schedulesRouter.use(requireAuth);

const MODES = ['chat', 'agent', 'research', 'create'];
const TYPES = ['once', 'daily', 'weekdays', 'weekly', 'hourly'];
const TIME_RX = /^([01]?\d|2[0-3]):([0-5]\d)$/;

function publicSchedule(s) {
  return { ...scheduleToPublic(s), human: describeSchedule(s) };
}

function applyFields(body, target, { partial = false } = {}) {
  const has = (key) => body[key] !== undefined;

  if (!partial || has('title')) {
    const title = cleanString(body.title, 120);
    if (title.length < 2) throw new HttpError(400, 'Give the automation a short title.');
    target.title = title;
  }
  if (!partial || has('prompt')) {
    const prompt = String(body.prompt ?? '').trim().slice(0, 4000);
    if (prompt.length < 5) throw new HttpError(400, 'The task prompt must be at least 5 characters.');
    target.prompt = prompt;
  }
  if (!partial || has('type')) {
    if (!TYPES.includes(body.type)) throw new HttpError(400, 'Choose a valid schedule frequency.');
    target.type = body.type;
  }
  if (has('mode')) {
    if (!MODES.includes(body.mode)) throw new HttpError(400, 'Choose a valid mode.');
    target.mode = body.mode;
  } else if (!partial) {
    target.mode = 'agent';
  }
  if (has('model')) {
    const choice = modelChoice(body.model);
    if (choice === null || isPcModel(choice)) throw new HttpError(400, 'Autopilot can only use the cloud models.');
    target.model = choice;
  }
  if (has('timezone')) {
    if (!isValidTimezone(String(body.timezone))) throw new HttpError(400, 'Unknown timezone.');
    target.timezone = normalizeTimezone(String(body.timezone));
  } else if (!partial) {
    target.timezone = 'UTC';
  }
  if (has('time')) {
    if (!TIME_RX.test(String(body.time))) throw new HttpError(400, 'Time must be in HH:mm (24-hour) format.');
    target.time = String(body.time);
  } else if (!partial) {
    target.time = '09:00';
  }
  if (has('weekday')) {
    const wd = Number(body.weekday);
    if (!Number.isInteger(wd) || wd < 0 || wd > 6) throw new HttpError(400, 'Weekday must be 0 (Sunday) to 6 (Saturday).');
    target.weekday = wd;
  } else if (!partial) {
    target.weekday = 1;
  }
  if (has('runAt')) {
    if (!body.runAt) target.runAt = null;
    else {
      const dt = new Date(body.runAt);
      if (Number.isNaN(dt.getTime())) throw new HttpError(400, 'runAt must be a valid ISO date.');
      target.runAt = dt;
    }
  }
  if (has('notifyEmail')) target.notifyEmail = Boolean(body.notifyEmail);
  if (has('enabled')) target.enabled = Boolean(body.enabled);
  else if (!partial) target.enabled = true;
  return target;
}

function computeScheduleNext(target) {
  if (!target.enabled) {
    target.nextRunAt = null;
    return;
  }
  if (target.type === 'once') {
    if (!target.runAt) throw new HttpError(400, 'A one-time automation needs a run date and time.');
    if (new Date(target.runAt).getTime() <= Date.now()) throw new HttpError(400, 'The one-time run must be in the future.');
  }
  const next = computeNextRun(target, new Date());
  if (!next) throw new HttpError(400, 'Could not compute the next run time. Check the schedule date and timezone.');
  target.nextRunAt = next;
}

async function ownedSchedule(req) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Automation not found.');
  const schedule = await Schedule.findOne({ _id: req.params.id, userId: req.user._id });
  if (!schedule) throw new HttpError(404, 'Automation not found.');
  return schedule;
}

schedulesRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const docs = await Schedule.find({ userId: req.user._id }).sort({ enabled: -1, nextRunAt: 1, createdAt: -1 }).limit(100);
    res.json({ schedules: docs.map(publicSchedule) });
  }),
);

schedulesRouter.get(
  '/runs',
  asyncHandler(async (req, res) => {
    const filter = { userId: req.user._id };
    if (req.query.scheduleId) {
      if (!mongoose.isValidObjectId(req.query.scheduleId)) throw new HttpError(400, 'Invalid schedule id.');
      filter.scheduleId = req.query.scheduleId;
    }
    const limit = Math.min(60, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
    const runs = await ScheduleRun.find(filter).sort({ createdAt: -1 }).limit(limit);
    res.json({ runs: runs.map(scheduleRunToPublic) });
  }),
);

schedulesRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const existingCount = await Schedule.countDocuments({ userId: req.user._id });
    if (existingCount >= 25) throw new HttpError(400, 'You have reached the limit of 25 schedules. Delete an old schedule first.');
    const data = applyFields(req.body || {}, {});
    data.userId = req.user._id;
    data.nextRunAt = null;
    computeScheduleNext(data);
    const schedule = await Schedule.create(data);
    res.status(201).json({ schedule: publicSchedule(schedule) });
  }),
);

schedulesRouter.get(
  '/:id/runs',
  asyncHandler(async (req, res) => {
    const schedule = await ownedSchedule(req);
    const runs = await ScheduleRun.find({ scheduleId: schedule._id, userId: req.user._id })
      .sort({ createdAt: -1 })
      .limit(30);
    res.json({ runs: runs.map(scheduleRunToPublic) });
  }),
);

schedulesRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const schedule = await ownedSchedule(req);
    res.json({ schedule: publicSchedule(schedule) });
  }),
);

schedulesRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const schedule = await ownedSchedule(req);
    const data = schedule.toObject();
    applyFields(req.body || {}, data, { partial: true });
    const temporalKeys = ['type', 'runAt', 'time', 'weekday', 'timezone', 'enabled'];
    const shouldRecompute =
      temporalKeys.some((k) => req.body?.[k] !== undefined) || (data.enabled && (!schedule.nextRunAt || new Date(schedule.nextRunAt).getTime() <= Date.now()));
    if (shouldRecompute) computeScheduleNext(data);

    for (const key of ['title', 'prompt', 'mode', 'model', 'type', 'timezone', 'time', 'weekday', 'runAt', 'notifyEmail', 'enabled', 'nextRunAt']) {
      schedule[key] = data[key];
    }
    if (req.body?.enabled === true && schedule.lastStatus === 'failed') schedule.lastStatus = '';
    await schedule.save();
    res.json({ schedule: publicSchedule(schedule) });
  }),
);

schedulesRouter.post(
  '/:id/run',
  asyncHandler(async (req, res) => {
    const schedule = await ownedSchedule(req);
    const run = await triggerManualRun(schedule);
    const fresh = await Schedule.findById(schedule._id);
    res.status(202).json({ run: scheduleRunToPublic(run), schedule: publicSchedule(fresh || schedule) });
  }),
);

schedulesRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const schedule = await ownedSchedule(req);
    await Promise.all([
      ScheduleRun.deleteMany({ scheduleId: schedule._id, userId: req.user._id }),
      schedule.deleteOne(),
    ]);
    res.json({ ok: true });
  }),
);
