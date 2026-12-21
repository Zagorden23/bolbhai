import { Router } from 'express';
import mongoose from 'mongoose';
import { Artifact } from '../models/Artifact.js';
import { Conversation } from '../models/Conversation.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, HttpError, cleanString, escapeRegex } from '../utils/validate.js';

export const artifactsRouter = Router();
artifactsRouter.use(requireAuth);

const KINDS = ['html', 'markdown', 'code', 'svg', 'json', 'csv', 'text'];
const MAX_CONTENT = 600_000;

function validateKind(kind, fallback = 'markdown') {
  return KINDS.includes(kind) ? kind : fallback;
}

function validateContent(content) {
  if (typeof content !== 'string' || !content.trim()) throw new HttpError(400, 'Artifact content cannot be empty.');
  if (content.length > MAX_CONTENT) throw new HttpError(413, 'Artifact is too large (max 600,000 characters).');
  return content;
}

async function ownedArtifact(req) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Artifact not found.');
  const artifact = await Artifact.findOne({ _id: req.params.id, userId: req.user._id });
  if (!artifact) throw new HttpError(404, 'Artifact not found.');
  return artifact;
}

artifactsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = cleanString(req.query.q, 100);
    const filter = { userId: req.user._id };
    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      filter.$or = [{ title: rx }, { description: rx }, { language: rx }];
    }
    if (KINDS.includes(req.query.kind)) filter.kind = req.query.kind;
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 60));
    const docs = await Artifact.find(filter).sort({ updatedAt: -1 }).limit(limit);
    res.json({ artifacts: docs.map((a) => a.toPublic()) });
  }),
);

artifactsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const artifact = await ownedArtifact(req);
    res.json({ artifact: artifact.toPublic({ withContent: true }) });
  }),
);

artifactsRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const title = cleanString(req.body?.title, 140);
    if (!title) throw new HttpError(400, 'Give the artifact a title.');
    const content = validateContent(req.body?.content);
    let conversationId = null;
    if (req.body?.conversationId && mongoose.isValidObjectId(req.body.conversationId)) {
      const convo = await Conversation.findOne({ _id: req.body.conversationId, userId: req.user._id }).select('_id');
      if (convo) conversationId = convo._id;
    }
    const artifact = await Artifact.create({
      userId: req.user._id,
      conversationId,
      title,
      kind: validateKind(req.body?.kind),
      language: cleanString(req.body?.language, 32),
      description: cleanString(req.body?.description, 300),
      content,
      source: 'user',
    });
    res.status(201).json({ artifact: artifact.toPublic({ withContent: true }) });
  }),
);

artifactsRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const artifact = await ownedArtifact(req);
    if (req.body?.title !== undefined) {
      const title = cleanString(req.body.title, 140);
      if (!title) throw new HttpError(400, 'Title cannot be empty.');
      artifact.title = title;
    }
    if (req.body?.description !== undefined) artifact.description = cleanString(req.body.description, 300);
    if (req.body?.language !== undefined) artifact.language = cleanString(req.body.language, 32);
    if (req.body?.kind !== undefined) artifact.kind = validateKind(req.body.kind, artifact.kind);
    if (req.body?.content !== undefined) artifact.content = validateContent(req.body.content);
    await artifact.save();
    res.json({ artifact: artifact.toPublic({ withContent: true }) });
  }),
);

artifactsRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const artifact = await ownedArtifact(req);
    await artifact.deleteOne();
    res.json({ ok: true });
  }),
);
