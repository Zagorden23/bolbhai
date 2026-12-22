import mongoose from 'mongoose';

/** One of the user's own computers, connected with the desktop bridge. */
const deviceSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 40 },
    // sha256 of the pairing token; the token itself is shown once and never stored.
    tokenHash: { type: String, required: true, unique: true, select: false },
    platform: { type: String, default: '' },
    lastSeenAt: { type: Date, default: null }, // null = its connect command has not been run yet
  },
  { timestamps: true },
);

export const Device = mongoose.model('Device', deviceSchema);
