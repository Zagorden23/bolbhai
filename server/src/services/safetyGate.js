import crypto from 'node:crypto';
import { changesFiles } from './pcFiles.js';

/**
 * Human-in-the-Loop Safety Confirmation Gate & Unwaivable Safety Floor.
 *
 * Layered defenses:
 *  1. Hard-deny destructive shell payloads (obfuscation-resistant: strips $IFS and
 *     backslash-escaped letters before matching) — never allowed even with Guard off.
 *  2. Unwaivable secret/credential floor (password fields, OTP/CVV/PIN/API-key targets,
 *     or typed text matching credential/card shapes) — always asks, even with Guard off.
 *  3. Guard-enforced confirmation on irreversible UI targets (English, Hindi, Bengali),
 *     multiline text (newlines press Enter mid-text), dangerous shortcuts, and terminal apps.
 */
const pending = new Map();
const APPROVAL_TTL_MS = 90_000;

export const SENSITIVE_TOOLS = new Set([
  'send_email',
  'delete_artifact',
  'delete_memory',
  'delete_schedule',
  'delete_routine',
]);

/* ---- 1. Hard-deny destructive shell payloads (always refused) ---- */

const UNIX_DENY_RE =
  /(?:rm\s+-[a-z]*r[a-z]*f|rm\s+-[a-z]*f[a-z]*r|\bsudo\b|\bmkfs\b|\bdd\s+if=|:\(\)\s*\{|curl[^|]*\|\s*(?:ba|z)?sh\b|wget[^|]*\|\s*(?:ba|z)?sh\b|\bdiskutil\s+erase|\bcsrutil\s+disable)/i;

const WIN_DENY_RE =
  /(?:^|[;&|({'\r\n"]|\b(?:cmd|powershell|pwsh)(?:\.exe)?\s+(?:[/-]\w+\s+)*)\s*@?(?:(?:[a-z]:)?[\\/\w.-]*[\\/])?(?:(?:del|erase|rd|rmdir|deltree|diskpart|shutdown|taskkill|bcdedit|cipher\s+\/w|remove-item|clear-disk|initialize-disk|format-volume|remove-partition|remove-volume|stop-computer|restart-computer|stop-process|invoke-expression|iex)(?:\.exe)?(?=[\s/;"']|$)|format(?:\.com|\.exe)?\s+(?:[a-z]:|\/)|sc(?:\.exe)?\s+delete\b|reg(?:\.exe)?\s+(?:delete|import|restore)\b|vssadmin(?:\.exe)?\s+delete\b|(?:powershell|pwsh)(?:\.exe)?\s+(?:-\w+\s+)*-e(?:nc(?:odedcommand)?)?\s)/i;

/** Undo shell obfuscation ($IFS, backslash-escaped letters) for the deny check only. */
export function normalizeForDeny(text) {
  return String(text || '')
    .replace(/\$\{IFS\}|\$IFS/g, ' ')
    .replace(/\\(?=[A-Za-z0-9])/g, '');
}

/** Returns a human-readable refusal reason if a desktop action carries a hard-denied destructive command, else ''. */
export function deniedShellReason(action, text) {
  if (action !== 'type' || typeof text !== 'string' || !text.trim()) return '';
  const norm = normalizeForDeny(text);
  // Test raw text too so Windows full paths (e.g. C:\Windows\System32\shutdown.exe) keep their backslashes.
  if (UNIX_DENY_RE.test(norm) || WIN_DENY_RE.test(text) || WIN_DENY_RE.test(norm)) {
    return 'Refused: destructive system or shell commands are never typed automatically. Run them yourself in your own terminal if intended.';
  }
  return '';
}

/* ---- 2. Terminal, dangerous-key, multiline, and secret-text detectors ---- */

const TERMINAL_EXACT = new Set([
  'terminal', 'terminal.app', 'iterm', 'iterm2', 'warp', 'ghostty', 'wezterm', 'wezterm-gui',
  'alacritty', 'kitty', 'hyper', 'tabby', 'cmd', 'cmd.exe', 'command prompt',
  'powershell', 'powershell.exe', 'windows powershell', 'pwsh', 'pwsh.exe',
  'windows terminal', 'windowsterminal', 'wt', 'wt.exe', 'conemu', 'cmder',
  'mintty', 'git bash', 'wsl', 'gnome-terminal', 'konsole', 'xterm', 'tilix',
]);

const TERMINAL_RE =
  /(?:^|[\s./\\_-])(?:terminal(?:\.app)?|iterm2?|warp|ghostty|wezterm|alacritty|kitty|gnome-terminal|konsole|xterm|powershell(?:\.exe)?|pwsh(?:\.exe)?|cmd\.exe|command\s+prompt|windows\s+terminal|git\s+bash)(?:$|[\s._-])/i;

export function isTerminalApp(name) {
  if (typeof name !== 'string') return false;
  const norm = name.trim().toLowerCase();
  return Boolean(norm && (TERMINAL_EXACT.has(norm) || TERMINAL_RE.test(norm)));
}

export const DANGEROUS_KEYS = new Set([
  'shift+delete', 'shift+del', 'ctrl+shift+delete', 'ctrl+shift+del',
  'cmd+delete', 'cmd+backspace', 'cmd+shift+delete', 'cmd+shift+backspace',
  'alt+f4', 'ctrl+enter', 'cmd+enter', 'meta+enter',
]);

export function isDangerousKey(keys) {
  if (typeof keys !== 'string') return false;
  const norm = keys.toLowerCase().replace(/\s+/g, '').replace(/control/g, 'ctrl').replace(/return/g, 'enter');
  return DANGEROUS_KEYS.has(norm);
}

export function hasMultilineText(text) {
  return typeof text === 'string' && /[\r\n\u2028\u2029]/.test(text);
}

const SENSITIVE_LABEL_RE =
  /\b(?:password|passcode|passphrase|secret(?:\s+key)?|otp|2fa|mfa|totp|verification\s+code|security\s+code|one[- ]time\s+(?:code|password)|api[\s_-]?key|private[\s_-]?key|(?:access|auth|api|bearer|session|refresh|secret)[\s_-]?token|credit\s+card|debit\s+card|card\s+number|cvv|cvc|ssn|bank\s+account|pin\s+(?:code|number))\b|^(?:enter\s+)?pin$|पासवर्ड|ओटीपी|पिन|পাসওয়ার্ড|ওটিপি/i;

const SECRET_TEXT_RE =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|nvapi-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|vck_[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|bb_[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b|\bBearer\s+[A-Za-z0-9._~+/-]{12,}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\b(?:\d{4}[\s-]?){3}\d{3,4}\b/i;

export const isSensitiveLabel = (text) => typeof text === 'string' && SENSITIVE_LABEL_RE.test(text.trim());
export const looksLikeSecretText = (text) => typeof text === 'string' && SECRET_TEXT_RE.test(text);

/* ---- 3. High-risk target classification (with chat-composer exemption) ---- */

// Strict word boundaries so "Display"/"Replay" never match "pay" and "Order history" never matches "order now".
const RISKY =
  /\b(send|submit|publish|pay|buy|purchase|check ?out|delete|erase|uninstall|remove|discard|transfer|unsubscribe|deactivate|factory reset|place (the |your |my |an )?order|order now|empty (the )?(trash|bin|recycle bin)|wire transfer|authorize|revoke|format|wipe|destroy|deploy|push)\b|^(the )?(post|order|confirm|tweet|share)( now| button| it)?$|भेज(?:ो|ना|ें)?|डिलीट|हटा(?:ओ|एं)|भुगतान|खरीद(?:ें|ो)|পাঠা(?:ও|ন)|মুছ(?:ে|ুন)|পেমেন্ট|কিনুন/i;
const LOOKS_ONLY = ['screenshot', 'controls', 'find_ui', 'installed_apps', 'clear_marks', 'type', 'move', 'hover', 'scroll', 'wait', 'monitor'];
const CHAT_COMPOSER_RE = /^(?:send\s+(?:a\s+)?message\s+to|message)\s+(.+)$/i;
const RISKY_RECIPIENT_RE = /\b(?:everyone|all|channel|here|money|funds|payment|transfer)\b/i;

/** Benign chat composer placeholders (e.g. "Send a message to Alex") identify an input field, not a Send button. */
export function isChatComposerPlaceholder(label) {
  if (typeof label !== 'string') return false;
  const s = label.trim();
  const m = CHAT_COMPOSER_RE.exec(s);
  if (!m) return false;
  const recipient = m[1].trim();
  return Boolean(recipient && !RISKY_RECIPIENT_RE.test(recipient) && !isSensitiveLabel(recipient));
}

const RISKY_SETTING_RE = /^(?:lock)$/i;
const DISCONNECT_SETTING_RE = /^(?:wifi|bluetooth)$/i;

export function isRiskySetting(setting, value) {
  const name = String(setting || '').trim().toLowerCase();
  const val = String(value ?? '').trim().toLowerCase();
  if (!name) return false;
  if (RISKY_SETTING_RE.test(name)) return true;
  if (DISCONNECT_SETTING_RE.test(name) && (val === 'off' || val === 'toggle')) return true;
  return false;
}

export function isRisky(action, target, { keys = '', text = '', frontmostApp = '', setting = '', value = '' } = {}) {
  if (action === 'setting') return isRiskySetting(setting, value);
  const cleanTarget = String(target || '').trim();
  if (isSensitiveLabel(cleanTarget) || (action === 'type' && looksLikeSecretText(text))) return true;
  if (action === 'open' && (isTerminalApp(cleanTarget) || isTerminalApp(text))) return true;
  if (action === 'key' && isDangerousKey(keys)) return true;
  if (action === 'type' && hasMultilineText(text)) return true;
  if ((action === 'type' || (action === 'key' && /\benter\b/i.test(String(keys)))) && isTerminalApp(frontmostApp)) return true;
  if (LOOKS_ONLY.includes(action)) return false;
  if (action === 'click' && isChatComposerPlaceholder(cleanTarget)) return false;
  return RISKY.test(cleanTarget);
}

const COMMANDS = /\b(terminal|command( prompt| line)?|powershell|shell)\b/i; // whatever is typed there is run

export function desktopTextOf(args = {}) {
  return [args?.text, ...Object.keys(args || {}).filter((k) => k.startsWith('text_')).map((k) => args[k])].find((t) => t && typeof t === 'string') || '';
}

export function desktopKeysOf(args = {}) {
  return typeof args?.keys === 'string' && args.keys.trim() ? args.keys : typeof args?.text === 'string' ? args.text : '';
}

export function needsApproval(toolName, args, guardMode, ctx = {}) {
  if (toolName === 'files') return changesFiles(args); // the user's own files: asked even with Guard off
  const target = `${args?.target_label || ''}`.trim();
  const typedText = desktopTextOf(args);
  const pressedKeys = desktopKeysOf(args);
  // Unwaivable secret floor: never type credentials/card numbers or interact with password/OTP fields without asking.
  if (toolName === 'karjak_cursor_action' || toolName === 'desktop') {
    if (args?.action === 'type' && looksLikeSecretText(typedText)) return true;
    if (!['screenshot', 'controls', 'find_ui', 'installed_apps'].includes(args?.action) && isSensitiveLabel(target)) return true;
  }
  if (!guardMode) return false;
  if (SENSITIVE_TOOLS.has(toolName)) return true;
  if (toolName === 'device_control') {
    return args?.risk_level === 'sensitive' || isRiskySetting(args?.setting, args?.value);
  }
  if ((toolName === 'karjak_cursor_action' || toolName === 'desktop') && !['screenshot', 'controls', 'find_ui', 'installed_apps', 'clear_marks'].includes(args?.action)) {
    if (args?.action === 'setting') return args?.risk_level === 'sensitive' || isRiskySetting(args?.setting, args?.value);
    const openTarget = args?.action === 'open' ? String(args?.target || args?.text || '').trim() : '';
    if (
      args?.risk_level === 'sensitive' ||
      isRisky(args?.action, target, { keys: pressedKeys, text: openTarget || typedText, frontmostApp: ctx.frontmostApp }) ||
      COMMANDS.test(target) ||
      isTerminalApp(openTarget) ||
      isTerminalApp(ctx.frontmostApp)
    ) {
      return true;
    }
  }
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
      timer.unref?.();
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

export function resolveApproval(token, userId, approved, note = '', match = null) {
  const entry = pending.get(String(token || ''));
  if (!entry) return { found: false, reason: 'expired_or_unknown' };
  if (entry.userId !== String(userId)) return { found: false, reason: 'forbidden' };
  if (typeof match === 'function' && !match(entry)) return { found: false, reason: 'wrong_kind' };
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
