import { BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME, APP_URL, isProd } from '../config.js';
import { log } from '../utils/logger.js';
import { escapeHtml } from '../utils/validate.js';

let cachedSender = null;
let senderFetchedAt = 0;

export function mailConfigured() {
  return Boolean(BREVO_API_KEY);
}

async function resolveSender() {
  if (BREVO_SENDER_EMAIL) {
    return { email: BREVO_SENDER_EMAIL, name: BREVO_SENDER_NAME || 'BolBhai' };
  }
  if (cachedSender && Date.now() - senderFetchedAt < 10 * 60 * 1000) return cachedSender;

  const res = await fetch('https://api.brevo.com/v3/senders', {
    headers: { 'api-key': BREVO_API_KEY, Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`Brevo senders lookup failed (${res.status})`);
  }
  const data = await res.json();
  const senders = (data.senders || []).filter((s) => s.active !== false);
  const verified = senders.find((s) => s.active && (s.verified === true || s.verified === undefined)) || senders[0];
  if (!verified?.email) throw new Error('No active sender found in the Brevo account');
  cachedSender = { email: verified.email, name: verified.name || BREVO_SENDER_NAME || 'BolBhai' };
  senderFetchedAt = Date.now();
  return cachedSender;
}

export async function sendMail({ to, toName, subject, html, text, replyTo }) {
  if (!BREVO_API_KEY) {
    const err = new Error('Email delivery is not configured on this workspace');
    err.code = 'MAIL_NOT_CONFIGURED';
    throw err;
  }
  const sender = await resolveSender();
  const payload = {
    sender,
    to: [{ email: to, ...(toName ? { name: toName } : {}) }],
    subject,
    htmlContent: html,
    textContent: text || html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
  };
  if (replyTo) payload.replyTo = replyTo;

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': BREVO_API_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    let detail = '';
    try {
      const j = await res.json();
      detail = j.message || j.code || '';
    } catch {
      /* ignore */
    }
    throw new Error(`Brevo send failed (${res.status})${detail ? `: ${detail}` : ''}`);
  }
  const data = await res.json().catch(() => ({}));
  return { messageId: data.messageId || '' };
}

function layout(title, body) {
  return `<!doctype html><html><body style="margin:0;background:#150d0a;padding:36px 16px;font-family:Inter,Segoe UI,Arial,sans-serif;color:#f8f1ed">
  <div style="max-width:560px;margin:0 auto;background:#21150f;border:1px solid #3f2a1f;border-radius:20px;overflow:hidden">
    <div style="padding:22px 28px;border-bottom:1px solid #33221a;display:flex;align-items:center;gap:10px">
      <span style="display:inline-block;width:28px;height:28px;border-radius:9px;background:linear-gradient(135deg,#bf9274,#7d4f38);"></span>
      <strong style="font-size:17px;letter-spacing:-0.02em">BolBhai</strong>
    </div>
    <div style="padding:28px">
      <h1 style="margin:0 0 12px;font-size:22px;letter-spacing:-0.02em">${escapeHtml(title)}</h1>
      ${body}
    </div>
    <div style="padding:18px 28px;border-top:1px solid #33221a;color:#a8917f;font-size:12px">
      Sent by BolBhai · Your autonomous AI workspace${APP_URL ? ` · <a href="${escapeHtml(APP_URL)}" style="color:#d9ab8b;text-decoration:none">Open workspace</a>` : ''}
    </div>
  </div>
</body></html>`;
}

const CODE_MAILS = {
  welcome: {
    title: 'Welcome to BolBhai',
    use: 'Use this code to confirm your email and sign in.',
    not: 'If you did not sign up, you can ignore this email.',
  },
  signin: {
    title: 'Your sign-in code',
    use: 'Use this code to sign in to BolBhai.',
    not: 'If this was not you, somebody knows your password. Choose a new one with “Forgot password?” on the sign-in page.',
  },
  reset: {
    title: 'Reset your password',
    use: 'Use this code to choose a new password.',
    not: 'If you did not ask for this, you can ignore this email.',
  },
};

export async function sendOtpEmail({ to, name, code, purpose }) {
  const { title, use, not } = CODE_MAILS[purpose];
  const html = layout(
    title,
    `<p style="color:#c2ad9f;line-height:1.6;margin:0 0 20px">Hi ${escapeHtml(name || 'there')}, ${use} It works for 10 minutes.</p>
     <div style="font-size:34px;letter-spacing:10px;font-weight:700;text-align:center;padding:18px 10px;border-radius:14px;background:#2c1c14;border:1px solid #4b3224;color:#e6ceb0;font-family:ui-monospace,Consolas,monospace">${escapeHtml(code)}</div>
     <p style="color:#a8917f;font-size:13px;line-height:1.6;margin:18px 0 0">${not} Never share this code with anyone.</p>`,
  );
  return sendMail({
    to,
    toName: name,
    subject: `${code} is your BolBhai ${purpose === 'reset' ? 'password reset' : 'sign-in'} code`,
    html,
    text: `${title}: ${code}. It works for 10 minutes. ${not} Never share this code with anyone.`,
  });
}

export async function sendScheduleEmail({ to, name, scheduleTitle, summary, conversationId }) {
  const link = conversationId && APP_URL ? `${APP_URL}/app/c/${conversationId}` : APP_URL;
  const html = layout(
    `Your automation ran: ${scheduleTitle}`,
    `<p style="color:#c2ad9f;line-height:1.6;margin:0 0 16px">Hi ${escapeHtml(name || 'there')}, your scheduled BolBhai task finished. Here is the summary:</p>
     <div style="white-space:pre-wrap;line-height:1.65;color:#f0e4dc;background:#2c1c14;border:1px solid #4b3224;border-radius:14px;padding:18px;font-size:14px">${escapeHtml(summary)}</div>
     ${link ? `<p style="margin:22px 0 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#bf9274;color:#1a0f0a;padding:11px 18px;border-radius:10px;text-decoration:none;font-weight:700">Open full result</a></p>` : ''}`,
  );
  return sendMail({
    to,
    toName: name,
    subject: `BolBhai automation: ${scheduleTitle}`,
    html,
    text: summary,
  });
}

export function logMailFailure(where, err) {
  log.warn(`Email delivery failed during ${where}: ${err?.message || 'unknown error'}`);
}

export { isProd };
