import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { AlertTriangle, Check, ChevronDown, Laptop, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { api } from '../lib/api.js';
import { cn } from '../lib/utils.js';
import { useApp } from '../context/AppContext.jsx';
import { connectOpenRouter, EFFORTS, isPcModel, modelName, useBridge } from '../lib/models.js';

/**
 * Button + dropdown shared by the model and the effort picker.
 *
 * The menu is portalled to <body> and positioned `fixed` from the button's
 * rect (clamped to the viewport, flipping above the button when there is no
 * room below). It used to be absolutely positioned inside the page header,
 * so ancestors trapped it: Karjak's topbar had no positioning/z-index of its
 * own (its menu painted under the stage/dock layers below it, and on narrow
 * screens the menu anchored to whatever positioned ancestor it could find),
 * and `overflow: hidden` shells clipped it. A portal escapes all of that —
 * the menu always paints above the header, the stage toolbar and the dock
 * tabs it overlaps, and dismissing it leaves those tabs untouched.
 */
function PickerMenu({ label, sub, glyph, title, head, headNote, foot, disabled, open, setOpen, align = 'end', children }) {
  const ref = useRef(null);
  const btnRef = useRef(null);
  const menuRef = useRef(null);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const place = (e) => {
      const btn = btnRef.current;
      const menu = menuRef.current;
      if (!btn || !menu || e?.target === menu) return;
      const r = btn.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const PAD = 10;
      const GAP = 8;
      const width = Math.min(348, vw - PAD * 2);
      let left = align === 'start' ? r.left : r.right - width;
      left = Math.max(PAD, Math.min(left, Math.max(PAD, vw - PAD - width)));
      const below = vh - r.bottom - GAP - PAD;
      const above = r.top - GAP - PAD;
      const flip = below < 240 && above > below;
      menu.style.width = `${width}px`;
      menu.style.left = `${left}px`;
      menu.style.maxHeight = `${Math.max(160, Math.min(560, flip ? above : below))}px`;
      if (flip) {
        menu.style.top = 'auto';
        menu.style.bottom = `${vh - r.top + GAP}px`;
        menu.style.transformOrigin = align === 'start' ? 'bottom left' : 'bottom right';
      } else {
        menu.style.bottom = 'auto';
        menu.style.top = `${r.bottom + GAP}px`;
        menu.style.transformOrigin = align === 'start' ? 'top left' : 'top right';
      }
      menu.style.visibility = 'visible';
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, align]);

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => {
      if (!ref.current?.contains(e.target) && !menuRef.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation(); // closing a menu is not the first half of the Esc x2 emergency stop
      setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, setOpen]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled, setOpen]);

  return (
    <div className="model-picker" ref={ref}>
      <button
        ref={btnRef}
        type="button"
        className={cn('model-btn', open && 'is-open')}
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${head}: ${label}`}
        title={title}
      >
        <span className="model-btn-glyph">{glyph}</span>
        <span className="model-btn-text">
          <strong>{label}</strong>
          <em>{sub}</em>
        </span>
        <ChevronDown size={14} className={cn('model-btn-chev', open && 'open')} />
      </button>
      {open
        ? createPortal(
            <div ref={menuRef} className="model-menu" role="listbox" aria-label={title} style={{ visibility: 'hidden' }}>
              <div className="model-menu-head">
                <span>{head}</span>
                <em>{headNote}</em>
              </div>
              {children}
              {foot ? <div className="model-menu-foot">{foot}</div> : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

function Option({ active, name, tag, text, onPick }) {
  return (
    <button type="button" role="option" aria-selected={active} className={cn('model-option', active && 'is-active')} onClick={onPick}>
      <span className="model-option-main">
        <strong>{name}</strong>
        {tag ? <span className="model-tag">{tag}</span> : null}
      </span>
      {text ? <span className="model-option-desc">{text}</span> : null}
      {active ? <Check size={15} className="model-option-check" /> : null}
    </button>
  );
}

const isFreeOpenCode = (m) => m.free && m.id.startsWith('opencode:');

/** One provider's models under its name. */
function ModelGroup({ name, models, value, pick }) {
  if (!models.length) return null;
  return (
    <div role="group" aria-label={name}>
      <div className="model-menu-engine">{name}</div>
      {models.map((m) => (
        <Option key={m.id} active={value === m.id} name={m.name} tag={m.tag || (m.free ? 'Free' : 'Your plan')} text={m.description} onPick={() => pick(m.id)} />
      ))}
    </div>
  );
}

function ConnectOpenRouter() {
  const { notify } = useApp();
  return (
    <div role="group" aria-label="OpenRouter">
      <div className="model-menu-engine">OpenRouter · free</div>
      <div className="model-menu-note">
        <span>GLM 5.3, INTELLECT-4, Particle-1 and more, with your own free requests every day. Connect a free account once.</span>
        <button type="button" onClick={() => connectOpenRouter().catch((err) => notify(err.message, 'error'))}>
          Connect OpenRouter
        </button>
      </div>
    </div>
  );
}

function ComputerModels({ bridge, value, pick }) {
  const connect = (text, action) => (
    <div className="model-menu-note">
      <span>{text}</span>
      <Link to="/karjak" state={{ stage: 'desktop' }}>
        {action}
      </Link>
    </div>
  );
  if (!bridge) return null;
  if (!bridge.online) {
    return connect(
      'Optional: connect a PC to use its OpenCode (DeepSeek, Muse and more, free) and Antigravity (Gemini Neon, Claude) here. Without one, the models above do everything.',
      'Connect a computer',
    );
  }
  if (!bridge.info?.agents) return connect('Your PC runs an older bridge that cannot share its models.', 'Get the new command');
  if (!bridge.engines) {
    return (
      <div className="model-menu-note">
        <span>
          <Loader2 size={12} className="spin" /> Looking for OpenCode and Antigravity on your PC…
        </span>
      </div>
    );
  }
  if (!bridge.engines.length) {
    return (
      <div className="model-menu-note">
        <span>OpenCode and Antigravity were not found on your PC. Install one, sign in, then restart the bridge.</span>
      </div>
    );
  }
  return bridge.engines.map((engine) =>
    engine.error ? (
      <div key={engine.id} role="group" aria-label={engine.name}>
        <div className="model-menu-engine">{engine.name}</div>
        <div className="model-menu-note">
          <span>{engine.error}</span>
        </div>
      </div>
    ) : (
      <ModelGroup key={engine.id} name={engine.name} models={engine.models.filter((m) => !isFreeOpenCode(m))} value={value} pick={pick} />
    ),
  );
}

export function ModelPicker({ value, onChange, meta, metaError, disabled }) {
  const { user } = useApp();
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [overrideBridge, setOverrideBridge] = useState(null);
  const polledBridge = useBridge(open || isPcModel(value));
  const bridge = overrideBridge?.lastSeen && (!polledBridge?.lastSeen || overrideBridge.lastSeen >= polledBridge.lastSeen) ? overrideBridge : polledBridge;
  const models = meta?.models || [];
  const openRouter = user?.openRouter || meta?.openRouterShared;
  const freeOnPc = (bridge?.engines || []).flatMap((e) => e.models).filter(isFreeOpenCode);
  const onPc = isPcModel(value);
  const pick = (id) => {
    onChange(id);
    setOpen(false);
  };
  const refreshPcModels = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const next = await api.post('/bridge/refresh-models', {});
      setOverrideBridge(next);
    } catch {
      /* next poll shows real status */
    } finally {
      setRefreshing(false);
    }
  };

  let sub = 'Best model for the job';
  if (onPc) sub = bridge && !bridge.online ? 'PC offline · Auto answers' : 'On your PC';
  else if (value) sub = models.find((m) => m.id === value)?.tag || 'Selected';

  return (
    <PickerMenu
      label={modelName(value, meta, bridge)}
      sub={sub}
      glyph={onPc ? <Laptop size={15} /> : <Sparkles size={15} />}
      title="Choose the model for this chat"
      head="Model"
      headNote="Cloud · free"
      foot="Models on your PC use your own OpenCode and Google accounts. They work in your BolBhai folder, without BolBhai's tools, memory or Library."
      disabled={disabled}
      open={open}
      setOpen={setOpen}
    >
      {models.length ? (
        <>
          <Option
            active={!value}
            name="Auto"
            tag="Recommended"
            text="Free OpenRouter models first, then free OpenCode models on your PC, then Gemini. It switches by itself when one reaches its limit."
            onPick={() => pick('')}
          />
          {openRouter ? (
            <ModelGroup name="OpenRouter · free" models={models.filter((m) => m.provider === 'openrouter')} value={value} pick={pick} />
          ) : (
            <ConnectOpenRouter />
          )}
          <ModelGroup name="OpenCode on your PC · free" models={freeOnPc} value={value} pick={pick} />
          <ModelGroup name="Google Gemini · free" models={models.filter((m) => m.provider !== 'openrouter')} value={value} pick={pick} />
        </>
      ) : (
        <div className="model-menu-empty">
          <AlertTriangle size={15} />
          <span>{metaError || 'No AI model is configured on the server. Add GEMINI_API_KEY and restart.'}</span>
        </div>
      )}
      <div className="model-menu-head model-menu-head-pc">
        <span>Your computer</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {bridge ? <em>{bridge.online ? 'Connected' : 'Not connected'}</em> : null}
          {bridge?.online && bridge.info?.agents ? (
            <button
              type="button"
              onClick={refreshPcModels}
              disabled={refreshing}
              title="Re-scan OpenCode and Google Antigravity models on your PC"
              aria-label="Refresh PC models"
              style={{ display: 'inline-flex', alignItems: 'center', padding: 2, border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer' }}
            >
              <RefreshCw size={12} className={refreshing ? 'spin' : ''} />
            </button>
          ) : null}
        </span>
      </div>
      <ComputerModels bridge={bridge} value={value} pick={pick} />
    </PickerMenu>
  );
}

export function EffortPicker({ value, onChange, disabled }) {
  const [open, setOpen] = useState(false);
  const level = Math.max(0, EFFORTS.findIndex((e) => e.id === value));
  return (
    <PickerMenu
      label={EFFORTS[level].label}
      sub="Effort"
      glyph={
        <span className="effort-bars" aria-hidden="true">
          {EFFORTS.slice(1).map((e, i) => (
            <i key={e.id} className={cn(level === 0 ? 'is-auto' : i < level && 'is-on')} />
          ))}
        </span>
      }
      title="Choose how hard the AI works"
      head="Effort"
      headNote="Speed ↔ depth"
      foot="Higher effort is slower and uses up the free daily limits sooner."
      disabled={disabled}
      open={open}
      setOpen={setOpen}
    >
      {EFFORTS.map((e, i) => (
        <Option
          key={e.id}
          active={i === level}
          name={e.label}
          text={e.text}
          onPick={() => {
            onChange(e.id);
            setOpen(false);
          }}
        />
      ))}
    </PickerMenu>
  );
}
