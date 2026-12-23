import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { Conversation } from '../models/Conversation.js';
import { Message } from '../models/Message.js';
import { Asset } from '../models/Asset.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, cleanString, HttpError } from '../utils/validate.js';
import { findModel, isPcModel, modelChoice, NO_MODEL, resolveModel } from '../services/providers.js';
import { openRouterKey } from '../services/openRouter.js';
import { ownModels } from '../services/ownAi.js';
import { autoEffort, cleanEffort } from '../services/effort.js';
import { ratingOf } from '../services/modelRatings.js';
import { runAgent, extractFinalText, deriveTitle } from '../services/agent.js';
import { freePcModel, runPcAgent, pcModelName, pcReady, pcResting } from '../services/pcAgent.js';
import { resolveApproval, cancelApprovalsForUser } from '../services/safetyGate.js';
import { trackRun, stopRuns } from '../services/desktopBridge.js';
import { heldDevice } from '../services/computers.js';
import { abortConversation, abortRun, activeRuns, createRun, findRun } from '../services/runs.js';
import { normalizeTimezone } from '../utils/scheduleUtils.js';
import { log } from '../utils/logger.js';

export const chatRouter = Router();
chatRouter.use(requireAuth);

const MODES = ['chat', 'agent', 'research', 'create', 'guide', 'act'];
const MAX_MESSAGE = 200_000;
const HISTORY_CHARS = 2_500_000; // as much as the largest model can read; providers.js cuts it down for the others
const HISTORY_MESSAGES = 1000;

const chatLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 300,
  keyGenerator: (req) => String(req.user._id),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'You are sending requests very quickly. Take a short breather and try again.' },
});

function openStream(res) {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
}

chatRouter.post(
  '/',
  chatLimiter,
  asyncHandler(async (req, res) => {
    // The browser names the run, so it can stop it or come back to it even if the connection drops at once.
    const asked = String(req.body?.runId || '');
    const runId = /^[\w-]{8,64}$/.test(asked) ? asked : `run_${new mongoose.Types.ObjectId()}`;
    const run = createRun({ userId: req.user._id, runId });
    if (!run) throw new HttpError(409, 'That message is already being answered.');
    try {
      await answer(req, res, run);
    } finally {
      run.end();
    }
  }),
);

async function answer(req, res, run) {
  const { runId } = run;
  const rawMessage = typeof req.body?.message === 'string' ? req.body.message : '';
  const message = rawMessage.trim();
  if (message.length > MAX_MESSAGE) throw new HttpError(400, 'Message is too long (max 200,000 characters).');
  if (!message && !(Array.isArray(req.body?.attachments) && req.body.attachments.length) && !req.body?.inlineFrame?.dataUrl) {
    throw new HttpError(400, 'Write a message, share a live screen frame, or attach a file first.');
  }

  const mode = MODES.includes(req.body?.mode) ? req.body.mode : req.user.prefs?.defaultMode || 'agent';
  const guardMode = req.body?.guardMode !== undefined ? Boolean(req.body.guardMode) : req.user.prefs?.guardMode !== false;
  const timezone = normalizeTimezone(req.body?.timezone || 'UTC');

  // Ephemeral zero-retention live frame (never persisted to MongoDB)
  let inlineFrame = null;
  if (req.body?.inlineFrame && typeof req.body.inlineFrame.dataUrl === 'string') {
    const rawUrl = req.body.inlineFrame.dataUrl;
    if (rawUrl.length <= 2_200_000 && /^data:image\/(jpeg|jpg|png|webp);base64,/i.test(rawUrl)) {
      inlineFrame = {
        dataUrl: rawUrl,
        resolution: cleanString(req.body.inlineFrame.resolution || '', 40),
        deltaPct: Number.isFinite(Number(req.body.inlineFrame.deltaPct)) ? Number(req.body.inlineFrame.deltaPct) : null,
      };
    }
  }
  const screenContext = req.body?.screenContext && typeof req.body.screenContext === 'object' ? req.body.screenContext : null;

  let convo = null;
  if (req.body?.conversationId) {
    if (!mongoose.isValidObjectId(req.body.conversationId)) throw new HttpError(404, 'Conversation not found.');
    convo = await Conversation.findOne({ _id: req.body.conversationId, userId: req.user._id });
    if (!convo) throw new HttpError(404, 'Conversation not found.');
  }
  if (convo && convo._id && String(convo._id) === String(req.body?.regenerateFrom)) {
    // reserved for future branching; no-op
  }

  let assetIds = [];
  if (Array.isArray(req.body?.attachments)) {
    assetIds = req.body.attachments.filter((x) => mongoose.isValidObjectId(x)).slice(0, 8);
  }
  const assets = assetIds.length
    ? await Asset.find({ _id: { $in: assetIds }, userId: req.user._id }).select('+data')
    : [];

  const effort = cleanEffort(req.body?.effort, convo?.effort || req.user.prefs?.effort || 'auto');
  let choice = modelChoice(req.body?.model ?? (convo ? convo.chosenModel() : req.user.prefs?.defaultModel)) || '';
  // Guide and Act need BolBhai's own screen tools, which the programs on the user's computer do not have.
  if (isPcModel(choice) && (mode === 'guide' || mode === 'act')) choice = '';
  // That computer is off, or the model there is at its limit: BolBhai's own AI answers this one, and the choice stays.
  const pcOff = isPcModel(choice) && (!pcReady(req.user) || pcResting(req.user, choice));
  const eyes = Boolean(inlineFrame) || assets.some((a) => /^image\//.test(a.mime));
  const work = effort === 'auto' ? autoEffort({ mode, text: message, attachments: assets.length }) : effort;
  const best = resolveModel(pcOff ? '' : choice, work, { key: openRouterKey(req.user), eyes, own: await ownModels(req.user._id) });
  // Auto also knows the free OpenCode models on the user's computer. OpenCode cannot use BolBhai's own tools and needs
  // some seconds to start, so it only answers in Chat and Research, when it is smarter than BolBhai's own choice for
  // work that is not easy. Otherwise it steps in when nothing else is left.
  const spare = !isPcModel(choice) && mode !== 'guide' && mode !== 'act' ? freePcModel(req.user) : '';
  const autoPc =
    !choice && spare && !eyes && work !== 'low' && ['chat', 'research'].includes(mode) && (ratingOf(spare).score || 0) > (best?.score || 0);
  const pcModel = autoPc ? spare : isPcModel(choice) && !pcOff ? choice : '';
  const selected = pcModel ? { id: pcModel, name: pcModelName(req.user, pcModel) } : best;
  if (!selected) {
    throw new HttpError(503, NO_MODEL, 'no_provider');
  }

  // Load prior history before writing the new user message.
  const history = [];
  if (convo) {
    // Sorted by the index alone, because a long chat is too large to sort in memory.
    const newestFirst = Message.find({ conversationId: convo._id, userId: req.user._id })
      .sort({ createdAt: -1 })
      .limit(HISTORY_MESSAGES)
      .select('role content status attachments')
      .lean()
      .cursor();
    let room = HISTORY_CHARS;
    for await (const m of newestFirst) {
      if (m.status === 'error' || !(m.content || '').trim()) continue;
      room -= m.content.length;
      if (room < 0) break;
      const files = m.role === 'user' && m.attachments?.length ? `\n[User attached ${m.attachments.length} file(s)]` : '';
      history.push({ role: m.role, content: m.content + files });
    }
    history.reverse();
  }

  if (!convo) {
    convo = await Conversation.create({
      userId: req.user._id,
      title: deriveTitle(message || assets[0]?.name || 'New chat'),
      mode,
      model: choice,
      effort,
      messageCount: 0,
      lastMessageAt: new Date(),
    });
  }

  abortConversation(req.user._id, convo._id); // one answer at a time in a chat: the newest message wins
  run.conversationId = String(convo._id);
  run.mode = mode;

  const attachmentMeta = assets.map((a) => ({
    assetId: a._id,
    name: a.name,
    mime: a.mime,
    size: a.size,
    kind: a.kind,
  }));

  const userMessage = await Message.create({
    conversationId: convo._id,
    userId: req.user._id,
    role: 'user',
    content: message,
    attachments: attachmentMeta,
    mode,
    model: selected.id,
    status: 'done',
  });

  const assistantId = new mongoose.Types.ObjectId();

  // --- SSE stream begins. A dropped connection only stops the watching, not the run (services/runs.js). ---
  openStream(res);
  run.attach(res);
  const untrackRun = trackRun(req.user._id, run.ac);

  run.push({
    type: 'meta',
    conversationId: String(convo._id),
    userMessage: userMessage.toPublic(),
    assistantId: String(assistantId),
    runId,
    mode,
    effort,
    model: selected.id,
    modelName: selected.name,
    title: convo.title,
    note: !pcOff
      ? ''
      : pcReady(req.user)
        ? `${pcModelName(req.user, choice)} is at its limit on your computer, so ${selected.name} is answering instead.`
        : `Your computer is not connected, so ${selected.name} is answering instead.`,
  });

  let result;
  try {
    const job = {
      user: req.user,
      conversationId: convo._id,
      runId,
      mode,
      effort,
      guardMode,
      model: pcOff ? '' : choice,
      history,
      userText: message,
      assets,
      inlineFrame,
      screenContext,
      timezone,
      held: heldDevice(req.body?.device, req.get('user-agent')),
      signal: run.ac.signal,
      emit: run.push,
    };
    result = await (pcModel ? runPcAgent({ ...job, model: pcModel, auto: autoPc }) : runAgent(job));
    // One side gave up (often a used-up quota). The user still gets an answer, and is told who gives it.
    const standIn = pcModel ? best && { run: runAgent, model: '' } : result.limited && spare && { run: runPcAgent, model: spare, auto: true };
    if (standIn && result.status === 'error' && !run.ac.signal.aborted) {
      const first = result;
      const text = pcModel
        ? `_${selected.name} stopped: ${first.error} BolBhai's own AI is carrying on._\n\n`
        : `_BolBhai's own free AI models are at their limit, so ${pcModelName(req.user, spare)} on your computer is carrying on._\n\n`;
      job.emit({ type: 'delta', text });
      const tried = first.blocks.filter((b) => b.type === 'tool').map((b) => `- ${b.label} (${b.status})`);
      result = await standIn.run({
        ...job,
        model: standIn.model,
        auto: standIn.auto,
        userText: tried.length
          ? `${message}\n\n[Another AI program began this and had to stop. Steps it tried:\n${tried.join('\n')}\nCheck what is already done before you repeat anything.]`
          : message,
      });
      result.blocks = [...first.blocks, { type: 'text', text }, ...result.blocks];
      result.durationMs += first.durationMs;
    }
  } catch (err) {
    log.error('Unexpected agent error', err?.message);
    result = {
      blocks: [],
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false },
      model: selected.id,
      status: 'error',
      error: err?.message || 'The agent run failed unexpectedly.',
      steps: 0,
      durationMs: 0,
    };
  }

  // Finalize blocks and persist even if the client disconnected.
  const blocks = Array.isArray(result.blocks) ? [...result.blocks] : [];
  if (result.status === 'error') {
    const errText = result.error || 'The run failed.';
    if (!blocks.some((b) => b.type === 'text' && b.text.trim())) {
      blocks.push({ type: 'text', text: '' });
    }
    blocks.push({ type: 'error', message: errText });
  }
  const finalText = extractFinalText(blocks);

  try {
    await Message.create({
      _id: assistantId,
      conversationId: convo._id,
      userId: req.user._id,
      role: 'assistant',
      content: finalText,
      blocks,
      mode,
      model: result.model || selected.id,
      usage: result.usage || {},
      durationMs: result.durationMs || 0,
      status: result.status === 'done' ? 'done' : result.status === 'stopped' ? 'stopped' : 'error',
      error: result.error || '',
      runId,
    });

    const newTitle =
      !convo.title || convo.title === 'New chat' || convo.title === 'Untitled'
        ? deriveTitle(message || assets[0]?.name || 'New chat')
        : convo.title;
    const count = await Message.countDocuments({ conversationId: convo._id, userId: req.user._id });
    await Conversation.updateOne(
      { _id: convo._id },
      {
        $set: {
          title: newTitle,
          mode,
          model: choice,
          effort,
          lastMessageAt: new Date(),
          messageCount: count,
        },
      },
    );
    if (newTitle !== convo.title) run.push({ type: 'title', title: newTitle });

    if (result.status === 'error') {
      run.push({ type: 'error', message: result.error || 'The run failed.', messageId: String(assistantId) });
    }
    run.push({
      type: 'done',
      messageId: String(assistantId),
      status: result.status,
      usage: result.usage,
      durationMs: result.durationMs,
      model: result.model || selected.id,
      error: result.error || '',
      title: newTitle,
    });
  } catch (persistErr) {
    log.error('Failed to persist assistant message', persistErr?.message);
    run.push({ type: 'error', message: 'The answer could not be saved. Please try again.' });
    run.push({ type: 'done', status: 'error' });
  } finally {
    untrackRun();
  }
}

/** The runs still going, so that any of the user's devices can show one again. */
chatRouter.get('/active', (req, res) => res.json({ runs: activeRuns(req.user._id) }));

/** Reattaches to a run: what was said from event `after` on, then live. */
chatRouter.get('/runs/:runId', (req, res) => {
  const run = findRun(req.user._id, req.params.runId);
  if (!run) throw new HttpError(404, 'That run has finished.');
  openStream(res);
  run.attach(res, Math.max(0, Number.parseInt(req.query.after, 10) || 0));
});

chatRouter.post('/stop', (req, res) => {
  res.json({ ok: true, stopped: abortRun(req.user._id, String(req.body?.runId || '')) });
});

// Human-in-the-Loop Safety Gate confirmation endpoint
chatRouter.post(
  '/confirm/:token',
  asyncHandler(async (req, res) => {
    const approved = Boolean(req.body?.approved);
    const note = cleanString(req.body?.note || '', 200);
    const out = resolveApproval(req.params.token, req.user._id, approved, note);
    if (!out.found) {
      throw new HttpError(out.reason === 'forbidden' ? 403 : 404, 'Confirmation request has expired or is no longer active.');
    }
    res.json({ ok: true, approved: out.approved, tool: out.tool, title: out.title });
  }),
);

// Emergency stop: cancel any pending confirmations for this user
chatRouter.post(
  '/emergency-stop',
  asyncHandler(async (req, res) => {
    const cancelled = cancelApprovalsForUser(req.user._id);
    const stopped = stopRuns(req.user._id);
    res.json({ ok: true, cancelled, stopped });
  }),
);

// Expose model info helper for clients that want to validate a selection.
chatRouter.get('/models', (req, res) => {
  const requested = req.query.model;
  res.json({ model: requested ? findModel(String(requested)) : null });
});
