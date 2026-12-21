import { Router } from 'express';
import mongoose from 'mongoose';
import { Memory } from '../models/Memory.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, HttpError, cleanString, escapeRegex } from '../utils/validate.js';

export const memoriesRouter = Router();
memoriesRouter.use(requireAuth);

const CATEGORIES = ['fact', 'preference', 'context', 'instruction'];

memoriesRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const filter = { userId: req.user._id };
    const q = cleanString(req.query.q, 100);
    if (q) filter.content = new RegExp(escapeRegex(q), 'i');
    if (CATEGORIES.includes(req.query.category)) filter.category = req.query.category;
    const docs = await Memory.find(filter).sort({ updatedAt: -1 }).limit(250);
    res.json({ memories: docs.map((m) => m.toPublic()) });
  }),
);

memoriesRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const content = cleanString(req.body?.content, 400);
    if (content.length < 3) throw new HttpError(400, 'Memory must be at least 3 characters.');
    let category = CATEGORIES.includes(req.body?.category) ? req.body.category : 'fact';
    let conversationId = null;
    if (req.body?.conversationId && mongoose.isValidObjectId(req.body.conversationId)) {
      conversationId = req.body.conversationId;
    }
    const existing = await Memory.findOne({ userId: req.user._id, content });
    if (existing) return res.status(200).json({ memory: existing.toPublic(), duplicate: true });
    const memory = await Memory.create({
      userId: req.user._id,
      content,
      category,
      source: 'user',
      sourceConversationId: conversationId,
    });
    res.status(201).json({ memory: memory.toPublic() });
  }),
);

memoriesRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Memory not found.');
    const memory = await Memory.findOne({ _id: req.params.id, userId: req.user._id });
    if (!memory) throw new HttpError(404, 'Memory not found.');
    if (req.body?.content !== undefined) {
      const content = cleanString(req.body.content, 400);
      if (content.length < 3) throw new HttpError(400, 'Memory must be at least 3 characters.');
      memory.content = content;
    }
    if (req.body?.category !== undefined) {
      if (!CATEGORIES.includes(req.body.category)) throw new HttpError(400, 'Unknown memory category.');
      memory.category = req.body.category;
    }
    await memory.save();
    res.json({ memory: memory.toPublic() });
  }),
);

memoriesRouter.delete(
  '/',
  asyncHandler(async (req, res) => {
    await Memory.deleteMany({ userId: req.user._id });
    res.json({ ok: true });
  }),
);

memoriesRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Memory not found.');
    const deleted = await Memory.findOneAndDelete({ _id: req.params.id, userId: req.user._id });
    if (!deleted) throw new HttpError(404, 'Memory not found.');
    res.json({ ok: true });
  }),
);
