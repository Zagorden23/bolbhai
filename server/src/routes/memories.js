import { Router } from 'express';
import mongoose from 'mongoose';
import { Memory } from '../models/Memory.js';
import { requireAuth } from '../middleware/auth.js';
import {
  buildBrainConnectome,
  HEMISPHERES,
  prepareEngramFields,
  pruneSynapsesTo,
  stimulateMemoryNetwork,
  wireMemoryDoc,
} from '../services/brainMemory.js';
import { loadUserCognition } from '../services/semanticMemory.js';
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
    let memories = docs.map((m) => m.toPublic());
    if (HEMISPHERES.includes(req.query.hemisphere)) {
      memories = memories.filter((m) => m.hemisphere === req.query.hemisphere);
    }
    res.json({ memories });
  }),
);

memoriesRouter.get(
  '/network',
  asyncHandler(async (req, res) => {
    const [docs, cogProfile] = await Promise.all([
      Memory.find({ userId: req.user._id }).sort({ updatedAt: -1 }).limit(120).lean(),
      loadUserCognition(req.user._id),
    ]);
    res.json(buildBrainConnectome(docs, cogProfile));
  }),
);

memoriesRouter.post(
  '/stimulate',
  asyncHandler(async (req, res) => {
    const query = cleanString(req.body?.query, 300);
    const mode = ['chat', 'agent', 'research', 'create', 'guide', 'act'].includes(req.body?.mode) ? req.body.mode : 'agent';
    const docs = await Memory.find({ userId: req.user._id }).sort({ updatedAt: -1 }).limit(120).lean();
    const network = stimulateMemoryNetwork(query, docs, { mode, limit: 30 });
    res.json({
      query,
      drive: network.drive,
      nodes: network.nodes,
      callosalBridges: network.callosalBridges,
      topIds: network.ranked.slice(0, 8).map((m) => String(m._id)),
    });
  }),
);

memoriesRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const content = cleanString(req.body?.content, 400);
    if (content.length < 3) throw new HttpError(400, 'Memory must be at least 3 characters.');
    const category = CATEGORIES.includes(req.body?.category) ? req.body.category : 'fact';
    const explicitHemisphere = HEMISPHERES.includes(req.body?.hemisphere) ? req.body.hemisphere : '';
    let conversationId = null;
    if (req.body?.conversationId && mongoose.isValidObjectId(req.body.conversationId)) {
      conversationId = req.body.conversationId;
    }
    const existing = await Memory.findOne({ userId: req.user._id, content });
    if (existing) return res.status(200).json({ memory: existing.toPublic(), duplicate: true });
    const engram = prepareEngramFields(content, category, { explicitHemisphere });
    const memory = await Memory.create({
      userId: req.user._id,
      content,
      category,
      source: 'user',
      sourceConversationId: conversationId,
      ...engram,
    });
    await wireMemoryDoc(req.user._id, memory);
    const refreshed = (await Memory.findOne({ _id: memory._id, userId: req.user._id })) || memory;
    res.status(201).json({ memory: refreshed.toPublic() });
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
    const explicitHemisphere = HEMISPHERES.includes(req.body?.hemisphere) ? req.body.hemisphere : '';
    const engram = prepareEngramFields(memory.content, memory.category, { explicitHemisphere });
    Object.assign(memory, engram);
    await memory.save();
    await wireMemoryDoc(req.user._id, memory);
    const refreshed = (await Memory.findOne({ _id: memory._id, userId: req.user._id })) || memory;
    res.json({ memory: refreshed.toPublic() });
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
    await pruneSynapsesTo(req.user._id, req.params.id);
    res.json({ ok: true });
  }),
);
