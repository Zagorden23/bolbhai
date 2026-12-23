import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { Conversation } from '../models/Conversation.js';
import { Message } from '../models/Message.js';
import { requireAuth } from '../middleware/auth.js';
import { deriveTitle } from '../services/agent.js';
import { executeTool } from '../services/tools.js';
import { createVoicePass, MOODS, transcribe } from '../services/voice.js';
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
    const attempt = req.body?.attempt === 1 ? 1 : req.body?.attempt ? 2 : 0;
    const conversationId = mongoose.isObjectIdOrHexString(req.body?.conversationId) ? req.body.conversationId : null;
    res.json(await createVoicePass({ user: req.user, timezone: normalizeTimezone(req.body?.timezone), attempt, conversationId }));
  }),
);

voiceRouter.post(
  '/tool',
  perUser(60, 'Too many requests by voice. Please wait a few minutes.'),
  asyncHandler(async (req, res) => {
    const name = req.body?.name;
    if (name !== 'web_search' && name !== 'save_memory') throw new HttpError(400, 'Voice talk cannot use that tool.');
    const result = await executeTool(name, req.body?.args, { mode: 'chat', user: req.user, timezone: normalizeTimezone(req.body?.timezone) });
    res.json({ result: result.content });
  }),
);

// The microphone button in Chat, on every browser.
voiceRouter.post(
  '/transcribe',
  perUser(60, 'Too many voice messages. Please wait a few minutes.'),
  asyncHandler(async (req, res) => {
    res.json({ text: await transcribe(req.body?.audio) });
  }),
);

// Saves one exchange, so a voice talk is a normal chat that can be read, searched and continued by typing.
voiceRouter.post(
  '/turn',
  asyncHandler(async (req, res) => {
    const userId = req.user._id;
    const said = cleanString(req.body?.user, 4000);
    const reply = cleanString(req.body?.reply, 8000);
    if (!said || !reply) throw new HttpError(400, 'A voice exchange needs both sides.');
    const mood = MOODS.includes(req.body?.mood) && req.user.prefs?.memoryEnabled !== false ? req.body.mood : '';
    const model = cleanString(req.body?.model, 60).replace(/^models\//, '');

    const id = req.body?.conversationId;
    if (id && !mongoose.isValidObjectId(id)) throw new HttpError(404, 'Conversation not found.');
    const convo = id
      ? await Conversation.findOne({ _id: id, userId })
      : await Conversation.create({ userId, title: `Voice · ${deriveTitle(said)}`, mode: 'chat', effort: 'auto' });
    if (!convo) throw new HttpError(404, 'Conversation not found.');

    const shared = { conversationId: convo._id, userId, mode: 'chat', model, status: 'done' };
    await Message.create({ ...shared, role: 'user', content: said, mood });
    await Message.create({ ...shared, role: 'assistant', content: reply, blocks: [{ type: 'text', text: reply }] });
    await Conversation.updateOne({ _id: convo._id }, { $inc: { messageCount: 2 }, $set: { lastMessageAt: new Date() } });
    res.status(201).json({ conversationId: String(convo._id) });
  }),
);
