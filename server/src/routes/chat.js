import { setTimeout as sleep } from 'node:timers/promises';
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
import { autoEffort, cleanEffort, wantsFetching } from '../services/effort.js';
import { keepLesson, lessonIn, soundsUnhappy } from '../services/lessons.js';
import { noteModel } from '../services/modelRecords.js';
import { invalidateUserOrders } from '../services/recipes.js';
import { recordCognitionOutcome } from '../services/semanticMemory.js';
import { ratingOf } from '../services/modelRatings.js';
import { runAgent, extractFinalText, deriveTitle, pastTurns } from '../services/agent.js';
import { freePcModel, runPcAgent, pcModelName, pcReady, pcResting } from '../services/pcAgent.js';
import { resolveApproval, cancelApprovalsForUser } from '../services/safetyGate.js';
import { trackRun, stopRuns } from '../services/desktopBridge.js';
import { heldDevice } from '../services/computers.js';
import { rememberLocation } from '../services/location.js';
import { abortConversation, abortRun, activeRuns, createRun, findRun } from '../services/runs.js';
import { normalizeTimezone } from '../utils/scheduleUtils.js';
import { log } from '../utils/logger.js';

export const chatRouter = Router();
chatRouter.use(requireAuth);

const MODES = ['chat', 'agent', 'research', 'create', 'guide', 'act'];
const MAX_MESSAGE = 200_000;
const HISTORY_CHARS = 2_500_000; // as much as the largest model can read; providers.js cuts it down for the others
const HISTORY_MESSAGES = 1000;

/** The documents that came with the last message that had any, so that "and what does page 3 say?" can be answered. */
async function earlierFiles(userId, conversationId) {
  const sent = await Message.findOne({ conversationId, userId, 'attachments.0': { $exists: true } }).sort({ createdAt: -1 }).select('attachments').lean();
  const ids = (sent?.attachments || []).filter((a) => a.kind !== 'image').map((a) => a.assetId);
  const files = ids.length ? await Asset.find({ _id: { $in: ids }, userId }).select('+data') : [];
  for (const file of files) file.earlier = true; // only here, it is not saved; keep file.name intact for extension matching
  return files;
}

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

/** Takes the message in req.body from req.user and streams the answer. */
export const takeMessage = asyncHandler(async (req, res) => {
  // The browser names the run, so it can stop it or come back to it even if the connection drops at once.
  const asked = String(req.body?.runId || '');
  const runId = /^[\w-]{8,64}$/.test(asked) ? asked : `run_${new mongoose.Types.ObjectId()}`;
  const run = createRun({ userId: req.user._id, runId });
  if (!run) throw new HttpError(409, 'That message is already being answered.');
  if (run instanceof Error) throw new HttpError(run.status || 429, run.message, run.code || 'too_many_runs');
  try {
    await answer(req, res, run);
  } finally {
    run.end();
  }
});

chatRouter.post('/', chatLimiter, takeMessage);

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
  const location = req.body?.location ? await rememberLocation(req.user, req.body.location, timezone) : null;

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
  const files = assets.length || !convo ? assets : await earlierFiles(req.user._id, convo._id);

  const effort = cleanEffort(req.body?.effort, convo?.effort || req.user.prefs?.effort || 'auto');
  let choice = modelChoice(req.body?.model ?? (convo ? convo.chosenModel() : req.user.prefs?.defaultModel)) || '';
  // That computer is off, or the model there is at its limit: BolBhai's own AI answers this one, and the choice stays.
  const pcOff = isPcModel(choice) && (!pcReady(req.user) || pcResting(req.user, choice));
  const eyes = Boolean(inlineFrame) || assets.some((a) => /^image\//.test(a.mime));
  const work = effort === 'auto' ? autoEffort({ mode, text: message, attachments: files.length }) : effort;
  const own = await ownModels(req.user._id);
  const best = resolveModel(pcOff ? '' : choice, work, { key: openRouterKey(req.user), eyes, own });
  // Auto also knows the free OpenCode models on the user's computer. OpenCode cannot use BolBhai's own tools and needs
  // some seconds to start, so it only answers in Chat and Research, when it is smarter than BolBhai's own choice for
  // work that is not easy and needs no finder tools. Otherwise it steps in when nothing else is left.
  const spare = !isPcModel(choice) && mode !== 'guide' && mode !== 'act' ? freePcModel(req.user) : '';
  const autoPc =
    !choice && spare && !eyes && work !== 'low' && !wantsFetching(message) && ['chat', 'research'].includes(mode) && (ratingOf(spare).score || 0) > (best?.score || 0);
  const pcModel = autoPc ? spare : isPcModel(choice) && !pcOff ? choice : '';
  const selected = pcModel ? { id: pcModel, name: pcModelName(req.user, pcModel) } : best;
  if (!selected) {
    throw new HttpError(503, NO_MODEL, 'no_provider');
  }

  // Load prior history before writing the new user message.
  let history = [];
  let last = null; // the answer before this message
  if (convo) {
    // Sorted by the index alone, because a long chat is too large to sort in memory.
    const newestFirst = Message.find({ conversationId: convo._id, userId: req.user._id })
      .sort({ createdAt: -1 })
      .limit(HISTORY_MESSAGES)
      .select('role content status attachments blocks.label blocks.status blocks.preview blocks.display.papers blocks.display.files blocks.display.videos')
      .lean()
      .cursor();
    [history, last] = await Promise.all([
      pastTurns(newestFirst, HISTORY_CHARS),
      Message.findOne({ conversationId: convo._id, userId: req.user._id, role: 'assistant' }).sort({ createdAt: -1 }).select('model status rating kind').lean(),
    ]);
    // One more unhappy user for the model that gave it, unless they have marked it already.
    if (last?.status === 'done' && !last.rating && soundsUnhappy(message)) {
      noteModel(last.model, { bad: 1 }, { kind: last.kind || '' });
      if (last.kind && req.user.prefs?.memoryEnabled !== false) {
        recordCognitionOutcome(req.user._id, { kind: last.kind, diag: { user_reject: 1 } }).catch(() => {});
      }
    }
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
  // Looks at the same time whether this message corrects something, with the AI that the user chose for this chat.
  const lesson = pcModel
    ? Promise.resolve('')
    : lessonIn({ user: req.user, said: message, marked: last?.rating === -1, before: history.filter((m) => m.role === 'user').map((m) => m.content), model: pcOff ? '' : choice, key: openRouterKey(req.user), own })
        .catch((err) => log.warn('No lesson from this message', err?.message));

  // --- SSE stream begins. A dropped connection only stops the watching, not the run (services/runs.js). ---
  openStream(res);
  run.attach(res);
  const untrackRun = trackRun(req.user._id, run.ac);

  try {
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
        preloadedOwn: own,
        history,
        userText: message,
        assets: files,
        inlineFrame,
        screenContext,
        timezone,
        location,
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
    // When the agent has saved something itself, it was this. Never block the final answer waiting on lesson extraction.
    if (result.status === 'done' && !blocks.some((b) => b.name === 'save_memory' && b.status === 'done')) {
      const kept = lesson.then((rule) => keepLesson(req.user._id, rule, convo._id)).catch(() => null);
      const timerAc = new AbortController();
      const learned = await Promise.race([kept, sleep(150, null, { signal: timerAc.signal }).catch(() => null)]); // a late lesson still saves & warms the cache in background
      timerAc.abort();
      if (learned) {
        const block = { type: 'tool', id: `lesson_${learned._id}`, name: 'save_memory', label: 'Learned for next time', args: {}, status: 'done', preview: learned.content, display: { saved: learned.toPublic() } };
        blocks.push(block);
        run.push({ ...block, type: 'tool_start' });
        run.push({ ...block, type: 'tool_end' });
      }
    }
    const finalText = extractFinalText(blocks);

    try {
      if (!(await Conversation.exists({ _id: convo._id, userId: req.user._id }))) {
        run.push({ type: 'done', status: 'stopped', model: result.model || selected.id, title: convo.title });
        return;
      }
      await Message.create({
        _id: assistantId,
        conversationId: convo._id,
        userId: req.user._id,
        role: 'assistant',
        content: finalText,
        blocks,
        mode,
        kind: result.kind || '',
        model: result.model || selected.id,
        usage: result.usage || {},
        durationMs: result.durationMs || 0,
        status: result.status === 'done' ? 'done' : result.status === 'stopped' ? 'stopped' : 'error',
        error: result.error || '',
        runId,
        // Stopped by a newer message: that one is saved already, and this belongs before it.
        ...(result.status === 'stopped' && { createdAt: new Date(userMessage.createdAt.getTime() + 1) }),
      });
      if (soundsUnhappy(message) || blocks.some((b) => b.type === 'tool')) invalidateUserOrders(req.user._id);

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
    }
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
    const out = resolveApproval(req.params.token, req.user._id, approved, note, (entry) => !entry.args?.steps);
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
