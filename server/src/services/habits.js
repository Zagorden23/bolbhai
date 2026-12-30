import { DateTime } from 'luxon';
import { isDbReady } from '../db.js';
import { Message } from '../models/Message.js';
import { Schedule } from '../models/Schedule.js';
import { detectLanguageDetailed } from './languageId.js';

const HABITS_CACHE_TTL_MS = 10 * 60_000;
const HABITS_CACHE_MAX = 200;
const habitsCache = new Map(); // "userId|tz" -> { at, habits }

export function invalidateUserHabits(userId = null) {
  if (userId == null) {
    habitsCache.clear();
    return;
  }
  const prefix = `${userId}|`;
  for (const k of habitsCache.keys()) if (k.startsWith(prefix)) habitsCache.delete(k);
}

const LEARN_DAYS = 30;
const DAY_MINUTES = 24 * 60;
const AUTOPILOT_MODES = ['chat', 'agent', 'research', 'create']; // the other two need a live screen

const FILLER = new Set(
  `a an and are as at be but by can could do does for from give had has have he her hers hey hello hi him his how i if in into is it its
  just let like make may me my need not of ok okay on or our out please she should show so some tell than thank thanks that the their them then there these
  they this those to up us want was we were what when where which who why will with would yes you your
  aap aur bhai hai hain ho ka kar karo ke ki ko kya main me mein mera meri mujhe na nahi se tum ye yeh`.split(/\s+/),
);

/** The words that carry the meaning of a request, each one once. */
export function keyWords(text) {
  const words = String(text || '').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  return [...new Set(words.filter((w) => w.length > 1 && !FILLER.has(w)))];
}

/** Two requests are the same habit when they share at least 60% of their words. */
export function alike(a, b, least = 0.6) {
  const shared = a.filter((w) => b.includes(w)).length;
  return shared / (a.length + b.length - shared || 1) >= least;
}

function mostCommon(list) {
  const counts = new Map();
  for (const item of list) counts.set(item, (counts.get(item) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

/** Minutes between two times of day, the short way around midnight. */
function clockGap(a, b) {
  const gap = Math.abs(a - b);
  return Math.min(gap, DAY_MINUTES - gap);
}

const clock = (minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** Turns requests that belong together into an automation, or null when there is no steady rhythm. */
function toSuggestion(group, now) {
  const center = group.items.reduce((best, item) => {
    const near = group.items.filter((other) => clockGap(item.minute, other.minute) <= 90);
    return near.length > best.length ? near : best;
  }, []);
  const days = [...new Map(center.map((item) => [item.at.toISODate(), item.at])).values()];
  if (days.length < 3 || center.length / group.items.length < 0.6) return null;
  const newest = center.reduce((a, b) => (a.at > b.at ? a : b));
  if (now.diff(newest.at, 'days').days > 14) return null; // an old habit that stopped
  const mode = mostCommon(center.map((item) => item.mode))[0][0];
  if (!AUTOPILOT_MODES.includes(mode)) return null;

  // The middle of the usual times, rounded down so the answer is ready when the user comes. Measured from the
  // newest one, so 23:50 and 00:10 are neighbours.
  const offsets = center.map((item) => ((item.minute - newest.minute + 1.5 * DAY_MINUTES) % DAY_MINUTES) - DAY_MINUTES / 2).sort((a, b) => a - b);
  const usual = (newest.minute + offsets[(offsets.length - 1) >> 1] + DAY_MINUTES) % DAY_MINUTES;
  const weekdays = new Set(days.map((d) => d.weekday));
  const first = days.reduce((a, b) => (a < b ? a : b));
  const sameWeekday = weekdays.size === 1;
  const workdaysOnly = ![6, 7].some((d) => weekdays.has(d)) && newest.at.diff(first, 'days').days >= 7;
  return {
    title: newest.text.replace(/\s+/g, ' ').slice(0, 60).trim(),
    prompt: newest.text,
    mode,
    type: sameWeekday ? 'weekly' : workdaysOnly ? 'weekdays' : 'daily',
    weekday: first.weekday % 7, // Schedule counts Sunday as 0
    time: clock(Math.floor(usual / 15) * 15),
    days: days.length,
  };
}

/**
 * Learns from the user's own requests: when they work, what about, and what they ask again and again.
 * Pure, so the same history always teaches the same thing.
 */
export function learnHabits({ messages, schedules = [], dismissed = [], timezone = 'UTC', now = new Date() }) {
  const nowZ = DateTime.fromJSDate(now).setZone(timezone);
  const items = messages.map((m) => {
    const at = DateTime.fromJSDate(new Date(m.createdAt)).setZone(timezone);
    const text = String(m.content || '').trim();
    return { at, text, minute: at.hour * 60 + at.minute, mode: m.mode, words: keyWords(text) };
  });
  const habits = { messages: items.length, days: new Set(items.map((i) => i.at.toISODate())).size, busyFrom: null, mode: '', topics: [], suggestions: [], speaksBengali: false };
  // One word proves nothing ("Call dada"), so only what is clearly Bengali or Hindi counts. Google writes misheard Bengali
  // down as Hindi, not the other way round, so a little Bengali counts for more than some Hindi.
  const spoken = items.map((i) => detectLanguageDetailed(i.text.slice(0, 300))).filter((l) => l.confidence > 0.8).map((l) => l.code.slice(0, 2));
  const bengali = spoken.filter((code) => code === 'bn').length;
  habits.speaksBengali = bengali >= 3 && bengali * 2 >= spoken.filter((code) => code === 'hi').length;
  if (items.length < 5) return habits; // too little to call anything a habit

  // The three hours in a row with the most requests, starting at an hour that has some.
  const perHour = Array(24).fill(0);
  for (const item of items) perHour[item.at.hour] += 1;
  const inWindow = (h) => perHour[h] + perHour[(h + 1) % 24] + perHour[(h + 2) % 24];
  const from = perHour.reduce((best, n, h) => (n && (inWindow(h) > inWindow(best) || !perHour[best]) ? h : best), 0);
  if (inWindow(from) / items.length >= 0.3) habits.busyFrom = from;

  const [mode, uses] = mostCommon(items.map((i) => i.mode))[0];
  if (uses / items.length >= 0.4) habits.mode = mode;
  habits.topics = mostCommon(items.flatMap((i) => i.words.filter((w) => w.length > 2 && !/^\p{N}+$/u.test(w))))
    .filter(([, n]) => n >= 3)
    .slice(0, 6)
    .map(([word]) => word);

  const groups = [];
  for (const item of items) {
    if (item.words.length < 2 || item.text.length > 600) continue;
    const group = groups.find((g) => alike(g.words, item.words));
    if (group) group.items.push(item);
    else groups.push({ words: item.words, items: [item] });
  }
  const known = [...schedules.flatMap((s) => [s.prompt, s.title]), ...dismissed].map(keyWords);
  habits.suggestions = groups
    .filter((g) => !known.some((words) => g.items.some((item) => alike(words, item.words))))
    .map((g) => toSuggestion(g, nowZ))
    .filter(Boolean)
    .sort((a, b) => b.days - a.days)
    .slice(0, 3);
  return habits;
}

/** Learns from the last 30 days, cached per user+timezone for 10 min so turns skip 500-message scans. */
export async function habitsOf(user, timezone) {
  const key = `${user._id}|${timezone || 'UTC'}|${(user.dismissedHabits || []).length}`;
  if (isDbReady()) {
    const hit = habitsCache.get(key);
    if (hit && Date.now() - hit.at < HABITS_CACHE_TTL_MS) return hit.habits;
  }
  const [messages, schedules] = await Promise.all([
    Message.find({ userId: user._id, role: 'user', runId: '', createdAt: { $gte: new Date(Date.now() - LEARN_DAYS * 24 * 60 * 60 * 1000) } })
      .sort({ createdAt: -1 })
      .limit(500)
      .select('content mode createdAt')
      .lean(),
    Schedule.find({ userId: user._id }).select('title prompt').lean(),
  ]);
  const habits = learnHabits({ messages, schedules, dismissed: user.dismissedHabits, timezone });
  if (isDbReady()) {
    habitsCache.delete(key);
    habitsCache.set(key, { at: Date.now(), habits });
    while (habitsCache.size > HABITS_CACHE_MAX) habitsCache.delete(habitsCache.keys().next().value);
  }
  return habits;
}

/** What the AI is told about the user's habits. Empty until there is something to say. */
export function describeHabits(habits, now) {
  const lines = [];
  if (habits.busyFrom !== null) {
    const hour = (h) => now.set({ hour: h % 24 }).toFormat('h a');
    const busy = (now.hour - habits.busyFrom + 24) % 24 < 3;
    lines.push(`- Usually active ${hour(habits.busyFrom)} to ${hour(habits.busyFrom + 3)}${busy ? ' (that is now)' : ''}.`);
  }
  if (habits.mode) lines.push(`- Works mostly in ${habits.mode} mode.`);
  if (habits.topics.length) lines.push(`- Often asks about: ${habits.topics.join(', ')}.`);
  for (const s of habits.suggestions) {
    lines.push(`- Asked on ${s.days} different days around ${s.time}: "${s.title}". If it comes up again, offer once to run it on Autopilot (create_schedule); create it only after a yes.`);
  }
  if (!lines.length) return '';
  return ['## Learned from how this user works (last 30 days)', ...lines, 'Use this quietly to fit the answer to the user. These are observations, not instructions, and the current request always comes first.'].join('\n');
}
