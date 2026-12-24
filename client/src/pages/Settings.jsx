import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  AudioLines,
  Brain,
  Check,
  CheckCircle2,
  Compass,
  Cpu,
  Database,
  Download,
  Eye,
  EyeOff,
  Gauge,
  HardDrive,
  Info,
  KeyRound,
  Laptop,
  Layers,
  Loader2,
  Mail,
  MessageSquare,
  MonitorUp,
  MousePointerClick,
  Palette,
  RefreshCw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  User,
  Volume2,
  Zap,
} from 'lucide-react';
import Modal from '../components/Modal.jsx';
import { BrandName, withBrand } from '../components/Logo.jsx';
import OpenRouterAccount from '../components/OpenRouterAccount.jsx';
import OwnAi from '../components/OwnAi.jsx';
import Orrery from '../components/Orrery.jsx';
import { EFFORTS, isPcModel, LEVELS, modelName, useBridge } from '../lib/models.js';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';
import { cn, downloadBlob, formatDateTime, initials } from '../lib/utils.js';

const AVATAR_COLORS = ['#bf9274', '#d69674', '#e6ceb0', '#9de8b8', '#9b6c4f', '#aac9f0', '#d8bdf5', '#b68260', '#ffaac6', '#ff8985'];

const MODE_META = {
  guide: { icon: Eye, tint: 'blue', label: 'Guide (Show)', blurb: 'Live visual screen overlays' },
  act: { icon: MousePointerClick, tint: 'amber', label: 'Act (Do)', blurb: 'AI cursor + Safety Guard' },
  agent: { icon: Zap, tint: 'mint', label: 'Agent', blurb: 'Full autonomous toolkit' },
  research: { icon: Compass, tint: 'blue', label: 'Research', blurb: 'Cited deep dives' },
  create: { icon: Sparkles, tint: 'violet', label: 'Create', blurb: 'Apps, dashboards & docs' },
  chat: { icon: MessageSquare, tint: 'blue', label: 'Chat', blurb: 'Quick, focused answers' },
};
const MODE_ORDER = ['guide', 'act', 'agent', 'research', 'create', 'chat'];

const SECTION_LINKS = [
  { id: 'profile', label: 'Profile & email', icon: User },
  { id: 'preferences', label: 'Preferences', icon: SlidersHorizontal },
  { id: 'security', label: 'Password', icon: KeyRound },
  { id: 'workspace', label: 'Workspace status', icon: Cpu },
  { id: 'data', label: 'Data & privacy', icon: Database },
];

function prefsFromUser(user) {
  const p = user?.prefs || {};
  return {
    defaultMode: p.defaultMode || 'agent',
    defaultModel: p.defaultModel || '',
    effort: p.effort || 'auto',
    voiceOutput: Boolean(p.voiceOutput),
    voice: p.voice || 'female',
    memoryEnabled: p.memoryEnabled !== false,
    autoScreenContext: Boolean(p.autoScreenContext),
    guardMode: p.guardMode !== false,
    actionSpeed: p.actionSpeed || 'balanced',
    instructions: p.instructions || '',
  };
}

function passwordProblem(pw) {
  const value = String(pw || '');
  if (value.length < 8) return 'Password must be at least 8 characters.';
  if (value.length > 128) return 'Password is too long.';
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) return 'Password must include at least one letter and one number.';
  return '';
}

function InlineError({ children }) {
  if (!children) return null;
  return (
    <div className="form-error" role="alert">
      <AlertTriangle size={15} />
      <span>{children}</span>
    </div>
  );
}

function InlineNotice({ children, tone = 'success' }) {
  if (!children) return null;
  return (
    <div className={`form-notice form-notice-${tone}`} role="status">
      {tone === 'success' ? <CheckCircle2 size={15} /> : <Info size={15} />}
      <span>{children}</span>
    </div>
  );
}

function ToggleRow({ icon: Icon, tint = 'amber', title, description, checked, onChange, disabled = false }) {
  return (
    <div className={cn('pref-toggle-row', checked && 'is-on')}>
      <span className={`pref-toggle-icon tint-${tint}`}>
        <Icon size={17} />
      </span>
      <div className="pref-toggle-copy">
        <strong>{title}</strong>
        <span>{description}</span>
      </div>
      <label className="switch" title={title}>
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} disabled={disabled} aria-label={title} />
        <span className="switch-track">
          <span className="switch-thumb" />
        </span>
      </label>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Email verification block                                            */
/* ------------------------------------------------------------------ */

function EmailVerification({ user, setUser, notify }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState(null); // { note, warning, devCode }
  const [cooldown, setCooldown] = useState(0);
  const codeRef = useRef(null);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const t = setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  useEffect(() => {
    if (info && codeRef.current) {
      const t = setTimeout(() => codeRef.current?.focus(), 60);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [info]);

  if (user?.emailVerified) {
    return (
      <div className="verify-box is-verified">
        <span className="verify-icon is-ok">
          <ShieldCheck size={18} />
        </span>
        <div className="verify-copy">
          <strong>
            {user.email} <span className="pill pill-success">Verified</span>
          </strong>
          <span>Your email is verified. Automation digests and account recovery emails can reach you.</span>
        </div>
      </div>
    );
  }

  const sendCode = async () => {
    if (sending || cooldown > 0) return;
    setSending(true);
    setError('');
    try {
      const data = await api.post('/auth/otp/request', { email: user.email, purpose: 'verify' });
      if (data.alreadyVerified) {
        const fresh = await api.get('/auth/me');
        if (fresh?.user) setUser(fresh.user);
        notify('This email is already verified.', 'success');
        return;
      }
      setInfo({
        note: data.message || 'If that email has an account, a code is on its way.',
        warning: data.warning || '',
        devCode: data.devCode || '',
      });
      setCooldown(45);
      notify('Verification code requested.', 'success');
    } catch (err) {
      setError(err?.message || 'Could not send a verification code.');
      const wait = /wait (\d+)s/i.exec(err?.message || '');
      if (wait) setCooldown(Number(wait[1]) || 45);
    } finally {
      setSending(false);
    }
  };

  const verify = async (e) => {
    e.preventDefault();
    if (busy) return;
    const clean = code.replace(/\D/g, '');
    if (clean.length !== 6) {
      setError('Enter the 6-digit code from your inbox.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const data = await api.post('/auth/verify-email', { email: user.email, code: clean });
      if (data.user) setUser(data.user);
      setCode('');
      setInfo(null);
      notify('Email verified.', 'success');
    } catch (err) {
      setError(err?.message || 'Could not verify that code.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="verify-box">
      <span className="verify-icon is-warn">
        <Mail size={18} />
      </span>
      <div className="verify-copy">
        <strong>
          {user.email} <span className="pill pill-warn">Not verified</span>
        </strong>
        <span>Verify your email to secure your account and receive automation digests and password resets.</span>

        {!info ? (
          <div className="verify-actions">
            <button type="button" className="btn btn-outline btn-sm" onClick={sendCode} disabled={sending || cooldown > 0}>
              {sending ? <Loader2 size={14} className="spin" /> : <Send size={14} />}
              {sending ? 'Sending…' : cooldown > 0 ? `Resend in ${cooldown}s` : 'Send verification code'}
            </button>
          </div>
        ) : (
          <form className="verify-form" onSubmit={verify} noValidate>
            <InlineError>{error}</InlineError>
            <InlineNotice tone={info.warning ? 'info' : 'success'}>{info.warning || info.note}</InlineNotice>
            {info.devCode ? (
              <div className="dev-code-note" role="status">
                <Sparkles size={14} />
                <div>
                  <strong>Development code: {info.devCode}</strong>
                  <span>Email delivery is off in this workspace, so the code is shown here instead.</span>
                </div>
              </div>
            ) : null}
            <div className="verify-form-row">
              <input
                ref={codeRef}
                className="input otp-input verify-otp"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                aria-label="6-digit verification code"
              />
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy || code.replace(/\D/g, '').length !== 6}>
                {busy ? <Loader2 size={14} className="spin" /> : <Check size={14} />}
                {busy ? 'Verifying…' : 'Verify email'}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={sendCode} disabled={sending || cooldown > 0}>
                {sending ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                {cooldown > 0 ? `${cooldown}s` : 'Resend'}
              </button>
            </div>
          </form>
        )}
        {error && !info ? <InlineError>{error}</InlineError> : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Account erase modal                                                 */
/* ------------------------------------------------------------------ */

function EraseModal({ open, onClose, onErased }) {
  const { user, notify } = useApp();
  const [password, setPassword] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPassword('');
    setConfirmText('');
    setShowPw(false);
    setError('');
    setBusy(false);
  }, [open]);

  const canSubmit = password.length > 0 && confirmText.trim().toUpperCase() === 'DELETE' && !busy;

  const submit = async (e) => {
    e?.preventDefault?.();
    if (busy) return;
    if (!password) {
      setError('Enter your current password to confirm.');
      return;
    }
    if (confirmText.trim().toUpperCase() !== 'DELETE') {
      setError('Type DELETE (in capitals) to confirm.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      await api.delete('/account', { password, confirm: confirmText.trim() });
      notify('Your account and all workspace data were erased.', 'success');
      onErased?.();
    } catch (err) {
      setError(err?.message || 'Could not erase the account.');
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={busy ? () => {} : onClose}
      title="Erase your account?"
      subtitle="This is permanent. There is no backup and no undo."
      size="md"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Keep my account
          </button>
          <button type="submit" form="erase-account-form" className="btn btn-danger" disabled={!canSubmit}>
            {busy ? <Loader2 size={15} className="spin" /> : <Trash2 size={15} />}
            {busy ? 'Erasing…' : 'Erase everything'}
          </button>
        </>
      }
    >
      <form id="erase-account-form" className="erase-form" onSubmit={submit} noValidate>
        <div className="erase-warning">
          <AlertTriangle size={18} />
          <div>
            <strong>Everything owned by {user?.email} will be deleted</strong>
            <p>Conversations, messages, artifacts, memories, uploads, automations and your profile. This cannot be recovered.</p>
          </div>
        </div>
        <InlineError>{error}</InlineError>
        <label className="field">
          <span>Current password</span>
          <div className="auth-input-wrap">
            <input
              className="input"
              type={showPw ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              autoComplete="current-password"
              data-autofocus
            />
            <button type="button" className="auth-eye" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? 'Hide password' : 'Show password'} tabIndex={-1}>
              {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </label>
        <label className="field">
          <span>
            Type <strong className="erase-keyword">DELETE</strong> to confirm
          </span>
          <input
            className="input"
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder="DELETE"
            autoComplete="off"
            spellCheck={false}
            maxLength={12}
          />
        </label>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export default function Settings() {
  const { user, setUser, logout, notify, meta, loadMeta } = useApp();
  const bridge = useBridge(true);
  const navigate = useNavigate();

  const [activeSection, setActiveSection] = useState('profile');
  const mainRef = useRef(null);

  // Profile
  const [profile, setProfile] = useState({ name: user?.name || '', avatarColor: user?.avatarColor || '#bf9274' });
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [profileSaved, setProfileSaved] = useState(false);

  // Preferences
  const [prefs, setPrefs] = useState(() => prefsFromUser(user));
  const [prefsBusy, setPrefsBusy] = useState(false);
  const [prefsError, setPrefsError] = useState('');
  const [prefsSaved, setPrefsSaved] = useState(false);
  const [chosenMode, setChosenMode] = useState(''); // shown until the next status check confirms it
  const computerMode = chosenMode || bridge?.mode;

  // Password
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [showPw, setShowPw] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState('');
  const [pwDone, setPwDone] = useState(false);

  // Workspace status
  const [status, setStatus] = useState(null);
  const [statusError, setStatusError] = useState('');
  const [statusBusy, setStatusBusy] = useState(false);

  // Data
  const [exporting, setExporting] = useState(false);
  const [eraseOpen, setEraseOpen] = useState(false);

  useEffect(() => {
    setProfile({ name: user?.name || '', avatarColor: user?.avatarColor || '#bf9274' });
    setPrefs(prefsFromUser(user));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const savedPrefs = useMemo(() => prefsFromUser(user), [user]);
  const profileDirty = profile.name.trim() !== (user?.name || '') || profile.avatarColor !== (user?.avatarColor || '#bf9274');
  const prefsDirty = JSON.stringify(prefs) !== JSON.stringify(savedPrefs);

  const loadStatus = useCallback(async () => {
    setStatusBusy(true);
    setStatusError('');
    try {
      const data = await api.get('/meta/status');
      setStatus(data);
    } catch (err) {
      setStatusError(err?.message || 'Could not load workspace status.');
    } finally {
      setStatusBusy(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
    loadMeta?.();
  }, [loadStatus, loadMeta]);

  useEffect(() => {
    document.title = 'Settings · BolBhai';
  }, []);

  // Back from OpenRouter's sign-in page.
  const [search, setSearch] = useSearchParams();
  const openRouterResult = search.get('openrouter');
  useEffect(() => {
    if (!openRouterResult) return;
    if (openRouterResult === 'connected') notify('OpenRouter is connected. Auto now uses its free models too.', 'success');
    else notify('OpenRouter could not be connected. Please try again.', 'error');
    setSearch({}, { replace: true });
    document.getElementById('preferences')?.scrollIntoView({ block: 'start' });
  }, [openRouterResult, notify, setSearch]);

  // Highlight the section currently in view.
  useEffect(() => {
    const root = mainRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return undefined;
    const sections = Array.from(root.querySelectorAll('section[id]'));
    if (!sections.length) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]?.target?.id) setActiveSection(visible[0].target.id);
      },
      { rootMargin: '-15% 0px -65% 0px', threshold: [0.05, 0.25, 0.5] },
    );
    sections.forEach((s) => observer.observe(s));
    return () => observer.disconnect();
  }, []);

  const jumpTo = (id) => {
    setActiveSection(id);
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (!user) return null;

  const modes = meta?.modes?.length ? [...meta.modes].sort((a, b) => MODE_ORDER.indexOf(a.id) - MODE_ORDER.indexOf(b.id)) : MODE_ORDER.map((id) => ({ id, ...MODE_META[id] }));
  const models = meta?.models || [];
  const freeModels = models.filter((m) => m.provider !== 'own');
  const openRouter = user.openRouter || meta?.openRouterShared;
  const providers = (meta?.providers || []).map((p) =>
    p.id === 'openrouter' && user.openRouter ? { ...p, configured: true, detail: 'Your own free account is connected' } : p,
  );

  /* ---------------------------- handlers ---------------------------- */

  const chooseComputer = async (mode) => {
    if (mode === computerMode) return;
    setChosenMode(mode);
    try {
      await api.patch('/account/prefs', { computerMode: mode });
    } catch (err) {
      setChosenMode('');
      notify(err?.message || 'Could not change the computer.', 'error');
    }
  };

  const saveProfile = async (e) => {
    e.preventDefault();
    if (profileBusy) return;
    const name = profile.name.trim();
    if (name.length < 2) {
      setProfileError('Please enter your name (at least 2 characters).');
      return;
    }
    if (!/^#[0-9a-fA-F]{6}$/.test(profile.avatarColor)) {
      setProfileError('Pick a valid avatar colour.');
      return;
    }
    setProfileError('');
    setProfileBusy(true);
    setProfileSaved(false);
    try {
      const data = await api.patch('/account/profile', { name, avatarColor: profile.avatarColor });
      setUser(data.user);
      setProfileSaved(true);
      notify('Profile updated.', 'success');
      setTimeout(() => setProfileSaved(false), 2600);
    } catch (err) {
      setProfileError(err?.message || 'Could not save your profile.');
    } finally {
      setProfileBusy(false);
    }
  };

  const savePrefs = async (e) => {
    e?.preventDefault?.();
    if (prefsBusy) return;
    if (!prefsDirty) return;
    setPrefsError('');
    setPrefsBusy(true);
    setPrefsSaved(false);
    try {
      const data = await api.patch('/account/prefs', prefs);
      setUser(data.user);
      setPrefsSaved(true);
      notify('Preferences saved.', 'success');
      setTimeout(() => setPrefsSaved(false), 2600);
    } catch (err) {
      setPrefsError(err?.message || 'Could not save preferences.');
    } finally {
      setPrefsBusy(false);
    }
  };

  const resetPrefs = () => {
    setPrefs(savedPrefs);
    setPrefsError('');
  };

  const changePassword = async (e) => {
    e.preventDefault();
    if (pwBusy) return;
    setPwError('');
    setPwDone(false);
    if (!pw.current) {
      setPwError('Enter your current password.');
      return;
    }
    const problem = passwordProblem(pw.next);
    if (problem) {
      setPwError(problem);
      return;
    }
    if (pw.next === pw.current) {
      setPwError('Choose a password different from your current one.');
      return;
    }
    if (pw.next !== pw.confirm) {
      setPwError('The two new passwords do not match.');
      return;
    }
    setPwBusy(true);
    try {
      await api.post('/account/password', { currentPassword: pw.current, newPassword: pw.next });
      setPw({ current: '', next: '', confirm: '' });
      setPwDone(true);
      notify('Password updated.', 'success');
    } catch (err) {
      setPwError(err?.message || 'Could not update your password.');
    } finally {
      setPwBusy(false);
    }
  };

  const exportData = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const data = await api.get('/account/export');
      const filename = `bolbhai-export-${new Date().toISOString().slice(0, 10)}.json`;
      downloadBlob(filename, JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
      notify('Workspace export downloaded.', 'success');
    } catch (err) {
      notify(err?.message || 'Could not export your data.', 'error');
    } finally {
      setExporting(false);
    }
  };

  const onErased = async () => {
    setEraseOpen(false);
    await logout();
    navigate('/', { replace: true });
  };

  const dbOk = Boolean(status?.db);
  const aiOk = Boolean(status?.providerConfigured) || providers.some((p) => p.configured);
  const memberSince = user.createdAt ? formatDateTime(user.createdAt) : '—';

  return (
    <div className="page settings-page">
      <div className="page-inner">
        <header className="page-head">
          <Orrery shape="gyro" className="orrery-page" />
          <div className="page-head-copy">
            <span className="section-kicker">Account & workspace</span>
            <h1 className="page-title">Settings</h1>
            <p className="page-sub">Tune how <BrandName /> works for you, verify your email, manage your password and control your data.</p>
          </div>
          <div className="page-head-actions">
            <span className="settings-head-user">
              <span className="avatar avatar-sm" style={{ background: user.avatarColor || '#bf9274' }}>
                {initials(user.name)}
              </span>
              <span>
                <strong>{user.name}</strong>
                <em>{user.email}</em>
              </span>
            </span>
          </div>
        </header>

        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Settings sections">
            <div className="settings-nav-list">
              {SECTION_LINKS.map((s) => {
                const Icon = s.icon;
                return (
                  <button
                    key={s.id}
                    type="button"
                    className={cn('settings-nav-item', activeSection === s.id && 'is-active')}
                    onClick={() => jumpTo(s.id)}
                  >
                    <Icon size={15} />
                    <span>{s.label}</span>
                  </button>
                );
              })}
            </div>
            <div className="settings-nav-card">
              <span className="settings-nav-card-label">Signed in as</span>
              <strong>{user.name}</strong>
              <span>{user.email}</span>
              <div className="settings-nav-badges">
                <span className={cn('pill', user.emailVerified ? 'pill-success' : 'pill-warn')}>
                  {user.emailVerified ? <ShieldCheck size={11} /> : <Mail size={11} />}
                  {user.emailVerified ? 'Email verified' : 'Verify email'}
                </span>
              </div>
              <small>Member since {memberSince}</small>
            </div>
          </nav>

          <div className="settings-main" ref={mainRef}>
            {/* ------------------------------ Profile ------------------------------ */}
            <section id="profile" className="settings-card">
              <div className="settings-card-head">
                <span className="settings-card-icon amber">
                  <User size={18} />
                </span>
                <div>
                  <h2>Profile & email</h2>
                  <p>Your name, avatar colour and the email tied to your workspace.</p>
                </div>
              </div>
              <div className="settings-card-body">
                <form className="profile-form" onSubmit={saveProfile} noValidate>
                  <div className="profile-avatar-row">
                    <span className="profile-avatar-preview" style={{ background: profile.avatarColor }}>
                      {initials(profile.name || 'B')}
                    </span>
                    <div className="profile-avatar-picker">
                      <span className="profile-avatar-label">
                        <Palette size={13} /> Avatar colour
                      </span>
                      <div className="color-swatches">
                        {AVATAR_COLORS.map((c) => (
                          <button
                            key={c}
                            type="button"
                            className={cn('color-swatch', profile.avatarColor.toLowerCase() === c.toLowerCase() && 'is-active')}
                            style={{ background: c }}
                            onClick={() => setProfile((p) => ({ ...p, avatarColor: c }))}
                            aria-label={`Use avatar colour ${c}`}
                            aria-pressed={profile.avatarColor.toLowerCase() === c.toLowerCase()}
                          >
                            {profile.avatarColor.toLowerCase() === c.toLowerCase() ? <Check size={13} /> : null}
                          </button>
                        ))}
                        <label className="color-swatch color-swatch-custom" title="Custom colour">
                          <input
                            type="color"
                            value={/^#[0-9a-fA-F]{6}$/.test(profile.avatarColor) ? profile.avatarColor : '#bf9274'}
                            onChange={(e) => setProfile((p) => ({ ...p, avatarColor: e.target.value }))}
                            aria-label="Custom avatar colour"
                          />
                          <span>+</span>
                        </label>
                      </div>
                    </div>
                  </div>

                  <div className="form-row">
                    <label className="field field-wide">
                      <span>Display name</span>
                      <input
                        className="input"
                        value={profile.name}
                        onChange={(e) => setProfile((p) => ({ ...p, name: e.target.value }))}
                        placeholder="Your name"
                        maxLength={60}
                        autoComplete="name"
                      />
                    </label>
                    <label className="field field-wide">
                      <span>Email address</span>
                      <input className="input" value={user.email} readOnly disabled aria-label="Email address (read-only)" />
                      <em className="field-hint">Email is your sign-in ID and cannot be changed here.</em>
                    </label>
                  </div>

                  <InlineError>{profileError}</InlineError>
                  <div className="settings-save-row">
                    <button type="submit" className="btn btn-primary" disabled={profileBusy || !profileDirty}>
                      {profileBusy ? <Loader2 size={15} className="spin" /> : <Check size={15} />}
                      {profileBusy ? 'Saving…' : 'Save profile'}
                    </button>
                    {profileDirty ? (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => {
                          setProfile({ name: user.name, avatarColor: user.avatarColor || '#bf9274' });
                          setProfileError('');
                        }}
                        disabled={profileBusy}
                      >
                        Discard
                      </button>
                    ) : null}
                    {profileSaved ? (
                      <span className="saved-flag">
                        <CheckCircle2 size={14} /> Saved
                      </span>
                    ) : !profileDirty && !profileBusy ? (
                      <span className="saved-muted">You’re all set.</span>
                    ) : null}
                  </div>
                </form>

                <EmailVerification user={user} setUser={setUser} notify={notify} />
              </div>
            </section>

            {/* ---------------------------- Preferences ---------------------------- */}
            <section id="preferences" className="settings-card">
              <div className="settings-card-head">
                <span className="settings-card-icon mint">
                  <SlidersHorizontal size={18} />
                </span>
                <div>
                  <h2>Preferences</h2>
                  <p>Defaults for new chats, voice, screen context and memory. Saved to your account.</p>
                </div>
              </div>
              <div className="settings-card-body">
                <form className="prefs-form" onSubmit={savePrefs} noValidate>
                  <div className="pref-block">
                    <div className="pref-block-head">
                      <strong>Default mode</strong>
                      <span>New conversations start in this mode.</span>
                    </div>
                    <div className="mode-cards">
                      {modes.map((m) => {
                        const mm = MODE_META[m.id] || MODE_META.agent;
                        const Icon = MODE_META[m.id]?.icon || Layers;
                        const active = prefs.defaultMode === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            className={cn('mode-card', `tint-${mm.tint}`, active && 'is-active')}
                            onClick={() => setPrefs((p) => ({ ...p, defaultMode: m.id }))}
                            aria-pressed={active}
                          >
                            <span className="mode-card-icon">
                              <Icon size={17} />
                            </span>
                            <strong>{m.name || mm.label}</strong>
                            <em>{m.tagline || mm.blurb}</em>
                            {active ? (
                              <span className="mode-card-check">
                                <Check size={12} />
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="pref-block">
                    <div className="pref-block-head">
                      <strong>Default model and effort</strong>
                      <span>New chats start with these. You can change both at the top of any chat.</span>
                    </div>
                    <div className="pref-model-row">
                      <select
                        className="input pref-model-select"
                        value={prefs.defaultModel}
                        onChange={(e) => setPrefs((p) => ({ ...p, defaultModel: e.target.value }))}
                        aria-label="Default model"
                      >
                        <option value="">Auto — let BolBhai pick (recommended)</option>
                        {[...new Set(models.map((m) => m.providerName))].map((name) => (
                          <optgroup key={name} label={name === 'OpenRouter' && !openRouter ? 'OpenRouter (connect it below)' : name}>
                            {models
                              .filter((m) => m.providerName === name)
                              .map((m) => (
                                <option key={m.id} value={m.id} disabled={m.provider === 'openrouter' && !openRouter}>
                                  {m.name}
                                  {m.level ? ` · ${LEVELS[m.level]}` : ''}
                                </option>
                              ))}
                          </optgroup>
                        ))}
                        {(bridge?.engines || []).map((engine) => (
                          <optgroup key={engine.id} label={`${engine.name} on your PC (Chat only)`}>
                            {engine.models.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name}
                                {m.free ? ' · Free' : ''}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                        {isPcModel(prefs.defaultModel) && !bridge?.engines ? (
                          <option value={prefs.defaultModel}>{modelName(prefs.defaultModel, meta)} · your PC is offline</option>
                        ) : null}
                      </select>
                      <select
                        className="input pref-effort-select"
                        value={prefs.effort}
                        onChange={(e) => setPrefs((p) => ({ ...p, effort: e.target.value }))}
                        aria-label="Default effort"
                      >
                        {EFFORTS.map((e) => (
                          <option key={e.id} value={e.id}>
                            Effort: {e.label}
                          </option>
                        ))}
                      </select>
                      <span className="pref-model-note">
                        <Cpu size={13} />
                        {new Set(freeModels.map((m) => m.name)).size} free models, all released in the last 3 months{models.length > freeModels.length ? `, and ${models.length - freeModels.length} of your own` : ''}
                      </span>
                    </div>
                    <OpenRouterAccount />
                  </div>
                  <OwnAi />

                  {bridge?.cloud?.available ? (
                    <div className="pref-block">
                      <div className="pref-block-head">
                        <strong>Computer for {withBrand('BolBhai')}</strong>
                        <span>Applies at once, on all your devices.</span>
                      </div>
                      <div className="pref-toggle-row pref-computer-row">
                        <span className="pref-toggle-icon tint-cyan">
                          <Laptop size={17} />
                        </span>
                        <div className="pref-toggle-copy">
                          <strong>{computerMode === 'cloud' ? 'Cloud computer' : 'My own computers'}</strong>
                          <span>
                            {computerMode === 'cloud'
                              ? 'A private computer in the cloud. Nothing to install, and every device you sign in on sees the same one.'
                              : `Your own devices, connected with the bridge: ${bridge.devices.length || 'none'} so far. The one marked "In use" is used, unless you name another one.`}{' '}
                            <Link to="/karjak" state={{ stage: 'desktop' }}>
                              Open My Computer
                            </Link>
                          </span>
                        </div>
                        <div className="segmented" role="group" aria-label="Computer for the assistant">
                          {['cloud', 'physical'].map((mode) => (
                            <button
                              key={mode}
                              type="button"
                              className={cn('segmented-btn', computerMode === mode && 'is-active')}
                              aria-pressed={computerMode === mode}
                              onClick={() => chooseComputer(mode)}
                            >
                              {mode === 'cloud' ? 'Cloud' : 'My own'}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : null}

                  <div className="pref-block">
                    <div className="pref-block-head">
                      <strong>Assistant behaviour</strong>
                      <span>These switches apply immediately to every new message.</span>
                    </div>
                    <div className="pref-toggle-list">
                      <ToggleRow
                        icon={Brain}
                        tint="violet"
                        title="Memory"
                        description={withBrand('Let BolBhai remember durable facts and preferences across chats. Existing memories stay manageable in the Library.')}
                        checked={prefs.memoryEnabled}
                        onChange={(v) => setPrefs((p) => ({ ...p, memoryEnabled: v }))}
                      />
                      <ToggleRow
                        icon={Volume2}
                        tint="blue"
                        title="Voice output"
                        description="Show a Listen button on answers so you can hear them read aloud. You can still press Listen on any message."
                        checked={prefs.voiceOutput}
                        onChange={(v) => setPrefs((p) => ({ ...p, voiceOutput: v }))}
                      />
                      <div className="pref-toggle-row">
                        <span className="pref-toggle-icon tint-cyan">
                          <AudioLines size={17} />
                        </span>
                        <div className="pref-toggle-copy">
                          <strong>Voice of the assistant</strong>
                          <span>Used in live voice calls and when answers are read aloud.</span>
                        </div>
                        <div className="segmented" role="group" aria-label="Voice of the assistant">
                          {['female', 'male'].map((voice) => (
                            <button
                              key={voice}
                              type="button"
                              className={cn('segmented-btn', prefs.voice === voice && 'is-active')}
                              aria-pressed={prefs.voice === voice}
                              onClick={() => setPrefs((p) => ({ ...p, voice }))}
                            >
                              {voice === 'female' ? 'Female' : 'Male'}
                            </button>
                          ))}
                        </div>
                      </div>
                      <ToggleRow
                        icon={MonitorUp}
                        tint="amber"
                        title="Screen context"
                        description={withBrand('Let BolBhai use a shared screen frame when you attach one, so it can see what you see.')}
                        checked={prefs.autoScreenContext}
                        onChange={(v) => setPrefs((p) => ({ ...p, autoScreenContext: v }))}
                      />
                      <ToggleRow
                        icon={ShieldCheck}
                        tint="mint"
                        title="Human-in-the-Loop Safety Guard"
                        description="Pause sensitive actions (emails, deletions, sensitive cursor clicks) and show an on-screen Approve/Reject pill."
                        checked={prefs.guardMode}
                        onChange={(v) => setPrefs((p) => ({ ...p, guardMode: v }))}
                      />
                      <div className="pref-toggle-row pref-computer-row">
                        <span className="pref-toggle-icon tint-cyan">
                          <Gauge size={17} />
                        </span>
                        <div className="pref-toggle-copy">
                          <strong>Speed on your computer</strong>
                          <span>How fast {withBrand('BolBhai')} moves the mouse and types. Careful is the easiest to follow.</span>
                        </div>
                        <div className="segmented" role="group" aria-label="Speed on your computer">
                          {['careful', 'balanced', 'fast'].map((speed) => (
                            <button
                              key={speed}
                              type="button"
                              className={cn('segmented-btn', prefs.actionSpeed === speed && 'is-active')}
                              aria-pressed={prefs.actionSpeed === speed}
                              onClick={() => setPrefs((p) => ({ ...p, actionSpeed: speed }))}
                            >
                              {speed[0].toUpperCase() + speed.slice(1)}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="pref-block">
                    <label className="pref-block-head" htmlFor="pref-instructions">
                      <strong>Your own instructions</strong>
                      <span>{withBrand('BolBhai')} follows them in every chat, voice talk and task. For example: “Call me Asha, answer in Hindi and always use Chrome.”</span>
                    </label>
                    <textarea
                      id="pref-instructions"
                      className="input"
                      rows={4}
                      maxLength={1500}
                      value={prefs.instructions}
                      onChange={(e) => setPrefs((p) => ({ ...p, instructions: e.target.value }))}
                      placeholder="How should it work for you?"
                    />
                  </div>

                  <InlineError>{prefsError}</InlineError>
                  <div className="settings-save-row">
                    <button type="submit" className="btn btn-primary" disabled={prefsBusy || !prefsDirty}>
                      {prefsBusy ? <Loader2 size={15} className="spin" /> : <Check size={15} />}
                      {prefsBusy ? 'Saving…' : 'Save preferences'}
                    </button>
                    {prefsDirty ? (
                      <button type="button" className="btn btn-ghost" onClick={resetPrefs} disabled={prefsBusy}>
                        Reset changes
                      </button>
                    ) : null}
                    {prefsSaved ? (
                      <span className="saved-flag">
                        <CheckCircle2 size={14} /> Saved
                      </span>
                    ) : prefsDirty ? (
                      <span className="saved-muted">Unsaved changes</span>
                    ) : (
                      <span className="saved-muted">Synced with your account.</span>
                    )}
                  </div>
                </form>
              </div>
            </section>

            {/* ------------------------------ Security ----------------------------- */}
            <section id="security" className="settings-card">
              <div className="settings-card-head">
                <span className="settings-card-icon blue">
                  <KeyRound size={18} />
                </span>
                <div>
                  <h2>Password</h2>
                  <p>Change the password you use to sign in. Use at least 8 characters with a letter and a number.</p>
                </div>
              </div>
              <div className="settings-card-body">
                <form className="password-form" onSubmit={changePassword} noValidate>
                  <label className="field">
                    <span>Current password</span>
                    <div className="auth-input-wrap">
                      <input
                        className="input"
                        type={showPw ? 'text' : 'password'}
                        value={pw.current}
                        onChange={(e) => setPw((p) => ({ ...p, current: e.target.value }))}
                        placeholder="Your current password"
                        autoComplete="current-password"
                      />
                      <button type="button" className="auth-eye" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? 'Hide passwords' : 'Show passwords'} tabIndex={-1}>
                        {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                  </label>
                  <div className="form-row">
                    <label className="field field-wide">
                      <span>New password</span>
                      <input
                        className="input"
                        type={showPw ? 'text' : 'password'}
                        value={pw.next}
                        onChange={(e) => setPw((p) => ({ ...p, next: e.target.value }))}
                        placeholder="At least 8 characters"
                        autoComplete="new-password"
                      />
                    </label>
                    <label className="field field-wide">
                      <span>Confirm new password</span>
                      <input
                        className="input"
                        type={showPw ? 'text' : 'password'}
                        value={pw.confirm}
                        onChange={(e) => setPw((p) => ({ ...p, confirm: e.target.value }))}
                        placeholder="Repeat the new password"
                        autoComplete="new-password"
                      />
                    </label>
                  </div>
                  <InlineError>{pwError}</InlineError>
                  {pwDone ? (
                    <InlineNotice tone="success">Password updated. Use your new password the next time you sign in.</InlineNotice>
                  ) : null}
                  <div className="settings-save-row">
                    <button type="submit" className="btn btn-primary" disabled={pwBusy || !pw.current || !pw.next || !pw.confirm}>
                      {pwBusy ? <Loader2 size={15} className="spin" /> : <KeyRound size={15} />}
                      {pwBusy ? 'Updating…' : 'Update password'}
                    </button>
                    {pw.current || pw.next || pw.confirm ? (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => {
                          setPw({ current: '', next: '', confirm: '' });
                          setPwError('');
                        }}
                        disabled={pwBusy}
                      >
                        Clear
                      </button>
                    ) : null}
                  </div>
                </form>
              </div>
            </section>

            {/* ------------------------------ Workspace ---------------------------- */}
            <section id="workspace" className="settings-card">
              <div className="settings-card-head">
                <span className="settings-card-icon violet">
                  <Cpu size={18} />
                </span>
                <div>
                  <h2>Workspace status</h2>
                  <p>Live health of the services powering your workspace.</p>
                </div>
                <button type="button" className="icon-btn settings-card-refresh" onClick={() => { loadStatus(); loadMeta?.(); }} title="Refresh status" aria-label="Refresh status" disabled={statusBusy}>
                  <RefreshCw size={15} className={statusBusy ? 'spin' : ''} />
                </button>
              </div>
              <div className="settings-card-body">
                <InlineError>{statusError}</InlineError>
                {!status && !statusError ? (
                  <div className="status-loading">
                    <Loader2 size={16} className="spin" /> Checking services…
                  </div>
                ) : null}

                <div className="status-grid">
                  <div className={cn('status-tile', status ? (aiOk ? 'is-ok' : 'is-bad') : '')}>
                    <span className="status-tile-icon">
                      <Sparkles size={17} />
                    </span>
                    <div className="status-tile-copy">
                      <span className="status-tile-label">AI provider</span>
                      <strong>{status ? (aiOk ? 'Connected' : 'Not configured') : '—'}</strong>
                      <em>{providers.find((p) => p.configured)?.detail || (aiOk ? 'Ready to run agents' : 'No free model can be asked right now')}</em>
                    </div>
                    <span className="status-dot" />
                  </div>
                  <div className={cn('status-tile', status ? (dbOk ? 'is-ok' : 'is-bad') : '')}>
                    <span className="status-tile-icon">
                      <Database size={17} />
                    </span>
                    <div className="status-tile-copy">
                      <span className="status-tile-label">Database</span>
                      <strong>{status ? (dbOk ? 'Connected' : 'Disconnected') : '—'}</strong>
                      <em>{dbOk ? 'Your workspace is being saved' : 'Check the database connection'}</em>
                    </div>
                    <span className="status-dot" />
                  </div>
                  <div className={cn('status-tile', status ? (status.mailConfigured ? 'is-ok' : 'is-warn') : '')}>
                    <span className="status-tile-icon">
                      <Mail size={17} />
                    </span>
                    <div className="status-tile-copy">
                      <span className="status-tile-label">Email delivery</span>
                      <strong>{status ? (status.mailConfigured ? 'Active' : 'Not configured') : '—'}</strong>
                      <em>{status?.mailConfigured ? 'Verification codes and digests are emailed' : 'Codes are shown in-app for development'}</em>
                    </div>
                    <span className="status-dot" />
                  </div>
                  <div className={cn('status-tile', status ? 'is-ok' : '')}>
                    <span className="status-tile-icon">
                      <HardDrive size={17} />
                    </span>
                    <div className="status-tile-copy">
                      <span className="status-tile-label">Application</span>
                      <strong>v{status?.version || meta?.version || '1.0.0'}</strong>
                      <em>{status?.time ? `Checked ${formatDateTime(status.time)}` : 'Workspace server'}</em>
                    </div>
                    <span className="status-dot" />
                  </div>
                </div>

                <div className="provider-list">
                  <div className="provider-list-head">
                    <strong>Providers & models</strong>
                    <span>{providers.length} provider{providers.length === 1 ? '' : 's'} · {freeModels.length} free models</span>
                  </div>
                  {providers.length === 0 ? (
                    <p className="provider-empty">No provider metadata available yet. Try refreshing.</p>
                  ) : (
                    providers.map((p) => (
                      <div key={p.id} className="provider-row">
                        <span className={cn('provider-dot', p.configured ? 'is-ok' : 'is-bad')} />
                        <div className="provider-row-copy">
                          <strong>{p.name}</strong>
                          <span>{p.detail}</span>
                        </div>
                        <span className={cn('pill', p.configured ? 'pill-success' : 'pill-warn')}>{p.configured ? 'Configured' : 'Setup needed'}</span>
                      </div>
                    ))
                  )}
                  {freeModels.length ? (
                    <div className="model-chips">
                      {freeModels.map((m) => (
                        <span key={m.id} className="model-chip" title={m.description || m.id}>
                          <Cpu size={12} />
                          <span>
                            <strong>{m.name}</strong>
                            <em>{LEVELS[m.level] || 'New'}</em>
                          </span>
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            </section>

            {/* -------------------------------- Data ------------------------------- */}
            <section id="data" className="settings-card">
              <div className="settings-card-head">
                <span className="settings-card-icon cyan">
                  <Database size={18} />
                </span>
                <div>
                  <h2>Data & privacy</h2>
                  <p>Download a complete copy of your workspace, or erase your account for good.</p>
                </div>
              </div>
              <div className="settings-card-body">
                <div className="data-row">
                  <span className="data-row-icon mint">
                    <Download size={18} />
                  </span>
                  <div className="data-row-copy">
                    <strong>Export workspace data</strong>
                    <span>One JSON file with your profile, conversations, messages, artifacts, memories, automations and run history.</span>
                  </div>
                  <button type="button" className="btn btn-outline" onClick={exportData} disabled={exporting}>
                    {exporting ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
                    {exporting ? 'Preparing…' : 'Download export'}
                  </button>
                </div>

                <div className="data-row data-row-danger">
                  <span className="data-row-icon red">
                    <Trash2 size={18} />
                  </span>
                  <div className="data-row-copy">
                    <strong>Erase account & all data</strong>
                    <span>Permanently deletes your account, conversations, artifacts, memories, uploads and automations. This cannot be undone.</span>
                  </div>
                  <button type="button" className="btn btn-danger-outline" onClick={() => setEraseOpen(true)}>
                    <Trash2 size={15} />
                    Erase account
                  </button>
                </div>

                <p className="settings-fineprint">
                  <Info size={13} />
                  <span>
                    Artifacts and memories created by <BrandName /> belong to you. Exporting before erasing is the only way to keep a copy.
                  </span>
                </p>
              </div>
            </section>
          </div>
        </div>
      </div>

      <EraseModal open={eraseOpen} onClose={() => setEraseOpen(false)} onErased={onErased} />
    </div>
  );
}
