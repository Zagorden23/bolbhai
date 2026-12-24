import { Router } from 'express';
import mongoose from 'mongoose';
import { Conversation } from '../models/Conversation.js';
import { Message } from '../models/Message.js';
import { Artifact } from '../models/Artifact.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, cleanString, escapeRegex, HttpError } from '../utils/validate.js';
import { modelChoice } from '../services/providers.js';
import { cleanEffort, EFFORTS } from '../services/effort.js';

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

conversationsRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const convo = await ownedConversation(req);
    // Delete files that only this conversation references, so a deleted chat does not leave storage behind.
    const orphanAssetIds = await Message.aggregate([
      { $match: { conversationId: convo._id, userId: req.user._id } },
      { $unwind: '$attachments' },
      { $group: { _id: '$attachments.assetId', convos: { $addToSet: '$conversationId' } } },
      { $match: { convos: { $size: 1 } } },
      { $group: { _id: null, ids: { $push: '$_id' } } },
    ]);
    const assetIds = (orphanAssetIds[0]?.ids || []).filter(Boolean);
    await Promise.all([
      Message.deleteMany({ conversationId: convo._id, userId: req.user._id }),
      Conversation.deleteOne({ _id: convo._id, userId: req.user._id }),
      assetIds.length ? Asset.deleteMany({ _id: { $in: assetIds }, userId: req.user._id }) : Promise.resolve(),
    ]);
    res.json({ ok: true });
  }),
);

conversationsRouter.delete(
  '/',
  asyncHandler(async (req, res) => {
    await Promise.all([
      Message.deleteMany({ userId: req.user._id }),
      Conversation.deleteMany({ userId: req.user._id }),
    ]);
    res.json({ ok: true });
  }),
);
