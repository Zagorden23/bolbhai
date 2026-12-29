import { Component, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, Bot, ChevronLeft, ChevronRight, Clock, Lightbulb, MessageSquare, RefreshCw, Table2, Timer, X } from 'lucide-react';
import { BrandName } from '../components/Logo.jsx';
import Orrery from '../components/Orrery.jsx';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';
import { cn, localTimezone } from '../lib/utils.js';

const MEASURES = [
  { id: 'minutes', label: 'Time active', unit: ['minute', 'minutes'] },
  { id: 'messages', label: 'Messages', unit: ['message', 'messages'] },
  { id: 'actions', label: 'AI actions', unit: ['action', 'actions'] },
];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const hourLabel = (hour) => `${hour % 12 || 12} ${hour % 24 < 12 ? 'AM' : 'PM'}`;
const clockLabel = (time) => {
  const [h, m] = time.split(':');
  return `${Number(h) % 12 || 12}:${m} ${Number(h) < 12 ? 'AM' : 'PM'}`;
};
// Noon, so no time zone or clock change can move the date.
const asDate = (day) => new Date(`${day}T12:00:00`);
const dayLabel = (day, options) => asDate(day).toLocaleDateString(undefined, options);
const shiftDay = (day, by) => {
  const d = asDate(day);
  d.setDate(d.getDate() + by);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const spell = (minutes) => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`);
const amount = (value, unit) => `${value} ${unit[value === 1 ? 0 : 1]}`;
/** Chart/KPI numbers may arrive missing or null (older caches, partial days): treat them as 0, never NaN/undefined. */
const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/** One bad section must not blank the rest of the page: show a note there instead of unmounting Insights. */
class SectionBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(err) {
    console.warn('[insights] section failed to render', err?.message);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <p className="insight-note">
        This part could not be drawn from the latest data.{' '}
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => window.location.reload()}>
          <RefreshCw size={13} /> Reload
        </button>
      </p>
    );
  }
}

/** A round number at or above the highest bar that splits into two whole halves. */
function axisTop(highest) {
  const steps = [2, 4, 10, 20, 40, 60, 100, 200, 400, 1000, 2000, 4000, 10000];
  return steps.find((s) => s >= highest) || Math.ceil(highest / 10000) * 10000;
}

/** Bars from one series. Hover or arrow keys show a bar's value; only the highest one carries its number. */
function BarChart({ bars, unit, label, onPick }) {
  const [active, setActive] = useState(null);
  const top = axisTop(Math.max(0, ...bars.map((b) => num(b.value))));
  const peak = bars.reduce((best, b, i) => (num(b.value) > num(bars[best].value) ? i : best), 0);
  const shown = active === null ? null : bars[active];

  const onKeyDown = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step) {
      e.preventDefault();
      setActive((i) => Math.min(bars.length - 1, Math.max(0, (i ?? (step > 0 ? -1 : bars.length)) + step)));
    } else if (onPick && shown && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      onPick(shown);
    }
  };

  return (
    <div className="bar-chart" role="group" aria-label={`${label}. Use the left and right arrow keys to read the bars.`} tabIndex={0} onKeyDown={onKeyDown} onBlur={() => setActive(null)} onMouseLeave={() => setActive(null)}>
      <div className="bar-axis" aria-hidden="true">
        <span>{top}</span>
        <span>{top / 2}</span>
        <span>0</span>
      </div>
      <div className="bar-plot">
        {bars.map((b, i) => (
          <div
            key={b.key}
            className={cn('bar-slot', i === active && 'is-active', b.dim && 'is-dim', onPick && 'is-link')}
            onMouseEnter={() => setActive(i)}
            onClick={onPick ? () => onPick(b) : undefined}
          >
            <div className="bar-fill" style={{ height: `${(num(b.value) / top) * 100}%` }}>
              {i === peak && num(b.value) > 0 && active === null ? <span className="bar-peak">{num(b.value)}</span> : null}
            </div>
            <span className="bar-tick" aria-hidden="true">
              {b.tick}
            </span>
          </div>
        ))}
        {shown ? (
          <div className="bar-tip" style={{ left: `${((active + 0.5) / bars.length) * 100}%` }}>
            <strong>{amount(num(shown.value), unit)}</strong>
            <span>{shown.name}</span>
          </div>
        ) : null}
      </div>
      <span className="sr-only" aria-live="polite">
        {shown ? `${shown.name}: ${amount(shown.value, unit)}` : ''}
      </span>
    </div>
  );
}

function Learned({ learned, onSetUp, onDismiss }) {
  const { habits, orders, rules, newestRule } = learned;
  if (!habits) {
    return (
      <p className="insight-note">
        Memory is off, so <BrandName /> learns nothing from your chats. Turn it on in <Link to="/settings">Settings</Link>.
      </p>
    );
  }
  const topics = Array.isArray(habits.topics) ? habits.topics : [];
  const suggestions = Array.isArray(habits.suggestions) ? habits.suggestions : [];
  const tested = Array.isArray(learned.testedModels) ? learned.testedModels : [];
  const cog = learned.cognition || null;
  const brain = cog?.brain || null;
  const wikiPool = cog?.wikiPool || null;
  const leaders = Array.isArray(cog?.banditLeaders) ? cog.banditLeaders : [];
  const transitions = Array.isArray(cog?.topTransitions) ? cog.topTransitions : [];
  const weakIntents = Array.isArray(cog?.weakIntents) ? cog.weakIntents : [];
  const DIAG_LABELS = {
    tool_failure: 'tool errors',
    dead_link: 'dead links',
    loop: 'repeats',
    incomplete: 'step limit',
    user_reject: 'bad ratings',
    slipped: 'bad tool calls',
    escalated: 'escalations',
    corrected: 'self-corrections',
  };
  const weakSummary = weakIntents.map((w) => {
    const reasons = Object.entries(w.diag || {})
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([k, n]) => `${n} ${DIAG_LABELS[k] || k.replaceAll('_', ' ')}`)
      .join(', ');
    return `${w.kind} (${Math.round(num(w.reliability) * 100)}%${reasons ? `: ${reasons}` : ''})`;
  });
  const facts = [
    orders > 0 && `From ${amount(orders, ['order', 'orders'])} of yours, BolBhai learned what you mean and which way works.`,
    brain?.totalMemories > 0 &&
      `Bi-hemispheric memory links ${amount(brain.totalMemories, ['engram', 'engrams'])} (${brain.leftCount} Left analytical, ${brain.rightCount} Right holistic${brain.bilateralCount ? `, ${brain.bilateralCount} Bilateral` : ''}) across ${amount(brain.totalSynapses, ['synapse', 'synapses'])} and ${amount(brain.callosalBridges, ['Corpus Callosum bridge', 'Corpus Callosum bridges'])}${brain.totalStimulations ? ` (${amount(brain.totalStimulations, ['stimulation', 'stimulations'])})` : ''}.`,
    wikiPool?.totalArticles > 0 &&
      `Long-term Wikipedia Knowledge Pool holds ${amount(wikiPool.totalArticles, ['article', 'articles'])} across ${amount(wikiPool.totalDomains, ['domain', 'domains'])} (${wikiPool.trainedArticles} trained${wikiPool.learnedArticles ? `, ${wikiPool.learnedArticles} learned by you` : ''}; ${amount(wikiPool.totalSynapses, ['synapse', 'synapses'])}, ${wikiPool.stabilityDays || 365}-day retention).`,
    cog?.adaptations > 0 && `UnderstandNet v${cog.neuralVersion || 3} has adapted across ${amount(cog.adaptations, ['interaction', 'interactions'])} to predict your workflows faster.`,
    weakSummary.length > 0 &&
      `Auto mode is currently raising effort and adding self-checks on: ${weakSummary.join(', ')}.`,
    transitions.length > 0 && `Common follow-up flows learned: ${transitions.map((t) => `${t.from} → ${t.to}`).join(', ')}.`,
    leaders.length > 0 && `Top-performing AI models learned per task: ${leaders.slice(0, 3).map((l) => `${l.kind} (${l.leader})`).join(', ')}.`,
    habits.busyFrom != null && `You are usually busiest from ${hourLabel(habits.busyFrom)} to ${hourLabel((habits.busyFrom + 3) % 24)}.`,
    habits.mode && `You work mostly in ${habits.mode[0].toUpperCase()}${habits.mode.slice(1)} mode.`,
    topics.length > 0 && `You often ask about ${topics.join(', ')}.`,
    tested.length > 0 && `BolBhai tested ${amount(tested.length, ['new AI model', 'new AI models'])} by itself: ${tested.join(', ')}.`,
  ].filter(Boolean);
  return (
    <>
      {facts.length ? (
        <ul className="insight-facts">
          {facts.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      ) : (
        <p className="insight-note">
          Nothing yet. <BrandName /> starts to see your rhythm after a few days of chats.
        </p>
      )}
      {rules > 0 ? (
        <p className="insight-note">
          You taught BolBhai {amount(rules, ['rule', 'rules'])}. The newest: “{newestRule}” <Link to="/library?tab=memories">See all in the Library</Link>.
        </p>
      ) : (
        <p className="insight-note">When an answer is wrong, say so or press Bad under it, and BolBhai learns a rule from it.</p>
      )}
      {suggestions.map((s) => (
        <article key={s.prompt} className="insight-idea">
          <span className="auto-stat-icon amber">
            <Lightbulb size={17} />
          </span>
          <div>
            <strong>{s.title}</strong>
            <p>
              You asked for this on {s.days} different days, usually around {clockLabel(s.time)}. Autopilot can have it ready{' '}
              {s.type === 'weekly' ? `every ${WEEKDAYS[s.weekday]}` : s.type === 'weekdays' ? 'on weekdays' : 'every day'} at that time.
            </p>
          </div>
          <div className="insight-idea-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onSetUp(s)}>
              Set it up
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onDismiss(s)}>
              <X size={14} /> No thanks
            </button>
          </div>
        </article>
      ))}
    </>
  );
}

export default function Insights() {
  const { notify } = useApp();
  const navigate = useNavigate();
  const [day, setDay] = useState(''); // empty = today
  const [data, setData] = useState(null);
  const [learned, setLearned] = useState(null);
  const [error, setError] = useState('');
  const [measureId, setMeasureId] = useState('minutes');
  const [asTable, setAsTable] = useState(false);
  const [loading, setLoading] = useState(false);
  const reqRef = useRef(0);
  const measure = MEASURES.find((m) => m.id === measureId);

  const load = useCallback(async () => {
    const seq = ++reqRef.current;
    setLoading(true);
    const timezone = encodeURIComponent(localTimezone());
    try {
      const [insights, habits] = await Promise.all([api.get(`/insights?timezone=${timezone}&day=${day}`), api.get(`/insights/habits?timezone=${timezone}`)]);
      if (reqRef.current !== seq) return;
      setData(insights);
      setLearned(habits);
      setError('');
    } catch (err) {
      if (reqRef.current !== seq) return;
      setError(err?.message || 'Please try again.');
    } finally {
      if (reqRef.current === seq) setLoading(false);
    }
  }, [day]);

  useEffect(() => {
    document.title = 'Insights · BolBhai';
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const dismiss = async (suggestion) => {
    try {
      await api.post('/insights/habits/dismiss', { prompt: suggestion.prompt });
      setLearned((l) =>
        l?.habits ? { ...l, habits: { ...l.habits, suggestions: (l.habits.suggestions || []).filter((s) => s !== suggestion) } } : l,
      );
    } catch (err) {
      notify(err?.message || 'Could not remove the suggestion.', 'error');
    }
  };

  const totals = data?.totals;
  const isToday = data?.day === data?.today;
  const hours = (Array.isArray(data?.hours) ? data.hours : []).map((h) => ({
    key: h.hour,
    value: num(h[measureId]),
    name: `${hourLabel(num(h.hour))} to ${hourLabel(num(h.hour) + 1)}`,
    tick: num(h.hour) % 3 === 0 ? hourLabel(num(h.hour)) : '',
  }));
  const week = (Array.isArray(data?.week) ? data.week : []).map((d) => ({
    key: d.day,
    value: num(d[measureId]),
    name: dayLabel(d.day, { weekday: 'long', day: 'numeric', month: 'long' }),
    tick: dayLabel(d.day, { weekday: 'short' }),
    dim: d.day !== data.day,
  }));

  return (
    <div className="page">
      <div className="page-ambient" aria-hidden="true" />
      <div className="page-inner">
        <header className="page-head">
          <Orrery shape="day" className="orrery-page" />
          <div className="page-head-copy">
            <span className="section-kicker">Insights</span>
            <h1 className="page-title">Your day, hour by hour</h1>
            <p className="page-sub">
              See when you use <BrandName />, what it did for you, and what it has learned about your routine. Only you can see this.
            </p>
          </div>
          <div className="page-head-actions">
            <button type="button" className="btn btn-ghost" onClick={load} disabled={loading} aria-busy={loading} title="Reload your insights">
              <RefreshCw size={15} className={loading ? 'spin' : undefined} /> {loading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </header>

        {error ? (
          <div className="page-error" role="alert">
            <span className="page-error-icon">
              <AlertTriangle size={22} />
            </span>
            <div>
              <strong>We couldn’t load your insights</strong>
              <p>{error}</p>
            </div>
            <button type="button" className="btn btn-outline btn-sm" onClick={load} disabled={loading} aria-busy={loading}>
              <RefreshCw size={14} className={loading ? 'spin' : undefined} /> Try again
            </button>
          </div>
        ) : null}

        <div className="auto-stats">
          {[
            { icon: Clock, tint: 'amber', value: totals && spell(num(totals.minutes)), text: totals ? `Active in ${amount(num(totals.visits), ['visit', 'visits'])}` : 'Active' },
            { icon: MessageSquare, tint: 'blue', value: totals ? num(totals.messages) : undefined, text: 'Messages from you' },
            { icon: Bot, tint: 'mint', value: totals ? num(totals.actions) : undefined, text: data?.tools?.length ? `AI actions, mostly ${data.tools[0].title}` : 'AI actions' },
            { icon: Timer, tint: 'violet', value: totals && spell(Math.round(num(totals.workMs) / 60000)), text: 'The AI worked for you' },
          ].map(({ icon: Icon, tint, value, text }) => (
            <div key={tint} className="auto-stat">
              <span className={`auto-stat-icon ${tint}`}>
                <Icon size={17} />
              </span>
              <div>
                <strong>{value ?? '—'}</strong>
                <span>{text}</span>
              </div>
            </div>
          ))}
        </div>

        <section className="auto-section" aria-label="Use by hour">
          <div className="auto-section-head">
            <div>
              <h2>
                <button type="button" className="icon-btn icon-btn-xs" onClick={() => setDay(shiftDay(data.day, -1))} disabled={!data} aria-label="Previous day">
                  <ChevronLeft size={16} />
                </button>
                {!data ? 'Today' : isToday ? 'Today' : dayLabel(data.day, { weekday: 'long', day: 'numeric', month: 'long' })}
                <button type="button" className="icon-btn icon-btn-xs" onClick={() => setDay(shiftDay(data.day, 1))} disabled={!data || isToday} aria-label="Next day">
                  <ChevronRight size={16} />
                </button>
              </h2>
              <p>{measure.label} in every hour of the day{data ? `, ${String(data.timezone || localTimezone()).replace(/_/g, ' ')} time` : ''}.</p>
            </div>
            <div className="auto-toolbar">
              <div className="segmented" role="group" aria-label="What the charts show">
                {MEASURES.map((m) => (
                  <button key={m.id} type="button" className={cn('segmented-btn', m.id === measureId && 'is-active')} aria-pressed={m.id === measureId} onClick={() => setMeasureId(m.id)}>
                    {m.label}
                  </button>
                ))}
              </div>
              <button type="button" className={cn('icon-btn', asTable && 'is-active')} onClick={() => setAsTable((v) => !v)} aria-pressed={asTable} title="Show as a table" aria-label="Show as a table">
                <Table2 size={16} />
              </button>
            </div>
          </div>

          <div className="insight-card">
            {!data ? (
              <div className="bar-loading" aria-hidden="true" />
            ) : asTable ? (
              <SectionBoundary>
                <div className="insight-table">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Hour</th>
                        {MEASURES.map((m) => (
                          <th key={m.id} scope="col">
                            {m.id === 'minutes' ? 'Minutes active' : m.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(Array.isArray(data.hours) ? data.hours : []).map((h) => (
                        <tr key={h.hour}>
                          <th scope="row">{hourLabel(h.hour)}</th>
                          {MEASURES.map((m) => (
                            <td key={m.id}>{num(h[m.id])}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </SectionBoundary>
            ) : (
              <SectionBoundary>
                <BarChart bars={hours} unit={measure.unit} label={`${measure.label} by hour`} />
                {hours.every((h) => !h.value) ? <p className="insight-note">Nothing recorded for this day. Use fills the chart from the first minute.</p> : null}
              </SectionBoundary>
            )}
          </div>
        </section>

        <div className="insight-pair">
          <section className="auto-section" aria-label="Use by day">
            <div className="auto-section-head">
              <div>
                <h2>Seven days</h2>
                <p>Choose a day to open it above.</p>
              </div>
            </div>
            <div className="insight-card is-week">
              {data ? (
                <SectionBoundary>
                  <BarChart bars={week} unit={measure.unit} label={`${measure.label} by day`} onPick={(b) => setDay(b.key)} />
                </SectionBoundary>
              ) : (
                <div className="bar-loading" aria-hidden="true" />
              )}
            </div>
          </section>

          <section className="auto-section" aria-label="Learned from your routine">
            <div className="auto-section-head">
              <div>
                <h2>
                  What <BrandName /> learned
                </h2>
                <p>From your own chats.</p>
              </div>
            </div>
            <div className="insight-card">
              {learned ? (
                <SectionBoundary>
                  <Learned learned={learned} onSetUp={(template) => navigate('/autopilot', { state: { template } })} onDismiss={dismiss} />
                </SectionBoundary>
              ) : (
                <div className="bar-loading" aria-hidden="true" />
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
