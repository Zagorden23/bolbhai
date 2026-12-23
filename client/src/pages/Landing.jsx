import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  AudioLines,
  Brain,
  Check,
  Clock,
  Compass,
  Eye,
  FileCode2,
  Gauge,
  Globe,
  Layers,
  MessageSquare,
  MonitorUp,
  MousePointerClick,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import { BrandName, Logo } from '../components/Logo.jsx';
import Orrery from '../components/Orrery.jsx';
import KarjakOverlay from '../components/KarjakOverlay.jsx';
import CompanionCursor from '../components/CompanionCursor.jsx';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';

const CAPABILITIES = [
  {
    icon: Eye,
    tint: 'cyan',
    title: 'Live Screen Vision & Interactive Overlays (Guide)',
    text: 'Streams live screen frames transiently (zero storage) to an AI that can see and projects glowing boxes, arrows, numbered step badges, and callouts directly over your UI.',
    wide: true,
  },
  {
    icon: MousePointerClick,
    tint: 'amber',
    title: 'Autonomous AI Cursor & Safety Gate (Act)',
    text: 'Operates live interactive web sandboxes and apps with a dedicated AI Companion Cursor, pausing on sensitive actions for your 1-click Approval Pill.',
    wide: true,
  },
  {
    icon: AudioLines,
    tint: 'violet',
    title: 'Unified Voice + Text & Mid-Task Steering',
    text: 'Real 5-bar Web Audio waveform, Ctrl+D voice/text flip, spoken replies, and instant mid-task interruption or Esc × 2 emergency stop.',
  },
  {
    icon: Globe,
    tint: 'blue',
    title: 'Live Web Search, Reader & DOM Inspector',
    text: 'Searches live indexes, extracts primary sources, inspects real webpage DOM controls, and cites every claim inline.',
  },
  {
    icon: Layers,
    tint: 'mint',
    title: 'Real Working Artifacts & Routines',
    text: 'Builds self-contained HTML apps, dashboards, SVGs, and reports — auto-mounted straight onto the Karjak Live Stage and saved in MongoDB.',
  },
  {
    icon: Clock,
    tint: 'orange',
    title: '24/7 Autopilot & Flight Recorder',
    text: 'Schedule recurring briefs with Brevo email delivery, replay saved /run routines, and export Markdown Flight Recorder audit logs.',
  },
];

const MODES = [
  { id: 'guide', icon: Eye, name: 'Guide (Show)', line: 'Visual boxes, arrows & step badges without touching controls.', color: '#9fe3e8' },
  { id: 'act', icon: MousePointerClick, name: 'Act (Do)', line: 'Dedicated AI cursor + live execution with Human-in-the-Loop Guard.', color: '#f6b76b' },
  { id: 'agent', icon: Zap, name: 'Agent', line: 'All 23 live tools chained autonomously end to end.', color: '#9de8b8' },
  { id: 'research', icon: Compass, name: 'Research', line: 'Multi-source web verification with inline citations.', color: '#aac9f0' },
  { id: 'create', icon: Sparkles, name: 'Create', line: 'Complete interactive HTML apps, charts, SVGs & docs.', color: '#d8bdf5' },
  { id: 'chat', icon: MessageSquare, name: 'Chat', line: 'Fast direct answers with search and code sandbox.', color: '#ffaac6' },
];

// Positions are per mille of the demo app panel, whose rows keep their proportions at every width.
const STAGE_PRESETS = {
  guide: {
    label: 'Guide (Show)',
    prompt: '“Where do I switch theme and filter high priority?”',
    overlays: [
      { id: 'p1', kind: 'step', x: 660, y: 240, stepNumber: 1, label: 'Toggle theme here', color: 'cyan' },
      { id: 'p2', kind: 'box', x: 25, y: 545, width: 950, height: 165, label: 'Priority queue', color: 'amber' },
      { id: 'p3', kind: 'arrow', x: 370, y: 140, toX: 640, toY: 125, color: 'cyan' },
    ],
    cursor: { visible: false, x: 500, y: 500, label: '' },
    status: 'Guide mode projects live SVG overlays — zero clicks executed.',
  },
  act: {
    label: 'Act (Do)',
    prompt: '“Switch to Light mode and add a deploy task.”',
    overlays: [
      { id: 'a1', kind: 'pointer', x: 800, y: 125, color: 'amber' },
    ],
    cursor: { visible: true, x: 800, y: 125, label: 'Clicking "Light Mode"', clicking: true },
    status: 'Act mode animates the AI Companion Cursor and executes live DOM actions.',
  },
  guard: {
    label: 'Safety Guard',
    prompt: '“Email the Q4 summary to my inbox.”',
    overlays: [
      { id: 'g1', kind: 'callout', x: 120, y: 495, label: 'Paused by the Safety Gate', color: 'rose' },
    ],
    cursor: { visible: true, x: 760, y: 660, label: 'Waiting for Approve ✓', clicking: false },
    status: 'Sensitive actions pause on the server until you click Approve or Reject.',
  },
};

export default function Landing() {
  const { user } = useApp();
  const [liveStatus, setLiveStatus] = useState(null);
  const [previewTab, setPreviewTab] = useState('guide');
  const [previewLight, setPreviewLight] = useState(false);

  useEffect(() => {
    api
      .get('/meta/status')
      .then((d) => setLiveStatus(d))
      .catch(() => setLiveStatus(null));
  }, []);

  const preset = STAGE_PRESETS[previewTab];

  return (
    <div className="landing">
      <div className="landing-bg" aria-hidden="true">
        <div className="orb orb-1" />
        <div className="orb orb-2" />
        <div className="orb orb-3" />
        <div className="landing-grid" />
      </div>

      <header className="landing-nav">
        <Logo to="/" size={32} />
        <nav className="landing-links" aria-label="Primary">
          <a href="#capabilities">Capabilities</a>
          <a href="#modes">Modes</a>
          <a href="#autopilot">Autopilot</a>
        </nav>
        <div className="landing-nav-actions">
          {user ? (
            <>
              <Link to="/app" className="btn btn-ghost">
                Chat workspace
              </Link>
              <Link to="/karjak" className="btn btn-primary">
                Launch Karjak Live <ArrowRight size={15} />
              </Link>
            </>
          ) : (
            <>
              <Link to="/login" className="btn btn-ghost">
                Sign in
              </Link>
              <Link to="/signup" className="btn btn-primary">
                Launch Karjak Free <ArrowRight size={15} />
              </Link>
            </>
          )}
        </div>
      </header>

      <main>
        <section className="hero">
          <div className="hero-copy">
            <div className="eyebrow">
              <span className="eyebrow-dot" />
              Screen-aware AI agent
              <span className="eyebrow-sep" />
              <span className="eyebrow-muted">live screen · voice · cursor · guard</span>
            </div>
            <h1>
              See your screen. Hear your voice. <em>Get it done live.</em>
            </h1>
            <p className="hero-sub">
              <BrandName /> is a full-stack MERN AI agentic platform built for real-time screen vision, on-screen visual guidance,
              autonomous cursor execution, human-in-the-loop safety confirmations, sandboxed code, and scheduled autopilot.
            </p>
            <div className="hero-cta">
              <Link to={user ? '/karjak' : '/signup'} className="btn btn-primary btn-lg">
                {user ? 'Open Karjak Live' : 'Start live session'} <ArrowRight size={17} />
              </Link>
              <Link to={user ? '/app' : '/login'} className="btn btn-outline btn-lg">
                {user ? 'Open Chat & Artifacts' : 'Sign in'}
              </Link>
            </div>
            <div className="hero-proof">
              <div className="proof-avatars" aria-hidden="true">
                <span style={{ background: '#f6b76b' }}>G</span>
                <span style={{ background: '#9de8b8' }}>A</span>
                <span style={{ background: '#d8bdf5' }}>S</span>
              </div>
              <p>
                <strong>Live backend status:</strong>{' '}
                {liveStatus ? (
                  <>
                    MongoDB {liveStatus.db ? 'connected' : 'offline'} ·{' '}
                    {liveStatus.providerConfigured ? `${liveStatus.modelCount || 5} live AI models ready` : 'Bring any free AI account'} · v{liveStatus.version}
                  </>
                ) : (
                  <>
                    Connecting to the <BrandName /> live server…
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="hero-stage" aria-label="Interactive Karjak engine preview">
            <div className="stage-glow" aria-hidden="true" />
            <Orrery className="orrery-hero" />
            <div className="sd-landing-stage">
              <div className="sd-landing-bar">
                <div className="sd-landing-tabs">
                  <button type="button" className={previewTab === 'guide' ? 'is-active' : ''} onClick={() => setPreviewTab('guide')}>
                    <Eye size={13} /> Guide (Show)
                  </button>
                  <button
                    type="button"
                    className={previewTab === 'act' ? 'is-active' : ''}
                    onClick={() => {
                      setPreviewTab('act');
                      setPreviewLight((v) => !v);
                    }}
                  >
                    <MousePointerClick size={13} /> Act (Do)
                  </button>
                  <button type="button" className={previewTab === 'guard' ? 'is-active' : ''} onClick={() => setPreviewTab('guard')}>
                    <ShieldCheck size={13} /> Safety Guard
                  </button>
                </div>
                <span className="sd-hud-chip is-zero">
                  <Gauge size={11} /> {liveStatus?.topModel || 'Gemini'}
                </span>
              </div>

              <div
                className="sd-landing-canvas"
                style={previewLight ? { background: '#fff6e8', color: '#2a1a0e' } : undefined}
              >
                <div className="sd-landing-app" style={previewLight ? { background: '#fffaf2', borderColor: 'rgba(70,42,24,.16)' } : undefined}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <strong>Demo app</strong>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      style={previewLight ? { color: 'inherit', borderColor: 'rgba(70,42,24,.3)' } : undefined}
                      onClick={() => setPreviewLight((v) => !v)}
                    >
                      {previewLight ? 'Light Mode' : 'Dark Mode'}
                    </button>
                  </div>
                  <div className="sd-landing-app-row">
                    <span>Live screen stream</span>
                    <span className="pill pill-success">Zero retention</span>
                  </div>
                  <div className="sd-landing-app-row">
                    <span>23 real agent tools</span>
                    <span className="pill">Active</span>
                  </div>
                  <div className="sd-landing-app-row">
                    <span>Human approval gate</span>
                    <span className="pill">Protected</span>
                  </div>
                  <KarjakOverlay annotations={preset.overlays} />
                  <CompanionCursor cursor={preset.cursor} />
                </div>

                <div className="sd-landing-log" style={{ color: '#fff4e6' }}>
                  <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#f6b76b', fontWeight: 700 }}>
                    Interactive Preview · {preset.label}
                  </div>
                  <div>
                    <strong>Prompt:</strong> {preset.prompt}
                  </div>
                  <div style={{ color: '#cdb094' }}>{preset.status}</div>
                  <Link to={user ? '/karjak' : '/signup'} className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start', marginTop: 'auto' }}>
                    Run for real in Karjak Live <ArrowRight size={13} />
                  </Link>
                </div>
              </div>

              <div className="sd-landing-foot">
                <span>Click tabs above to test real overlay & cursor components — sign in to run live AI sessions.</span>
                <span>Ctrl+Shift+Space capsule · Esc×2 kill-switch</span>
              </div>
            </div>
          </div>
        </section>

        <section className="stat-strip" aria-label="BolBhai capabilities">
          <div className="stat">
            <strong>23</strong>
            <span>real backend & visual tools</span>
          </div>
          <div className="stat">
            <strong>6</strong>
            <span>Karjak & agent modes</span>
          </div>
          <div className="stat">
            <strong>0 B</strong>
            <span>screen frames stored on disk</span>
          </div>
          <div className="stat">
            <strong>24/7</strong>
            <span>autopilot & routines</span>
          </div>
        </section>

        <section id="capabilities" className="section">
          <div className="section-head">
            <span className="section-kicker">Real Architecture</span>
            <h2>
              Real tools, real runs.
              <br />
              <em>Zero fake demos.</em>
            </h2>
            <p>Every tool, overlay, cursor action, safety confirmation, and schedule executes live through Express, MongoDB, React, and Gemini.</p>
          </div>
          <div className="bento">
            {CAPABILITIES.map((cap) => {
              const Icon = cap.icon;
              return (
                <article key={cap.title} className={`bento-card tint-${cap.tint} ${cap.wide ? 'bento-wide' : ''}`}>
                  <span className="bento-icon">
                    <Icon size={19} />
                  </span>
                  <h3>{cap.title}</h3>
                  <p>{cap.text}</p>
                </article>
              );
            })}
          </div>
        </section>

        <section id="modes" className="section modes-section">
          <div className="section-head">
            <span className="section-kicker">Six modes, one Karjak workspace</span>
            <h2>
              Show it, do it, research it, or <em>ship it.</em>
            </h2>
          </div>
          <div className="mode-showcase">
            {MODES.map((m) => {
              const Icon = m.icon;
              return (
                <article key={m.id} className="mode-card" style={{ '--mode-color': m.color }}>
                  <span className="mode-card-icon">
                    <Icon size={19} />
                  </span>
                  <span className="mode-card-tag">{m.name}</span>
                  <p>{m.line}</p>
                </article>
              );
            })}
          </div>
        </section>

        <section id="autopilot" className="section autopilot-band">
          <div className="autopilot-band-inner">
            <div className="autopilot-glow" aria-hidden="true" />
            <span className="section-kicker">Autopilot & Routines</span>
            <h2>
              Save a routine once. <em>Run it anytime.</em>
            </h2>
            <p>
              Trigger any multi-step workflow with <code>/run</code> from the Karjak Capsule, or schedule it daily/weekly with Brevo email delivery and a full Flight Recorder audit log.
            </p>
            <div className="autopilot-band-cta">
              <Link to={user ? '/karjak' : '/signup'} className="btn btn-primary btn-lg">
                {user ? (
                  'Open Karjak Live'
                ) : (
                  <span>
                    Launch <BrandName />
                  </span>
                )}{' '}
                <ArrowRight size={17} />
              </Link>
              <span className="autopilot-note">
                <Check size={14} /> Pure JS/JSX MERN · Render-ready
              </span>
            </div>
          </div>
        </section>
      </main>

      <footer className="landing-foot">
        <div className="landing-foot-inner">
          <div className="foot-brand">
            <Logo size={28} />
            <p>Real-time screen-aware autonomous AI workspace powered by MERN + Gemini Vision + Karjak overlays.</p>
          </div>
          <div className="foot-links">
            <div>
              <strong>Product</strong>
              <a href="#capabilities">Capabilities</a>
              <a href="#modes">Modes</a>
              <a href="#autopilot">Autopilot</a>
            </div>
            <div>
              <strong>Workspace</strong>
              <Link to={user ? '/karjak' : '/signup'}>Karjak Live</Link>
              <Link to={user ? '/app' : '/login'}>Chat Workspace</Link>
              <Link to={user ? '/library' : '/signup'}>Library</Link>
            </div>
          </div>
        </div>
        <div className="landing-foot-base">
          <span>
            © {new Date().getFullYear()} <BrandName />.
          </span>
          <span className="foot-status">
            <i /> {liveStatus?.db ? 'Live & connected' : 'Ready'}
          </span>
        </div>
      </footer>
    </div>
  );
}
