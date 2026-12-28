import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { User } from '../models/User.js';
import { Activity } from '../models/Activity.js';
import {
  hashPassword,
  verifyPassword,
  signSession,
  signTicket,
  readTicket,
  otpDigest,
  safeEqual,
  otpCode,
} from '../utils/crypto.js';
import { asyncHandler, cleanString, isEmail, HttpError } from '../utils/validate.js';
import { SESSION_COOKIE, SESSION_IDLE_MS, isProd, MAIL_CONFIGURED, EXPOSE_DEV_OTP } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import { sendOtpEmail, mailConfigured, logMailFailure } from '../services/mailer.js';
import { newPuzzle, requireCaptcha, solvePuzzle } from '../services/captcha.js';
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

// The server draws the pictures itself, which is work for it.
const puzzleLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many puzzles. Please wait a few minutes and try again.' },
});

// A program can answer the question in words too, so there are only a few of them.
const wordsLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  skip: (req) => req.query.kind !== 'words',
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'No more questions for now. Please use the pictures, or try again in an hour.' },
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

// Per account too. The free mail service sends only so many mails a day.
const codeLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  skipFailedRequests: true,
  keyGenerator: (req) => `${req.route.path} ${normalizeEmail(req.route.path === '/code/resend' ? readTicket(req.body?.ticket)?.email : (req.body?.email || readTicket(req.body?.ticket)?.email))}`,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many codes for this account. Please try again in an hour.' },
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

/* ------------------------------------------------------------------ */
/* Codes by email                                                      */
/* ------------------------------------------------------------------ */

const SLOT = { signin: 'signinOtp', reset: 'otp' }; // where each kind of code is kept in the account
const MAX_TRIES = 5;

async function issueOtp(user, purpose) {
  const code = otpCode();
  const slot = SLOT[purpose];
  user[slot] = {
    digest: otpDigest(user.email, purpose, code),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    attempts: 0,
    lastSentAt: new Date(),
  };
  await user.save();

  let sent = false;
  let warning = '';
  if (mailConfigured()) {
    try {
      await sendOtpEmail({ to: user.email, name: user.name, code, purpose: purpose === 'signin' && !user.emailVerified ? 'welcome' : purpose });
      sent = true;
    } catch (err) {
      logMailFailure('otp', err);
      warning = 'We could not send the email. Please try again in a moment.';
      user[slot] = {}; // nobody has this code, so the next try may send a new one at once
      await user.save();
    }
  } else {
    warning = 'Email delivery is not configured on this workspace.';
    if (!isProd) console.log(`[dev-otp] ${purpose} code for ${user.email}: ${code}`);
  }
  return {
    sent,
    warning,
    ...(EXPOSE_DEV_OTP && !MAIL_CONFIGURED ? { devCode: code } : {}),
  };
}

function mustWait(otp) {
  const wait = Math.ceil((new Date(otp?.lastSentAt || 0).getTime() + 45_000 - Date.now()) / 1000);
  if (wait > 0) throw new HttpError(429, `Please wait ${wait}s before requesting another code.`, 'otp_cooldown');
}

/** The account whose code this is. Takes one of the five tries before it compares, so parallel guesses get no more. */
async function useCode(who, purpose, code) {
  const digits = String(code || '').replace(/\D/g, '');
  if (digits.length !== 6) throw new HttpError(400, 'Enter the 6-digit code from your email.');
  const slot = SLOT[purpose];
  const user = await User.findOneAndUpdate(
    { ...who, [`${slot}.digest`]: { $gt: '' }, [`${slot}.expiresAt`]: { $gt: new Date() }, [`${slot}.attempts`]: { $lt: MAX_TRIES } },
    { $inc: { [`${slot}.attempts`]: 1 } },
    { returnDocument: 'after' },
  );
  if (!user) throw new HttpError(400, 'That code has expired or was entered wrong too often. Request a new one.');
  if (!safeEqual(otpDigest(user.email, purpose, digits), user[slot].digest)) {
    throw new HttpError(400, 'That code is incorrect. Check the digits and try again.');
  }
  const consumed = await User.updateOne(
    { _id: user._id, [`${slot}.digest`]: user[slot].digest },
    { $set: { [slot]: {}, emailVerified: true } },
  );
  if (!consumed.modifiedCount) throw new HttpError(400, 'That code has expired or was entered wrong too often. Request a new one.');
  user[slot] = {};
  user.emailVerified = true;
  return user;
}

/** The answer to a right password: a ticket for the next step, and the code is on its way. */
async function askForCode(user) {
  const { digest, expiresAt, attempts } = user.signinOtp || {};
  const inInbox = mailConfigured() && digest && attempts < MAX_TRIES && expiresAt > Date.now() + 2 * 60 * 1000;
  return { ticket: signTicket(user), ...(inInbox ? { sent: true, warning: '' } : await issueOtp(user, 'signin')) };
}

async function ticketUser(ticket) {
  const payload = readTicket(ticket);
  const user = payload && (await User.findById(payload.sub));
  if (!user || payload.sv !== (user.sessionVersion || 0)) {
    throw new HttpError(400, 'That took too long. Please sign in again.', 'ticket');
  }
  return user;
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

authRouter.get('/captcha', puzzleLimiter, wordsLimiter, (req, res) => {
  res.set('Cache-Control', 'no-store').json(newPuzzle(req.query.kind));
});

authRouter.post('/captcha', puzzleLimiter, (req, res) => {
  res.json({ pass: solvePuzzle(req.body) });
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user.toPublic() });
});

/* ------------------------------------------------------------------ */
/* Signing up and in: captcha, password, then the code from the email  */
/* ------------------------------------------------------------------ */

authRouter.post(
  '/register',
  authLimiter,
  requireCaptcha,
  signupLimiter,
  asyncHandler(async (req, res) => {
    const name = cleanString(req.body?.name, 60);
    const email = normalizeEmail(req.body?.email);
    if (name.length < 2) throw new HttpError(400, 'Please enter your name (at least 2 characters).');
    if (!isEmail(email)) throw new HttpError(400, 'Please enter a valid email address.');
    const password = validatePassword(req.body?.password);

    const existing = await User.findOne({ email });
    if (existing) {
      const expiredUnverified = !existing.emailVerified && !(existing.signinOtp?.expiresAt > Date.now());
      if (!expiredUnverified) throw new HttpError(409, 'An account with this email already exists. Try signing in instead.');
      existing.name = name;
      existing.passwordHash = await hashPassword(password);
      existing.avatarColor = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
      existing.signinOtp = {};
      await existing.save();
      return res.status(201).json(await askForCode(existing));
    }

    const passwordHash = await hashPassword(password);
    const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
    const user = await User.create({ name, email, passwordHash, avatarColor: color });
    res.status(201).json(await askForCode(user));
  }),
);

authRouter.post(
  '/login',
  authLimiter,
  requireCaptcha,
  wrongPasswordLimiter,
  codeLimiter,
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');
    if (!email || !password) throw new HttpError(400, 'Email and password are required.');
    const user = await User.findOne({ email });
    const ok = user ? await verifyPassword(password, user.passwordHash) : false;
    if (!ok) throw new HttpError(401, 'Incorrect email or password.');
    res.json(await askForCode(user));
  }),
);

authRouter.post(
  '/code',
  authLimiter,
  asyncHandler(async (req, res) => {
    const { _id } = await ticketUser(req.body?.ticket);
    const user = await useCode({ _id }, 'signin', req.body?.code);
    await user.save();
    setSession(res, user);
    res.json({ user: user.toPublic() });
  }),
);

authRouter.post(
  '/code/resend',
  otpLimiter,
  codeLimiter,
  asyncHandler(async (req, res) => {
    const user = await ticketUser(req.body?.ticket);
    mustWait(user.signinOtp);
    res.json({ ticket: signTicket(user), ...(await issueOtp(user, 'signin')) });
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
/* A new password                                                      */
/* ------------------------------------------------------------------ */

authRouter.post(
  '/otp/request',
  otpLimiter,
  requireCaptcha,
  codeLimiter,
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!isEmail(email)) throw new HttpError(400, 'Please enter a valid email address.');
    const user = await User.findOne({ email });

    // Always answer with the same shape to avoid leaking which emails have accounts.
    if (!user) {
      return res.json({ ok: true, sent: true, message: 'If that email has an account, a code is on its way.' });
    }
    const wait = Math.ceil((new Date(user.otp?.lastSentAt || 0).getTime() + 45_000 - Date.now()) / 1000);
    if (wait > 0) {
      return res.json({ ok: true, sent: true, message: 'If that email has an account, a code is on its way.' });
    }

    const info = await issueOtp(user, 'reset');
    return res.json({
      ok: true,
      sent: info.sent,
      message: info.sent ? 'If that email has an account, a code is on its way.' : info.warning || 'Code generated.',
      ...(info.warning ? { warning: info.warning } : {}),
      ...(info.devCode ? { devCode: info.devCode } : {}),
    });
  }),
);

authRouter.post(
  '/reset-password',
  authLimiter,
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = validatePassword(req.body?.password);
    const user = await useCode({ email }, 'reset', req.body?.code);
    user.passwordHash = await hashPassword(password);
    user.sessionVersion = (user.sessionVersion || 0) + 1;
    await user.save();
    setSession(res, user);
    res.json({ ok: true, user: user.toPublic() });
  }),
);

// Keep a named export for potential tests.
export const _authInternals = { validatePassword, normalizeEmail, setSession, clearSession };
