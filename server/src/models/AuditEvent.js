import mongoose from 'mongoose';

const auditEventSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    conversationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', default: null },
    runId: { type: String, default: '', index: true },
    kind: {
      type: String,
      enum: ['run', 'frame', 'tool', 'overlay', 'cursor', 'approval', 'guard', 'stop', 'routine'],
      required: true,
    },
    mode: { type: String, default: 'agent' },
    title: { type: String, required: true, maxlength: 180 },
    detail: { type: String, default: '', maxlength: 600 },
    status: { type: String, enum: ['ok', 'pending', 'approved', 'rejected', 'blocked', 'stopped', 'error'], default: 'ok' },
    durationMs: { type: Number, default: 0 },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true },
);

auditEventSchema.index({ userId: 1, createdAt: -1 });

auditEventSchema.methods.toPublic = function toPublic() {
  return {
    id: String(this._id),
    conversationId: this.conversationId ? String(this.conversationId) : null,
    runId: this.runId,
    kind: this.kind,
    mode: this.mode,
    title: this.title,
    detail: this.detail,
    status: this.status,
    durationMs: this.durationMs,
    meta: this.meta || {},
    createdAt: this.createdAt,
  };
};

export const AuditEvent = mongoose.model('AuditEvent', auditEventSchema);
