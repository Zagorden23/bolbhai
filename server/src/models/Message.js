import mongoose from 'mongoose';

const attachmentSchema = new mongoose.Schema(
  {
    assetId: { type: mongoose.Schema.Types.ObjectId, ref: 'Asset', required: true },
    name: { type: String, default: 'attachment' },
    mime: { type: String, default: 'application/octet-stream' },
    size: { type: Number, default: 0 },
    kind: { type: String, default: 'file' },
  },
  { _id: false },
);

const usageSchema = new mongoose.Schema(
  {
    promptTokens: { type: Number, default: 0 },
    completionTokens: { type: Number, default: 0 },
    totalTokens: { type: Number, default: 0 },
    estimated: { type: Boolean, default: false },
  },
  { _id: false },
);

const messageSchema = new mongoose.Schema(
  {
    conversationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    role: { type: String, enum: ['user', 'assistant'], required: true },
    content: { type: String, default: '' },
    // Ordered rich timeline for assistant messages: text, tool, error blocks.
    blocks: { type: [mongoose.Schema.Types.Mixed], default: [] },
    attachments: { type: [attachmentSchema], default: [] },
    model: { type: String, default: '' },
    mode: { type: String, default: 'agent' },
    kind: { type: String, default: '' }, // task kind inferred for this run (papers, build, screen, ...)
    usage: { type: usageSchema, default: () => ({}) },
    durationMs: { type: Number, default: 0 },
    status: { type: String, enum: ['done', 'stopped', 'error'], default: 'done' },
    error: { type: String, default: '' },
    runId: { type: String, default: '' },
    mood: { type: String, default: '' }, // how the user sounded, only from voice talks
    rating: { type: Number, enum: [-1, 0, 1], default: 0 }, // the user marked this answer as bad or good
  },
  { timestamps: true },
);

messageSchema.index({ conversationId: 1, createdAt: 1 });
messageSchema.index({ userId: 1, createdAt: -1 });

messageSchema.methods.toPublic = function toPublic() {
  return {
    id: String(this._id),
    conversationId: String(this.conversationId),
    role: this.role,
    content: this.content,
    blocks: this.blocks || [],
    attachments: (this.attachments || []).map((a) => ({
      id: String(a.assetId),
      name: a.name,
      mime: a.mime,
      size: a.size,
      kind: a.kind,
      url: `/api/assets/${a.assetId}`,
    })),
    model: this.model,
    mode: this.mode,
    kind: this.kind || '',
    usage: this.usage || {},
    durationMs: this.durationMs,
    status: this.status,
    error: this.error,
    runId: this.runId,
    rating: this.rating || 0,
    createdAt: this.createdAt,
  };
};

export const Message = mongoose.model('Message', messageSchema);
