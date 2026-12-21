import mongoose from 'mongoose';

const conversationSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, default: 'New chat', maxlength: 120 },
    mode: { type: String, enum: ['chat', 'agent', 'research', 'create', 'guide', 'act'], default: 'agent' },
    model: { type: String, default: '' },
    pinned: { type: Boolean, default: false },
    messageCount: { type: Number, default: 0 },
    lastMessageAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);

conversationSchema.index({ userId: 1, pinned: -1, lastMessageAt: -1 });

conversationSchema.methods.toPublic = function toPublic() {
  return {
    id: String(this._id),
    title: this.title,
    mode: this.mode,
    model: this.model,
    pinned: this.pinned,
    messageCount: this.messageCount,
    lastMessageAt: this.lastMessageAt,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const Conversation = mongoose.model('Conversation', conversationSchema);
