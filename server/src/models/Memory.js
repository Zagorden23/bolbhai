import mongoose from 'mongoose';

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
    salience: { type: Number, default: 1.0 },
    helpful: { type: Number, default: 0 },
    lastUsedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

memorySchema.index({ userId: 1, createdAt: -1 });

memorySchema.methods.toPublic = function toPublic() {
  return {
    id: String(this._id),
    content: this.content,
    category: this.category,
    source: this.source,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const Memory = mongoose.model('Memory', memorySchema);
