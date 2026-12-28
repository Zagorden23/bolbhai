import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { Conversation } from '../models/Conversation.js';
import { Message } from '../models/Message.js';
import { requireAuth } from '../middleware/auth.js';
import { deriveTitle, summarizePreview } from '../services/agent.js';
import { keepLesson, lessonIn, soundsLikeCorrection } from '../services/lessons.js';
import { liveAct, liveMarks, liveZoom } from '../services/liveControl.js';
import { executeTool, TOOL_LABELS } from '../services/tools.js';
import { rememberLocation } from '../services/location.js';
import { createVoicePass, MOODS, transcribe, VOICE_FINDERS } from '../services/voice.js';
import { log } from '../utils/logger.js';
import { normalizeTimezone } from '../utils/scheduleUtils.js';
import { asyncHandler, cleanString, HttpError } from '../utils/validate.js';

export const voiceRouter = Router();
voiceRouter.use(requireAuth);

const perUser = (limit, error) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    keyGenerator: (req) => String(req.user._id),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error },
  });

voiceRouter.post(
  '/session',
  perUser(40, 'Too many voice calls. Please wait a few minutes.'),
  asyncHandler(async (req, res) => {
    const attempt = Math.max(0, Math.min(9, Math.trunc(Number(req.body?.attempt)) || 0));
    const conversationId = mongoose.isObjectIdOrHexString(req.body?.conversationId) ? req.body.conversationId : null;
    const timezone = normalizeTimezone(req.body?.timezone);
    const location = req.body?.location ? await rememberLocation(req.user, req.body.location, timezone) : null;
    found.delete(String(req.user._id));
    res.json(await createVoicePass({ user: req.user, timezone, location, attempt, conversationId }));
  }),
);

// What the finders found in a talk, until the exchange is saved together with it.
// shortcut: lives in this process only, move it to the database when several servers run
const found = new Map();
const FOUND_TTL_MS = 30 * 60_000;
const FOUND_MAX = 500;

function rememberFound(userId, block) {
  const now = Date.now();
  for (const [k, v] of found) {
    if (now - v.at > FOUND_TTL_MS) found.delete(k);
  }
  const prev = found.get(userId)?.items || [];
  found.delete(userId);
  found.set(userId, { at: now, items: [...prev, block].slice(-6) });
  while (found.size > FOUND_MAX) found.delete(found.keys().next().value);
}

/** A result in the few words that the voice needs. The user sees all of it. */
function forTheVoice(name, { content, display, isError }) {
  if (name === 'identify_song') return content;
  const items = display?.papers || display?.files || display?.videos;
  if (isError || !items) return content;
  let note = '';
  try {
    note = JSON.parse(content)?.note || '';
  } catch {
    note = '';
  }
  return JSON.stringify({
    note: `${name === 'play_video' ? '' : note} The user sees this on the screen with every link and button. Never read links or the whole list aloud.`.trim(),
    found: items.map(({ title, authors, year, journal, type, source, channel, link }) => ({ title, authors, year, journal, type, source, channel, link })),
  });
}

voiceRouter.post(
  '/tool',
  perUser(60, 'Too many requests by voice. Please wait a few minutes.'),
  asyncHandler(async (req, res) => {
    const name = req.body?.name;
    if (!['web_search', 'save_memory', ...VOICE_FINDERS].includes(name)) throw new HttpError(400, 'Voice talk cannot use that tool.');
    const startedAt = Date.now();
    const timezone = normalizeTimezone(req.body?.timezone);
    const location = req.body?.location ? await rememberLocation(req.user, req.body.location, timezone) : null;
    const result = await executeTool(name, req.body?.args, { mode: 'chat', user: req.user, timezone, location });
    const userId = String(req.user._id);
    if (name !== 'save_memory' && !result.isError) {
      const args = Object(req.body.args);
      const block = { type: 'tool', id: `voice_${startedAt}`, name, label: TOOL_LABELS[name], args, status: 'done', durationMs: Date.now() - startedAt, display: result.display, preview: summarizePreview(name, args, result) };
      rememberFound(userId, block);
    }
    res.json({ result: forTheVoice(name, result), display: result.display });
  }),
);

const steps = perUser(500, 'Too many steps on the computer. Please wait a few minutes.');

// What BolBhai does on a screen during a talk. A browser that hangs up in the middle ends it.
voiceRouter.post(
  '/act',
  steps,
  asyncHandler(async (req, res) => {
    const gone = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) gone.abort();
    });
    const answer = await liveAct(req.user, req.body || {}, gone.signal);
    res.setHeader('Cache-Control', 'no-store');
    res.json(answer);
  }),
);

voiceRouter.post(
  '/zoom',
  steps,
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await liveZoom(req.user, req.body));
  }),
);

voiceRouter.post(
  '/marks',
  steps,
  asyncHandler(async (req, res) => {
    res.json(await liveMarks(req.user, req.body));
  }),
);

// The microphone button in Chat, on every browser.
voiceRouter.post(
  '/transcribe',
  perUser(60, 'Too many voice messages. Please wait a few minutes.'),
  asyncHandler(async (req, res) => {
    const rawLangs = Array.isArray(req.body?.languages) ? req.body.languages : [];
    const extra = rawLangs.map((l) => String(l || '').trim().toLowerCase().slice(0, 8)).filter((l) => /^[a-z]{2,3}$/.test(l));
    const languages = [...new Set(['en', 'bn', 'hi', ...extra])];
    res.json({ text: await transcribe(req.body?.audio, { languages }) });
  }),
);

/** After a correction by voice, the next talk knows better. */
async function learn(user, conversationId) {
  const words = await Message.find({ conversationId, role: 'user' }).sort({ createdAt: -1 }).limit(4).select('content').lean();
  const [said, ...before] = words.map((m) => m.content);
  await keepLesson(user._id, await lessonIn({ user, said, before: before.reverse() }), conversationId);
}

// Saves one exchange, so a voice talk is a normal chat that can be read, searched and continued by typing.
voiceRouter.post(
  '/turn',
  perUser(120, 'Too many voice turns saved. Please wait a few minutes.'),
  asyncHandler(async (req, res) => {
    const userId = req.user._id;
    const said = cleanString(req.body?.user, 4000);
    const reply = cleanString(req.body?.reply, 8000);
    const id = req.body?.conversationId;
    // BolBhai speaks first only within a talk, such as when something it waited for has happened.
    if (!reply || (!said && !id)) throw new HttpError(400, 'A voice exchange needs both sides.');
    const mood = MOODS.includes(req.body?.mood) && req.user.prefs?.memoryEnabled !== false ? req.body.mood : '';
    const model = cleanString(req.body?.model, 60).replace(/^models\//, '');

    if (id && !mongoose.isValidObjectId(id)) throw new HttpError(404, 'Conversation not found.');
    const convo = id
      ? await Conversation.findOne({ _id: id, userId })
      : await Conversation.create({ userId, title: `Voice · ${deriveTitle(said)}`, mode: 'chat', effort: 'auto' });
    if (!convo) throw new HttpError(404, 'Conversation not found.');

    const shared = { conversationId: convo._id, userId, mode: 'chat', model, status: 'done' };
    if (said) await Message.create({ ...shared, role: 'user', content: said, mood });
    const cards = found.get(String(userId))?.items || [];
    found.delete(String(userId));
    await Message.create({ ...shared, role: 'assistant', content: reply, blocks: [...cards, { type: 'text', text: reply }] });
    await Conversation.updateOne({ _id: convo._id }, { $inc: { messageCount: said ? 2 : 1 }, $set: { lastMessageAt: new Date() } });
    res.status(201).json({ conversationId: String(convo._id) });
    if (said && soundsLikeCorrection(said)) learn(req.user, convo._id).catch((err) => log.warn('No lesson from this talk', err?.message));
  }),
);
