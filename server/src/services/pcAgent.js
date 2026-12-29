import crypto from 'node:crypto';
import { assetParts, recordAudit } from './agent.js';
import { formatBrainMemoryPrompt, getCachedMemories, reinforceStimulatedMemories, stimulateMemoryNetwork } from './brainMemory.js';
import { formatWikiMemoryPrompt, getUserWikiEntries, recallWikiKnowledge, reinforceWikiRecalls } from './wikiMemory.js';
import { requestApproval } from './safetyGate.js';
import { activeDevice } from './computers.js';
import { bridgeStatus, sendDesktopCommand } from './desktopBridge.js';
import { autoEffort, cleanEffort } from './effort.js';
import { cleanString, truncate } from '../utils/validate.js';

// Runs one chat turn with an AI program on the user's own computer (OpenCode or Google Antigravity).
// BolBhai is only the window: the unmodified program runs its own agent and tools with the user's own account.
// Google's and OpenCode's terms do not allow using those accounts as a model API for another agent, so
// never feed BolBhai's tools, or another user's messages, through here.

const RUN_LIMIT_MS = 60 * 60_000;
const HISTORY_CHARS = 400_000; // about 100,000 tokens, which every model there can read next to its own work
const ENGINE_NAMES = { opencode: 'OpenCode', agy: 'Google Antigravity' };
export const ANTIGRAVITY_TOP_GEMINI = [
  { id: 'agy:gemini-4-neon', name: 'Gemini Neon' },
  { id: 'agy:gemini-4-carbon', name: 'Gemini Carbon' },
  { id: 'agy:gemini-helium', name: 'Gemini Helium' },
  { id: 'agy:gemini-4-hydrogen', name: 'Gemini Hydrogen' },
];
const AGY_FALLBACK_NAMES = Object.fromEntries(ANTIGRAVITY_TOP_GEMINI.map((m) => [m.id, m.name]));
const INLINE_IMAGE_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const MODE_HINT = {
  chat: 'Answer the user directly.',
  agent: 'Do the whole task from start to finish, then say what you did.',
  guide: 'Inspect the live screen or stage context and guide the user clearly step by step without making unrequested changes.',
  act: 'Complete the task end to end using your tools, verify the result, and say clearly what you did.',
  research: 'Research this on the web, check more than one source, and link the sources you used.',
  create: 'Build complete, working files in the current folder, then say where they are.',
};

const engineOf = (model) => model.slice(0, model.indexOf(':'));

/** False when the selected computer is off or its bridge is too old to run AI programs. */
export const pcReady = (user) => Boolean(bridgeStatus(activeDevice(user)).info?.agents);

// Models that ran out of their own quota on that computer, and when they may be asked again.
const resting = new Map(); // "deviceId|model" -> time

/** How long a program's own error text asks for a break. 0 = it is not about a limit. */
export function limitMs(message) {
  if (!/quota|rate.?limit|usage limit|too many requests|exhausted/i.test(message)) return 0;
  const [, h, m, s] = /resets? in\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?/i.exec(message) || [];
  return ((Number(h) || 0) * 3600 + (Number(m) || 0) * 60 + (Number(s) || 0)) * 1000 || 10 * 60_000;
}

export function pcResting(user, model) {
  const key = `${activeDevice(user)}|${model}`;
  const until = resting.get(key);
  if (!until) return false;
  if (until <= Date.now()) {
    resting.delete(key);
    return false;
  }
  return true;
}

// OpenCode's free models only work inside OpenCode itself, so Auto can use them on a connected computer only.
// https://opencode.ai/docs/zen/ ("Free-tier chat models require OpenCode"). DeepSeek first: strong, and it keeps nothing.
const FREE_FIRST = ['deepseek', 'muse-ember', 'mimo'];
const AUTO_REST_MS = 10 * 60_000;

/** The free OpenCode model Auto may use on the user's computer right now, or ''. */
export function freePcModel(user) {
  if (!pcReady(user)) return '';
  const rank = (m) => (FREE_FIRST.findIndex((name) => m.id.includes(name)) + 1 || FREE_FIRST.length + 1);
  const free = (bridgeStatus(activeDevice(user)).engines || [])
    .filter((e) => e.id === 'opencode')
    .flatMap((e) => e.models)
    .filter((m) => m.free && !pcResting(user, m.id));
  return free.sort((a, b) => rank(a) - rank(b))[0]?.id || '';
}

export function pcModelName(user, model) {
  const known = bridgeStatus(activeDevice(user)).engines?.flatMap((e) => e.models).find((m) => m.id === model);
  return known?.name || AGY_FALLBACK_NAMES[model] || model.slice(model.indexOf(':') + 1).replace(/^opencode\//, '');
}

function inlineImagePart(inlineFrame) {
  const match = INLINE_IMAGE_RE.exec(String(inlineFrame?.dataUrl || '').trim());
  return match ? { mimeType: match[1], data: match[2] } : null;
}

function formatStageContext(screenContext) {
  if (!screenContext || typeof screenContext !== 'object') return '';
  const bits = [
    screenContext.source && `source: ${cleanString(screenContext.source, 80)}`,
    screenContext.label && `label: ${cleanString(screenContext.label, 80)}`,
    screenContext.resolution && `resolution: ${cleanString(screenContext.resolution, 40)}`,
    screenContext.visionHeld ? 'vision: paused' : '',
  ].filter(Boolean);
  const els = Array.isArray(screenContext.interactiveElements)
    ? screenContext.interactiveElements
        .slice(0, 15)
        .map((el) => cleanString(el?.label || el?.text || el?.name, 40))
        .filter(Boolean)
    : [];
  if (!bits.length && !els.length) return '';
  return `[Karjak live stage]\n${bits.join(' · ')}${els.length ? `\nVisible controls: ${els.join(', ')}` : ''}`;
}

export function pcPrompt({ mode, history = [], userText = '', attached = [], screenContext = null, memoryContext = '', wikiContext = '', userInstructions = '' }) {
  const past = history.map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${m.content}`).join('\n\n');
  const stage = formatStageContext(screenContext);
  return [
    MODE_HINT[mode] || MODE_HINT.agent,
    userInstructions && `\n[User instructions]\n${cleanString(userInstructions, 1500)}`,
    memoryContext && `\n[Remembered user context — apply spontaneously where relevant]\n${memoryContext}`,
    wikiContext && `\n${wikiContext}`,
    stage && `\n${stage}`,
    past && `\n[Conversation so far]\n${past.slice(-HISTORY_CHARS)}\n\n[New message]`,
    `\n${userText || '(see the attached files)'}`,
    attached.length && `\n[Attached files]\n${attached.join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export async function runPcAgent({
  user,
  conversationId,
  runId = '',
  mode = 'agent',
  effort: askedEffort = 'auto',
  model,
  history = [],
  userText = '',
  assets = [],
  inlineFrame = null,
  screenContext = null,
  auto = false, // Auto picked this model, not the user
  signal,
  emit = () => {},
}) {
  const startedAt = Date.now();
  const engine = engineOf(model);
  const engineName = ENGINE_NAMES[engine];
  const device = activeDevice(user); // the whole run stays on this computer, even if the user selects another one
  const effort =
    cleanEffort(askedEffort) === 'auto' ? autoEffort({ mode, text: userText, attachments: assets.length }) : askedEffort;
  const blocks = [];
  const tools = new Map(); // tool id -> block
  const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false };
  let status = 'done';
  let error = '';
  let declined = false;

  const audit = ({ title, detail, ...entry }) =>
    recordAudit(user._id, { conversationId, runId, mode, title: title.slice(0, 180), detail: String(detail || '').slice(0, 600), ...entry });
  const addText = (text) => {
    if (blocks.at(-1)?.type !== 'text') blocks.push({ type: 'text', text: '' });
    blocks.at(-1).text += text;
    emit({ type: 'delta', text });
  };

  const onTool = (ev) => {
    const id = cleanString(ev.id, 120);
    let block = tools.get(id);
    if (!block) {
      if (ev.status === 'pending') return; // the program has not filled in what it will do yet
      block = {
        type: 'tool',
        id,
        name: 'pc_tool',
        label: truncate(cleanString(ev.title, 400) || 'Working', 160),
        args: ev.input ? { input: truncate(ev.input, 3000) } : {},
        status: 'running',
        startedAt: Date.now(),
      };
      tools.set(id, block);
      blocks.push(block);
      emit({ type: 'tool_start', id, name: block.name, label: block.label, args: block.args });
    }
    if (block.status !== 'running' || !['completed', 'failed'].includes(ev.status)) return;
    block.status = ev.status === 'failed' ? 'error' : 'done';
    block.durationMs = Date.now() - block.startedAt;
    block.preview = truncate(cleanString(ev.output, 4000), 600);
    block.display = block.status === 'error' ? { error: block.preview || 'This step failed.' } : {};
    if (block.status === 'error') block.error = block.display.error;
    emit({
      type: 'tool_end',
      id,
      name: block.name,
      label: block.label,
      status: block.status,
      durationMs: block.durationMs,
      display: block.display,
      preview: block.preview,
    });
    audit({
      kind: 'tool',
      title: `${engineName}: ${block.label}`,
      detail: truncate(block.preview, 300),
      status: block.status === 'error' ? 'error' : 'ok',
      durationMs: block.durationMs,
    });
  };

  // The program asks before it touches anything outside its folder or runs a command. That question always
  // goes to the user, even with Guard off, because it is about their real computer.
  const onPermission = async (ev, commandId) => {
    const title = `${engineName} asks: ${truncate(cleanString(ev.title, 400) || 'run a step', 160)}`;
    const detail = truncate(cleanString(ev.detail, 6000), 3000);
    const gate = requestApproval({ userId: user._id, tool: 'pc_tool', title, detail, signal });
    emit({ type: 'approval_required', token: gate.token, tool: 'pc_tool', label: engineName, title, detail, expiresAt: gate.expiresAt });
    const decision = await gate.promise;
    emit({ type: 'approval_resolved', token: gate.token, approved: decision.approved, reason: decision.reason });
    if (!decision.approved) declined = true;
    audit({
      kind: 'approval',
      title: `${decision.approved ? 'Approved' : 'Rejected'}: ${title}`,
      detail: truncate(detail, 300),
      status: decision.approved ? 'approved' : 'rejected',
    });
    await sendDesktopCommand(device, {
      action: 'agent_permission',
      target: commandId,
      requestId: ev.requestId,
      approved: decision.approved,
    });
  };

  const commandId = crypto.randomUUID();
  let brainNetwork = null;
  try {
    const bridge = bridgeStatus(device);
    if (!bridge.online) {
      throw new Error(
        `Your computer is not connected, so ${engineName} cannot run. Open Karjak Live → My Computer, press Connect again next to it, run the command there, and send this again. Or switch the model to Auto.`,
      );
    }
    if (!bridge.info?.agents) {
      throw new Error(`Your bridge is an older version. Open Karjak Live → My Computer and run the new command to use ${engineName}.`);
    }
    const memoryEnabled = user?.prefs?.memoryEnabled !== false;
    const [attached, memoryPool, wikiEntries] = await Promise.all([
      assetParts(assets, signal),
      memoryEnabled && user?._id
        ? getCachedMemories(user._id, { limit: 120 }).catch(() => ({ docs: [], engrams: [], avgLen: 0 }))
        : Promise.resolve({ docs: [], engrams: [], avgLen: 0 }),
      memoryEnabled && user?._id ? getUserWikiEntries(user._id).catch(() => []) : Promise.resolve([]),
    ]);
    let memoryContext = '';
    if (memoryPool?.docs?.length) {
      brainNetwork = stimulateMemoryNetwork(userText, memoryPool.docs, {
        mode,
        limit: 16,
        screenContext,
        prehydrated: memoryPool,
      });
      memoryContext = formatBrainMemoryPrompt(brainNetwork);
    }
    const wikiHits =
      memoryEnabled && userText
        ? recallWikiKnowledge(userText, { userId: user?._id, extraEntries: wikiEntries, limit: 3, spontaneous: true })
        : [];
    const wikiContext = formatWikiMemoryPrompt(wikiHits);
    const liveImage = inlineImagePart(inlineFrame);
    const images = [...(liveImage ? [liveImage] : []), ...attached.images];
    emit({ type: 'status', message: `Asking ${engineName} on your computer…` });
    const result = await sendDesktopCommand(
      device,
      {
        id: commandId,
        action: 'agent',
        label: `${engineName} · ${pcModelName(user, model)}`,
        engine,
        model: model.slice(engine.length + 1),
        effort,
        prompt: pcPrompt({
          mode,
          history,
          userText,
          attached: attached.text,
          screenContext,
          memoryContext,
          wikiContext,
          userInstructions: user?.prefs?.instructions || '',
        }),
        images,
      },
      {
        signal,
        timeoutMs: RUN_LIMIT_MS,
        onEvent: (ev) => {
          if (ev?.type === 'text') addText(String(ev.text || ''));
          else if (ev?.type === 'thinking') emit({ type: 'status', message: 'Thinking…' });
          else if (ev?.type === 'tool') onTool(ev);
          else if (ev?.type === 'permission') onPermission(ev, commandId).catch(() => {}); // the run's own error is reported below
        },
      },
    );
    if (!result.ok) throw new Error(cleanString(result.error, 400) || `${engineName} stopped unexpectedly.`);
    usage.promptTokens = Number(result.usage?.inputTokens) || 0;
    usage.completionTokens = Number(result.usage?.outputTokens) || 0;
    usage.totalTokens = Number(result.usage?.totalTokens) || usage.promptTokens + usage.completionTokens;
    emit({ type: 'usage', usage: { ...usage } });
    if (declined && result.stopReason === 'cancelled') addText('\n\nYou did not approve that step, so I stopped there.');
    else if (!blocks.some((b) => b.type === 'text' && b.text.trim())) addText(`${engineName} finished without a written answer.`);
    if (brainNetwork?.stimulatedIds?.length && user?._id) {
      reinforceStimulatedMemories(user._id, brainNetwork.stimulatedIds, {
        outcome: declined ? 'negative' : 'positive',
        callosalTransfers: brainNetwork.callosalBridges?.length || 0,
        drive: brainNetwork.drive,
      }).catch(() => {});
    }
    if (!declined && wikiHits.length && user?._id) {
      reinforceWikiRecalls(user._id, wikiHits);
    }
  } catch (err) {
    if (signal?.aborted) status = 'stopped';
    else {
      status = 'error';
      error = err.message;
      const rest = limitMs(error) || (auto ? AUTO_REST_MS : 0); // Auto does not run into the same wall every time
      if (rest) {
        const now = Date.now();
        for (const [k, until] of resting) if (until <= now) resting.delete(k);
        resting.set(`${device}|${model}`, now + rest);
      }
    }
    if (bridgeStatus(device).info?.agents) {
      sendDesktopCommand(device, { action: 'agent_cancel', target: commandId }).catch(() => {});
    }
  }

  for (const block of tools.values()) {
    if (block.status === 'running') Object.assign(block, { status: 'error', error: 'Stopped', durationMs: Date.now() - block.startedAt });
  }
  const durationMs = Date.now() - startedAt;
  const steps = tools.size + 1;
  audit({
    kind: status === 'stopped' ? 'stop' : 'run',
    title: status === 'stopped' ? 'Run stopped by user' : `${status === 'done' ? 'Completed' : 'Failed'} ${mode.toUpperCase()} run on your computer (${engineName})`,
    detail: error || `${steps} step${steps === 1 ? '' : 's'} · ${durationMs}ms`,
    status: status === 'done' ? 'ok' : status,
    durationMs,
    meta: { model, effort, steps, tokens: usage.totalTokens },
  });
  return { blocks, usage, model, status, error, steps, durationMs };
}
