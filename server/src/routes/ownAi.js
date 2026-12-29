import { Router } from 'express';
import mongoose from 'mongoose';
import rateLimit from 'express-rate-limit';
import { requireAuth } from '../middleware/auth.js';
import { AiAccount } from '../models/AiAccount.js';
import { User } from '../models/User.js';
import { addAccount, COMPANIES, invalidateOwnModels } from '../services/ownAi.js';
import { asyncHandler, HttpError } from '../utils/validate.js';

export const ownAiRouter = Router();
ownAiRouter.use(requireAuth);

ownAiRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const accounts = await AiAccount.find({ userId: req.user._id }).sort({ createdAt: 1 });
    res.json({ accounts: accounts.map((a) => a.toPublic()), companies: COMPANIES.map(({ id, name, keysUrl, free }) => ({ id, name, keysUrl, free })) });
  }),
);

ownAiRouter.post(
  '/',
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    keyGenerator: (req) => String(req.user._id),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many tries. Please wait a few minutes.' },
  }),
  asyncHandler(async (req, res) => res.status(201).json({ account: (await addAccount(req.user._id, req.body)).toPublic() })),
);

ownAiRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = mongoose.isValidObjectId(req.params.id) ? req.params.id : null;
    const account = id && (await AiAccount.findOneAndUpdate({ _id: id, userId: req.user._id }, { $set: { auto: req.body?.auto === true } }, { returnDocument: 'after' }));
    if (!account) throw new HttpError(404, 'That account is not here any more.');
    invalidateOwnModels(req.user._id);
    res.json({ account: account.toPublic() });
  }),
);

ownAiRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = mongoose.isValidObjectId(req.params.id) ? req.params.id : null;
    const gone = id && (await AiAccount.findOneAndDelete({ _id: id, userId: req.user._id }));
    if (!gone) throw new HttpError(404, 'That account is not here any more.');
    invalidateOwnModels(req.user._id);
    await User.updateOne({ _id: req.user._id, 'prefs.defaultModel': new RegExp(`^own:${gone._id}/`) }, { $set: { 'prefs.defaultModel': '' } });
    res.json({ ok: true });
  }),
);
