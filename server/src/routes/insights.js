import { Router } from 'express';
import { DateTime } from 'luxon';
import { Activity } from '../models/Activity.js';
import { Artifact } from '../models/Artifact.js';
import { AuditEvent } from '../models/AuditEvent.js';
import { Conversation } from '../models/Conversation.js';
import { Memory } from '../models/Memory.js';
import { Message } from '../models/Message.js';
import { Schedule } from '../models/Schedule.js';
import { User } from '../models/User.js';
import { requireAuth } from '../middleware/auth.js';
import { habitsOf, invalidateUserHabits, keyWords } from '../services/habits.js';
import { banditLeaders, recordOf } from '../services/modelRecords.js';
import { allCatalogModels } from '../services/providers.js';
import { pastOrders } from '../services/recipes.js';
import { buildBrainConnectome, getCachedMemories } from '../services/brainMemory.js';
import { getWikiPoolStats } from '../services/wikiMemory.js';
import { loadUserCognition, summarizeCognition } from '../services/semanticMemory.js';
import { baseNet } from '../services/understand.js';
import { normalizeTimezone } from '../utils/scheduleUtils.js';
import { asyncHandler, HttpError } from '../utils/validate.js';

export const insightsRouter = Router();
insightsRouter.use(requireAuth);

const learningOn = (user) => user.prefs?.memoryEnabled !== false;
const blank = () => ({ minutes: 0, messages: 0, actions: 0 });

// One day hour by hour, with the week around it.
insightsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const userId = req.user._id;
    const timezone = normalizeTimezone(req.query.timezone);
    const today = DateTime.now().setZone(timezone).startOf('day');
    const day = req.query.day ? DateTime.fromFormat(String(req.query.day), 'yyyy-MM-dd', { zone: timezone }).startOf('day') : today;
    if (!day.isValid || day > today) throw new HttpError(400, 'Choose a valid day.');

    // The last 7 days; for an older day, the 7 days that end with it.
    const last = today.diff(day, 'days').days < 7 ? today : day;
    const range = { $gte: last.minus({ days: 6 }).toJSDate(), $lt: last.plus({ days: 1 }).toJSDate() };
    const when = {
      day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone } },
      hour: { $hour: { date: '$createdAt', timezone } },
    };
    const [slots, messages, actions] = await Promise.all([
      Activity.find({ userId, slot: range }).sort({ slot: 1 }).lean(),
      Message.aggregate([
        { $match: { userId, createdAt: range } },
        {
          $group: {
            _id: { ...when, typed: { $and: [{ $eq: ['$role', 'user'] }, { $eq: ['$runId', ''] }] } },
            count: { $sum: 1 },
            workMs: { $sum: '$durationMs' },
          },
        },
      ]),
      AuditEvent.aggregate([
        { $match: { userId, createdAt: range, kind: { $in: ['tool', 'overlay', 'cursor'] } } },
        { $group: { _id: { ...when, title: '$title' }, count: { $sum: 1 } } },
      ]),
    ]);

    const week = Array.from({ length: 7 }, (_, i) => ({ day: last.minus({ days: 6 - i }).toISODate(), ...blank() }));
    const byDay = new Map(week.map((d) => [d.day, d]));
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, ...blank() }));
    const chosen = day.toISODate();
    const add = (dayKey, hour, field, amount) => {
      const dayRow = byDay.get(dayKey);
      if (!dayRow || !Number.isFinite(amount)) return; // a slot on the week boundary must not fail the whole page
      dayRow[field] += amount;
      if (dayKey === chosen && hours[hour]) hours[hour][field] += amount;
    };

    let visits = 0;
    let workMs = 0;
    let lastSlot = 0;
    const tools = new Map();
    for (const { slot, minutes } of slots) {
      const at = DateTime.fromJSDate(slot).setZone(timezone);
      add(at.toISODate(), at.hour, 'minutes', Math.min(15, Number(minutes) || 0));
      if (at.toISODate() !== chosen) continue;
      if (slot - lastSlot > 30 * 60 * 1000) visits += 1; // a longer gap means the user was signed out in between
      lastSlot = slot.getTime();
    }
    for (const row of messages) {
      if (row._id.typed) add(row._id.day, row._id.hour, 'messages', row.count);
      if (row._id.day === chosen) workMs += row.workMs;
    }
    for (const row of actions) {
      add(row._id.day, row._id.hour, 'actions', row.count);
      if (row._id.day === chosen) tools.set(row._id.title, (tools.get(row._id.title) || 0) + row.count);
    }

    res.json({
      day: chosen,
      today: today.toISODate(),
      timezone,
      hours,
      week,
      totals: { ...byDay.get(chosen), visits, workMs },
      tools: [...tools].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([title, count]) => ({ title, count })),
    });
  }),
);

insightsRouter.get(
  '/habits',
  asyncHandler(async (req, res) => {
    if (!learningOn(req.user)) return res.json({ learning: false, habits: null });
    const [habits, orders, cogProfile, memoryPool, wikiPool] = await Promise.all([
      habitsOf(req.user, normalizeTimezone(req.query.timezone)),
      pastOrders(req.user),
      loadUserCognition(req.user._id),
      getCachedMemories(req.user._id, { limit: 120 }),
      getWikiPoolStats(req.user._id),
    ]);
    const instructionDocs = memoryPool.docs.filter((m) => m.category === 'instruction');
    const ruleCount = instructionDocs.length;
    const newest = instructionDocs[0] || null;
    const catalog = allCatalogModels();
    const tested = catalog.filter((m) => recordOf(m.id).exam);
    const netVersion = (() => {
      try {
        return baseNet().version || 3;
      } catch {
        return 3;
      }
    })();
    const brainStats = buildBrainConnectome(memoryPool.docs, cogProfile, { prehydrated: memoryPool }).stats;
    res.json({
      learning: true,
      habits,
      orders: orders.length,
      rules: ruleCount,
      newestRule: newest?.content || '',
      testedModels: [...new Set(tested.map((m) => m.name))],
      cognition: {
        neuralVersion: netVersion,
        ...summarizeCognition(cogProfile),
        banditLeaders: banditLeaders(catalog),
        brain: brainStats,
        wikiPool,
      },
    }); // one model can come from two places
  }),
);

// "No thanks" is remembered too, so the same idea does not come back.
insightsRouter.post(
  '/habits/dismiss',
  asyncHandler(async (req, res) => {
    const words = keyWords(String(req.body?.prompt || '').slice(0, 600)).join(' ');
    if (!words) throw new HttpError(400, 'Choose a suggestion to dismiss.');
    await User.updateOne({ _id: req.user._id }, { $push: { dismissedHabits: { $each: [words], $slice: -50 } } });
    invalidateUserHabits(req.user._id);
    res.json({ ok: true });
  }),
);

// The user's own words, newest first. The browser learns from them which word probably comes next.
insightsRouter.get(
  '/words',
  asyncHandler(async (req, res) => {
    const userId = req.user._id;
    const [chats, messages, artifacts, memories, automations] = await Promise.all([
      Conversation.find({ userId }).sort({ lastMessageAt: -1 }).limit(300).select('title').lean(),
      learningOn(req.user) ? Message.find({ userId, role: 'user', runId: '' }).sort({ createdAt: -1 }).limit(300).select('content').lean() : [],
      Artifact.find({ userId }).sort({ updatedAt: -1 }).limit(300).select('title').lean(),
      Memory.find({ userId }).sort({ updatedAt: -1 }).limit(300).lean(),
      Schedule.find({ userId }).sort({ updatedAt: -1 }).limit(100).select('title').lean(),
    ]);
    res.json({
      chats: chats.map((c) => c.title),
      messages: messages.map((m) => m.content.slice(0, 200)),
      artifacts: artifacts.map((a) => a.title),
      memories: memories.map((m) => m.content.slice(0, 200)),
      automations: automations.map((s) => s.title),
    });
  }),
);
