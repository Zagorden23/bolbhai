import mongoose from 'mongoose';

const artifactSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    conversationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', default: null },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    kind: {
      type: String,
      enum: ['html', 'markdown', 'code', 'svg', 'json', 'csv', 'text'],
      default: 'markdown',
    },
    language: { type: String, default: '' },
    description: { type: String, default: '', maxlength: 300 },
    content: { type: String, default: '' },
    source: { type: String, enum: ['agent', 'user'], default: 'agent' },
  },
  { timestamps: true },
);

artifactSchema.index({ userId: 1, updatedAt: -1 });

artifactSchema.methods.toPublic = function toPublic({ withContent = false } = {}) {
  const base = {
    id: String(this._id),
    conversationId: this.conversationId ? String(this.conversationId) : null,
    title: this.title,
    kind: this.kind,
    language: this.language,
    description: this.description,
    source: this.source,
    chars: (this.content || '').length,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
  if (withContent) base.content = this.content;
  return base;
};

export const Artifact = mongoose.model('Artifact', artifactSchema);
