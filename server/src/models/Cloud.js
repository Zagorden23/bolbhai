import mongoose from 'mongoose';

/** A user's cloud computer. Kept in the database so a server restart finds it again instead of leaving it running. */
const cloudSessionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    sandboxId: { type: String, required: true },
    url: { type: String, required: true },
    key: { type: String, required: true, select: false }, // the desktop's own key, encrypted
    state: { type: String, enum: ['running', 'paused'], default: 'running' },
    startedAt: { type: Date, required: true },
    lastUsedAt: { type: Date, required: true },
    meteredAt: { type: Date, required: true }, // time up to here is already counted
  },
  { timestamps: true },
);

/** Seconds of cloud time used: one record per day and user, and one per month for everybody together. */
const cloudUsageSchema = new mongoose.Schema({
  _id: String,
  seconds: { type: Number, default: 0 },
  expiresAt: { type: Date, index: { expireAfterSeconds: 0 } },
});

export const CloudSession = mongoose.model('CloudSession', cloudSessionSchema);
export const CloudUsage = mongoose.model('CloudUsage', cloudUsageSchema);
