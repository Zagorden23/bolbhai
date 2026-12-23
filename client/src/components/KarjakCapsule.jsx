import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Eye,
  EyeOff,
  Mic,
  MousePointerClick,
  PanelTopClose,
  PhoneOff,
  Send,
  Sparkles,
  Square,
  Zap,
} from 'lucide-react';
import { BrandName } from './Logo.jsx';
import VoiceWaveform from './VoiceWaveform.jsx';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';
import { startTalk } from '../lib/voice.js';

/**
 * Floating Karjak Top Capsule — accessible on every workspace route via Ctrl+Shift+Space.
 * Docks Top-Left / Top-Center / Top-Right, holds the live voice call (Ctrl+D or the bb:talk event),
 * Esc x2 emergency stop, and dispatches live prompts directly into Karjak Live.
 */
const TALK_STATES = { connecting: 'Opening the line. You can start talking.', listening: 'Listening', thinking: 'Looking it up', speaking: 'Speaking. Talk over me any time.' };

export default function KarjakCapsule() {
  const { user, setUser, notify } = useApp();
  const navigate = useNavigate();
  const location = useLocation();

  const [open, setOpen] = useState(false);
  const [dock, setDock] = useState('center');
  const [mode, setMode] = useState('guide');
  const [visionHeld, setVisionHeld] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [talk, setTalk] = useState(null); // { state, stream, silent, heard, said, mood } while a voice call is open

  const inputRef = useRef(null);
  const talkRef = useRef(null);
  // A call outlives many renders, so its callbacks read the page and the blindfold from here.
  const nowRef = useRef({});
  nowRef.current = { path: location.pathname, visionHeld };
  const lastEscRef = useRef(0);

  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey && e.shiftKey && e.code === 'Space') {
        e.preventDefault();
        setOpen((v) => !v);
      } else if ((open || nowRef.current.path.startsWith('/karjak')) && e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        toggleTalk();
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
    window.addEventListener('bb:talk', toggleTalk);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('bb:talk', toggleTalk);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => () => talkRef.current?.end(), []);

  // How the work that was started by voice is going (KarjakStudio), so the voice can say it.
  useEffect(() => {
    const onNews = (e) => talkRef.current?.tell(e.detail);
    window.addEventListener('bb:karjak-news', onNews);
    return () => window.removeEventListener('bb:karjak-news', onNews);
  }, []);

  // A hidden capsule never keeps listening.
  useEffect(() => {
    if (!open) talkRef.current?.end();
  }, [open]);

  useEffect(() => {
    const onToggle = () => setOpen((v) => !v);
    window.addEventListener('bb:toggle-capsule', onToggle);
    return () => window.removeEventListener('bb:toggle-capsule', onToggle);
  }, []);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 40);
  }, [open]);

  /** Stops every run and waiting approval of this user, here and on the server. */
  const stopWork = () => {
    window.dispatchEvent(new CustomEvent('bb:emergency-stop'));
    return api.post('/chat/emergency-stop', {}).catch((err) => ({ error: err.message }));
  };

  const emergencyStop = async () => {
    talkRef.current?.end();
    await stopWork();
    notify('Emergency Stop triggered — active runs & pending approvals halted.', 'warning');
  };

  const launch = (text, launchMode) => {
    const { path, visionHeld: held } = nowRef.current;
    if (path === '/karjak') {
      window.dispatchEvent(new CustomEvent('bb:karjak-command', { detail: { text, mode: launchMode, visionHeld: held } }));
    } else {
      navigate('/karjak', { state: { launchPrompt: text, launchMode, visionHeld: held } });
    }
  };

  const beginTalk = () => {
    const update = (patch) => setTalk((t) => t && { ...t, ...patch });
    let failedToSave = false;
    setTalk({ state: 'connecting', stream: null, silent: '', heard: '', said: '', mood: '' });
    talkRef.current = startTalk({
      state: (state, stream) => update({ state, stream }),
      silent: (silent) => update({ silent }),
      heard: (heard) => update({ heard, said: '' }),
      said: (said) => update({ said }),
      mood: (mood) => update({ mood }),
      task: ({ task, mode: taskMode }) => launch(String(task || ''), taskMode === 'act' ? 'act' : 'guide'),
      stopTask: stopWork,
      notSaved: () => {
        if (!failedToSave) notify('Part of this talk could not be saved to your chats.', 'warning');
        failedToSave = true;
      },
      end: (message) => {
        talkRef.current = null;
        setTalk(null);
        if (message) notify(message, 'warning');
      },
    });
  };

  const toggleTalk = () => {
    if (talkRef.current) {
      talkRef.current.end();
      return;
    }
    setOpen(true);
    beginTalk();
  };

  const chooseVoice = async (voice) => {
    try {
      const data = await api.patch('/account/prefs', { voice });
      setUser(data.user);
      if (!talkRef.current) return;
      talkRef.current.end(); // a voice is fixed for the length of a call
      beginTalk();
    } catch (err) {
      notify(err?.message || 'Could not change the voice.', 'error');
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
    launch(clean, mode);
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
          className={`sd-cap-icon ${talk ? 'is-live' : ''}`}
          onClick={toggleTalk}
          title={talk ? 'End the voice call (Ctrl+D)' : 'Talk to BolBhai (Ctrl+D)'}
          aria-label={talk ? 'End the voice call' : 'Talk to BolBhai'}
        >
          {talk ? <PhoneOff size={14} /> : <Mic size={14} />}
          {talk ? <VoiceWaveform stream={talk.stream} /> : <span>Talk</span>}
        </button>

        <form className="sd-cap-form" onSubmit={dispatchPrompt}>
          <input
            ref={inputRef}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={`Ask BolBhai to ${mode === 'act' ? 'do something' : 'guide you on screen'}…`}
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

      {talk ? (
        <div className={`sd-talk is-${talk.silent ? 'silent' : talk.state}`}>
          <div className="sd-talk-head">
            <span className="sd-talk-dot" aria-hidden="true" />
            <span className="sd-talk-state" role="status">
              {talk.silent ? 'I cannot hear you' : TALK_STATES[talk.state]}
            </span>
            {talk.mood ? <span className="sd-talk-mood">You sound {talk.mood}</span> : null}
            <div className="segmented" role="group" aria-label="Voice of the assistant">
              {['female', 'male'].map((voice) => (
                <button
                  key={voice}
                  type="button"
                  className={`segmented-btn ${(user?.prefs?.voice || 'female') === voice ? 'is-active' : ''}`}
                  aria-pressed={(user?.prefs?.voice || 'female') === voice}
                  onClick={() => chooseVoice(voice)}
                >
                  {voice === 'female' ? 'Female' : 'Male'}
                </button>
              ))}
            </div>
          </div>
          {talk.silent ? (
            <p className="sd-talk-line is-reply" role="alert">
              {talk.silent} I listen again as soon as sound comes.
            </p>
          ) : null}
          {talk.heard ? (
            <p className="sd-talk-line">
              <strong>You</strong> {talk.heard}
            </p>
          ) : null}
          {talk.said ? (
            <p className="sd-talk-line is-reply">
              <strong>
                <BrandName />
              </strong>{' '}
              {talk.said}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
