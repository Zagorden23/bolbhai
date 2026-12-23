import mongoose from 'mongoose';

/** How much the server has sent in one month. _id is the month, e.g. "2026-12" (UTC). */
const trafficSchema = new mongoose.Schema({ _id: String, bytes: { type: Number, default: 0 } }, { versionKey: false });

export const Traffic = mongoose.model('Traffic', trafficSchema);
