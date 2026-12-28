import mongoose from 'mongoose';

const scheduleSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    prompt: { type: String, required: true, maxlength: 4000 },
    mode: { type: String, enum: ['chat', 'agent', 'research', 'create', 'guide', 'act'], default: 'agent' },
    model: { type: String, default: '' },
    type: { type: String, enum: ['once', 'daily', 'weekdays', 'weekly', 'hourly'], required: true },
    runAt: { type: Date, default: null },
    time: { type: String, default: '09:00' }, // HH:mm in the schedule's timezone
    weekday: { type: Number, min: 0, max: 6, default: 1 },
    timezone: { type: String, default: 'UTC' },
    enabled: { type: Boolean, default: true },
    notifyEmail: { type: Boolean, default: false },
    nextRunAt: { type: Date, default: null, index: true },
    lastRunAt: { type: Date, default: null },
    lastStatus: { type: String, enum: ['', 'queued', 'running', 'done', 'failed'], default: '' },
    runCount: { type: Number, default: 0 },
    lockedAt: { type: Date, default: null },
    createdBy: { type: String, enum: ['user', 'agent'], default: 'user' },
  },
  { timestamps: true },
);

scheduleSchema.index({ enabled: 1, nextRunAt: 1 });

export function scheduleToPublic(s) {
  return {
    id: String(s._id),
    title: s.title,
    prompt: s.prompt,
    mode: s.mode,
    model: s.model,
    type: s.type,
    runAt: s.runAt,
    time: s.time,
    weekday: s.weekday,
    timezone: s.timezone,
    enabled: s.enabled,
    notifyEmail: s.notifyEmail,
    nextRunAt: s.nextRunAt,
    lastRunAt: s.lastRunAt,
    lastStatus: s.lastStatus,
    runCount: s.runCount,
    createdBy: s.createdBy,
    createdAt: s.createdAt,
  };
}

export const Schedule = mongoose.model('Schedule', scheduleSchema);

const scheduleRunSchema = new mongoose.Schema(
  {
    scheduleId: { type: mongoose.Schema.Types.ObjectId, ref: 'Schedule', required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    trigger: { type: String, enum: ['scheduled', 'manual'], default: 'scheduled' },
    status: { type: String, enum: ['queued', 'running', 'done', 'failed'], default: 'queued' },
    conversationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', default: null },
    messageId: { type: mongoose.Schema.Types.ObjectId, ref: 'Message', default: null },
    summary: { type: String, default: '' },
    error: { type: String, default: '' },
    usage: { type: mongoose.Schema.Types.Mixed, default: {} },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

scheduleRunSchema.index({ scheduleId: 1, createdAt: -1 });
scheduleRunSchema.index({ status: 1, createdAt: 1 });
scheduleRunSchema.index({ userId: 1, createdAt: -1 });

export function scheduleRunToPublic(r) {
  return {
    id: String(r._id),
    scheduleId: String(r.scheduleId),
    trigger: r.trigger,
    status: r.status,
    conversationId: r.conversationId ? String(r.conversationId) : null,
    messageId: r.messageId ? String(r.messageId) : null,
    summary: r.summary,
    error: r.error,
    usage: r.usage,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    createdAt: r.createdAt,
  };
}

export const ScheduleRun = mongoose.model('ScheduleRun', scheduleRunSchema);
