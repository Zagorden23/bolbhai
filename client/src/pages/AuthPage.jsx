import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  AudioLines,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Layers,
  Loader2,
  Mail,
  MonitorUp,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { BrandName, withBrand, Logo } from '../components/Logo.jsx';
import Orrery from '../components/Orrery.jsx';
import { CaptchaBox, CaptchaPuzzle, useCaptcha } from '../components/Captcha.jsx';
import { api } from '../lib/api.js';
import { useApp } from '../context/AppContext.jsx';
import { TOOL_COUNT } from '../lib/utils.js';

const POINTS = [
  { icon: Globe, title: 'Researches the live web', text: 'Cited answers from sources it actually opened and read.' },
  { icon: MonitorUp, title: 'Sees your screen & images', text: 'Share a screenshot, paste an image or capture a frame.' },
  { icon: Layers, title: 'Builds real artifacts', text: 'Dashboards, docs, SVG and code you can preview and edit.' },
  { icon: Clock, title: 'Runs on autopilot', text: 'Schedule briefs, monitors and reports, and get them by email.' },
];

const AVATAR_TINTS = ['#bf9274', '#9de8b8', '#aac9f0', '#d8bdf5'];

// The sign-in that waits for its code. Kept for this tab, because a phone may load the page again while its owner reads the mail.
const WAITING = 'bb:code-step';

function savedStep() {
  try {
    const step = JSON.parse(sessionStorage.getItem(WAITING));
    return step?.until > Date.now() ? step : null;
  } catch {
    return null;
  }
}

function passwordProblem(pw) {
  const value = String(pw || '');
  if (value.length < 8) return 'Password must be at least 8 characters.';
  if (value.length > 128) return 'Password is too long.';
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) return 'Password must include at least one letter and one number.';
  return '';
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value || '').trim());
}

function FormError({ children }) {
  if (!children) return null;
  return (
    <div className="form-error" role="alert">
      <AlertTriangle size={15} />
      <span>{children}</span>
    </div>
  );
}

function FormNotice({ children, tone = 'info' }) {
  if (!children) return null;
  return (
    <div className={`form-notice form-notice-${tone}`} role="status">
      {tone === 'success' ? <CheckCircle2 size={15} /> : <ShieldCheck size={15} />}
      <span>{children}</span>
    </div>
  );
}

function DevCode({ code }) {
  if (!code) return null;
  return (
    <div className="dev-code-note" role="status">
      <Sparkles size={14} />
      <div>
        <strong>Development code: {code}</strong>
        <span>Email delivery is off in this workspace, so the code is shown here instead.</span>
      </div>
    </div>
  );
}

function PasswordField({ label, value, onChange, autoComplete = 'current-password', placeholder = '••••••••', hint = '', name = '' }) {
  const [show, setShow] = useState(false);
  return (
    <label className="field">
      <span>{label}</span>
      <div className="auth-input-wrap">
        <input
          className="input"
          type={show ? 'text' : 'password'}
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          autoComplete={autoComplete}
          name={name || undefined}
          required
        />
        <button
          type="button"
          className="auth-eye"
          onClick={() => setShow((v) => !v)}
          aria-label={show ? 'Hide password' : 'Show password'}
          tabIndex={-1}
        >
          {show ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
      {hint ? <em className="field-hint">{hint}</em> : null}
    </label>
  );
}

export default function AuthPage({ mode = 'signin' }) {
  const { setUser, notify, signedOutWhy } = useApp();
  const navigate = useNavigate();
  const location = useLocation();

  const [view, setView] = useState(mode === 'signup' ? 'signup' : 'signin');
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const captcha = useCaptcha(view);

  const [step, setStep] = useState(savedStep);
  const atCode = step?.mode === mode; // the Back button leads from the code of a new account to the normal sign-in page
  const [verify, setVerify] = useState({ code: '', note: '', error: '', busy: false, resending: false });
  const [reset, setReset] = useState({ step: 1, email: '', code: '', password: '', confirm: '', devCode: '', warning: '', note: '', error: '', busy: false, resending: false });
  const codeRef = useRef(null);

  useEffect(() => {
    setView(mode === 'signup' ? 'signup' : 'signin');
    setError('');
    setBusy('');
  }, [mode]);

  useEffect(() => {
    if (atCode || (view === 'reset' && reset.step === 2)) codeRef.current?.focus();
  }, [atCode, view, reset.step]);

  useEffect(() => {
    if (atCode) document.title = 'Enter your code · BolBhai';
    else if (view === 'reset') document.title = 'Reset password · BolBhai';
    else if (view === 'signup') document.title = 'Create account · BolBhai';
    else document.title = 'Sign in · BolBhai';
  }, [atCode, view]);

  useEffect(() => {
    const from = location.state?.from;
    if (from && typeof from === 'string' && typeof location.state?.email === 'string') {
      setForm((f) => ({ ...f, email: location.state.email }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finishAuth = (userObj) => {
    setUser(userObj);
    const from = location.state?.from;
    const dest =
      typeof from === 'string' && from.startsWith('/') && !from.startsWith('/login') && !from.startsWith('/signup') && !from.startsWith('/reset')
        ? from
        : '/app';
    navigate(dest, { replace: true });
  };

  const waitForCode = (email, data) => {
    const next = { mode, email, ticket: data.ticket, warning: data.warning || '', devCode: data.devCode || '', until: Date.now() + 10 * 60 * 1000 };
    try {
      sessionStorage.setItem(WAITING, JSON.stringify(next));
    } catch {
      /* storage is blocked: then only a reload loses this step */
    }
    setStep(next);
    setVerify({ code: '', note: '', error: '', busy: false, resending: false });
  };

  const leaveCode = (why = '') => {
    try {
      sessionStorage.removeItem(WAITING);
    } catch {
      /* storage is blocked */
    }
    setStep(null);
    setError(why);
  };

  const field = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const submitSignin = async (e) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    const email = form.email.trim().toLowerCase();
    if (!email || !form.password) {
      setError('Enter your email and password to continue.');
      return;
    }
    if (captcha.missing()) return;
    setBusy('signin');
    try {
      waitForCode(email, await captcha.post('/auth/login', { email, password: form.password }));
    } catch (err) {
      setError(err?.message || 'Could not sign you in. Please try again.');
    } finally {
      setBusy('');
    }
  };

  const submitSignup = async (e) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    const name = form.name.trim();
    const email = form.email.trim().toLowerCase();
    if (name.length < 2) {
      setError('Please enter your name (at least 2 characters).');
      return;
    }
    if (!isValidEmail(email)) {
      setError('Please enter a valid email address.');
      return;
    }
    const pwProblem = passwordProblem(form.password);
    if (pwProblem) {
      setError(pwProblem);
      return;
    }
    if (form.password !== form.confirm) {
      setError('The two passwords do not match.');
      return;
    }
    if (captcha.missing()) return;
    setBusy('signup');
    try {
      waitForCode(email, await captcha.post('/auth/register', { name, email, password: form.password }));
    } catch (err) {
      setError(err?.message || 'Could not create your account. Please try again.');
    } finally {
      setBusy('');
    }
  };

  const submitCode = async (e) => {
    e.preventDefault();
    if (verify.busy) return;
    if (verify.code.length !== 6) {
      setVerify((v) => ({ ...v, error: 'Enter the 6-digit code from your email.' }));
      return;
    }
    setVerify((v) => ({ ...v, busy: true, error: '' }));
    try {
      const data = await api.post('/auth/code', { ticket: step.ticket, code: verify.code });
      leaveCode();
      if (mode === 'signup') notify('Welcome to BolBhai.', 'success');
      finishAuth(data.user);
    } catch (err) {
      if (err.code === 'ticket') leaveCode(err.message);
      else setVerify((v) => ({ ...v, busy: false, error: err?.message || 'Could not check that code.' }));
    }
  };

  const resendCode = async () => {
    if (verify.resending) return;
    setVerify((v) => ({ ...v, resending: true, error: '', note: '' }));
    try {
      waitForCode(step.email, await api.post('/auth/code/resend', { ticket: step.ticket }));
      setVerify((v) => ({ ...v, note: 'A new code is on its way. The old one no longer works.' }));
    } catch (err) {
      if (err.code === 'ticket') leaveCode(err.message);
      else setVerify((v) => ({ ...v, resending: false, error: err?.message || 'Could not send a new code.' }));
    }
  };

  const openForgot = () => {
    setError('');
    setReset((r) => ({ ...r, step: 1, email: form.email.trim(), error: '', note: '', devCode: '', code: '', password: '', confirm: '' }));
    setView('reset');
  };

  const submitResetRequest = async (e) => {
    e.preventDefault();
    if (reset.busy) return;
    setReset((r) => ({ ...r, error: '' }));
    const email = reset.email.trim().toLowerCase();
    if (!isValidEmail(email)) {
      setReset((r) => ({ ...r, error: 'Enter the email address linked to your account.' }));
      return;
    }
    if (captcha.missing()) return;
    setReset((r) => ({ ...r, busy: true }));
    try {
      const data = await captcha.post('/auth/otp/request', { email });
      setReset((r) => ({
        ...r,
        step: 2,
        email,
        busy: false,
        code: '',
        devCode: data.devCode || '',
        warning: data.warning || '',
        note: data.message || 'If that email has an account, a reset code is on its way.',
        error: '',
      }));
    } catch (err) {
      setReset((r) => ({ ...r, busy: false, error: err?.message || 'Could not send a reset code.' }));
    }
  };

  const resendReset = async () => {
    if (reset.resending) return;
    setReset((r) => ({ ...r, resending: true, error: '', note: '' }));
    try {
      const data = await captcha.post('/auth/otp/request', { email: reset.email });
      setReset((r) => ({
        ...r,
        resending: false,
        devCode: data.devCode || r.devCode,
        warning: data.warning || '',
        note: data.message || 'A fresh code is on its way.',
      }));
    } catch (err) {
      setReset((r) => ({ ...r, resending: false, error: err?.message || 'Could not resend the code.' }));
    }
  };

  const submitReset = async (e) => {
    e.preventDefault();
    if (reset.busy) return;
    const code = reset.code.replace(/\D/g, '');
    if (code.length !== 6) {
      setReset((r) => ({ ...r, error: 'Enter the 6-digit code from your email.' }));
      return;
    }
    const pwProblem = passwordProblem(reset.password);
    if (pwProblem) {
      setReset((r) => ({ ...r, error: pwProblem }));
      return;
    }
    if (reset.password !== reset.confirm) {
      setReset((r) => ({ ...r, error: 'The two passwords do not match.' }));
      return;
    }
    setReset((r) => ({ ...r, busy: true, error: '' }));
    try {
      const data = await api.post('/auth/reset-password', { email: reset.email, code, password: reset.password });
      notify('Password reset. You are signed in.', 'success');
      finishAuth(data.user);
    } catch (err) {
      setReset((r) => ({ ...r, busy: false, error: err?.message || 'Could not reset your password.' }));
    }
  };

  const renderForm = () => {
    if (atCode) {
      return (
        <div className="auth-view" key="code">
          <div className="auth-badge-icon">
            <Mail size={22} />
          </div>
          <div className="auth-head">
            <span className="section-kicker">One last step</span>
            <h2>Enter your code</h2>
            <p>
              {step.warning ? 'Signing in needs the 6-digit code for ' : 'We sent a 6-digit code to '}
              <strong>{step.email}</strong>. It works for 10 minutes.
            </p>
          </div>
          <FormNotice tone={step.warning ? 'info' : 'success'}>{step.warning || verify.note}</FormNotice>
          <FormError>{verify.error}</FormError>
          <DevCode code={step.devCode} />
          <form className="auth-form" onSubmit={submitCode} noValidate>
            <label className="field">
              <span>6-digit code</span>
              <input
                ref={codeRef}
                className="input otp-input"
                value={verify.code}
                onChange={(e) => setVerify((v) => ({ ...v, code: e.target.value.replace(/\D/g, '').slice(0, 6), error: '' }))}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
              />
            </label>
            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={verify.busy || verify.code.length !== 6}>
              {verify.busy ? <Loader2 size={17} className="spin" /> : <ArrowRight size={17} />}
              {verify.busy ? 'Checking…' : 'Sign in'}
            </button>
          </form>
          <div className="auth-inline-actions">
            <button type="button" className="link-btn" onClick={resendCode} disabled={verify.resending}>
              {verify.resending ? 'Sending…' : 'Resend code'}
            </button>
            <span>·</span>
            <button type="button" className="link-btn" onClick={() => leaveCode()}>
              {mode === 'signup' ? 'Use another email' : 'Back to sign in'}
            </button>
          </div>
          <p className="auth-fine">No mail after a minute? Look in the spam folder too.</p>
        </div>
      );
    }

    if (view === 'reset') {
      return (
        <div className="auth-view" key="reset">
          <button type="button" className="auth-back" onClick={() => setView('signin')}>
            <ArrowLeft size={15} /> Back to sign in
          </button>
          <div className="auth-badge-icon">
            <KeyRound size={22} />
          </div>
          <div className="auth-head">
            <span className="section-kicker">Account recovery</span>
            <h2>{reset.step === 1 ? 'Reset your password' : 'Set a new password'}</h2>
            <p>
              {reset.step === 1
                ? withBrand('Enter the email linked to your BolBhai account and we’ll send a 6-digit reset code.')
                : (
                  <>
                    Enter the code sent to <strong>{reset.email}</strong> and choose a new password.
                  </>
                )}
            </p>
          </div>

          {reset.step === 1 ? (
            <>
              <FormError>{reset.error}</FormError>
              <form className="auth-form" onSubmit={submitResetRequest} noValidate>
                <label className="field">
                  <span>Email address</span>
                  <input
                    className="input"
                    type="email"
                    value={reset.email}
                    onChange={(e) => setReset((r) => ({ ...r, email: e.target.value, error: '' }))}
                    placeholder="you@company.com"
                    autoComplete="email"
                    data-autofocus
                  />
                </label>
                <CaptchaBox captcha={captcha} />
                <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={reset.busy}>
                  {reset.busy ? <Loader2 size={17} className="spin" /> : <ArrowRight size={17} />}
                  {reset.busy ? 'Sending code…' : 'Send reset code'}
                </button>
              </form>
            </>
          ) : (
            <>
              <FormNotice tone={reset.warning ? 'info' : 'success'}>{reset.warning || reset.note}</FormNotice>
              <FormError>{reset.error}</FormError>
              <DevCode code={reset.devCode} />
              <form className="auth-form" onSubmit={submitReset} noValidate>
                <label className="field">
                  <span>6-digit code</span>
                  <input
                    ref={codeRef}
                    className="input otp-input"
                    value={reset.code}
                    onChange={(e) => setReset((r) => ({ ...r, code: e.target.value.replace(/\D/g, '').slice(0, 6), error: '' }))}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="000000"
                    maxLength={6}
                  />
                </label>
                <PasswordField
                  label="New password"
                  value={reset.password}
                  onChange={(e) => setReset((r) => ({ ...r, password: e.target.value, error: '' }))}
                  autoComplete="new-password"
                  hint="At least 8 characters with a letter and a number."
                />
                <PasswordField
                  label="Confirm new password"
                  value={reset.confirm}
                  onChange={(e) => setReset((r) => ({ ...r, confirm: e.target.value, error: '' }))}
                  autoComplete="new-password"
                  placeholder="Repeat your password"
                />
                <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={reset.busy}>
                  {reset.busy ? <Loader2 size={17} className="spin" /> : <KeyRound size={17} />}
                  {reset.busy ? 'Resetting…' : 'Reset password & sign in'}
                </button>
              </form>
              <div className="auth-inline-actions">
                <button type="button" className="link-btn" onClick={resendReset} disabled={reset.resending}>
                  {reset.resending ? 'Sending…' : 'Resend code'}
                </button>
                <span>·</span>
                <button type="button" className="link-btn" onClick={() => setReset((r) => ({ ...r, step: 1, error: '', code: '' }))}>
                  Use a different email
                </button>
              </div>
            </>
          )}
        </div>
      );
    }

    if (view === 'signup') {
      return (
        <div className="auth-view" key="signup">
          <div className="auth-head">
            <span className="section-kicker">Get started free</span>
            <h2>Create your workspace</h2>
            <p>One account for research, building and automating — no credit card, no setup.</p>
          </div>
          <FormError>{error}</FormError>
          <form className="auth-form" onSubmit={submitSignup} noValidate>
            <label className="field">
              <span>Full name</span>
              <input
                className="input"
                value={form.name}
                onChange={field('name')}
                placeholder="Asha Mehta"
                autoComplete="name"
                maxLength={60}
                data-autofocus
              />
            </label>
            <label className="field">
              <span>Email address</span>
              <input
                className="input"
                type="email"
                value={form.email}
                onChange={field('email')}
                placeholder="you@company.com"
                autoComplete="email"
              />
            </label>
            <PasswordField
              label="Password"
              value={form.password}
              onChange={field('password')}
              autoComplete="new-password"
              hint="At least 8 characters with a letter and a number."
            />
            <PasswordField
              label="Confirm password"
              value={form.confirm}
              onChange={field('confirm')}
              autoComplete="new-password"
              placeholder="Repeat your password"
            />
            <CaptchaBox captcha={captcha} />
            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy === 'signup'}>
              {busy === 'signup' ? <Loader2 size={17} className="spin" /> : <ArrowRight size={17} />}
              {busy === 'signup' ? 'Creating workspace…' : 'Create free account'}
            </button>
            <p className="field-hint">The free AI models may keep what you write to make them better, and their makers ask for users of 18 or older.</p>
          </form>
          <div className="auth-switch">
            Already have an account?{' '}
            <Link to="/login" state={location.state}>
              Sign in
            </Link>
          </div>
        </div>
      );
    }

    return (
      <div className="auth-view" key="signin">
        <div className="auth-head">
          <span className="section-kicker">Welcome back</span>
          <h2>
            Sign in to <BrandName />
          </h2>
          <p>Pick up where you left off — your chats, artifacts and automations are waiting.</p>
        </div>
        <FormError>{error}</FormError>
        <FormNotice>{signedOutWhy}</FormNotice>
        <form className="auth-form" onSubmit={submitSignin} noValidate>
          <label className="field">
            <span>Email address</span>
            <input
              className="input"
              type="email"
              value={form.email}
              onChange={field('email')}
              placeholder="you@company.com"
              autoComplete="email"
              data-autofocus
            />
          </label>
          <div className="auth-password-row">
            <PasswordField label="Password" value={form.password} onChange={field('password')} autoComplete="current-password" />
            <button type="button" className="link-btn auth-forgot" onClick={openForgot}>
              Forgot password?
            </button>
          </div>
          <CaptchaBox captcha={captcha} />
          <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy === 'signin'}>
            {busy === 'signin' ? <Loader2 size={17} className="spin" /> : <ArrowRight size={17} />}
            {busy === 'signin' ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        <div className="auth-switch">
          New to <BrandName />?{' '}
          <Link to="/signup" state={location.state}>
            Create a free account
          </Link>
        </div>
      </div>
    );
  };

  return (
    <div className="auth">
      <aside className="auth-art">
        <div className="auth-art-bg" aria-hidden="true">
          <i className="auth-orb auth-orb-1" />
          <i className="auth-orb auth-orb-2" />
          <span className="auth-art-grid" />
          <Orrery className="orrery-auth" />
        </div>
        <div className="auth-art-top">
          <Logo to="/" size={32} />
        </div>
        <div className="auth-art-body">
          <span className="eyebrow">
            <span className="eyebrow-dot" />
            Autonomous AI workspace
          </span>
          <h1>
            Think it.
            <br />
            <em>
              Ask <BrandName />.
            </em>
          </h1>
          <p className="auth-art-lead">
            Research the live web, see your screen, run code, build working artifacts and automate whole tasks — in one
            beautifully focused workspace.
          </p>
          <ul className="auth-points">
            {POINTS.map((p, i) => {
              const Icon = p.icon;
              return (
                <li key={p.title}>
                  <span className="auth-point-icon" style={{ color: AVATAR_TINTS[i % AVATAR_TINTS.length] }}>
                    <Icon size={17} />
                  </span>
                  <div>
                    <strong>{p.title}</strong>
                    <span>{p.text}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="auth-art-foot">
          <span className="live-dot" />
          <span>{TOOL_COUNT} agent tools</span>
          <i />
          <span>6 work modes</span>
          <i />
          <span>scheduled tasks</span>
          <i />
          <span>
            <AudioLines size={13} /> voice · screen · code
          </span>
        </div>
      </aside>

      <main className="auth-main">
        <div className="auth-mobile-brand">
          <Logo to="/" size={30} />
        </div>
        <div className="auth-card">{renderForm()}</div>
        <p className="auth-legal">
          Your workspace is private to you. Export or erase your data anytime from Settings.
        </p>
      </main>
      {captcha.open && <CaptchaPuzzle done={captcha.open.done} />}
    </div>
  );
}
