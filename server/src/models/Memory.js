import mongoose from 'mongoose';

const synapseSchema = new mongoose.Schema(
  {
    targetId: { type: mongoose.Schema.Types.ObjectId, ref: 'Memory', required: true },
    weight: { type: Number, default: 0.4, min: 0.05, max: 1.0 },
    kind: {
      type: String,
      enum: ['associative', 'callosal', 'causal', 'inhibitory'],
      default: 'associative',
    },
    hemisphere: { type: String, enum: ['left', 'right', 'bilateral'], default: 'left' },
    coFires: { type: Number, default: 0 },
  },
  { _id: false },
);

const memorySchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    content: { type: String, required: true, trim: true, maxlength: 500 },
    category: {
      type: String,
      enum: ['fact', 'preference', 'context', 'instruction'],
      default: 'fact',
    },
    sourceConversationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', default: null },
    source: { type: String, enum: ['agent', 'user'], default: 'agent' },
    // Bi-hemispheric cortical encoding & neuromodulation state
    hemisphere: {
      type: String,
      enum: ['left', 'right', 'bilateral'],
      default: 'left',
    },
    cortex: {
      type: String,
      enum: ['procedural', 'semantic', 'episodic', 'affective'],
      default: 'semantic',
    },
    embedding: { type: [Number], default: undefined },
    salience: { type: Number, default: 1.0 },
    helpful: { type: Number, default: 0 },
    activation: { type: Number, default: 0.5 },
    stability: { type: Number, default: 21 }, // Ebbinghaus retention half-life in days (grows via LTP)
    arousal: { type: Number, default: 1.0 }, // amygdala salience gain
    valence: { type: Number, default: 0 }, // -1 cautionary, 0 neutral, +1 positive
    fires: { type: Number, default: 0 },
    lastStimulatedAt: { type: Date, default: null },
    lastUsedAt: { type: Date, default: null },
    synapses: { type: [synapseSchema], default: [] },
  },
  { timestamps: true },
);

memorySchema.index({ userId: 1, createdAt: -1 });
memorySchema.index({ userId: 1, hemisphere: 1, updatedAt: -1 });

memorySchema.methods.toPublic = function toPublic() {
  const synapses = Array.isArray(this.synapses) ? this.synapses : [];
  const callosalCount = synapses.filter((s) => s.kind === 'callosal').length;
  return {
    id: String(this._id),
    content: this.content,
    category: this.category,
    source: this.source,
    hemisphere: this.hemisphere || (this.category === 'preference' || this.category === 'context' ? 'right' : 'left'),
    cortex:
      this.cortex ||
      (this.category === 'instruction'
        ? 'procedural'
        : this.category === 'preference'
          ? 'affective'
          : this.category === 'context'
            ? 'episodic'
            : 'semantic'),
    salience: Number.isFinite(this.salience) ? Number(this.salience.toFixed(2)) : 1,
    stability: Number.isFinite(this.stability) ? Math.round(this.stability) : 21,
    arousal: Number.isFinite(this.arousal) ? Number(this.arousal.toFixed(2)) : 1,
    valence: Number.isFinite(this.valence) ? this.valence : 0,
    fires: Number(this.fires) || 0,
    synapseCount: synapses.length,
    callosalCount,
    links: synapses.slice(0, 6).map((s) => ({
      targetId: String(s.targetId),
      weight: Number((Number(s.weight) || 0).toFixed(2)),
      kind: s.kind,
      hemisphere: s.hemisphere || 'left',
    })),
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const Memory = mongoose.model('Memory', memorySchema);
