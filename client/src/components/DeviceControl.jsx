import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Loader2, Play, RefreshCw } from 'lucide-react';
import { BrandName } from './Logo.jsx';
import Modal from './Modal.jsx';
import { api } from '../lib/api.js';
import { addCommand, pictureWait, pressAction, remotePoint } from '../lib/deviceControl.js';
import { cn } from '../lib/utils.js';

const SOON_MS = 900; // the next picture comes this soon after an action, to show what came of it
const DOUBLE_MS = 250; // a tap waits this long: it may be the first half of a double tap
const IDLE_MS = 5 * 60_000; // then the pictures stop, because the free host allows 5 GB a month

const DESKTOP_KEYS = [
  ['Enter', 'enter', 'Enter'],
  ['Tab', 'tab', 'Tab'],
  ['Esc', 'esc', 'Escape'],
  ['Backspace', 'backspace', 'Backspace'],
  ['Delete', 'delete', 'Delete'],
  ['↑', 'up', 'Arrow up'],
  ['↓', 'down', 'Arrow down'],
  ['←', 'left', 'Arrow left'],
  ['→', 'right', 'Arrow right'],
];

const ANDROID_KEYS = [
  ['Back', 'back', 'Back'],
  ['Home', 'home', 'Home'],
  ['Recents', 'recents', 'Recent apps'],
  ['Enter', 'enter', 'Enter'],
  ['Tab', 'tab', 'Tab'],
  ['Esc', 'esc', 'Escape'],
  ['⌫', 'backspace', 'Backspace'],
  ['↑', 'up', 'Arrow up'],
  ['↓', 'down', 'Arrow down'],
  ['←', 'left', 'Arrow left'],
  ['→', 'right', 'Arrow right'],
];

/** Draws an answer on the canvas: a whole new picture, or the parts that changed since the last one. */
async function paint(canvas, { image, parts = [], width, height }) {
  const pieces = await Promise.all(
    (image ? [{ image, x: 0, y: 0 }] : parts).map(async ({ image: src, x, y }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      return { img, x, y };
    }),
  );
  if (image) {
    const w = width || pieces[0]?.img?.naturalWidth || canvas.width;
    const h = height || pieces[0]?.img?.naturalHeight || canvas.height;
    Object.assign(canvas, { width: w, height: h });
  }
  const ctx = canvas.getContext('2d');
  for (const { img, x, y } of pieces) ctx.drawImage(img, x, y);
}

/** Control one of the user's own devices from here: live pictures, tap, scroll, type and keys. */
export default function DeviceControl({ device, onClose }) {
  const android = device.platform === 'android';
  const mac = ['darwin', 'mac', 'macos'].includes(String(device.platform || '').toLowerCase());
  const mod = mac ? 'cmd' : 'ctrl';
  const online = device.online !== false;

  const [seen, setSeen] = useState(false); // a picture is on show
  const [asked, setAsked] = useState(false); // the first answer came back
  const [error, setError] = useState(null); // { text, action }: action is what the user did, '' for a picture
  const [busy, setBusy] = useState(''); // the action that is on its way
  const [mark, setMark] = useState(null); // where the user pressed, until the device has done it
  const [paused, setPaused] = useState(false);
  const [tap, setTap] = useState('click');
  const [text, setText] = useState('');
  const [point, setPoint] = useState({ x: 500, y: 500 });

  const line = useRef([]); // commands that wait for their turn
  const wake = useRef(() => {});
  const tag = useRef(''); // names the picture on show, so that only what changed since then is sent
  const canvas = useRef(null);
  const used = useRef(Date.now());
  const press = useRef(null);
  const screen = useRef(null);

  // One request at a time: what the user asked for, else a fresh picture now and then.
  useEffect(() => {
    tag.current = '';
    line.current = [];
    setSeen(false);
    setAsked(false);
    if (!online || paused) return undefined;
    let stop = false;
    const nap = (ms) =>
      new Promise((done) => {
        const timer = setTimeout(done, ms);
        wake.current = () => {
          clearTimeout(timer);
          done();
        };
      });
    const run = async () => {
      let due = 0; // when the next picture is
      while (!stop) {
        if (!line.current.length) {
          if (document.hidden) {
            used.current = Date.now();
            await nap(1000);
            continue;
          }
          if (Date.now() - used.current > IDLE_MS) {
            setPaused(true);
            return;
          }
          if (Date.now() < due) {
            await nap(due - Date.now());
            continue;
          }
        } else if (line.current[0].action === 'click') {
          await nap(DOUBLE_MS);
          if (stop) return;
        }
        const job = line.current.shift();
        let whole = false;
        if (job) {
          setBusy(job.action);
          setError(null);
        }
        try {
          const res = await api.post(`/bridge/devices/${device.id}/control`, { ...(job || { action: 'screenshot' }), have: tag.current });
          if (stop) return;
          tag.current = ''; // until it is painted, so that after a failure a whole picture comes
          await paint(canvas.current, res);
          if (stop) return;
          tag.current = res.tag || '';
          whole = Boolean(res.image);
          if (whole) setSeen(true);
          setError((now) => (now?.action ? now : null)); // what the user did wrong stays readable
        } catch (err) {
          if (stop) return;
          setError({ text: err.message || 'The device did not answer.', action: job?.action || '' });
          if (job) {
            const typed = [job, ...line.current].find((c) => c.action === 'type');
            if (typed) setText((now) => now || typed.text);
            line.current = []; // the rest was meant for a screen that never came
          }
        }
        setAsked(true);
        setBusy('');
        if (!line.current.length) setMark(null);
        due = Date.now() + (job ? SOON_MS : pictureWait(whole, Date.now() - used.current));
      }
    };
    run();
    return () => {
      stop = true;
      wake.current();
    };
  }, [device.id, online, paused]);

  const disabled = !online || paused;
  const send = (command) => {
    if (disabled) return false;
    used.current = Date.now();
    const added = addCommand(line.current, command);
    wake.current();
    return added;
  };

  // A finger holds for what a mouse has its right button for, so only a finger's time counts.
  const spot = (e) => ({ x: e.clientX, y: e.clientY, at: e.pointerType === 'mouse' ? 0 : e.timeStamp, button: e.button });
  const pressPicture = (e) => {
    press.current = e.isPrimary ? spot(e) : null;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const releasePicture = (e) => {
    const from = press.current;
    press.current = null;
    const command = from && pressAction(from, spot(e), e.currentTarget.getBoundingClientRect(), tap);
    if (!command || !send(command)) return;
    const box = screen.current.getBoundingClientRect();
    setPoint({ x: command.x, y: command.y });
    setMark({ left: from.x - box.left, top: from.y - box.top });
  };

  // React's own wheel handler cannot keep the dialog from scrolling along.
  const latestSend = useRef(send);
  latestSend.current = send;
  useEffect(() => {
    const el = screen.current;
    let turned = 0;
    const wheel = (e) => {
      const picture = canvas.current;
      if (picture.hidden || e.ctrlKey) return; // with Ctrl it zooms this page
      e.preventDefault();
      turned += e.deltaMode ? e.deltaY * 33 : e.deltaY; // Firefox can count lines, three to a notch
      const notches = Math.trunc(turned / 100);
      if (!notches) return;
      turned -= notches * 100;
      const at = remotePoint(e.clientX, e.clientY, picture.getBoundingClientRect());
      latestSend.current({ action: 'scroll', direction: notches > 0 ? 'down' : 'up', amount: Math.abs(notches), ...at });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  const scroll = (direction) => send({ action: 'scroll', direction, amount: 5, x: point.x, y: point.y });

  const typeText = (e) => {
    e.preventDefault();
    if (text && send({ action: 'type', text })) setText('');
  };

  const resume = () => {
    used.current = Date.now();
    setPaused(false);
  };

  const taps = android
    ? [
        ['click', 'Tap'],
        ['double_click', 'Double-tap'],
        ['right_click', 'Long press'],
      ]
    : [
        ['click', 'Click'],
        ['double_click', 'Double-click'],
        ['right_click', 'Right-click'],
      ];
  const keys = android ? ANDROID_KEYS : DESKTOP_KEYS;
  const combos = android
    ? []
    : [
        ['Select all', `${mod}+a`],
        ['Copy', `${mod}+c`],
        ['Paste', `${mod}+v`],
      ];

  return (
    <Modal
      open
      onClose={onClose}
      title={`Control ${device.name}`}
      size="xl"
      className="device-control"
    >
      {!online ? (
        <p className="dc-note" role="status">
          That device is not connected. Press Connect again next to it in the list, and the picture comes back by itself.
        </p>
      ) : null}
      <div className="dc-screen" ref={screen}>
        <canvas
          ref={canvas}
          hidden={!seen}
          className="dc-screen-img"
          role="img"
          aria-label={`Screen of ${device.name}`}
          onPointerDown={pressPicture}
          onPointerUp={releasePicture}
          onPointerCancel={() => {
            press.current = null;
          }}
          onContextMenu={(e) => e.preventDefault()}
        />
        {seen ? null : (
          <div className="dc-wait" role="status">
            {!online ? (
              'Offline'
            ) : asked ? (
              'No picture came back. The bridge on that device may be an older version — run the connect command again to update it.'
            ) : (
              <>
                <Loader2 size={18} className="spin" /> Connecting to {device.name}…
              </>
            )}
          </div>
        )}
        {mark ? <span className="dc-mark" style={mark} aria-hidden="true" /> : null}
        {busy ? (
          <span className="sd-hud-chip dc-busy">
            <Loader2 size={12} className="spin" /> Working…
          </span>
        ) : null}
        {paused ? (
          <button type="button" className="dc-paused" onClick={resume}>
            <Play size={16} /> Paused to save data. Tap to go on.
          </button>
        ) : null}
      </div>
      {error ? (
        <p className="dc-error" role="alert">
          {error.text}
        </p>
      ) : null}
      <div className="dc-controls">
        <form className="dc-type" onSubmit={typeText}>
          <input
            className="input"
            value={text}
            maxLength={2000}
            onChange={(e) => setText(e.target.value)}
            placeholder={android ? 'Text to type (English only)' : 'Text to type there'}
            aria-label="Text to type on the device"
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="send"
          />
          <button type="submit" className="btn btn-primary" disabled={disabled || !text}>
            Type
          </button>
        </form>
        <div className="dc-keys" role="group" aria-label="Keys">
          {keys.map(([label, code, name]) => (
            <button
              key={code}
              type="button"
              className="btn btn-outline btn-sm dc-key"
              onClick={() => send({ action: 'key', keys: code })}
              disabled={disabled}
              aria-label={name}
              title={name}
            >
              {label}
            </button>
          ))}
          {combos.map(([label, code]) => (
            <button
              key={code}
              type="button"
              className="btn btn-outline btn-sm dc-key"
              onClick={() => send({ action: 'key', keys: code })}
              disabled={disabled}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="dc-row">
          <span className="dc-label">Tap does</span>
          <div className="sd-seg" role="group" aria-label="What tapping the picture does">
            {taps.map(([id, label]) => (
              <button key={id} type="button" className={cn(tap === id && 'is-active')} aria-pressed={tap === id} onClick={() => setTap(id)}>
                {label}
              </button>
            ))}
          </div>
          <span className="dc-gap" />
          <button type="button" className="btn btn-outline btn-sm" onClick={() => scroll('up')} disabled={disabled}>
            <ArrowUp size={13} /> Scroll up
          </button>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => scroll('down')} disabled={disabled}>
            <ArrowDown size={13} /> Scroll down
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => send({ action: 'screenshot' })}
            disabled={disabled}
            aria-label="Refresh picture"
            title="Refresh picture"
          >
            {busy === 'screenshot' ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
          </button>
        </div>
        <p className="dc-hint">
          On the picture: swipe up or down, or turn the mouse wheel, to scroll. Press and hold, or use the right mouse button, for a{' '}
          {android ? 'long press' : 'right-click'}. To hit something small, zoom in with two fingers. <BrandName /> waits while you use the
          device, and pictures are never stored.
        </p>
      </div>
    </Modal>
  );
}
