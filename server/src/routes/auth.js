import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { User } from '../models/User.js';
import { Activity } from '../models/Activity.js';
import {
  hashPassword,
  verifyPassword,
  signSession,
  otpDigest,
  safeEqual,
  otpCode,
} from '../utils/crypto.js';
import { asyncHandler, cleanString, isEmail, HttpError } from '../utils/validate.js';
import { SESSION_COOKIE, SESSION_IDLE_MS, isProd, MAIL_CONFIGURED, EXPOSE_DEV_OTP } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import { sendOtpEmail, mailConfigured, logMailFailure } from '../services/mailer.js';
import { publicConfig } from '../config.js';
import { providerStatus } from '../services/providers.js';

export const authRouter = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});

const otpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many code requests. Please wait a few minutes and try again.' },
});

// Counts per account, not per IP address, so a bot that guesses one password from many addresses is stopped too.
const wrongPasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => normalizeEmail(req.body?.email),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many wrong passwords for this account. Wait 15 minutes, or reset your password.' },
});

// Stops a bot from filling the app with fake accounts.
const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  skipFailedRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many new accounts from this network. Please try again in an hour.' },
});

const AVATAR_COLORS = ['#ffb347', '#7cf5c4', '#8b9cff', '#ff8aa8', '#5ad1ff', '#ffd166', '#c4a1ff', '#ff9f7a'];

export function setSession(res, user, exp) {
  const token = signSession(user, exp);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    maxAge: SESSION_IDLE_MS,
    path: '/',
  });
}

function clearSession(res) {
  res.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: isProd });
}

function normalizeEmail(raw) {
  return String(raw || '').trim().toLowerCase();
}

function validatePassword(password) {
  const pw = String(password || '');
  if (pw.length < 8) throw new HttpError(400, 'Password must be at least 8 characters.');
  if (pw.length > 128) throw new HttpError(400, 'Password is too long.');
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) {
    throw new HttpError(400, 'Password must include at least one letter and one number.');
  }
  return pw;
}

async function issueOtp(user, purpose) {
  const email = user.email;
  const code = otpCode();
  const digest = otpDigest(email, purpose, code);
  user.otp = {
    digest,
    purpose,
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    attempts: 0,
    lastSentAt: new Date(),
  };
  await user.save();

  let sent = false;
  let warning = '';
  if (mailConfigured()) {
    try {
      await sendOtpEmail({ to: email, name: user.name, code, purpose });
      sent = true;
    } catch (err) {
      logMailFailure('otp', err);
      warning = 'We could not deliver the email right now. Please try again shortly.';
    }
  } else {
    warning = 'Email delivery is not configured on this workspace.';
    if (!isProd) console.log(`[dev-otp] ${purpose} code for ${email}: ${code}`);
  }
  return {
    sent,
    warning,
    ...(EXPOSE_DEV_OTP && !MAIL_CONFIGURED ? { devCode: code } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* Config + session                                                    */
/* ------------------------------------------------------------------ */

authRouter.get('/config', (req, res) => {
  res.json({
    ...publicConfig(),
    providers: providerStatus(),
    limits: { passwordMin: 8 },
  });
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user.toPublic() });
});

/* ------------------------------------------------------------------ */
/* Password auth                                                       */
/* ------------------------------------------------------------------ */

authRouter.post(
  '/register',
  authLimiter,
  signupLimiter,
  asyncHandler(async (req, res) => {
    const name = cleanString(req.body?.name, 60);
    const email = normalizeEmail(req.body?.email);
    if (name.length < 2) throw new HttpError(400, 'Please enter your name (at least 2 characters).');
    if (!isEmail(email)) throw new HttpError(400, 'Please enter a valid email address.');
    const password = validatePassword(req.body?.password);

    const existing = await User.findOne({ email });
    if (existing) throw new HttpError(409, 'An account with this email already exists. Try signing in instead.');

    const passwordHash = await hashPassword(password);
    const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
    const user = await User.create({ name, email, passwordHash, avatarColor: color });
    setSession(res, user);

    let otpInfo = { sent: false, warning: '' };
    try {
      otpInfo = await issueOtp(user, 'verify');
    } catch (err) {
      logMailFailure('register otp', err);
    }

    res.status(201).json({
      user: user.toPublic(),
      otpSent: otpInfo.sent,
      mailWarning: otpInfo.warning || '',
      ...(otpInfo.devCode ? { devCode: otpInfo.devCode } : {}),
    });
  }),
);

authRouter.post(
  '/login',
  authLimiter,
  wrongPasswordLimiter,
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');
    if (!email || !password) throw new HttpError(400, 'Email and password are required.');
    const user = await User.findOne({ email });
    const ok = user ? await verifyPassword(password, user.passwordHash) : false;
    if (!ok) throw new HttpError(401, 'Incorrect email or password.');
    setSession(res, user);
    res.json({ user: user.toPublic() });
  }),
);

// The page calls this at most once a minute, and only after a real click, key press or movement.
authRouter.post(
  '/activity',
  requireAuth,
  asyncHandler(async (req, res) => {
    const now = new Date();
    setSession(res, req.user, req.sessionExp);
    // Two open tabs report the same minute twice; only the first one counts.
    const { modifiedCount } = await User.updateOne(
      { _id: req.user._id, lastActiveAt: { $not: { $gt: new Date(now - 50_000) } } },
      { $set: { lastActiveAt: now } },
    );
    if (modifiedCount) await Activity.countMinute(req.user._id, now);
    res.json({ ok: true });
  }),
);

authRouter.post('/logout', (req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Email OTP: verify email + reset password                            */
/* ------------------------------------------------------------------ */

authRouter.post(
  '/otp/request',
  otpLimiter,
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const purpose = req.body?.purpose === 'reset' ? 'reset' : 'verify';
    if (!isEmail(email)) throw new HttpError(400, 'Please enter a valid email address.');
    const user = await User.findOne({ email });

    // Always answer with the same shape to avoid leaking which emails have accounts.
    if (!user) {
      return res.json({ ok: true, sent: true, message: 'If that email has an account, a code is on its way.' });
    }
    if (purpose === 'verify' && user.emailVerified) {
      return res.json({ ok: true, sent: false, alreadyVerified: true, message: 'This email is already verified.' });
    }
    if (user.otp?.lastSentAt && Date.now() - new Date(user.otp.lastSentAt).getTime() < 45_000) {
      const wait = Math.ceil((45_000 - (Date.now() - new Date(user.otp.lastSentAt).getTime())) / 1000);
      throw new HttpError(429, `Please wait ${wait}s before requesting another code.`, 'otp_cooldown');
    }

    const info = await issueOtp(user, purpose);
    return res.json({
      ok: true,
      sent: info.sent,
      message: info.sent ? 'Code sent — check your inbox.' : info.warning || 'Code generated.',
      ...(info.warning ? { warning: info.warning } : {}),
      ...(info.devCode ? { devCode: info.devCode } : {}),
    });
  }),
);

async function loadOtpUser(email, code, purpose) {
  if (!isEmail(email)) throw new HttpError(400, 'Please enter a valid email address.');
  const cleanCode = String(code || '').replace(/\D/g, '');
  if (cleanCode.length !== 6) throw new HttpError(400, 'Enter the 6-digit code from your email.');
  const user = await User.findOne({ email });
  if (!user) throw new HttpError(400, 'That code is invalid or has expired.');
  const otp = user.otp || {};
  if (!otp.digest || otp.purpose !== purpose || !otp.expiresAt || new Date(otp.expiresAt).getTime() < Date.now()) {
    throw new HttpError(400, 'That code is invalid or has expired. Request a new one.');
  }
  if ((otp.attempts || 0) >= 5) {
    throw new HttpError(429, 'Too many incorrect attempts. Request a new code.');
  }
  const digest = otpDigest(user.email, purpose, cleanCode);
  if (!safeEqual(digest, otp.digest)) {
    // Atomic: only one concurrent request can increment past 4. The rest get 429.
    const updated = await User.findOneAndUpdate(
      { _id: user._id, 'otp.attempts': { $lt: 5 } },
      { $inc: { 'otp.attempts': 1 } },
      { new: true }
    );
    if (!updated) throw new HttpError(429, 'Too many incorrect attempts. Request a new code.');
    throw new HttpError(400, 'That code is incorrect. Check the digits and try again.');
  }
  return user;
}

function clearOtp(user) {
  user.otp = { digest: '', purpose: '', expiresAt: null, attempts: 0, lastSentAt: null };
}

authRouter.post(
  '/verify-email',
  authLimiter,
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!isEmail(email)) throw new HttpError(400, 'Please enter a valid email address.');
    const user = await loadOtpUser(email, req.body?.code, 'verify');
    user.emailVerified = true;
    clearOtp(user);
    await user.save();
    res.json({ ok: true, user: user.toPublic() });
  }),
);

authRouter.post(
  '/reset-password',
  authLimiter,
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = validatePassword(req.body?.password);
    const user = await loadOtpUser(email, req.body?.code, 'reset');
    user.passwordHash = await hashPassword(password);
    user.sessionVersion = (user.sessionVersion || 0) + 1;
    clearOtp(user);
    await user.save();
    setSession(res, user);
    res.json({ ok: true, user: user.toPublic() });
  }),
);

// Keep a named export for potential tests.
export const _authInternals = { validatePassword, normalizeEmail, setSession, clearSession };
