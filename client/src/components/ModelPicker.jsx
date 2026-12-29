import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { AlertTriangle, Check, ChevronDown, Laptop, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { api } from '../lib/api.js';
import { cn } from '../lib/utils.js';
import { useApp } from '../context/AppContext.jsx';
import { agyTopGeminiModels, connectOpenRouter, EFFORTS, isAgyTopGemini, isPcModel, LEVELS, modelName, useBridge } from '../lib/models.js';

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
      const vw = window.innerWidth;
      // On phones (<= 640px), CSS presents .model-menu as a full-width bottom sheet.
      if (vw <= 640) {
        menu.style.width = '';
        menu.style.left = '';
        menu.style.top = '';
        menu.style.bottom = '';
        menu.style.maxHeight = '';
        menu.style.transformOrigin = 'bottom center';
        menu.style.visibility = 'visible';
        return;
      }
      const r = btn.getBoundingClientRect();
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
    document.addEventListener('pointerdown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDoc);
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
            <>
              <div className="model-menu-backdrop" onClick={() => setOpen(false)} aria-hidden="true" />
              <div ref={menuRef} className="model-menu" role="listbox" aria-label={title} style={{ visibility: 'hidden' }}>
                <div className="model-menu-handle" aria-hidden="true" />
                <div className="model-menu-head">
                  <span>{head}</span>
                  <em>{headNote}</em>
                </div>
                {children}
                {foot ? <div className="model-menu-foot">{foot}</div> : null}
              </div>
            </>,
            document.body,
          )
        : null}
    </div>
  );
}

/** Four rising bars and a word: how smart a model is. */
function Smartness({ level }) {
  return (
    <span className="model-level">
      <span className="effort-bars" aria-hidden="true">
        {LEVELS.slice(1).map((name, i) => (
          <i key={name} className={cn(i < level && 'is-on')} />
        ))}
      </span>
      {LEVELS[level]}
    </span>
  );
}

const releasedIn = (day) => (day ? `Released ${new Date(day).toLocaleDateString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' })}.` : '');

function Option({ active, name, tag, level, text, onPick }) {
  return (
    <button type="button" role="option" aria-selected={active} className={cn('model-option', active && 'is-active')} onClick={onPick}>
      <span className="model-option-main">
        <strong>{name}</strong>
        {tag ? <span className="model-tag">{tag}</span> : null}
        {level ? <Smartness level={level} /> : null}
      </span>
      {text ? <span className="model-option-desc">{text}</span> : null}
      {active ? <Check size={15} className="model-option-check" /> : null}
    </button>
  );
}

const tagOf = (m) => {
  if (m.provider) return ''; // the group's name says whose it is
  return m.free ? 'Free' : 'Your plan';
};
const isFreeOpenCode = (m) => m.free && m.id.startsWith('opencode:');

/** One provider's models under its name. limit = show only that many, for companies that offer hundreds. */
function ModelGroup({ name, models, value, pick, limit = models.length }) {
  if (!models.length) return null;
  return (
    <div role="group" aria-label={name}>
      <div className="model-menu-engine">{name}</div>
      {models.slice(0, limit).map((m) => (
        <Option key={m.id} active={value === m.id} name={m.name} tag={tagOf(m)} level={m.level} text={[m.description, releasedIn(m.released)].filter(Boolean).join(' ')} onPick={() => pick(m.id)} />
      ))}
      {models.length > limit ? (
        <div className="model-menu-note">
          <span>{models.length - limit} more. Type a name above to find them.</span>
        </div>
      ) : null}
    </div>
  );
}

function ConnectOpenRouter() {
  const { notify } = useApp();
  return (
    <div role="group" aria-label="OpenRouter">
      <div className="model-menu-engine">More free answers</div>
      <div className="model-menu-note">
        <span>Optional: a free OpenRouter account gives you 50 more free requests a day that you share with nobody.</span>
        <button type="button" onClick={() => connectOpenRouter().catch((err) => notify(err.message, 'error'))}>
          Connect OpenRouter
        </button>
      </div>
    </div>
  );
}

function ComputerModels({ bridge, value, pick, filter }) {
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
      'Connect your PC bridge to use Google Antigravity (Gemini Neon, Carbon, Helium, Hydrogen) and OpenCode (DeepSeek, Muse, free) right here.',
      'Connect a computer',
    );
  }
  if (!bridge.info?.agents) return connect('Your PC runs an older bridge that cannot share its models.', 'Get the new command');
  if (!bridge.engines) {
    return (
      <div className="model-menu-note">
        <span>
          <Loader2 size={12} className="spin" /> Loading Google Antigravity and OpenCode models from your PC…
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
      <ModelGroup
        key={engine.id}
        name={engine.id === 'agy' ? `${engine.name} · More` : engine.name}
        models={filter(engine.models.filter((m) => !isFreeOpenCode(m) && !isAgyTopGemini(m)))}
        value={value}
        pick={pick}
      />
    ),
  );
}

export function ModelPicker({ value, onChange, meta, metaError, disabled, allowPc = true, eagerPc = false }) {
  const { user } = useApp();
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [find, setFind] = useState('');
  const [overrideBridge, setOverrideBridge] = useState(null);
  const polledBridge = useBridge(allowPc && (eagerPc || open || isPcModel(value)));
  const bridge = overrideBridge?.lastSeen && (!polledBridge?.lastSeen || overrideBridge.lastSeen >= polledBridge.lastSeen) ? overrideBridge : polledBridge;
  const all = meta?.models || [];
  const wanted = find.trim().toLowerCase();
  const matching = (list) => (wanted ? list.filter((m) => `${m.name} ${m.id}`.toLowerCase().includes(wanted)) : list);
  const models = matching(all);
  const own = models.filter((m) => m.provider === 'own');
  const ownAccounts = [...new Set(own.map((m) => m.id.split('/')[0]))];
  const openRouter = user?.openRouter || meta?.openRouterShared;
  const agyGeminiOnPc = allowPc ? matching(agyTopGeminiModels(bridge)) : [];
  const freeOnPc = allowPc ? matching((bridge?.engines || []).flatMap((e) => e.models).filter(isFreeOpenCode)) : [];
  const onPc = allowPc && isPcModel(value);
  const pick = (id) => {
    onChange(id);
    setOpen(false);
    setFind('');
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
  else if (value) {
    const chosen = all.find((m) => m.id === value);
    sub = [LEVELS[chosen?.level], chosen?.provider === 'own' ? 'your key' : 'free'].filter(Boolean).join(' · ');
    if (!chosen) sub = 'Auto answers';
  }

  return (
    <PickerMenu
      label={modelName(value, meta, bridge)}
      sub={sub}
      glyph={onPc ? <Laptop size={15} /> : <Sparkles size={15} />}
      title="Choose the model for this chat"
      head="Model"
      headNote="Free for everyone"
      foot={
        allowPc
          ? 'Free models may keep what you send, to make them better: never send passwords or private papers. Antigravity & OpenCode run on your own PC via ACP with your signed-in accounts, ask before risky commands, and still need internet.'
          : 'Free models may keep what you send, to make them better: never send passwords or private papers.'
      }
      disabled={disabled}
      open={open}
      setOpen={setOpen}
    >
      {all.length > 12 ? (
        <input className="input model-find" type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a model…" aria-label="Find a model" />
      ) : null}
      {all.length ? (
        <>
          {wanted ? null : (
            <Option
              active={!value}
              name="Auto"
              tag="Recommended"
              text="A quick model for easy questions, the smartest one for hard work. It switches by itself when one is busy or at its limit."
              onPick={() => pick('')}
            />
          )}
          <ModelGroup name="Ready to use · no account needed" models={models.filter((m) => !['openrouter', 'own'].includes(m.provider))} value={value} pick={pick} />
          <ModelGroup name="Google Antigravity · Top Gemini (on your PC)" models={agyGeminiOnPc} value={value} pick={pick} />
          <ModelGroup name="OpenCode on your PC · free" models={freeOnPc} value={value} pick={pick} />
          {openRouter ? (
            <ModelGroup name="With your OpenRouter account · free" models={models.filter((m) => m.provider === 'openrouter')} value={value} pick={pick} />
          ) : (
            <ConnectOpenRouter />
          )}
          {wanted && !models.length && !agyGeminiOnPc.length && !freeOnPc.length ? (
            <div className="model-menu-note">
              <span>No model has “{find.trim()}” in its name.</span>
            </div>
          ) : null}
        </>
      ) : (
        <div className="model-menu-empty">
          <AlertTriangle size={15} />
          <span>{metaError || 'The list of models could not be loaded. Please reload the page.'}</span>
        </div>
      )}
      <div className="model-menu-head model-menu-head-pc">
        <span>Your own keys (BYOK)</span>
        {ownAccounts.length ? <em>Only for you</em> : null}
      </div>
      {ownAccounts.map((account) => {
        const list = own.filter((m) => m.id.startsWith(`${account}/`));
        return <ModelGroup key={account} name={list[0].providerName} models={list} limit={wanted ? 100 : 20} value={value} pick={pick} />;
      })}
      <div className="model-menu-note">
        {ownAccounts.length ? null : <span>Have a key from OpenAI, Anthropic, Google or any other AI company? BolBhai can think with its models too.</span>}
        <Link to="/settings#own-ai">{ownAccounts.length ? 'Manage your keys' : 'Add your own key'}</Link>
      </div>
      {allowPc ? (
        <>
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
          <ComputerModels bridge={bridge} value={value} pick={pick} filter={matching} />
        </>
      ) : null}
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
