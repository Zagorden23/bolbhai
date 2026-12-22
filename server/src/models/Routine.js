import mongoose from 'mongoose';
import { EFFORTS } from '../services/effort.js';

const routineSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 80 },
    description: { type: String, default: '', trim: true, maxlength: 240 },
    prompt: { type: String, required: true, maxlength: 4000 },
    mode: { type: String, enum: ['chat', 'agent', 'research', 'create', 'guide', 'act'], default: 'act' },
    effort: { type: String, enum: EFFORTS, default: 'auto' },
    runCount: { type: Number, default: 0 },
    lastRunAt: { type: Date, default: null },
  },
  { timestamps: true },
);

routineSchema.index({ userId: 1, slug: 1 }, { unique: true });

routineSchema.methods.toPublic = function toPublic() {
  return {
    id: String(this._id),
    name: this.name,
    slug: this.slug,
    description: this.description,
    prompt: this.prompt,
    mode: this.mode,
    effort: this.effort,
    runCount: this.runCount,
    lastRunAt: this.lastRunAt,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const Routine = mongoose.model('Routine', routineSchema);
