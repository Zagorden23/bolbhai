import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Check, ChevronDown, Laptop, Loader2, Sparkles } from 'lucide-react';
import { cn } from '../lib/utils.js';
import { EFFORTS, isPcModel, modelName, useBridge } from '../lib/models.js';

/** Button + dropdown shared by the model and the effort picker. */
function PickerMenu({ label, sub, glyph, title, head, headNote, foot, disabled, open, setOpen, children }) {
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => {
      if (!ref.current?.contains(e.target)) setOpen(false);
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
      {open ? (
        <div className="model-menu" role="listbox" aria-label={title}>
          <div className="model-menu-head">
            <span>{head}</span>
            <em>{headNote}</em>
          </div>
          {children}
          {foot ? <div className="model-menu-foot">{foot}</div> : null}
        </div>
      ) : null}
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
    return connect('Connect your PC to use OpenCode (DeepSeek, Muse and more, free) and Antigravity (Gemini Neon, Claude) here.', 'Connect this computer');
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
  return bridge.engines.map((engine) => (
    <div key={engine.id} role="group" aria-label={engine.name}>
      <div className="model-menu-engine">{engine.name}</div>
      {engine.error ? (
        <div className="model-menu-note">
          <span>{engine.error}</span>
        </div>
      ) : null}
      {engine.models.map((m) => (
        <Option key={m.id} active={value === m.id} name={m.name} tag={m.free ? 'Free' : 'Your plan'} onPick={() => pick(m.id)} />
      ))}
    </div>
  ));
}

export function ModelPicker({ value, onChange, meta, metaError, disabled }) {
  const [open, setOpen] = useState(false);
  const bridge = useBridge(open || isPcModel(value));
  const models = meta?.models || [];
  const onPc = isPcModel(value);
  const pick = (id) => {
    onChange(id);
    setOpen(false);
  };

  let sub = 'Best model for the job';
  if (onPc) sub = bridge && !bridge.online ? 'Your PC is offline' : 'On your PC';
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
            text="Starts with the best model for your effort level and switches if one reaches its free limit."
            onPick={() => pick('')}
          />
          {models.map((m) => (
            <Option key={m.id} active={value === m.id} name={m.name} tag={m.tag} text={m.description} onPick={() => pick(m.id)} />
          ))}
        </>
      ) : (
        <div className="model-menu-empty">
          <AlertTriangle size={15} />
          <span>{metaError || 'No AI model is configured on the server. Add GEMINI_API_KEY and restart.'}</span>
        </div>
      )}
      <div className="model-menu-head model-menu-head-pc">
        <span>Your computer</span>
        {bridge ? <em>{bridge.online ? 'Connected' : 'Not connected'}</em> : null}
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
