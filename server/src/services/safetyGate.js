import crypto from 'node:crypto';
import { changesFiles } from './pcFiles.js';

/**
 * Human-in-the-Loop Safety Confirmation Gate.
 * Holds an active SSE agent tool call until the owning user explicitly approves
 * or rejects the action (or the request times out / aborts).
 */
const pending = new Map();
const APPROVAL_TTL_MS = 90_000;

export const SENSITIVE_TOOLS = new Set([
  'send_email',
  'delete_artifact',
  'delete_schedule',
  'delete_routine',
]);

// Words in the human-readable target label that mean the action is sensitive, even when the model omits risk_level.
const SENSITIVE_LABELS = /pay|purchase|buy|delete|remove|send|transfer|submit|terminal|command|shell|format|erase|wipe/i;

export function needsApproval(toolName, args, guardMode) {
  if (toolName === 'files') return changesFiles(args); // the user's own files: asked even with Guard off
  if (!guardMode) return false;
  if (SENSITIVE_TOOLS.has(toolName)) return true;
  if ((toolName === 'karjak_cursor_action' || toolName === 'desktop') && (args?.risk_level === 'sensitive' || SENSITIVE_LABELS.test(String(args?.target_label || '')))) return true;
  if (toolName === 'create_schedule' && args?.notify_email) return true;
  return false;
}

export function requestApproval({ userId, tool, title, detail, args, signal, ttl = APPROVAL_TTL_MS }) {
  const token = crypto.randomBytes(18).toString('hex');
  const expiresAt = Date.now() + ttl;

  return {
    token,
    expiresAt,
    promise: new Promise((resolve) => {
      let settled = false;
      const finish = (decision) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        pending.delete(token);
        resolve(decision);
      };

      const onAbort = () => finish({ approved: false, reason: 'stopped' });
      const timer = setTimeout(() => finish({ approved: false, reason: 'timed_out' }), ttl);
      if (signal?.aborted) {
        finish({ approved: false, reason: 'stopped' });
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });

      pending.set(token, {
        userId: String(userId),
        tool,
        title,
        detail,
        args,
        expiresAt,
        resolve: finish,
      });
    }),
  };
}

export function resolveApproval(token, userId, approved, note = '') {
  const entry = pending.get(String(token || ''));
  if (!entry) return { found: false, reason: 'expired_or_unknown' };
  if (entry.userId !== String(userId)) return { found: false, reason: 'forbidden' };
  entry.resolve({ approved: Boolean(approved), reason: approved ? 'user_approved' : 'user_rejected', note });
  return { found: true, approved: Boolean(approved), tool: entry.tool, title: entry.title, args: entry.args };
}

export function cancelApprovalsForUser(userId) {
  const uid = String(userId);
  let count = 0;
  for (const [, entry] of pending) {
    if (entry.userId === uid) {
      entry.resolve({ approved: false, reason: 'emergency_stop' });
      count += 1;
    }
  }
  return count;
}
