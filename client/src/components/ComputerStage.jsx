import { useEffect, useRef, useState } from 'react';
import { Cloud, Copy, Hand, Keyboard, Laptop, Loader2, Maximize2, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import ConfirmDialog from './ConfirmDialog.jsx';
import { BrandName } from './Logo.jsx';
import Orrery from './Orrery.jsx';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';
import { openCloudScreen } from '../lib/cloudScreen.js';
import { useComputer } from '../lib/useComputer.js';
import { cn, timeAgo } from '../lib/utils.js';

const touchDevice = () => window.matchMedia('(pointer: coarse)').matches;

/** The cloud computer's live screen, with Take control. */
function CloudScreen({ control, setControl, screenRef, onInput, reload, children }) {
  const { notify } = useApp();
  const canvasRef = useRef(null);
  const padRef = useRef(null);
  const [live, setLive] = useState(false);
  const handlers = useRef({});
  handlers.current = { notify, onInput, reload, setControl };

  useEffect(() => {
    const screen = openCloudScreen({
      canvas: canvasRef.current,
      pad: padRef.current,
      control,
      onInput: () => handlers.current.onInput(),
      onState(state) {
        const now = handlers.current;
        setLive(state === 'live');
        if (state === 'off') now.reload();
        if (state === 'taken') now.notify('Another of your devices has taken control.', 'info');
        if (state === 'taken' || state === 'release') now.setControl(false);
      },
    });
    if (control && !touchDevice()) padRef.current.focus({ preventScroll: true });
    return () => screen.close();
  }, [control]);

  return (
    <div className="sd-screen" ref={screenRef}>
      <div className="sd-screen-fit">
        <canvas
          ref={canvasRef}
          className={cn('sd-cloud-canvas', control && 'is-controlled')}
          width={1280}
          height={720}
          role="img"
          aria-label={control ? 'Cloud computer. You have control.' : 'Live screen of your cloud computer'}
        />
        {control ? (
          <textarea
            ref={padRef}
            className="sd-cloud-pad"
            aria-label="What you type here goes to the cloud computer. Ctrl+Alt+G gives control back."
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
          />
        ) : null}
        {control ? null : children}
      </div>
      {live ? null : (
        <span className="sd-hud-chip sd-screen-note" role="status">
          <Loader2 size={12} className="spin" /> Connecting to the live screen…
        </span>
      )}
      {control && touchDevice() ? (
        <button type="button" className="btn btn-outline btn-sm sd-screen-keyboard" onClick={() => padRef.current.focus()}>
          <Keyboard size={14} /> Keyboard
        </button>
      ) : null}
    </div>
  );
}

function CloudPanel({ cloud, busy, start }) {
  const starting = busy || cloud.state === 'starting';
  const paused = cloud.state === 'paused';
  return (
    <div className="sd-stage-empty">
      <Orrery shape="computer" className="orrery-stage" mood={starting ? 'working' : 'idle'} />
      <h2>{starting ? 'Starting your cloud computer…' : paused ? 'Your cloud computer is paused' : 'Your private cloud computer'}</h2>
      <p>
        {paused ? (
          'Everything on it is as you left it.'
        ) : (
          <>
            A Linux desktop with Chrome. Nothing to install: ask in <strong>Act</strong> mode and <BrandName /> uses it, or start it and use it
            yourself. Every phone, tablet and laptop you sign in on shows the same screen.
          </>
        )}
      </p>
      <div className="sd-stage-empty-actions">
        <button type="button" className="btn btn-primary" onClick={start} disabled={starting || Boolean(cloud.limit)}>
          {starting ? <Loader2 size={15} className="spin" /> : <Play size={15} />} {paused ? 'Wake it up' : 'Start cloud computer'}
        </button>
      </div>
      <p className="sd-stage-small">
        {cloud.limit ||
          `${cloud.minutesLeft} of ${cloud.minutesPerDay} free minutes left today. It pauses after 5 minutes without use and is erased a day after that, so save your files somewhere else. It runs in BolBhai's cloud account: use your own device for banking and other very private things.`}
      </p>
    </div>
  );
}

function DeviceRow({ device, reload }) {
  const { notify } = useApp();
  const [name, setName] = useState(null); // null = not renaming
  const [removing, setRemoving] = useState(false);
  const run = async (request) => {
    try {
      await request;
      await reload();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  const rename = async (e) => {
    e.preventDefault();
    if (name.trim() && name.trim() !== device.name) await run(api.patch(`/bridge/devices/${device.id}`, { name }));
    setName(null);
  };
  const where = [device.platform, device.screen].filter(Boolean).join(' · ');

  return (
    <li className={cn('sd-routine-item', device.active && 'is-active')}>
      <div className="sd-routine-head">
        {name === null ? (
          <div className="sd-device-name">
            <strong>
              <span className={cn('sd-desktop-dot', device.online && 'is-on')} aria-hidden="true" /> {device.name}
            </strong>
            <div className="sd-event-detail">
              {device.online ? `Connected${where ? ` · ${where}` : ''}` : device.lastSeenAt ? `Off · last connected ${timeAgo(device.lastSeenAt)}` : 'Command not run yet'}
            </div>
          </div>
        ) : (
          <form className="sd-device-name" onSubmit={rename}>
            <input className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={rename} aria-label="Computer name" autoFocus />
          </form>
        )}
        <div className="sd-routine-actions">
          {device.active ? (
            <span className="sd-hud-chip is-zero">In use</span>
          ) : (
            <button type="button" className="btn btn-outline btn-sm" onClick={() => run(api.post(`/bridge/devices/${device.id}/select`, {}))}>
              Use this one
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setName(device.name)} aria-label={`Rename ${device.name}`} title="Rename">
            <Pencil size={13} />
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRemoving(true)} aria-label={`Remove ${device.name}`} title="Remove">
            <Trash2 size={13} />
          </button>
        </div>
      </div>
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        onConfirm={() => {
          setRemoving(false);
          run(api.delete(`/bridge/devices/${device.id}`));
        }}
        title={`Remove ${device.name}?`}
        message="Its bridge stops working at once. To use this computer again, you connect it with a new command."
        confirmLabel="Remove"
      />
    </li>
  );
}

function OwnComputers({ computer, reload, hasCloud, useCloud }) {
  const { notify } = useApp();
  const [pair, setPair] = useState(null); // { id, command } of a computer that is being connected
  const [pairing, setPairing] = useState(false);
  const devices = computer.devices || [];
  const connected = pair && devices.some((d) => d.id === pair.id && d.online);

  useEffect(() => {
    if (connected) setPair(null);
  }, [connected]);

  const connect = async () => {
    setPairing(true);
    try {
      const { token, id } = await api.post('/bridge/pair', {});
      const { origin } = window.location;
      setPair({ id, command: `irm "${origin}/api/bridge/script" -OutFile bolbhai-bridge.mjs; node bolbhai-bridge.mjs --server ${origin} --token ${token}` });
      await reload();
    } catch (err) {
      notify(err.message || 'Could not create a connect command.', 'error');
    } finally {
      setPairing(false);
    }
  };
  const copy = () =>
    navigator.clipboard
      ?.writeText(pair.command)
      .then(() => notify('Command copied. Paste it into PowerShell on the computer you want to connect.', 'success'))
      .catch(() => notify('Copy failed — select the command and copy it manually.', 'error'));

  return (
    <div className="sd-stage-empty">
      <Orrery shape="computer" className="orrery-stage" mood={computer.online ? 'listening' : 'idle'} />
      <h2>
        {computer.online ? (
          'Your computer is connected'
        ) : devices.length ? (
          'Your computers'
        ) : (
          <>
            Let <BrandName /> use your own computer
          </>
        )}
      </h2>
      <p>
        {computer.online ? (
          <>
            Ask in <strong>Act</strong> mode, e.g. “open Notepad and write a shopping list”. <BrandName /> takes a screenshot, then clicks and types
            for real, checking a fresh screenshot after every step. Press <code>Esc</code> twice or move your mouse to stop it.
          </>
        ) : (
          <>
            Run a small bridge on a Windows PC (needs Node.js 18+). It connects out to <BrandName />, so no ports are opened. It sends screenshots
            only while a task runs, and nothing is stored. You can connect several computers.
          </>
        )}
      </p>
      {devices.length ? (
        <ul className="sd-device-list" aria-label="Your computers">
          {devices.map((d) => (
            <DeviceRow key={d.id} device={d} reload={reload} />
          ))}
        </ul>
      ) : null}
      {pair ? (
        <>
          <code className="sd-pair-command">{pair.command}</code>
          <div className="sd-stage-empty-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={copy}>
              <Copy size={14} /> Copy command
            </button>
            <span className="sd-hud-chip">
              <Loader2 size={12} className="spin" /> Waiting for that computer…
            </span>
          </div>
          <p>
            Paste it into PowerShell on the computer you want to connect, and keep that window open. It also lets Chat use the OpenCode and
            Antigravity models on that PC. The command is private and works for one computer.
          </p>
        </>
      ) : (
        <div className="sd-stage-empty-actions">
          <button type="button" className={cn('btn', devices.length ? 'btn-outline btn-sm' : 'btn-primary')} onClick={connect} disabled={pairing}>
            {pairing ? <Loader2 size={15} className="spin" /> : devices.length ? <Plus size={15} /> : <Laptop size={15} />}
            {devices.length ? 'Connect another computer' : 'Connect a computer'}
          </button>
          {hasCloud && !computer.online ? (
            <button type="button" className={cn('btn btn-ghost', devices.length && 'btn-sm')} onClick={useCloud}>
              <Cloud size={15} /> Nothing to install: use the cloud computer
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}

/**
 * The "My Computer" stage: the user picks a cloud computer or their own computers, and sees the chosen one. While
 * BolBhai works, it shows the computer BolBhai is using. `frame` is its last step ({ cloud, image }, with a picture for
 * an own computer), and `onPick` forgets that step once the user picks a computer. Children are the overlays, drawn over
 * the screen itself. In a chat it is only the screen.
 */
export default function ComputerStage({ computer, reload, frame, onPick, onInput, inChat = false, children }) {
  const { notify } = useApp();
  const [control, setControl] = useState(false);
  const [busy, setBusy] = useState('');
  const [erasing, setErasing] = useState(false);
  const [managing, setManaging] = useState(false);
  const screenRef = useRef(null);
  const cloud = computer.cloud || {};
  const onCloud = frame ? frame.cloud : computer.mode === 'cloud';
  const running = onCloud && cloud.state === 'running';

  useEffect(() => {
    if (!running) setControl(false);
  }, [running]);

  const act = async (what, request) => {
    setBusy(what);
    try {
      await request();
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      await reload();
      setBusy('');
    }
  };
  const setMode = async (computerMode) => {
    if (computerMode !== computer.mode) await act('mode', () => api.patch('/account/prefs', { computerMode }));
    onPick();
  };
  const showFrame = frame?.image && computer.online && !managing;

  if (!computer.mode) {
    return (
      <div className="sd-stage-empty">
        <Loader2 size={22} className="spin" aria-label="Loading your computers" />
      </div>
    );
  }

  return (
    <div className="sd-computer">
      <div className="sd-computer-bar">
        {inChat ? (
          <span className="sd-computer-name">
            {onCloud ? <Cloud size={13} /> : <Laptop size={13} />} {onCloud ? 'Cloud computer' : 'Your computer'}
            <span className="sd-desktop-dot is-on" aria-hidden="true" />
          </span>
        ) : cloud.available ? (
          <div className="sd-seg" role="group" aria-label="Which computer BolBhai uses">
            <button type="button" className={cn(onCloud && 'is-active')} aria-pressed={onCloud} onClick={() => setMode('cloud')} disabled={busy === 'mode'}>
              <Cloud size={13} /> Cloud computer
            </button>
            <button type="button" className={cn(!onCloud && 'is-active')} aria-pressed={!onCloud} onClick={() => setMode('physical')} disabled={busy === 'mode'}>
              <Laptop size={13} /> My own computers
            </button>
          </div>
        ) : null}

        {onCloud && ['running', 'paused'].includes(cloud.state) ? (
          <div className="sd-computer-actions">
            {running ? (
              <>
                <button
                  type="button"
                  className={cn('btn btn-sm', control ? 'btn-primary' : 'btn-outline')}
                  onClick={() => setControl((v) => !v)}
                  title={control ? 'BolBhai can use it again (Ctrl+Alt+G)' : 'Use the mouse and keyboard yourself. BolBhai waits until you give control back. Ctrl+Shift+V pastes from this device.'}
                >
                  <Hand size={14} /> {control ? 'Give control back' : 'Take control'}
                </button>
                {document.fullscreenEnabled ? (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => screenRef.current?.requestFullscreen().catch(() => {})} aria-label="Full screen" title="Full screen">
                    <Maximize2 size={14} />
                  </button>
                ) : null}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => act('pause', () => api.post('/cloud/pause', {}))} disabled={Boolean(busy)} aria-label="Pause" title="Pause it and keep everything as it is">
                  {busy === 'pause' ? <Loader2 size={14} className="spin" /> : <Pause size={14} />}
                </button>
              </>
            ) : null}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setErasing(true)} disabled={Boolean(busy)} aria-label="Erase the cloud computer" title="Erase it">
              {busy === 'erase' ? <Loader2 size={14} className="spin" /> : <Trash2 size={14} />}
            </button>
          </div>
        ) : null}
        {!onCloud && !inChat && frame?.image && computer.online ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setManaging((v) => !v)}>
            <Laptop size={14} /> {managing ? 'Show the screen' : 'My computers'}
          </button>
        ) : null}
      </div>

      <div className="sd-computer-body">
        {running ? (
          <CloudScreen control={control} setControl={setControl} screenRef={screenRef} onInput={onInput} reload={reload}>
            {children}
          </CloudScreen>
        ) : onCloud ? (
          <CloudPanel cloud={cloud} busy={busy === 'start'} start={() => act('start', () => api.post('/cloud/start', {}))} />
        ) : showFrame ? (
          <div className="sd-screen">
            <div className="sd-screen-fit" style={frame.width && frame.height ? { '--ratio': frame.width / frame.height } : undefined}>
              <img className="sd-video" src={frame.image} alt="Latest screenshot of your computer, taken by BolBhai" />
              {children}
            </div>
          </div>
        ) : (
          <OwnComputers computer={computer} reload={reload} hasCloud={cloud.available} useCloud={() => setMode('cloud')} />
        )}
      </div>

      <ConfirmDialog
        open={erasing}
        onClose={() => setErasing(false)}
        onConfirm={() => {
          setErasing(false);
          act('erase', () => api.delete('/cloud'));
        }}
        title="Erase the cloud computer?"
        message="Its files, open pages and signed-in websites are deleted for good. The next start gives you a fresh one."
        confirmLabel="Erase"
      />
    </div>
  );
}

/** The same screen inside a chat, from the moment BolBhai uses a computer there. `latest`: in the newest answer. */
export function ChatComputer({ frame, latest, children }) {
  const { computer, reload, touched } = useComputer();
  const state = computer.cloud?.state;
  const own = frame ? !frame.cloud : computer.mode === 'physical';
  const show = own ? Boolean(frame?.image && computer.online) : state === 'running' || state === 'starting' || (latest && state === 'paused');

  useEffect(() => {
    if (frame) reload(); // the first step means that the computer is up now
  }, [Boolean(frame), frame?.cloud]);

  if (!show) return null;
  return (
    <section className="ws-computer" aria-label="The computer BolBhai is using">
      <ComputerStage computer={computer} reload={reload} frame={frame} onInput={touched} inChat>
        {children}
      </ComputerStage>
    </section>
  );
}
