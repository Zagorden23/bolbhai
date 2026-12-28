import { useEffect, useRef, useState } from 'react';
import { Cloud, Copy, Download, Eye, Hand, Keyboard, Laptop, Loader2, Maximize2, MousePointerClick, Pause, Pencil, Play, Plug, Plus, Trash2 } from 'lucide-react';
import ConfirmDialog from './ConfirmDialog.jsx';
import DeviceControl from './DeviceControl.jsx';
import { BrandName } from './Logo.jsx';
import Markdown from './Markdown.jsx';
import Orrery from './Orrery.jsx';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';
import { openCloudScreen } from '../lib/cloudScreen.js';
import { connectOptions, hidesScreen, hostPlatform, platformName, showScreen } from '../lib/deviceControl.js';
import { useComputer } from '../lib/useComputer.js';
import { cn, downloadBlob, timeAgo } from '../lib/utils.js';

const touchDevice = () => window.matchMedia('(pointer: coarse)').matches;
const intoView = (el) => el?.scrollIntoView({ block: 'center' });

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

function DeviceRow({ device, reload, connect }) {
  const { notify } = useApp();
  const [name, setName] = useState(null); // null = not renaming
  const [removing, setRemoving] = useState(false);
  const [controlling, setControlling] = useState(false);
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
  const where = [platformName(device.platform), device.screen].filter(Boolean).join(' · ');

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
            {device.outdated ? <div className="sd-event-detail">Update ready: disconnect it there, then press Connect again here.</div> : null}
          </div>
        ) : (
          <form className="sd-device-name" onSubmit={rename}>
            <input className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={rename} aria-label="Device name" autoFocus />
          </form>
        )}
        <div className="sd-routine-actions">
          {device.online ? (
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setControlling(true)}>
              <MousePointerClick size={13} /> Control
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-sm" onClick={connect}>
              <Plug size={13} /> Connect again
            </button>
          )}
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
        message="Its bridge stops working at once. To use this device again, you connect it with a new command."
        confirmLabel="Remove"
      />
      {controlling ? <DeviceControl key={device.id} device={device} onClose={() => setControlling(false)} /> : null}
    </li>
  );
}

function OwnComputers({ computer, reload, hasCloud, useCloud }) {
  const { notify } = useApp();
  const [pair, setPair] = useState(null); // { token, host, target, online } while a device is being connected
  const [pairing, setPairing] = useState(false);
  const devices = computer.devices || [];
  // Any new device: whoever reads the steps on a phone gets a second command on the computer itself.
  const connected = pair && devices.some((d) => d.online && !pair.online.includes(d.id));
  const options = pair ? connectOptions({ origin: window.location.origin, token: pair.token, host: pair.host }) : [];
  const option = options.find((o) => o.id === pair?.target) || options[0];

  useEffect(() => {
    if (connected) setPair(null);
  }, [connected]);

  /** Shows the command for a new device, or for `device` from the list, which then keeps its name. */
  const connect = async (device) => {
    setPairing(true);
    try {
      const { token } = await api.post(device ? `/bridge/devices/${device.id}/renew` : '/bridge/pair', {});
      const host = hostPlatform();
      const itsTab = device && connectOptions({ origin: '', token: '' }).find((o) => o.label === platformName(device.platform));
      setPair({ token, host, target: itsTab?.id || host, online: devices.filter((d) => d.online).map((d) => d.id) });
      await reload();
    } catch (err) {
      notify(err.message || 'Could not create a connect command.', 'error');
    } finally {
      setPairing(false);
    }
  };
  const download = async () => {
    try {
      const { zip } = await api.post('/bridge/chrome', { server: window.location.origin, token: pair.token });
      downloadBlob(option.file, new Blob([Uint8Array.from(atob(zip), (c) => c.charCodeAt(0))], { type: 'application/zip' }));
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  const copy = () => {
    if (!option) return;
    if (!navigator.clipboard) {
      notify('Copy failed — select the command and copy it manually.', 'error');
      return;
    }
    navigator.clipboard
      .writeText(option.command)
      .then(() => notify(`Command copied. Paste it into ${option.where} and press Enter.`, 'success'))
      .catch(() => notify('Copy failed — select the command and copy it manually.', 'error'));
  };

  return (
    <div className="sd-stage-empty">
      <Orrery shape="computer" className="orrery-stage" mood={computer.online ? 'listening' : 'idle'} />
      <h2>
        {computer.online ? (
          'Your device is connected'
        ) : devices.length ? (
          'Your devices'
        ) : (
          <>
            Let <BrandName /> use your own device
          </>
        )}
      </h2>
      <p>
        {computer.online ? (
          <>
            Ask in <strong>Act</strong> mode, e.g. “open the browser and find tomorrow’s weather”. <BrandName /> takes a screenshot, then clicks and
            types for real, checking a fresh screenshot after every step. To stop it, press <strong>Stop</strong>, or on the device itself press Esc
            twice (Windows), move the mouse (Mac, Linux) or touch the screen (phone). On Windows it waits while you use the mouse yourself. To use the device yourself from here, press <strong>Control</strong>.
          </>
        ) : (
          <>
            Run a small bridge on a Windows PC, Mac, Linux computer, Android phone or tablet, or load it into Chrome on a Chromebook. It connects out
            to <BrandName />, so no ports are opened. It sends screenshots only while a task runs, while you talk with <BrandName /> or when you press
            Control, and <BrandName /> stores none of them. You can connect several devices. An iPhone is used through a Mac, because Apple lets no app control it directly.
          </>
        )}
      </p>
      {devices.length ? (
        <ul className="sd-device-list" aria-label="Your devices">
          {devices.map((d) => (
            <DeviceRow key={d.id} device={d} reload={reload} connect={() => connect(d)} />
          ))}
        </ul>
      ) : null}
      {pair && option ? (
        <>
          <div className="sd-seg sd-connect-tabs" role="group" aria-label="Which device to connect">
            {options.map((o) => (
              <button
                key={o.id}
                type="button"
                aria-pressed={pair.target === o.id}
                className={cn(pair.target === o.id && 'is-active')}
                onClick={() => setPair((p) => (p ? { ...p, target: o.id } : p))}
              >
                {o.label}
              </button>
            ))}
          </div>
          <Markdown className="sd-pair-steps">{option.steps}</Markdown>
          {option.command ? <code className="sd-pair-command">{option.command}</code> : null}
          {option.target ? (
            <>
              <div className="sd-stage-empty-actions" ref={intoView}>
                {option.file ? (
                  <button type="button" className="btn btn-primary btn-sm" onClick={download}>
                    <Download size={14} /> Download
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary btn-sm" onClick={copy}>
                    <Copy size={14} /> Copy command
                  </button>
                )}
                <span className="sd-hud-chip">
                  <Loader2 size={12} className="spin" /> Waiting for that {option.target}…
                </span>
              </div>
              <p>
                {option.file ? 'The file' : 'The command'} is private and works for one device. On a phone or tablet, add <BrandName /> to your home screen
                to open it like an app.
              </p>
            </>
          ) : null}
        </>
      ) : (
        <div className="sd-stage-empty-actions">
          <button type="button" className={cn('btn', devices.length ? 'btn-outline btn-sm' : 'btn-primary')} onClick={() => connect()} disabled={pairing}>
            {pairing ? <Loader2 size={15} className="spin" /> : devices.length ? <Plus size={15} /> : <Laptop size={15} />}
            {devices.length ? 'Connect another device' : 'Connect a device'}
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

/** In place of the picture when the page is open on the very screen that BolBhai works on. Nothing here moves, because BolBhai watches that screen for changes. */
function SameScreen({ onShow }) {
  return (
    <div className="sd-stage-empty">
      <Laptop size={22} aria-hidden="true" />
      <h2>
        <BrandName /> works on this screen
      </h2>
      <p>
        You are looking at it right now, so its picture is left out here. In it, <BrandName /> would see everything twice and could click on the copy.
      </p>
      <div className="sd-stage-empty-actions">
        <button type="button" className="btn btn-outline" onClick={onShow}>
          <Eye size={15} /> Show the picture anyway
        </button>
      </div>
    </div>
  );
}

/** The user's device that `frame` shows, else the one BolBhai uses now. */
const ownDevice = (computer, frame) => (computer.devices || []).find((d) => (frame?.device ? d.id === frame.device : d.active));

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
  const [controlling, setControlling] = useState(false);
  const [, setShown] = useState(false);
  const screenRef = useRef(null);
  const cloud = computer.cloud || {};
  const onCloud = frame ? frame.cloud : computer.mode === 'cloud';
  const running = onCloud && cloud.state === 'running';
  const own = ownDevice(computer, frame);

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
  const hasFrame = !onCloud && Boolean(frame?.image && own?.online);
  const sameScreen = hasFrame && hidesScreen(own);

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
            {onCloud ? <Cloud size={13} /> : <Laptop size={13} />} {onCloud ? 'Cloud computer' : own?.name || 'Your computer'}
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
        {hasFrame ? (
          <div className="sd-computer-actions">
            {sameScreen ? null : (
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setControlling(true)} title="Use it yourself from here. BolBhai waits while you do.">
                <Hand size={14} /> Take control
              </button>
            )}
            {inChat ? null : (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setManaging((v) => !v)}>
                <Laptop size={14} /> {managing ? 'Show the screen' : 'My computers'}
              </button>
            )}
          </div>
        ) : null}
      </div>

      <div className="sd-computer-body">
        {running ? (
          <CloudScreen control={control} setControl={setControl} screenRef={screenRef} onInput={onInput} reload={reload}>
            {children}
          </CloudScreen>
        ) : onCloud ? (
          <CloudPanel cloud={cloud} busy={busy === 'start'} start={() => act('start', () => api.post('/cloud/start', {}))} />
        ) : sameScreen && !managing ? (
          <SameScreen
            onShow={() => {
              showScreen(own.id);
              setShown(true);
            }}
          />
        ) : hasFrame && !managing ? (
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
      {controlling && own ? <DeviceControl device={own} onClose={() => setControlling(false)} /> : null}
    </div>
  );
}

/** The same screen inside a chat, from the moment BolBhai uses a computer there. `latest`: in the newest answer. */
export function ChatComputer({ frame, latest, children }) {
  const { computer, reload, touched } = useComputer();
  const state = computer.cloud?.state;
  const own = frame ? !frame.cloud : computer.mode === 'physical';
  const show = own ? Boolean(frame?.image && ownDevice(computer, frame)?.online) : state === 'running' || state === 'starting' || (latest && state === 'paused');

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
