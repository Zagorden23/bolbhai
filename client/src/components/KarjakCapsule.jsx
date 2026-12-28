import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Eye,
  EyeOff,
  Mic,
  MicOff,
  MousePointerClick,
  PanelTopClose,
  PhoneOff,
  PictureInPicture2,
  Send,
  Sparkles,
  Square,
  Zap,
} from 'lucide-react';
import ApprovalCard from './ApprovalCard.jsx';
import Found from './Found.jsx';
import KarjakOverlay from './KarjakOverlay.jsx';
import { BrandName } from './Logo.jsx';
import VoiceWaveform from './VoiceWaveform.jsx';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';
import { hidesScreen } from '../lib/deviceControl.js';
import { blindfold, setBlindfold } from '../lib/liveScreen.js';
import { startTalk } from '../lib/voice.js';

/**
 * Floating Karjak Top Capsule — accessible on every workspace route via Ctrl+Shift+Space.
 * Docks Top-Left / Top-Center / Top-Right, holds the live voice call (Ctrl+D or the bb:talk event),
 * Esc x2 emergency stop, and dispatches live prompts directly into Karjak Live.
 */
const TALK_STATES = { connecting: 'Opening the line. You can start talking.', listening: 'Listening', thinking: 'Looking it up', speaking: 'Speaking. Talk over me any time.' };

/** For the stage in Karjak Live: what a talk sees, does and points at. */
const tellStage = (detail) => window.dispatchEvent(new CustomEvent('bb:live', { detail }));

/** The screen as the voice sees it, small. `screen` is a new object for every picture. */
function LiveView({ screen, marks }) {
  const ref = useRef(null);
  const here = hidesScreen(screen.own);
  useEffect(() => {
    const { canvas } = screen || {};
    if (!canvas || !canvas.width || !canvas.height || !ref.current) return;
    const width = Math.min(canvas.width, 640);
    Object.assign(ref.current, { width, height: Math.max(1, Math.round((width * canvas.height) / canvas.width)) });
    ref.current.getContext('2d')?.drawImage(canvas, 0, 0, ref.current.width, ref.current.height);
  }, [screen]);
  return (
    <figure className="sd-talk-screen">
      {here ? null : (
        <div className="sd-talk-view">
          <canvas ref={ref} role="img" aria-label={`What BolBhai sees: ${screen.name}`} />
          <KarjakOverlay annotations={marks} />
        </div>
      )}
      <figcaption>BolBhai sees: {here ? 'this screen' : screen.name}</figcaption>
    </figure>
  );
}

export default function KarjakCapsule() {
  const { user, setUser, notify } = useApp();
  const navigate = useNavigate();
  const location = useLocation();

  const [open, setOpen] = useState(false);
  const [dock, setDock] = useState('center');
  const [mode, setMode] = useState('guide');
  const [visionHeld, setVisionHeld] = useState(blindfold.on);
  const [prompt, setPrompt] = useState('');
  const [talk, setTalk] = useState(null); // { state, stream, silent, muted, heard, said, mood, screen, work, ask, marks, found } while a voice call is open
  const [onTop, setOnTop] = useState(null); // the small window that stays above all other programs

  const inputRef = useRef(null);
  const talkRef = useRef(null);
  const onTopRef = useRef(null);
  onTopRef.current = onTop;
  // A call outlives many renders, so its callbacks read the page from here.
  const nowRef = useRef({});
  nowRef.current = { path: location.pathname, mode };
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
    const windows = [window, onTop].filter(Boolean);
    windows.forEach((w) => w.addEventListener('keydown', onKey));
    window.addEventListener('bb:talk', toggleTalk);
    return () => {
      windows.forEach((w) => w.removeEventListener('keydown', onKey));
      window.removeEventListener('bb:talk', toggleTalk);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, onTop]);

  useEffect(() => {
    const onHeld = (e) => setVisionHeld(e.detail.held);
    window.addEventListener('bb:vision-held', onHeld);
    return () => window.removeEventListener('bb:vision-held', onHeld);
  }, []);

  const talking = Boolean(talk);
  useEffect(() => {
    if (!talking) onTop?.close();
  }, [talking, onTop]);

  useEffect(
    () => () => {
      talkRef.current?.end();
      onTopRef.current?.close();
    },
    [],
  );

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
    // A typed dry run opens Karjak Live in Guide, which also only shows; the true dry run is in the live talk.
    const typedMode = launchMode === 'dry' ? 'guide' : launchMode;
    if (nowRef.current.path === '/karjak') {
      window.dispatchEvent(new CustomEvent('bb:karjak-command', { detail: { text, mode: typedMode } }));
    } else {
      navigate('/karjak', { state: { launchPrompt: text, launchMode: typedMode } });
    }
  };

  const beginTalk = (opts) => {
    const update = (patch) => setTalk((t) => t && { ...t, ...patch });
    let failedToSave = false;
    setTalk({ state: 'connecting', stream: null, silent: '', muted: false, heard: '', said: '', mood: '', screen: null, work: null, ask: null, marks: [] });
    talkRef.current = startTalk({
      state: (state, stream) => update({ state, stream }),
      silent: (silent) => update({ silent }),
      heard: (heard) => update({ heard, said: '' }),
      said: (said) => update({ said }),
      mood: (mood) => update({ mood }),
      found: (found) => update({ found }),
      task: ({ task, mode: taskMode }) => launch(String(task || ''), taskMode === 'act' ? 'act' : 'guide'),
      stopTask: stopWork,
      dryRun: () => nowRef.current.mode === 'dry',
      picture: (screen) => {
        update({ screen });
        tellStage({ screen });
      },
      work: (work) => {
        update({ work, marks: [] });
        tellStage({ work });
      },
      ask: (ask) => update({ ask }),
      marks: (marks) => {
        update({ marks });
        tellStage({ marks });
      },
      notSaved: () => {
        if (!failedToSave) notify('Part of this talk could not be saved to your chats.', 'warning');
        failedToSave = true;
      },
      end: (message) => {
        talkRef.current = null;
        setTalk(null);
        tellStage({ work: null, marks: [] });
        if (message) notify(message, 'warning');
      },
    }, opts);
  };

  const toggleTalk = () => {
    if (talkRef.current) {
      talkRef.current.end();
      return;
    }
    setOpen(true);
    beginTalk();
  };

  const mute = () => {
    talkRef.current.mute(!talk.muted);
    setTalk((t) => t && { ...t, muted: !t.muted });
  };

  const keepOnTop = async () => {
    if (onTop) {
      onTop.close();
      return;
    }
    const small = await window.documentPictureInPicture.requestWindow({ width: 440, height: 420 }).catch(() => null);
    if (!small) return;
    for (const style of document.querySelectorAll('link[rel="stylesheet"], style')) small.document.head.append(style.cloneNode(true));
    small.document.title = 'Karjak · BolBhai';
    small.document.body.className = 'sd-on-top';
    small.addEventListener('pagehide', () => setOnTop(null));
    setOnTop(small);
  };

  const chooseVoice = async (voice) => {
    // Unlock AudioContext synchronously during the user click so Safari/Chrome allows audio after the await.
    let preAudio = null;
    if (talkRef.current) {
      try {
        preAudio = new (window.AudioContext || window.webkitAudioContext)();
        preAudio.resume().catch(() => {});
      } catch {
        preAudio = null;
      }
    }
    try {
      const data = await api.patch('/account/prefs', { voice });
      setUser(data.user);
      if (!talkRef.current) {
        preAudio?.close().catch(() => {});
        return;
      }
      talkRef.current.end(); // a voice is fixed for the length of a call
      beginTalk(preAudio ? { audio: preAudio } : undefined);
    } catch (err) {
      preAudio?.close().catch(() => {});
      notify(err?.message || 'Could not change the voice.', 'error');
    }
  };

  const dispatchPrompt = (e) => {
    e?.preventDefault?.();
    const clean = prompt.trim();
    if (!clean) {
      if (talkRef.current) return;
      navigate('/karjak');
      setOpen(false);
      return;
    }
    setPrompt('');
    if (talkRef.current) {
      talkRef.current.type(clean);
      return;
    }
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

  const working = talk?.work;
  const doing = talk?.ask ? 'Waiting for your yes' : working?.waiting ? `Watching for: ${working.waiting}` : working ? `Working${working.device ? ` on ${working.device}` : ''}. Say “stop” any time.` : '';

  // Made anew with every render, so React calls it every time: the newest words stay in view.
  const toNewest = (line) => {
    if (line) line.scrollTop = line.scrollHeight;
  };
  const beside = !onTop && location.pathname === '/karjak'; // the big screen is there, so the panel must not cover it

  const capsule = (
    <div className={`sd-capsule sd-dock-${dock} ${talk ? 'is-talking' : ''} ${beside ? 'is-beside' : ''}`} role="region" aria-label="BolBhai Karjak floating capsule">
      <div className="sd-capsule-bar">
        {talk ? null : (
          <button
            type="button"
            className={`sd-cap-mode ${mode === 'act' ? 'is-act' : 'is-guide'}`}
            onClick={() => setMode((m) => (m === 'guide' ? 'act' : m === 'act' ? 'dry' : 'guide'))}
            title="Guide (show), Act (do), or Dry run (the voice shows its plan and does nothing)"
          >
            {mode === 'act' ? <MousePointerClick size={13} /> : <Eye size={13} />}
            <span>{mode === 'act' ? 'Act' : mode === 'dry' ? 'Dry run' : 'Guide'}</span>
          </button>
        )}

        <button
          type="button"
          className={`sd-cap-icon ${talk ? 'is-live' : ''}`}
          onClick={toggleTalk}
          title={talk ? 'End the voice call (Ctrl+D)' : 'Talk to BolBhai (Ctrl+D)'}
          aria-label={talk ? 'End the voice call' : 'Talk to BolBhai'}
        >
          {talk ? <PhoneOff size={14} /> : <Mic size={14} />}
          {talk ? <VoiceWaveform stream={talk.muted ? null : talk.stream} /> : <span>Talk</span>}
        </button>

        {talk ? (
          <button
            type="button"
            className={`sd-cap-icon ${talk.muted ? 'is-blind' : ''}`}
            onClick={mute}
            aria-pressed={talk.muted}
            title={talk.muted ? 'Your microphone is off. Click to turn it on.' : 'Turn your microphone off for a moment'}
            aria-label="Mute the microphone"
          >
            {talk.muted ? <MicOff size={14} /> : <Mic size={14} />}
          </button>
        ) : null}

        <form className="sd-cap-form" onSubmit={dispatchPrompt}>
          <input
            ref={inputRef}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={talk ? 'Say it, or type it here…' : `Ask BolBhai to ${mode === 'act' ? 'do something' : mode === 'dry' ? 'preview the steps, without doing them' : 'guide you on screen'}…`}
            aria-label={talk ? 'Type to BolBhai' : 'Karjak quick command'}
          />
          <button type="submit" className="sd-cap-send" title={talk ? 'Send' : 'Run in Karjak Live'} aria-label={talk ? 'Send' : 'Run in Karjak Live'}>
            {talk || prompt.trim() ? <Send size={13} /> : <ArrowRight size={13} />}
          </button>
        </form>

        <button
          type="button"
          className={`sd-cap-icon ${visionHeld ? 'is-blind' : ''}`}
          onClick={() => setBlindfold(!visionHeld)}
          aria-pressed={visionHeld}
          title={visionHeld ? 'BolBhai cannot see your screen now. Click to let it see again.' : 'Hide the screen from BolBhai (blindfold)'}
          aria-label="Hide the screen from BolBhai"
        >
          {visionHeld ? <EyeOff size={14} /> : talk ? <Eye size={14} /> : <Zap size={14} />}
        </button>

        {talk && 'documentPictureInPicture' in window ? (
          <button
            type="button"
            className={`sd-cap-icon ${onTop ? 'is-blind' : ''}`}
            onClick={keepOnTop}
            aria-pressed={Boolean(onTop)}
            title={onTop ? 'Back into the BolBhai page' : 'Keep this on top of all other programs'}
            aria-label="Keep on top of other programs"
          >
            <PictureInPicture2 size={14} />
          </button>
        ) : null}

        <button
          type="button"
          className="sd-cap-stop"
          onClick={talk ? () => talkRef.current.stop() : emergencyStop}
          title={talk ? 'Stop what it is doing. Esc × 2 ends the call too.' : 'Emergency Stop (Esc × 2)'}
          aria-label={talk ? 'Stop what BolBhai is doing' : 'Emergency stop'}
        >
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
        <div className={`sd-talk is-${talk.silent ? 'silent' : doing ? 'thinking' : talk.state}`}>
          <div className="sd-talk-head">
            <span className="sd-talk-dot" aria-hidden="true" />
            <span className="sd-talk-state" role="status">
              {talk.silent ? 'I cannot hear you' : doing || (talk.muted ? 'Your microphone is off' : TALK_STATES[talk.state])}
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
          {talk.ask ? <ApprovalCard key={talk.ask.token} inline approval={{ ...talk.ask, label: 'Say yes or no' }} onAnswer={(yes) => talkRef.current.answer(yes)} /> : null}
          <div className="sd-talk-body">
            {talk.screen ? <LiveView screen={talk.screen} marks={talk.marks} /> : null}
            <div className="sd-talk-words">
              {talk.heard ? (
                <p className="sd-talk-line" ref={toNewest}>
                  <strong>You</strong> {talk.heard}
                </p>
              ) : null}
              {talk.said ? (
                <p className="sd-talk-line is-reply" ref={toNewest}>
                  <strong>
                    <BrandName />
                  </strong>{' '}
                  {talk.said}
                </p>
              ) : null}
              {working?.steps?.length && !talk.ask ? (
                <ol className="sd-talk-steps" aria-label="What BolBhai does now">
                  {working.steps.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
              ) : null}
              {!talk.screen && !talk.heard ? (
                <p className="sd-talk-line">
                  {visionHeld ? 'The blindfold is on, so BolBhai sees no screen.' : 'Ask me anything. When a device is connected or you share a screen, I see it while we talk.'}
                </p>
              ) : null}
            </div>
          </div>
          {talk.found ? <Found key={JSON.stringify(talk.found)} display={talk.found} pages /> : null}
        </div>
      ) : null}
    </div>
  );
  return onTop ? createPortal(capsule, onTop.document.body) : capsule;
}
