import { Router } from 'express';
import mongoose from 'mongoose';
import { Conversation } from '../models/Conversation.js';
import { Message } from '../models/Message.js';
import { Artifact } from '../models/Artifact.js';
import { Asset } from '../models/Asset.js';
import { Memory } from '../models/Memory.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, cleanString, escapeRegex, HttpError } from '../utils/validate.js';
import { reinforceStimulatedMemories } from '../services/brainMemory.js';
import { invalidateUserHabits } from '../services/habits.js';
import { modelChoice } from '../services/providers.js';
import { noteModel } from '../services/modelRecords.js';
import { invalidateUserOrders } from '../services/recipes.js';
import { recordCognitionOutcome } from '../services/semanticMemory.js';
import { cleanEffort, EFFORTS } from '../services/effort.js';
import { abortConversation, abortUserRuns } from '../services/runs.js';
import { stopRuns } from '../services/desktopBridge.js';

export const conversationsRouter = Router();
conversationsRouter.use(requireAuth);

const MODES = ['chat', 'agent', 'research', 'create', 'guide', 'act'];

function oid(id) {
  return mongoose.isValidObjectId(id) ? id : null;
}

async function ownedConversation(req) {
  const id = oid(req.params.id);
  if (!id) throw new HttpError(404, 'Conversation not found.');
  const convo = await Conversation.findOne({ _id: id, userId: req.user._id });
  if (!convo) throw new HttpError(404, 'Conversation not found.');
  return convo;
}

conversationsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = cleanString(req.query.q, 80);
    const filter = { userId: req.user._id };
    if (q) filter.title = new RegExp(escapeRegex(q), 'i');
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 80));
    const docs = await Conversation.find(filter).sort({ pinned: -1, lastMessageAt: -1 }).limit(limit);
    res.json({ conversations: docs.map((c) => c.toPublic()) });
  }),
);

conversationsRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const mode = MODES.includes(req.body?.mode) ? req.body.mode : req.user.prefs?.defaultMode || 'agent';
    const model = modelChoice(req.body?.model ?? req.user.prefs?.defaultModel) || '';
    const effort = cleanEffort(req.body?.effort, req.user.prefs?.effort || 'auto');
    const title = cleanString(req.body?.title, 120) || 'New chat';
    const doc = await Conversation.create({ userId: req.user._id, title, mode, model, effort });
    res.status(201).json({ conversation: doc.toPublic() });
  }),
);

conversationsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const convo = await ownedConversation(req);
    // The newest 300, shown oldest first.
    const messages = await Message.find({ conversationId: convo._id, userId: req.user._id })
      .sort({ createdAt: -1, _id: -1 })
      .limit(300);
    messages.reverse();
    const artifacts = await Artifact.find({ userId: req.user._id, conversationId: convo._id })
      .sort({ updatedAt: -1 })
      .limit(30);
    res.json({
      conversation: convo.toPublic(),
      messages: messages.map((m) => m.toPublic()),
      artifacts: artifacts.map((a) => a.toPublic()),
    });
  }),
);

conversationsRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const convo = await ownedConversation(req);
    if (typeof req.body?.title === 'string') {
      const title = cleanString(req.body.title, 120);
      if (!title) throw new HttpError(400, 'Title cannot be empty.');
      convo.title = title;
    }
    if (typeof req.body?.pinned === 'boolean') convo.pinned = req.body.pinned;
    if (MODES.includes(req.body?.mode)) convo.mode = req.body.mode;
    if (typeof req.body?.model === 'string') {
      const choice = modelChoice(req.body.model);
      if (choice === null) throw new HttpError(400, 'Unknown model.');
      convo.model = choice;
      convo.effort ||= 'auto';
    }
    if (EFFORTS.includes(req.body?.effort)) {
      convo.model = convo.chosenModel();
      convo.effort = req.body.effort;
    }
    await convo.save();
    res.json({ conversation: convo.toPublic() });
  }),
);

/** The user marks an answer as good (1) or bad (-1), or takes that back (0). BolBhai learns from it (recipes.js). */
conversationsRouter.patch(
  '/messages/:id',
  asyncHandler(async (req, res) => {
    const { rating } = req.body || {};
    if (![-1, 0, 1].includes(rating)) throw new HttpError(400, 'An answer can be good (1), bad (-1) or neither (0).');
    const before = oid(req.params.id) && (await Message.findOneAndUpdate({ _id: req.params.id, userId: req.user._id, role: 'assistant' }, { rating }).select('rating model kind').lean());
    if (!before) throw new HttpError(404, 'This answer is not saved any more.');
    invalidateUserOrders(req.user._id);
    noteModel(before.model, { bad: (rating === -1) - (before.rating === -1) }, { kind: before.kind || '' });
    if (rating === -1 && before.rating !== -1 && before.kind && req.user.prefs?.memoryEnabled !== false) {
      recordCognitionOutcome(req.user._id, { kind: before.kind, diag: { user_reject: 1 } }).catch(() => {});
    }
    // Neuromodulatory reward/penalty pulse on recently stimulated memories (Dopamine LTP / Noradrenaline LTD).
    if (rating !== 0 && rating !== before.rating && req.user.prefs?.memoryEnabled !== false) {
      Memory.find({ userId: req.user._id, lastStimulatedAt: { $ne: null } })
        .sort({ lastStimulatedAt: -1 })
        .limit(5)
        .select('_id')
        .lean()
        .then((recent) => {
          if (!recent.length) return;
          return reinforceStimulatedMemories(
            req.user._id,
            recent.map((r) => String(r._id)),
            { outcome: rating === 1 ? 'positive' : 'negative', explicitRating: true },
          );
        })
        .catch(() => {});
    }
    res.json({ rating });
  }),
);

conversationsRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const convo = await ownedConversation(req);
    abortConversation(req.user._id, convo._id);
    // Its files go with it, except those that another chat uses too.
    const mine = { userId: req.user._id };
    const sent = await Message.distinct('attachments.assetId', { ...mine, conversationId: convo._id });
    const kept = sent.length ? await Message.distinct('attachments.assetId', { ...mine, conversationId: { $ne: convo._id }, 'attachments.assetId': { $in: sent } }) : [];
    await Promise.all([
      Message.deleteMany({ ...mine, conversationId: convo._id }),
      Conversation.deleteOne({ ...mine, _id: convo._id }),
      Asset.deleteMany({ ...mine, _id: { $in: sent, $nin: kept } }),
    ]);
    invalidateUserOrders(req.user._id);
    invalidateUserHabits(req.user._id);
    res.json({ ok: true });
  }),
);

conversationsRouter.delete(
  '/',
  asyncHandler(async (req, res) => {
    abortUserRuns(req.user._id);
    stopRuns(req.user._id);
    await Promise.all([
      Message.deleteMany({ userId: req.user._id }),
      Conversation.deleteMany({ userId: req.user._id }),
      Asset.deleteMany({ userId: req.user._id }),
    ]);
    invalidateUserOrders(req.user._id);
    invalidateUserHabits(req.user._id);
    res.json({ ok: true });
  }),
);
