import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  Briefcase,
  CalendarClock,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Globe,
  History,
  Info,
  Layers,
  Loader2,
  Mail,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  Sparkles,
  Sun,
  Timer,
  Trash2,
  TrendingUp,
  XCircle,
  Zap,
} from 'lucide-react';
import Modal from '../components/Modal.jsx';
import ConfirmDialog from '../components/ConfirmDialog.jsx';
import { BrandName, withBrand } from '../components/Logo.jsx';
import Orrery from '../components/Orrery.jsx';
import WordSuggest from '../components/WordSuggest.jsx';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';
import { cn, formatDateTime, formatDuration, formatNumber, isoToZonedInputs, localTimezone, timeAgo, timezoneList, zonedWallToIso } from '../lib/utils.js';

const TYPE_OPTIONS = [
  { id: 'once', label: 'Once', icon: CalendarDays, hint: 'A specific date & time' },
  { id: 'daily', label: 'Daily', icon: Sun, hint: 'Every day' },
  { id: 'weekdays', label: 'Weekdays', icon: Briefcase, hint: 'Mon to Fri' },
  { id: 'weekly', label: 'Weekly', icon: Repeat, hint: 'One day a week' },
  { id: 'hourly', label: 'Hourly', icon: Timer, hint: 'Every hour' },
];

const TYPE_META = Object.fromEntries(TYPE_OPTIONS.map((t) => [t.id, t]));
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MODE_LABEL = { chat: 'Chat', agent: 'Agent', research: 'Research', create: 'Create' };
const MODE_FALLBACK = [
  { id: 'agent', name: 'Agent', description: 'Full autonomous toolkit' },
  { id: 'research', name: 'Research', description: 'Deep, cited reports' },
  { id: 'create', name: 'Create', description: 'Apps, dashboards & docs' },
  { id: 'chat', name: 'Chat', description: 'Fast, focused answers' },
];

const TEMPLATES = [
  {
    id: 'brief',
    title: 'Weekday AI & markets brief',
    blurb: 'Every weekday at 8:00 AM — top AI and Indian market moves with sources.',
    icon: TrendingUp,
    tint: 'mint',
    template: {
      title: 'Weekday AI & markets brief',
      prompt:
        'Research the top 5 developments in AI and the Indian stock market today. For each one, explain what happened, why it matters and cite a source link. Finish with a short watchlist for the day and keep the brief crisp and scannable.',
      type: 'weekdays',
      time: '08:00',
      mode: 'research',
    },
  },
  {
    id: 'competitor',
    title: 'Weekly competitor digest',
    blurb: 'Every Monday at 9:00 AM — launches, pricing and positioning shifts.',
    icon: Repeat,
    tint: 'blue',
    template: {
      title: 'Weekly competitor digest',
      prompt:
        'Research the top three players in the Indian quick-commerce market — Blinkit, Zepto and Swiggy Instamart. Summarize product launches, pricing changes, expansion news and positioning shifts from the last 7 days, cite sources, and save the digest as a Markdown artifact in my Library.',
      type: 'weekly',
      weekday: 1,
      time: '09:00',
      mode: 'research',
    },
  },
  {
    id: 'planner',
    title: 'Morning priority planner',
    blurb: 'Every day at 7:30 AM — a focused plan for your top three priorities.',
    icon: Sun,
    tint: 'amber',
    template: {
      title: 'Morning priority planner',
      prompt:
        'Plan my day. Using my saved memories and preferences, list my top three priorities, suggest a realistic time-blocked schedule for a 9-to-6 workday, and flag anything I should delegate or drop today.',
      type: 'daily',
      time: '07:30',
      mode: 'agent',
    },
  },
  {
    id: 'sprint',
    title: 'One-time research sprint',
    blurb: 'Runs once in two hours — a deep, cited report filed to your chats.',
    icon: Timer,
    tint: 'violet',
    template: {
      title: 'One-time research sprint',
      prompt:
        'Research the current state of the commercial space station market. Compare the leading companies, timelines, funding and key risks, cite primary sources, and save a board-ready Markdown brief as an artifact in my Library.',
      type: 'once',
      offsetHours: 2,
      mode: 'research',
    },
  },
];

/* ------------------------------------------------------------------ */
/* Time helpers                                                        */
/* ------------------------------------------------------------------ */

function timezoneOptions(current) {
  const list = ['UTC', localTimezone(), ...timezoneList()];
  if (current) list.push(current);
  return Array.from(new Set(list.filter(Boolean)));
}

function untilLabel(input) {
  if (!input) return '—';
  const diff = new Date(input).getTime() - Date.now();
  if (!Number.isFinite(diff)) return '—';
  if (diff <= 0) return 'due now';
  const min = Math.round(diff / 60000);
  if (min < 1) return 'in under a minute';
  if (min < 60) return `in ${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `in ${hr}h${min % 60 ? ` ${min % 60}m` : ''}`;
  const d = Math.floor(hr / 24);
  return `in ${d}d${hr % 24 ? ` ${hr % 24}h` : ''}`;
}

function buildInitial(editing, template) {
  const tz = editing?.timezone || localTimezone();
  if (editing) {
    const once = editing.type === 'once' ? isoToZonedInputs(editing.runAt, tz) : { date: '', time: '09:00' };
    return {
      title: editing.title || '',
      prompt: editing.prompt || '',
      type: editing.type || 'daily',
      time: editing.time || '09:00',
      weekday: Number.isInteger(editing.weekday) ? editing.weekday : 1,
      timezone: tz,
      runDate: once.date,
      runTime: once.time,
      mode: editing.mode || 'agent',
      model: editing.model || '',
      notifyEmail: Boolean(editing.notifyEmail),
      enabled: Boolean(editing.enabled),
    };
  }
  const t = template || {};
  const type = t.type || 'daily';
  const soon = isoToZonedInputs(new Date(Date.now() + (t.offsetHours || 2) * 3600 * 1000).toISOString(), tz);
  return {
    title: t.title || '',
    prompt: t.prompt || '',
    type,
    time: t.time || '08:00',
    weekday: Number.isInteger(t.weekday) ? t.weekday : 1,
    timezone: tz,
    runDate: type === 'once' ? soon.date : '',
    runTime: soon.time,
    mode: t.mode || 'agent',
    model: '',
    notifyEmail: false,
    enabled: true,
  };
}

/* ------------------------------------------------------------------ */
/* New / edit automation modal                                         */
/* ------------------------------------------------------------------ */

function AutomationModal({ editing, template, meta, mailConfigured, notify, onClose, onSaved }) {
  const { user } = useApp();
  const [form, setForm] = useState(() => buildInitial(editing, template));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const tzOptions = useMemo(() => timezoneOptions(form.timezone), [form.timezone]);
  const models = meta?.models || [];
  const hasOpenRouter = Boolean(user?.openRouter || meta?.openRouterShared);
  const modelGroups = useMemo(() => {
    const groups = new Map();
    for (const m of models) {
      const label = m.providerName || m.provider || 'Models';
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(m);
    }
    return [...groups.entries()];
  }, [models]);
  const modes = useMemo(() => {
    const list = (meta?.modes || []).filter((m) => Object.hasOwn(MODE_LABEL, m.id));
    return list.length ? list : MODE_FALLBACK;
  }, [meta?.modes]);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  const setType = (next) => {
    setForm((f) => {
      const n = { ...f, type: next };
      if (next === 'once' && !n.runDate) {
        const soon = isoToZonedInputs(new Date(Date.now() + 2 * 3600 * 1000).toISOString(), n.timezone);
        n.runDate = soon.date;
        n.runTime = soon.time;
      }
      if (next === 'once' && !n.runTime) n.runTime = '09:00';
      return n;
    });
  };

  const submit = async (e) => {
    e.preventDefault();
    if (saving) return;
    setError('');
    const title = form.title.trim();
    const prompt = form.prompt.trim();
    if (title.length < 2) {
      setError('Give the automation a short, recognisable title.');
      return;
    }
    if (prompt.length < 5) {
      setError('Describe the task in at least a few words — the automation starts fresh each run.');
      return;
    }
    if (form.type !== 'hourly' && form.type !== 'once' && !/^\d{2}:\d{2}$/.test(form.time)) {
      setError('Pick a time of day for the run.');
      return;
    }
    const payload = {
      title,
      prompt,
      type: form.type,
      mode: form.mode,
      model: form.model || '',
      timezone: form.timezone,
      weekday: Number(form.weekday),
      time: form.type === 'once' ? form.runTime || '09:00' : form.time || '09:00',
      notifyEmail: Boolean(form.notifyEmail),
      enabled: Boolean(form.enabled),
    };
    if (form.type === 'once') {
      if (!form.runDate || !form.runTime) {
        setError('Pick the date and time for this one-time run.');
        return;
      }
      const iso = zonedWallToIso(form.runDate, form.runTime, form.timezone);
      if (!iso || Number.isNaN(new Date(iso).getTime())) {
        setError('That date and time could not be understood. Pick another.');
        return;
      }
      if (new Date(iso).getTime() <= Date.now() + 10_000) {
        setError('Pick a future date and time for a one-time automation.');
        return;
      }
      payload.runAt = iso;
    } else {
      payload.runAt = null;
    }
    setSaving(true);
    try {
      const data = editing ? await api.patch(`/schedules/${editing.id}`, payload) : await api.post('/schedules', payload);
      onSaved?.(data.schedule, !editing);
    } catch (err) {
      setError(err?.message || 'Could not save this automation. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const today = isoToZonedInputs(new Date().toISOString(), form.timezone).date;

  return (
    <Modal
      open
      onClose={saving ? () => {} : onClose}
      title={editing ? 'Edit automation' : template ? 'New automation from template' : 'New automation'}
      subtitle={
        editing
          ? 'Changes apply from the next run. Prompts and timing can be edited anytime.'
          : withBrand('Describe the task once. BolBhai runs the whole agent loop on schedule and files each result as a chat.')
      }
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="automation-form" className="btn btn-primary" disabled={saving}>
            {saving ? <Loader2 size={15} className="spin" /> : editing ? <Check size={15} /> : <Zap size={15} />}
            {saving ? 'Saving…' : editing ? 'Save changes' : 'Schedule automation'}
          </button>
        </>
      }
    >
      <form id="automation-form" className="auto-form" onSubmit={submit} noValidate>
        {error ? (
          <div className="form-error" role="alert">
            <AlertTriangle size={15} />
            <span>{error}</span>
          </div>
        ) : null}

        <div className="auto-form-section">
          <span className="auto-form-kicker">The task</span>
          <label className="field">
            <span>Title</span>
            <input
              className="input"
              value={form.title}
              onChange={(e) => set({ title: e.target.value })}
              placeholder="e.g. Weekday AI & markets brief"
              maxLength={120}
              data-autofocus
            />
          </label>
          <label className="field">
            <span>Prompt</span>
            <textarea
              className="input auto-prompt-input"
              value={form.prompt}
              onChange={(e) => set({ prompt: e.target.value })}
              placeholder="Write the full instruction as if you were typing it in a new chat. Include what to research, how to format the result and where to save it."
              rows={5}
              maxLength={4000}
            />
            <em className="field-hint">
              <span>Every run starts a fresh chat with this exact prompt — mention sources, output format and artifacts explicitly.</span>
              <span className="field-counter">{form.prompt.length}/4000</span>
            </em>
          </label>
          <div className="form-row">
            <label className="field">
              <span>Work mode</span>
              <select className="input" value={form.mode} onChange={(e) => set({ mode: e.target.value })}>
                {modes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name || MODE_LABEL[m.id] || m.id} — {m.tagline || m.description || ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Model</span>
              <select className="input" value={form.model} onChange={(e) => set({ model: e.target.value })}>
                <option value="">Auto — use my default</option>
                {modelGroups.map(([group, list]) => (
                  <optgroup key={group} label={group}>
                    {list.map((m) => {
                      const needsOr = m.provider === 'openrouter' && !hasOpenRouter;
                      return (
                        <option key={m.id} value={m.id} disabled={needsOr && form.model !== m.id}>
                          {m.name}
                          {needsOr ? ' (connect OpenRouter in Settings)' : ''}
                        </option>
                      );
                    })}
                  </optgroup>
                ))}
              </select>
            </label>
          </div>
        </div>

        <div className="auto-form-section">
          <span className="auto-form-kicker">When it runs</span>
          <div className="type-grid" role="radiogroup" aria-label="Schedule frequency">
            {TYPE_OPTIONS.map((t) => {
              const Icon = t.icon;
              const active = form.type === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={cn('type-option', active && 'is-active')}
                  onClick={() => setType(t.id)}
                >
                  <span className="type-option-icon">
                    <Icon size={16} />
                  </span>
                  <strong>{t.label}</strong>
                  <em>{t.hint}</em>
                </button>
              );
            })}
          </div>

          <div className="form-row">
            {form.type === 'once' ? (
              <>
                <label className="field">
                  <span>Date</span>
                  <input className="input" type="date" value={form.runDate} min={today} onChange={(e) => set({ runDate: e.target.value })} />
                </label>
                <label className="field">
                  <span>Time</span>
                  <input className="input" type="time" value={form.runTime} onChange={(e) => set({ runTime: e.target.value })} />
                </label>
              </>
            ) : form.type === 'hourly' ? (
              <div className="field field-wide">
                <span>Frequency</span>
                <div className="auto-hourly-note">
                  <Timer size={15} /> Runs at the top of every hour, starting with the next one.
                </div>
              </div>
            ) : (
              <>
                <label className="field">
                  <span>Time of day</span>
                  <input className="input" type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} />
                </label>
                {form.type === 'weekly' ? (
                  <label className="field">
                    <span>Day of week</span>
                    <select className="input" value={form.weekday} onChange={(e) => set({ weekday: Number(e.target.value) })}>
                      {WEEKDAYS.map((d, i) => (
                        <option key={d} value={i}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </>
            )}
            <label className="field">
              <span>Timezone</span>
              <select className="input" value={form.timezone} onChange={(e) => set({ timezone: e.target.value })}>
                {tzOptions.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="auto-form-note">
            <Info size={13} />
            {form.type === 'once'
              ? `Runs once at ${form.runTime || '09:00'} on ${form.runDate || 'the chosen date'} (${form.timezone}).`
              : form.type === 'hourly'
                ? `Runs every hour in ${form.timezone}.`
                : form.type === 'daily'
                  ? `Runs every day at ${form.time || '09:00'} (${form.timezone}).`
                  : form.type === 'weekdays'
                    ? `Runs Monday to Friday at ${form.time || '09:00'} (${form.timezone}).`
                    : `Runs every ${WEEKDAYS[Number(form.weekday) || 0]} at ${form.time || '09:00'} (${form.timezone}).`}
          </p>
        </div>

        <div className="auto-form-section">
          <span className="auto-form-kicker">Delivery & status</span>
          <label className="check-row">
            <input type="checkbox" checked={form.notifyEmail} onChange={(e) => set({ notifyEmail: e.target.checked })} />
            <span className="check-box" aria-hidden="true">
              <Check size={12} />
            </span>
            <span className="check-text">
              <strong>Email me a summary when each run finishes</strong>
              <em>
                {mailConfigured
                  ? withBrand('Sent to your account email with a link back to the full result in BolBhai.')
                  : 'Email delivery is not configured on this server yet, so summaries will only appear in your chats.'}
              </em>
            </span>
          </label>
          <label className="check-row">
            <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            <span className="check-box" aria-hidden="true">
              <Check size={12} />
            </span>
            <span className="check-text">
              <strong>{form.enabled ? 'Automation is active' : 'Save as paused'}</strong>
              <em>{form.enabled ? 'It will run at the next scheduled time.' : 'You can switch it on anytime from the Autopilot page.'}</em>
            </span>
          </label>
        </div>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Run row                                                             */
/* ------------------------------------------------------------------ */

function RunRow({ run, scheduleTitle, showSchedule = false }) {
  const status = run.status || 'queued';
  const pending = status === 'queued' || status === 'running';
  const duration =
    run.startedAt && run.finishedAt ? new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime() : 0;
  const tokens = run.usage?.totalTokens || 0;
  return (
    <div className={cn('run-row', pending && 'is-pending', status === 'failed' && 'is-failed')}>
      <div className="run-row-top">
        <span className={`run-pill run-${status}`}>
          {status === 'done' ? (
            <CheckCircle2 size={12} />
          ) : status === 'failed' ? (
            <XCircle size={12} />
          ) : (
            <Loader2 size={12} className="spin" />
          )}
          {status === 'done' ? 'Completed' : status === 'failed' ? 'Failed' : status === 'running' ? 'Running' : 'Queued'}
        </span>
        {showSchedule && scheduleTitle ? <span className="run-schedule">{scheduleTitle}</span> : null}
        <span className="run-trigger">{run.trigger === 'manual' ? 'Manual run' : 'Scheduled'}</span>
        <span className="run-time" title={formatDateTime(run.createdAt)}>
          {timeAgo(run.createdAt)}
        </span>
        <span className="run-row-spacer" />
        {duration ? <span className="run-meta">{formatDuration(duration)}</span> : null}
        {tokens ? <span className="run-meta">{formatNumber(tokens)} tokens</span> : null}
      </div>
      {pending ? (
        <p className="run-summary run-summary-pending">
          <span className="live-dot" /> {status === 'queued' ? 'Waiting for a worker…' : withBrand('BolBhai is working on this run — the result will land here and in your chats.')}
        </p>
      ) : run.error || run.status === 'failed' ? (
        <p className="run-summary run-summary-error">
          <AlertTriangle size={13} /> {run.error || 'The run failed before producing a result.'}
        </p>
      ) : run.summary ? (
        <p className="run-summary">{run.summary}</p>
      ) : (
        <p className="run-summary run-summary-muted">Completed with no text summary.</p>
      )}
      <div className="run-row-foot">
        <span className="run-abs-time">{formatDateTime(run.createdAt)}</span>
        {run.conversationId ? (
          <Link to={`/app/c/${run.conversationId}`} className="run-open-link">
            Open full result <ArrowUpRight size={13} />
          </Link>
        ) : (
          <span className="run-open-pending">{pending ? 'Result link appears when done' : 'No transcript saved'}</span>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export default function Autopilot() {
  const { meta, notify, words } = useApp();
  const navigate = useNavigate();
  const suggested = useLocation().state?.template;
  const searchRef = useRef(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const [schedules, setSchedules] = useState([]);
  const [recentRuns, setRecentRuns] = useState([]);
  const [runsBySchedule, setRunsBySchedule] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState(null);
  const [runsLoading, setRunsLoading] = useState(false);
  const [busy, setBusy] = useState({});
  const [status, setStatus] = useState(null);
  const [modal, setModal] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [polling, setPolling] = useState({});
  const aliveRef = useRef(true);
  const expandedRef = useRef(null);
  const timersRef = useRef(new Map());
  const schedulesRef = useRef([]);

  useEffect(() => {
    schedulesRef.current = schedules;
  }, [schedules]);

  const setBusyKey = (id, key, value) => {
    setBusy((prev) => {
      const next = { ...prev };
      if (value) next[id] = key;
      else if (next[id] === key) delete next[id];
      return next;
    });
  };

  const loadScheduleRuns = useCallback(
    async (id, { silent = false } = {}) => {
      if (!id) return null;
      if (!silent) setRunsLoading(true);
      try {
        const data = await api.get(`/schedules/${id}/runs`);
        if (!aliveRef.current) return null;
        setRunsBySchedule((prev) => ({ ...prev, [id]: data.runs || [] }));
        return data.runs || [];
      } catch (err) {
        if (!silent && aliveRef.current) notify(err?.message || 'Could not load the run history.', 'error');
        return null;
      } finally {
        if (!silent && aliveRef.current) setRunsLoading(false);
      }
    },
    [notify],
  );

  const refresh = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) setLoading(true); // manual refresh shows feedback; the 15s background tick stays silent
      try {
        const [sc, runs] = await Promise.all([api.get('/schedules'), api.get('/schedules/runs?limit=20')]);
        if (!aliveRef.current) return;
        setSchedules(sc.schedules || []);
        setRecentRuns(runs.runs || []);
        setError('');
        if (expandedRef.current) loadScheduleRuns(expandedRef.current, { silent: true });
      } catch (err) {
        if (!aliveRef.current) return;
        if (!silent) setError(err?.message || 'Could not load your automations.');
      } finally {
        if (aliveRef.current) setLoading(false);
      }
    },
    [loadScheduleRuns],
  );

  useEffect(() => {
    document.title = 'Autopilot · BolBhai';
    aliveRef.current = true;
    refresh();
    api.get('/meta/status').then((s) => aliveRef.current && setStatus(s)).catch(() => {});
    const t = setInterval(() => refresh({ silent: true }), 15000);
    return () => {
      document.title = 'BolBhai — The autonomous AI workspace';
      aliveRef.current = false;
      clearInterval(t);
      for (const timer of timersRef.current.values()) clearInterval(timer);
      timersRef.current.clear();
    };
  }, [refresh]);

  useEffect(() => {
    expandedRef.current = expandedId;
  }, [expandedId]);

  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setModal({ key: Date.now(), editing: null, template: null });
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  // An idea from Insights arrives filled in; the user still checks and saves it.
  useEffect(() => {
    if (!suggested) return;
    setModal({ key: Date.now(), editing: null, template: suggested });
    navigate('.', { replace: true, state: null });
  }, [suggested, navigate]);

  const stopPolling = useCallback((scheduleId) => {
    for (const [key, timer] of [...timersRef.current.entries()]) {
      if (scheduleId && !key.startsWith(`${scheduleId}:`)) continue;
      clearInterval(timer);
      timersRef.current.delete(key);
    }
    setPolling((prev) => {
      const next = { ...prev };
      for (const key of Object.keys(next)) {
        if (!scheduleId || key.startsWith(`${scheduleId}:`)) delete next[key];
      }
      return next;
    });
  }, []);

  const pollRun = useCallback(
    (scheduleId, runId) => {
      const key = `${scheduleId}:${runId}`;
      if (timersRef.current.has(key)) return;
      let attempts = 0;
      let inFlight = false;
      const finish = (message, tone) => {
        const timer = timersRef.current.get(key);
        if (timer) clearInterval(timer);
        timersRef.current.delete(key);
        if (!aliveRef.current) return;
        setPolling((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        if (message) notify(message, tone);
      };
      const tick = async () => {
        if (inFlight) return;
        inFlight = true;
        attempts += 1;
        try {
          const [data, list, recent] = await Promise.all([
            api.get(`/schedules/${scheduleId}/runs`),
            api.get('/schedules'),
            api.get('/schedules/runs?limit=20'),
          ]);
          if (!aliveRef.current) return;
          const runs = data.runs || [];
          setRunsBySchedule((prev) => ({ ...prev, [scheduleId]: runs }));
          setSchedules(list.schedules || []);
          setRecentRuns(recent.runs || []);
          const target = runs.find((r) => r.id === runId) || runs[0];
          if (target && target.status !== 'queued' && target.status !== 'running') {
            const title = schedulesRef.current.find((s) => s.id === scheduleId)?.title || 'Automation';
            if (target.status === 'done') finish(`“${title}” finished. Open the run to read the result.`, 'success');
            else finish(target.error ? `“${title}” failed: ${target.error}` : `“${title}” failed. Open the run for details.`, 'error');
            return;
          }
        } catch {
          /* transient — keep polling */
        } finally {
          inFlight = false;
        }
        if (attempts >= 140) finish('Still running in the background — check the run history in a bit.', 'info');
      };
      setPolling((prev) => ({ ...prev, [key]: true }));
      const timer = setInterval(tick, 2600);
      timersRef.current.set(key, timer);
      setTimeout(tick, 700);
    },
    [notify],
  );

  const toggleHistory = (id) => {
    if (expandedId === id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(id);
    loadScheduleRuns(id);
  };

  const runNow = async (schedule) => {
    if (busy[schedule.id]) return;
    setBusyKey(schedule.id, 'run', true);
    try {
      const data = await api.post(`/schedules/${schedule.id}/run`);
      if (!aliveRef.current) return;
      if (data.schedule) setSchedules((prev) => prev.map((s) => (s.id === schedule.id ? data.schedule : s)));
      const run = data.run;
      if (run) {
        setRecentRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)].slice(0, 20));
        setRunsBySchedule((prev) => ({
          ...prev,
          [schedule.id]: [run, ...(prev[schedule.id] || []).filter((r) => r.id !== run.id)],
        }));
        if (expandedRef.current !== schedule.id) {
          expandedRef.current = schedule.id;
          setExpandedId(schedule.id);
        }
        pollRun(schedule.id, run.id);
      }
      notify(`“${schedule.title}” is running now. You can keep working — I’ll flag when it finishes.`, 'info');
    } catch (err) {
      notify(err?.message || 'Could not start the automation.', 'error');
    } finally {
      setBusyKey(schedule.id, 'run', false);
    }
  };

  const toggleEnabled = async (schedule) => {
    if (busy[schedule.id]) return;
    const next = !schedule.enabled;
    setBusyKey(schedule.id, 'toggle', true);
    try {
      const data = await api.patch(`/schedules/${schedule.id}`, { enabled: next });
      if (!aliveRef.current) return;
      setSchedules((prev) => prev.map((s) => (s.id === schedule.id ? data.schedule : s)));
      notify(next ? `“${schedule.title}” resumed.` : `“${schedule.title}” paused.`, 'success');
    } catch (err) {
      notify(err?.message || 'Could not update the automation.', 'error');
    } finally {
      setBusyKey(schedule.id, 'toggle', false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    const target = deleting;
    try {
      await api.delete(`/schedules/${target.id}`);
      if (!aliveRef.current) return;
      stopPolling(target.id);
      setSchedules((prev) => prev.filter((s) => s.id !== target.id));
      setRecentRuns((prev) => prev.filter((r) => r.scheduleId !== target.id));
      setRunsBySchedule((prev) => {
        const next = { ...prev };
        delete next[target.id];
        return next;
      });
      if (expandedRef.current === target.id) setExpandedId(null);
      setDeleting(null);
      notify('Automation deleted.', 'success');
    } catch (err) {
      notify(err?.message || 'Could not delete the automation.', 'error');
    } finally {
      setDeleteBusy(false);
    }
  };

  const onSaved = (schedule, isNew) => {
    if (!aliveRef.current) return;
    setSchedules((prev) => (isNew ? [schedule, ...prev.filter((s) => s.id !== schedule.id)] : prev.map((s) => (s.id === schedule.id ? schedule : s))));
    setModal(null);
    notify(
      isNew
        ? schedule.enabled
          ? `Automation scheduled — first run ${untilLabel(schedule.nextRunAt)}.`
          : 'Automation saved as paused.'
        : 'Automation updated.',
      'success',
    );
    if (expandedId === schedule.id) loadScheduleRuns(schedule.id, { silent: true });
  };

  /* Derived data */
  const activeSchedules = schedules.filter((s) => s.enabled);
  const pausedCount = schedules.length - activeSchedules.length;
  const nextRun = useMemo(() => {
    const list = schedules
      .filter((s) => s.enabled && s.nextRunAt)
      .sort((a, b) => new Date(a.nextRunAt).getTime() - new Date(b.nextRunAt).getTime());
    return list[0] || null;
  }, [schedules]);
  const totalRuns = schedules.reduce((n, s) => n + (s.runCount || 0), 0);
  const completedRecent = recentRuns.filter((r) => r.status === 'done').length;
  const emailCount = schedules.filter((s) => s.notifyEmail).length;
  const mailReady = Boolean(status?.mailConfigured);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return schedules.filter((s) => {
      if (filter === 'active' && !s.enabled) return false;
      if (filter === 'paused' && s.enabled) return false;
      if (q && !`${s.title} ${s.prompt} ${s.mode} ${s.type}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [schedules, filter, query]);

  const scheduleTitleById = useMemo(() => Object.fromEntries(schedules.map((s) => [s.id, s.title])), [schedules]);

  const openTemplate = (tpl) => setModal({ key: Date.now(), editing: null, template: tpl.template });

  return (
    <div className="page auto-page">
      <div className="page-ambient" aria-hidden="true" />
      <div className="page-inner">
        <header className="page-head">
          <Orrery shape="clock" className="orrery-page" />
          <div className="page-head-copy">
            <span className="section-kicker">
              <Zap size={12} /> Autopilot
            </span>
            <h1 className="page-title">
              Your workspace, <em>working on a schedule.</em>
            </h1>
            <p className="page-sub">
              Schedule briefs, monitors and research sprints. <BrandName /> runs the full agent loop, files every result as a chat,
              and can email you the summary. On a free server, a task that falls due while nobody uses it runs as soon as somebody opens it.
            </p>
          </div>
          <div className="page-head-actions">
            <button type="button" className="btn btn-ghost" onClick={() => refresh()} title="Refresh automations" disabled={loading} aria-busy={loading}>
              <RefreshCw size={15} className={loading ? 'spin' : undefined} /> {loading ? 'Refreshing…' : 'Refresh'}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setModal({ key: Date.now(), editing: null, template: null })}>
              <Plus size={16} /> New automation
            </button>
          </div>
        </header>

        <div className="auto-stats">
          <div className="auto-stat">
            <span className="auto-stat-icon amber">
              <Zap size={17} />
            </span>
            <div>
              <strong>{loading ? '—' : activeSchedules.length}</strong>
              <span>Active automation{activeSchedules.length === 1 ? '' : 's'}</span>
            </div>
          </div>
          <div className="auto-stat">
            <span className="auto-stat-icon mint">
              <CalendarClock size={17} />
            </span>
            <div>
              <strong>{loading ? '—' : nextRun ? untilLabel(nextRun.nextRunAt) : 'Nothing queued'}</strong>
              <span>{nextRun ? `Next: ${nextRun.title}` : 'Create an automation to fill the calendar'}</span>
            </div>
          </div>
          <div className="auto-stat">
            <span className="auto-stat-icon blue">
              <CheckCircle2 size={17} />
            </span>
            <div>
              <strong>{loading ? '—' : totalRuns}</strong>
              <span>{recentRuns.length ? `${completedRecent} of the latest ${recentRuns.length} runs completed` : 'Runs completed will count up here'}</span>
            </div>
          </div>
          <div className="auto-stat">
            <span className="auto-stat-icon violet">
              <Mail size={17} />
            </span>
            <div>
              <strong>{loading ? '—' : emailCount}</strong>
              <span>
                {emailCount === 1 ? 'Email digest enabled' : 'Email digests enabled'} ·{' '}
                {status ? (mailReady ? 'delivery ready' : 'email not configured') : 'checking delivery'}
              </span>
            </div>
          </div>
        </div>

        {error ? (
          <div className="page-error" role="alert">
            <span className="page-error-icon">
              <AlertTriangle size={22} />
            </span>
            <div>
              <strong>We couldn’t load your automations</strong>
              <p>{error}</p>
            </div>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => refresh()} disabled={loading} aria-busy={loading}>
              <RefreshCw size={14} className={loading ? 'spin' : undefined} /> Try again
            </button>
          </div>
        ) : null}

        <section className="auto-section" aria-label="Your automations">
          <div className="auto-section-head">
            <div>
              <h2>
                Your automations <span className="count-badge">{schedules.length}</span>
              </h2>
              <p>Scheduled tasks run server-side — you don’t need to keep this tab open.</p>
            </div>
            <div className="auto-toolbar">
              <div className="segmented" role="tablist" aria-label="Filter automations">
                {[
                  { id: 'all', label: 'All', count: schedules.length },
                  { id: 'active', label: 'Active', count: activeSchedules.length },
                  { id: 'paused', label: 'Paused', count: pausedCount },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === f.id}
                    className={cn('segmented-btn', filter === f.id && 'is-active')}
                    onClick={() => setFilter(f.id)}
                  >
                    {f.label}
                    <span>{f.count}</span>
                  </button>
                ))}
              </div>
              <div className="search-with-words">
                <div className="search-field">
                  <Search size={14} />
                  <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search automations…" aria-label="Search automations" />
                  {query ? (
                    <button type="button" onClick={() => setQuery('')} aria-label="Clear search">
                      Clear
                    </button>
                  ) : null}
                </div>
                <WordSuggest texts={words.automations} value={query} onChange={setQuery} inputRef={searchRef} />
              </div>
            </div>
          </div>

          {loading ? (
            <div className="auto-list" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <div key={i} className="auto-card auto-card-skeleton">
                  <div className="skeleton skeleton-line w-30" />
                  <div className="skeleton skeleton-line w-60" />
                  <div className="skeleton skeleton-line w-90" />
                  <div className="skeleton skeleton-line w-70" />
                  <div className="skeleton-row">
                    <div className="skeleton skeleton-pill" />
                    <div className="skeleton skeleton-pill" />
                    <div className="skeleton skeleton-pill" />
                  </div>
                </div>
              ))}
            </div>
          ) : schedules.length === 0 ? (
            <div className="auto-empty">
              <span className="auto-empty-icon">
                <CalendarClock size={26} />
              </span>
              <h3>No automations yet</h3>
              <p>
                Turn any prompt into a reliable scheduled agent run. Think weekday market briefs, Monday competitor digests, weekly
                project check-ins or a one-time research sprint.
              </p>
              <div className="auto-empty-actions">
                <button type="button" className="btn btn-primary" onClick={() => setModal({ key: Date.now(), editing: null, template: null })}>
                  <Plus size={16} /> Create your first automation
                </button>
                <Link to="/app" className="btn btn-ghost">
                  <Sparkles size={15} /> Or ask in chat: “every weekday at 8 AM…”
                </Link>
              </div>
            </div>
          ) : filtered.length === 0 ? (
            <div className="empty-inline">
              <Search size={20} />
              <p>No automations match {query ? `“${query}”` : `the ${filter} filter`}.</p>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setQuery('');
                  setFilter('all');
                }}
              >
                Clear filters
              </button>
            </div>
          ) : (
            <div className="auto-list">
              {filtered.map((s) => {
                const tmeta = TYPE_META[s.type] || TYPE_META.daily;
                const TypeIcon = tmeta.icon;
                const oneTimePast = s.type === 'once' && s.runAt && new Date(s.runAt).getTime() <= Date.now();
                const runs = runsBySchedule[s.id];
                const runBusy = busy[s.id] === 'run' || Boolean(polling[`${s.id}:${Object.keys(polling).find((k) => k.startsWith(`${s.id}:`))?.split(':')[1]}`]);
                const isLive = Boolean(Object.keys(polling).some((k) => k.startsWith(`${s.id}:`)));
                const expanded = expandedId === s.id;
                const deletingThis = busy[s.id] === 'toggle';
                const switchTitle = oneTimePast
                  ? 'This one-time automation has already run'
                  : s.enabled
                    ? 'Pause automation'
                    : 'Resume automation';
                return (
                  <article key={s.id} className={cn('auto-card', !s.enabled && 'is-paused', isLive && 'is-running')}>
                    <div className="auto-card-main">
                      <div className="auto-card-top">
                        <span className={`auto-type-icon type-${s.type}`}>
                          <TypeIcon size={18} />
                        </span>
                        <div className="auto-card-title-wrap">
                          <div className="auto-card-tags">
                            <span className="auto-type-pill">{tmeta.label}</span>
                            <span className={`mode-chip mode-${s.mode}`}>{MODE_LABEL[s.mode] || s.mode}</span>
                            {s.createdBy === 'agent' ? (
                              <span className="auto-origin">
                                <Sparkles size={11} /> Created in chat
                              </span>
                            ) : null}
                            {oneTimePast ? (
                              <span className={`run-pill run-${s.lastStatus || 'done'}`}>
                                {s.lastStatus === 'failed' ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
                                {s.lastStatus === 'failed' ? 'Failed' : 'Completed'}
                              </span>
                            ) : s.enabled ? (
                              <span className="auto-state is-on">
                                <span className="live-dot" /> Active
                              </span>
                            ) : (
                              <span className="auto-state is-off">
                                <Pause size={11} /> Paused
                              </span>
                            )}
                            {isLive ? <span className="auto-state is-live">Running now</span> : null}
                          </div>
                          <h3>{s.title}</h3>
                        </div>
                        <label className="switch" title={switchTitle}>
                          <input
                            type="checkbox"
                            checked={s.enabled}
                            onChange={() => toggleEnabled(s)}
                            disabled={oneTimePast || deletingThis}
                            aria-label={switchTitle}
                          />
                          <span className="switch-track">
                            <span className="switch-thumb" />
                          </span>
                        </label>
                      </div>

                      <p className="auto-prompt">{s.prompt}</p>

                      <div className="auto-facts">
                        <span>
                          <Clock size={13} /> {s.human}
                        </span>
                        <span>
                          <Globe size={13} /> {s.timezone}
                        </span>
                        {s.enabled && s.nextRunAt ? (
                          <span className="auto-next">
                            <CalendarClock size={13} /> Next {untilLabel(s.nextRunAt)} <em>{formatDateTime(s.nextRunAt)}</em>
                          </span>
                        ) : null}
                        {s.runCount > 0 ? (
                          <span>
                            <History size={13} /> {s.runCount} run{s.runCount === 1 ? '' : 's'}
                            {s.lastRunAt ? ` · last ${timeAgo(s.lastRunAt)}` : ''}
                          </span>
                        ) : null}
                        {s.notifyEmail ? (
                          <span>
                            <Mail size={13} /> Email digest
                          </span>
                        ) : null}
                      </div>

                      <div className="auto-actions">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => runNow(s)}
                          disabled={runBusy || isLive || busy[s.id] === 'run'}
                          title="Run this automation immediately"
                        >
                          {isLive || busy[s.id] === 'run' ? <Loader2 size={14} className="spin" /> : <Play size={14} />}
                          {isLive ? 'Running…' : 'Run now'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          onClick={() => setModal({ key: Date.now(), editing: s, template: null })}
                        >
                          <Pencil size={14} /> Edit
                        </button>
                        <button
                          type="button"
                          className={cn('btn btn-ghost btn-sm auto-history-btn', expanded && 'is-active')}
                          onClick={() => toggleHistory(s.id)}
                          aria-expanded={expanded}
                        >
                          <History size={14} /> History
                          <ChevronDown size={14} className={cn('auto-chev', expanded && 'open')} />
                        </button>
                        <span className="auto-actions-spacer" />
                        <button
                          type="button"
                          className="icon-btn icon-btn-danger"
                          onClick={() => setDeleting(s)}
                          title="Delete automation"
                          aria-label={`Delete ${s.title}`}
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>

                    {expanded ? (
                      <div className="auto-history">
                        <div className="auto-history-head">
                          <span>
                            <History size={14} /> Run history
                            {runs?.length ? <em>{runs.length} most recent</em> : null}
                          </span>
                          <button type="button" className="icon-btn icon-btn-xs" onClick={() => loadScheduleRuns(s.id)} title="Refresh run history" aria-label="Refresh run history">
                            <RefreshCw size={13} />
                          </button>
                        </div>
                        {runsLoading && !runs ? (
                          <div className="auto-history-loading">
                            <Loader2 size={16} className="spin" /> Loading runs…
                          </div>
                        ) : runs && runs.length ? (
                          <div className="run-list">
                            {runs.map((run) => (
                              <RunRow key={run.id} run={run} />
                            ))}
                          </div>
                        ) : (
                          <p className="auto-history-empty">
                            No runs yet. Use <strong>Run now</strong> to test it, or wait for the next scheduled time.
                          </p>
                        )}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {!loading && recentRuns.length > 0 ? (
          <section className="auto-section" aria-label="Recent activity">
            <div className="auto-section-head">
              <div>
                <h2>
                  Latest activity <span className="count-badge">{recentRuns.length}</span>
                </h2>
                <p>Every scheduled and manual run across all automations, newest first.</p>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => refresh()}>
                <RefreshCw size={14} /> Refresh
              </button>
            </div>
            <div className="run-list run-list-panel">
              {recentRuns.slice(0, 10).map((run) => (
                <RunRow key={run.id} run={run} showSchedule scheduleTitle={scheduleTitleById[run.scheduleId] || 'Deleted automation'} />
              ))}
            </div>
          </section>
        ) : null}

        <section className="auto-section" aria-label="Templates">
          <div className="auto-section-head">
            <div>
              <h2>Start from a template</h2>
              <p>Pick a proven workflow, then tweak the prompt, timing and delivery before scheduling.</p>
            </div>
          </div>
          <div className="template-grid">
            {TEMPLATES.map((tpl) => {
              const Icon = tpl.icon;
              return (
                <button key={tpl.id} type="button" className={`template-card tint-${tpl.tint}`} onClick={() => openTemplate(tpl)}>
                  <span className="template-icon">
                    <Icon size={18} />
                  </span>
                  <strong>{tpl.title}</strong>
                  <span className="template-blurb">{tpl.blurb}</span>
                  <span className="template-cta">
                    Customise & schedule <ArrowUpRight size={13} />
                  </span>
                </button>
              );
            })}
          </div>
          <div className="auto-tip">
            <Layers size={15} />
            <p>
              Tip: ask <BrandName /> in chat to “email me a weekly digest every Monday at 8 AM” — it creates the automation for you and shows
              up here. Results are also saved as chats, so you can reply and keep working from any run.
            </p>
          </div>
        </section>
      </div>

      {modal ? (
        <AutomationModal
          key={modal.key}
          editing={modal.editing}
          template={modal.template}
          meta={meta}
          mailConfigured={mailReady}
          notify={notify}
          onClose={() => setModal(null)}
          onSaved={onSaved}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => (deleteBusy ? null : setDeleting(null))}
        onConfirm={confirmDelete}
        loading={deleteBusy}
        title={`Delete “${deleting?.title || 'automation'}”?`}
        message="The schedule and its run history will be removed. Chats and artifacts already produced by its runs stay in your workspace."
        confirmLabel="Delete automation"
      />
    </div>
  );
}
