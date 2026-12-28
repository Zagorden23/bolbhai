import { KINDS } from './understand.js';

/**
 * Adaptive self-improvement policy:
 * turns per-user task-kind outcomes and run diagnostics into safe effort/verification
 * adjustments and concise strategy hints, without overriding an explicit user effort.
 */

export const DIAG_SIGNALS = ['tool_failure', 'dead_link', 'loop', 'incomplete', 'user_reject', 'slipped', 'escalated', 'corrected'];

const DIAG_WEIGHT = {
  tool_failure: 0.12,
  dead_link: 0.25,
  loop: 0.25,
  incomplete: 0.2,
  user_reject: 0.35,
  slipped: 0.1,
  escalated: 0.08,
  corrected: 0.05,
};

const DIAG_HINT = {
  tool_failure: 'Tool calls on this task kind failed before: verify tool names, arguments and required fields, and switch approach after a failure instead of repeating the same call.',
  dead_link: 'Past answers on this task kind contained dead links: only cite URLs returned by tools, or open them to verify first.',
  loop: 'Past runs on this task kind got stuck repeating the same tool call: change argument or strategy whenever a call makes no progress.',
  incomplete: 'Past runs on this task kind stopped before finishing every requirement: re-read the request and complete each part before answering.',
  user_reject: 'The user rejected earlier answers of this task kind: double-check quantities, years, sources, format and language against the request.',
  slipped: 'Past runs emitted invalid tool calls: emit valid JSON arguments matching each tool schema exactly.',
  escalated: 'This task kind needed a stronger model before: plan carefully, verify intermediate results, and avoid shortcuts.',
  corrected: 'Earlier answers of this task kind needed correction after self-check: verify facts, links and every constraint before finalizing.',
};

const WEAK_HINT = 'This task kind has been unreliable before: work step by step, verify with tools where possible, and check every explicit constraint before answering.';

const AUTO_LADDER = ['low', 'medium', 'high', 'very_high', 'max'];
const MIN_EVIDENCE = 4;
const WEAK_RELIABILITY = 0.6;

const count = (value) => Math.max(0, Number(value) || 0);

function evidenceOf(stats, diag) {
  return DIAG_SIGNALS.reduce((total, signal) => total + count(diag?.[signal]), count(stats?.ok) + count(stats?.bad));
}

/**
 * Reliability in [0, 1] for one task kind: Beta-smoothed outcome rate with a neutral
 * 0.5 prior, reduced by weighted diagnostic signals relative to total evidence.
 */
export function reliabilityOf(stats, diag = {}) {
  const ok = count(stats?.ok);
  const bad = count(stats?.bad);
  const outcomes = ok + bad;
  const prior = (ok + 1) / (outcomes + 2);
  let diagTotal = 0;
  let weighted = 0;
  for (const signal of DIAG_SIGNALS) {
    const n = count(diag?.[signal]);
    if (!n) continue;
    diagTotal += n;
    weighted += n * DIAG_WEIGHT[signal];
  }
  const penalty = diagTotal ? weighted / (outcomes + diagTotal + 2) : 0;
  return Math.min(1, Math.max(0, prior - penalty));
}

/** Whether there is enough negative evidence to treat this task kind as weak. */
export function isWeakKind(stats, diag = {}) {
  if (evidenceOf(stats, diag) < MIN_EVIDENCE) return false;
  return reliabilityOf(stats, diag) < WEAK_RELIABILITY;
}

/**
 * Computes the effective effort, whether self-verification is forced, and learned hints.
 * Explicit user effort is never escalated or forced into verification; hints still apply.
 */
export function policyFor({ kind = '', cognition = null, effort = 'low', askedEffort = 'auto', mode = 'agent' } = {}) {
  const cleanKind = typeof kind === 'string' && KINDS.includes(kind) ? kind : '';
  const stats = cleanKind ? cognition?.kindStats?.[cleanKind] : null;
  const diag = cleanKind ? cognition?.kindDiag?.[cleanKind] : null;
  const weak = Boolean(cleanKind) && isWeakKind(stats, diag);
  const auto = askedEffort === 'auto';

  const hints = [];
  if (weak) hints.push(WEAK_HINT);
  if (cleanKind) {
    for (const signal of DIAG_SIGNALS) {
      if (count(diag?.[signal]) > 0) hints.push(DIAG_HINT[signal]);
    }
  }

  let nextEffort = effort;
  let escalated = false;
  if (auto && weak) {
    const index = AUTO_LADDER.indexOf(effort);
    if (index >= 0 && index < AUTO_LADDER.length - 1) {
      nextEffort = AUTO_LADDER[index + 1];
      escalated = true;
    }
  }

  return {
    effort: nextEffort,
    escalated,
    forceCheck: auto && weak,
    weak,
    hints: [...new Set(hints.filter(Boolean))],
    mode,
  };
}

/** Turns what happened in one run into a success flag and per-run diagnostic signals. */
export function reflectRun({
  status = 'done',
  dead = 0,
  deadSeen = false,
  toolErrors = 0,
  slips = 0,
  loops = 0,
  escalated = false,
  corrected = false,
  hitLimit = false,
  userReject = 0,
} = {}) {
  const seen = (value) => (typeof value === 'boolean' ? value : count(value) > 0);
  const diag = {};
  if (seen(toolErrors)) diag.tool_failure = 1;
  if (seen(dead) || seen(deadSeen)) diag.dead_link = 1;
  if (seen(loops)) diag.loop = 1;
  if (seen(hitLimit)) diag.incomplete = 1;
  if (seen(userReject)) diag.user_reject = 1;
  if (seen(slips)) diag.slipped = 1;
  if (seen(escalated)) diag.escalated = 1;
  if (seen(corrected)) diag.corrected = 1;
  return { ok: status === 'done' && count(dead) === 0, diag };
}
