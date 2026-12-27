import { Router } from 'express';
import mongoose from 'mongoose';
import { AuditEvent } from '../models/AuditEvent.js';
import { Routine } from '../models/Routine.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, cleanString, HttpError } from '../utils/validate.js';
import { cleanEffort } from '../services/effort.js';
import { auditJsonl } from '../services/flightRecorder.js';

export const karjakRouter = Router();
karjakRouter.use(requireAuth);

const MODES = ['chat', 'agent', 'research', 'create', 'guide', 'act'];

function slugify(name) {
  return (
    String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || `routine-${Date.now()}`
  );
}

/* ------------------------------------------------------------------ */
/* Flight Recorder Timeline                                            */
/* ------------------------------------------------------------------ */

karjakRouter.get(
  '/timeline',
  asyncHandler(async (req, res) => {
    const filter = { userId: req.user._id };
    if (req.query.kind && req.query.kind !== 'all') {
      filter.kind = String(req.query.kind);
    }
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 80));
    const events = await AuditEvent.find(filter).sort({ createdAt: -1 }).limit(limit);
    const [totalRuns, totalOverlays, totalApprovals, totalBlocks] = await Promise.all([
      AuditEvent.countDocuments({ userId: req.user._id, kind: 'run' }),
      AuditEvent.countDocuments({ userId: req.user._id, kind: { $in: ['overlay', 'cursor'] } }),
      AuditEvent.countDocuments({ userId: req.user._id, kind: 'approval', status: 'approved' }),
      AuditEvent.countDocuments({ userId: req.user._id, status: { $in: ['blocked', 'rejected', 'stopped'] } }),
    ]);
    res.json({
      events: events.map((e) => e.toPublic()),
      summary: { totalRuns, totalOverlays, totalApprovals, totalBlocks },
    });
  }),
);

karjakRouter.delete(
  '/timeline',
  asyncHandler(async (req, res) => {
    await AuditEvent.deleteMany({ userId: req.user._id });
    res.json({ ok: true });
  }),
);

karjakRouter.get(
  '/report',
  asyncHandler(async (req, res) => {
    const events = await AuditEvent.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(200).lean();
    const lines = [
      '# BolBhai Karjak — Flight Recorder Report',
      '',
      `- **User:** ${req.user.name} (${req.user.email})`,
      `- **Generated:** ${new Date().toISOString()}`,
      `- **Recorded events:** ${events.length}`,
      '- **Privacy note:** Raw screen frames and typed secrets are never stored in the Flight Recorder.',
      '',
      '| Time (UTC) | Kind | Mode | Status | Duration | Action | Details |',
      '|---|---|---|---|---:|---|---|',
    ];
    for (const ev of events) {
      const ts = new Date(ev.createdAt).toISOString().replace('T', ' ').slice(0, 19);
      const esc = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
      lines.push(
        `| ${ts} | ${ev.kind} | ${ev.mode || '—'} | ${ev.status} | ${ev.durationMs ? `${ev.durationMs}ms` : '—'} | ${esc(ev.title)} | ${esc(ev.detail)} |`,
      );
    }
    const md = `${lines.join('\n')}\n`;
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="bolbhai-flight-recorder-${new Date().toISOString().slice(0, 10)}.md"`);
    res.send(md);
  }),
);

// The same record as JSONL, oldest first, so a run can be replayed line by line outside BolBhai.
karjakRouter.get(
  '/report.jsonl',
  asyncHandler(async (req, res) => {
    const filter = { userId: req.user._id };
    const runId = cleanString(req.query.runId, 60);
    if (runId) filter.runId = runId;
    if (req.query.kind && req.query.kind !== 'all') filter.kind = String(req.query.kind);
    const limit = Math.min(1000, Math.max(1, Number.parseInt(req.query.limit, 10) || 500));
    const events = await AuditEvent.find(filter).sort({ createdAt: 1 }).limit(limit).lean();
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="bolbhai-flight-recorder.jsonl"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(auditJsonl(events));
  }),
);

/* ------------------------------------------------------------------ */
/* Karjak Routines                                                    */
/* ------------------------------------------------------------------ */

karjakRouter.get(
  '/routines',
  asyncHandler(async (req, res) => {
    const docs = await Routine.find({ userId: req.user._id }).sort({ updatedAt: -1 }).limit(50);
    res.json({ routines: docs.map((d) => d.toPublic()) });
  }),
);

karjakRouter.post(
  '/routines',
  asyncHandler(async (req, res) => {
    const name = cleanString(req.body?.name, 80);
    const prompt = cleanString(req.body?.prompt, 3800);
    if (name.length < 2) throw new HttpError(400, 'Routine name must be at least 2 characters.');
    if (prompt.length < 4) throw new HttpError(400, 'Routine prompt is required.');
    const mode = MODES.includes(req.body?.mode) ? req.body.mode : 'act';
    const effort = cleanEffort(req.body?.effort);
    const slug = slugify(req.body?.slug || name);
    const doc = await Routine.findOneAndUpdate(
      { userId: req.user._id, slug },
      {
        $set: {
          name,
          slug,
          prompt,
          description: cleanString(req.body?.description || '', 240),
          mode,
          effort,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    res.status(201).json({ routine: doc.toPublic() });
  }),
);

karjakRouter.post(
  '/routines/:id/touch',
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Routine not found.');
    const doc = await Routine.findOneAndUpdate(
      { _id: req.params.id, userId: req.user._id },
      { $inc: { runCount: 1 }, $set: { lastRunAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!doc) throw new HttpError(404, 'Routine not found.');
    res.json({ routine: doc.toPublic() });
  }),
);

karjakRouter.delete(
  '/routines/:id',
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Routine not found.');
    const doc = await Routine.findOneAndDelete({ _id: req.params.id, userId: req.user._id });
    if (!doc) throw new HttpError(404, 'Routine not found.');
    res.json({ ok: true });
  }),
);
