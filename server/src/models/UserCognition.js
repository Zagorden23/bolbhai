import mongoose from 'mongoose';

/**
 * Persistent per-user statistical cognitive profile (zero raw text or secrets).
 * Stores learned Markov intent transitions, per-kind success/failure tallies,
 * and online adaptation counts so Karjak improves continuously across sessions.
 */
const userCognitionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true, index: true },
    transitions: { type: mongoose.Schema.Types.Mixed, default: {} }, // fromKind -> { toKind: count }
    kindStats: { type: mongoose.Schema.Types.Mixed, default: {} }, // kind -> { ok, bad }
    kindDiag: { type: mongoose.Schema.Types.Mixed, default: {} }, // kind -> { tool_failure, dead_link, loop, incomplete, user_reject, slipped, escalated, corrected }
    lastKind: { type: String, default: '' },
    adaptations: { type: Number, default: 0 },
    neural: {
      totalStimulations: { type: Number, default: 0 },
      callosalTransfers: { type: Number, default: 0 },
      ltpEvents: { type: Number, default: 0 },
      ltdEvents: { type: Number, default: 0 },
      leftFires: { type: Number, default: 0 },
      rightFires: { type: Number, default: 0 },
      bilateralFires: { type: Number, default: 0 },
      lastLeftDrive: { type: Number, default: 0.5 },
      lastRightDrive: { type: Number, default: 0.5 },
    },
  },
  { timestamps: true, versionKey: false },
);

export const UserCognition = mongoose.model('UserCognition', userCognitionSchema);
