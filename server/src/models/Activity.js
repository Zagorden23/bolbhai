import mongoose from 'mongoose';

const SLOT_MS = 15 * 60 * 1000;

// How many minutes a user was active in one quarter of an hour. Quarters fit every time zone, India's +5:30 included.
const activitySchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  slot: { type: Date, required: true, expires: 90 * 24 * 60 * 60 }, // removed after 90 days
  minutes: { type: Number, default: 0 },
});

activitySchema.index({ userId: 1, slot: 1 }, { unique: true });

activitySchema.statics.countMinute = function countMinute(userId, now) {
  return this.updateOne({ userId, slot: new Date(Math.floor(now / SLOT_MS) * SLOT_MS) }, { $inc: { minutes: 1 } }, { upsert: true });
};

export const Activity = mongoose.model('Activity', activitySchema);
