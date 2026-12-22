import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Eye,
  EyeOff,
  Mic,
  MicOff,
  MousePointerClick,
  PanelTopClose,
  Send,
  Sparkles,
  Square,
  Zap,
} from 'lucide-react';
import VoiceWaveform from './VoiceWaveform.jsx';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';

/**
 * Floating Karjak Top Capsule — accessible on every workspace route via Ctrl+Shift+Space.
 * Docks Top-Left / Top-Center / Top-Right, supports Ctrl+D voice/text flip,
 * Esc x2 emergency stop, and dispatches live prompts directly into Karjak Live.
 */
export default function KarjakCapsule() {
  const { notify } = useApp();
  const navigate = useNavigate();
  const location = useLocation();

  const [open, setOpen] = useState(false);
  const [dock, setDock] = useState('center');
  const [mode, setMode] = useState('guide');
  const [visionHeld, setVisionHeld] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [listening, setListening] = useState(false);

  const inputRef = useRef(null);
  const recRef = useRef(null);
  const lastEscRef = useRef(0);

  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey && e.shiftKey && e.code === 'Space') {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (open && e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        toggleMic();
      } else if (e.key === 'Escape') {
        const now = Date.now();
        if (now - lastEscRef.current < 850) {
          lastEscRef.current = 0;
          emergencyStop();
        } else {
          lastEscRef.current = now;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, listening]);

  useEffect(() => {
    const onToggle = () => setOpen((v) => !v);
    window.addEventListener('bb:toggle-capsule', onToggle);
    return () => window.removeEventListener('bb:toggle-capsule', onToggle);
  }, []);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 40);
  }, [open]);

  const emergencyStop = async () => {
    window.dispatchEvent(new CustomEvent('bb:emergency-stop'));
    try {
      await api.post('/chat/emergency-stop', {});
    } catch {
      /* best-effort */
    }
    notify('Emergency Stop triggered — active runs & pending approvals halted.', 'warning');
  };

  const toggleMic = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      notify('Browser speech recognition requires Chrome or Edge.', 'warning');
      return;
    }
    if (listening) {
      try {
        recRef.current?.stop();
      } catch {
        /* ignore */
      }
      setListening(false);
      return;
    }
    try {
      const rec = new SR();
      rec.lang = navigator.language || 'en-US';
      rec.interimResults = true;
      rec.continuous = false;
      let finalStr = '';
      rec.onresult = (ev) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
          const t = ev.results[i][0]?.transcript || '';
          if (ev.results[i].isFinal) finalStr += t;
          else interim += t;
        }
        setPrompt(`${finalStr}${interim}`.trim());
      };
      rec.onerror = () => setListening(false);
      rec.onend = () => setListening(false);
      recRef.current = rec;
      rec.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  };

  const dispatchPrompt = (e) => {
    e?.preventDefault?.();
    const clean = prompt.trim();
    if (!clean) {
      navigate('/karjak');
      setOpen(false);
      return;
    }
    setPrompt('');
    if (location.pathname === '/karjak') {
      window.dispatchEvent(new CustomEvent('bb:karjak-command', { detail: { text: clean, mode, visionHeld } }));
    } else {
      navigate('/karjak', { state: { launchPrompt: clean, launchMode: mode, visionHeld } });
    }
    setOpen(false);
  };

  if (!open) {
    // Karjak has its own command box, and on Chat the pill would cover the model and effort pickers.
    if (/^\/(karjak|app)(\/|$)/.test(location.pathname)) return null;
    return (
      <button
        type="button"
        className="sd-capsule-fab"
        onClick={() => setOpen(true)}
        title="Summon BolBhai Karjak Capsule (Ctrl+Shift+Space)"
      >
        <Sparkles size={14} />
        <span>Karjak</span>
        <kbd>Ctrl+Shift+Space</kbd>
      </button>
    );
  }

  return (
    <div className={`sd-capsule sd-dock-${dock}`} role="region" aria-label="BolBhai Karjak floating capsule">
      <div className="sd-capsule-bar">
        <button
          type="button"
          className={`sd-cap-mode ${mode === 'act' ? 'is-act' : 'is-guide'}`}
          onClick={() => setMode((m) => (m === 'guide' ? 'act' : 'guide'))}
          title="Toggle Guide (Show) vs Act (Do)"
        >
          {mode === 'act' ? <MousePointerClick size={13} /> : <Eye size={13} />}
          <span>{mode === 'act' ? 'Act' : 'Guide'}</span>
        </button>

        <button
          type="button"
          className={`sd-cap-icon ${listening ? 'is-live' : ''}`}
          onClick={toggleMic}
          title="Voice / Text flip (Ctrl+D)"
          aria-label="Toggle voice input"
        >
          {listening ? <MicOff size={14} /> : <Mic size={14} />}
          <VoiceWaveform active={listening} compact />
        </button>

        <form className="sd-cap-form" onSubmit={dispatchPrompt}>
          <input
            ref={inputRef}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={listening ? 'Listening… speak naturally' : `Ask BolBhai to ${mode === 'act' ? 'do something' : 'guide you on screen'}…`}
            aria-label="Karjak quick command"
          />
          <button type="submit" className="sd-cap-send" title="Run in Karjak Live">
            {prompt.trim() ? <Send size={13} /> : <ArrowRight size={13} />}
          </button>
        </form>

        <button
          type="button"
          className={`sd-cap-icon ${visionHeld ? 'is-blind' : ''}`}
          onClick={() => {
            setVisionHeld((v) => {
              const next = !v;
              window.dispatchEvent(new CustomEvent('bb:vision-held', { detail: { held: next } }));
              return next;
            });
          }}
          title={visionHeld ? 'Vision Blindfold ON — click to resume frames' : 'Pause screen vision (Blindfold)'}
          aria-label="Toggle vision blindfold"
        >
          {visionHeld ? <EyeOff size={14} /> : <Zap size={14} />}
        </button>

        <button type="button" className="sd-cap-stop" onClick={emergencyStop} title="Emergency Stop (Esc × 2)">
          <Square size={11} />
        </button>

        <div className="sd-cap-docks" title="Dock capsule">
          {['left', 'center', 'right'].map((pos) => (
            <button
              key={pos}
              type="button"
              className={dock === pos ? 'is-active' : ''}
              onClick={() => setDock(pos)}
              aria-label={`Dock ${pos}`}
            />
          ))}
        </div>

        <button type="button" className="sd-cap-icon" onClick={() => setOpen(false)} title="Hide capsule (Ctrl+Shift+Space)">
          <PanelTopClose size={14} />
        </button>
      </div>
    </div>
  );
}
