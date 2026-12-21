import mongoose from 'mongoose';

const routineSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 80 },
    description: { type: String, default: '', trim: true, maxlength: 240 },
    prompt: { type: String, required: true, maxlength: 4000 },
    mode: { type: String, enum: ['chat', 'agent', 'research', 'create', 'guide', 'act'], default: 'act' },
    speed: { type: String, enum: ['default', 'fastest'], default: 'default' },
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
    speed: this.speed,
    runCount: this.runCount,
    lastRunAt: this.lastRunAt,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const Routine = mongoose.model('Routine', routineSchema);
