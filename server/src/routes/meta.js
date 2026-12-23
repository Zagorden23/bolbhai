import { Router } from 'express';
import { Artifact } from '../models/Artifact.js';
import { Memory } from '../models/Memory.js';
import { Conversation } from '../models/Conversation.js';
import { Schedule, ScheduleRun } from '../models/Schedule.js';
import { Routine } from '../models/Routine.js';
import { AuditEvent } from '../models/AuditEvent.js';
import { allCatalogModels, availableModels, providerStatus, resolveModel } from '../services/providers.js';
import { EFFORTS } from '../services/effort.js';
import { ownModelList } from '../services/ownAi.js';
import { maybeUser, requireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../utils/validate.js';
import { isDbReady } from '../db.js';
import { APP_VERSION, OPENROUTER_API_KEY, publicConfig } from '../config.js';
import { toolsForMode } from '../services/tools.js';

export const metaRouter = Router();

export const MODES = [
  {
    id: 'guide',
    name: 'Guide (Show)',
    tagline: 'Live visual screen overlays',
    description: 'Sees your live screen and projects glowing highlights, arrows & step badges without touching controls.',
    icon: 'eye',
  },
  {
    id: 'act',
    name: 'Act (Do)',
    tagline: 'Autonomous AI cursor & guard',
    description: 'Operates interactive stages with a dedicated AI companion cursor, live tools and Human-in-the-Loop Guard.',
    icon: 'mouse-pointer',
  },
  {
    id: 'agent',
    name: 'Agent',
    tagline: 'Full autonomous toolkit',
    description: 'Plans, researches, computes, builds artifacts, remembers and automates end to end.',
    icon: 'zap',
  },
  {
    id: 'research',
    name: 'Research',
    tagline: 'Deep, cited reports',
    description: 'Multi-source web research with primary sources, cross-checking and inline citations.',
    icon: 'compass',
  },
  {
    id: 'create',
    name: 'Create',
    tagline: 'Apps, dashboards & docs',
    description: 'Turns ideas into polished HTML pages, dashboards, reports and code artifacts.',
    icon: 'sparkles',
  },
  {
    id: 'chat',
    name: 'Chat',
    tagline: 'Fast, focused answers',
    description: 'Direct answers with search, code and memory when you need them.',
    icon: 'message',
  },
];

metaRouter.get('/models', asyncHandler(async (req, res) => {
  const user = await maybeUser(req);
  res.setHeader('Cache-Control', 'private, no-cache'); // the user's own models are in it
  res.json({
    // Everybody can use the free ones, except that OpenRouter's need the user's own account there or a shared one.
    models: [...allCatalogModels(), ...(user ? await ownModelList(user._id) : [])],
    openRouterShared: Boolean(OPENROUTER_API_KEY),
    defaultModel: resolveModel('', 'high', { key: OPENROUTER_API_KEY })?.id || '',
    efforts: EFFORTS,
    providers: providerStatus(),
    modes: MODES,
    toolsByMode: Object.fromEntries(MODES.map((m) => [m.id, toolsForMode(m.id).map((t) => t.function?.name)])),
    version: APP_VERSION,
  });
}));

metaRouter.get('/status', (req, res) => {
  const { mailConfigured } = publicConfig();
  res.json({
    ok: true,
    db: isDbReady(),
    providerConfigured: availableModels(OPENROUTER_API_KEY).length > 0,
    modelCount: availableModels(OPENROUTER_API_KEY).length,
    topModel: resolveModel('', 'high', { key: OPENROUTER_API_KEY })?.name || '',
    mailConfigured,
    version: APP_VERSION,
    time: new Date().toISOString(),
  });
});

metaRouter.get(
  '/overview',
  requireAuth,
  asyncHandler(async (req, res) => {
    const uid = req.user._id;
    const [conversations, artifacts, memories, schedules, runs, routines, auditEvents, recentArtifacts, runningRuns] = await Promise.all([
      Conversation.countDocuments({ userId: uid }),
      Artifact.countDocuments({ userId: uid }),
      Memory.countDocuments({ userId: uid }),
      Schedule.countDocuments({ userId: uid }),
      ScheduleRun.countDocuments({ userId: uid }),
      Routine.countDocuments({ userId: uid }),
      AuditEvent.countDocuments({ userId: uid }),
      Artifact.find({ userId: uid }).sort({ updatedAt: -1 }).limit(4),
      ScheduleRun.find({ userId: uid, status: { $in: ['queued', 'running'] } }).sort({ createdAt: -1 }).limit(5),
    ]);
    res.json({
      counts: { conversations, artifacts, memories, schedules, runs, routines, auditEvents },
      recentArtifacts: recentArtifacts.map((a) => a.toPublic()),
      activeRuns: runningRuns.map((r) => ({ id: String(r._id), scheduleId: String(r.scheduleId), status: r.status, trigger: r.trigger, createdAt: r.createdAt })),
    });
  }),
);
