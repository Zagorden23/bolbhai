import { api } from './api.js';

// The live screen of the user's cloud computer. The video comes straight from that computer to this browser
// (never through BolBhai's server): H.264 over a WebSocket, in the "NSL1" format of screen-relay 0.2.0, played
// with WebCodecs. With control, mouse, touch and keyboard go back the same way as 16-byte records.
const FRAME = 1;
const ACK = 2;
const INPUT = 3;
const CURSOR = 6;
const KEY_DOWN = 1;
const KEY_UP = 2;
const MOVE = 3;
const BUTTON_DOWN = 4;
const BUTTON_UP = 5;
const WHEEL = 6;
const RELEASE_ALL = 7;
const TEXT = 8;

const TAKEN = 4001; // close code: another device took control
const PICTURE_MS = 2500; // for browsers that cannot play the video
const TOUCH_SLOP = 8;
const LONG_PRESS_MS = 500;
const FILLER = '_'.repeat(40); // gives a phone's Backspace something to delete, so it can be noticed

// USB HID numbers of the keys that are not plain text, plus letters and digits for shortcuts like Ctrl+C.
const HID = {
  Enter: 0x28, Escape: 0x29, Backspace: 0x2a, Tab: 0x2b, Space: 0x2c, Minus: 0x2d, Equal: 0x2e, BracketLeft: 0x2f, BracketRight: 0x30,
  Backslash: 0x31, Semicolon: 0x33, Quote: 0x34, Backquote: 0x35, Comma: 0x36, Period: 0x37, Slash: 0x38, PrintScreen: 0x46, Insert: 0x49,
  Home: 0x4a, PageUp: 0x4b, Delete: 0x4c, End: 0x4d, PageDown: 0x4e, ArrowRight: 0x4f, ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52,
  NumpadEnter: 0x58, ContextMenu: 0x65,
};
for (let i = 1; i <= 12; i += 1) HID[`F${i}`] = 0x39 + i;
const MODIFIERS = {
  ControlLeft: 0xe0, ShiftLeft: 0xe1, AltLeft: 0xe2, MetaLeft: 0xe3, ControlRight: 0xe4, ShiftRight: 0xe5, AltRight: 0xe6, MetaRight: 0xe7,
};

/** What one key press means for the cloud computer: { text }, { key }, { modifier } or null (not ours). */
export function keyAction(e, mac = false) {
  if (MODIFIERS[e.code]) {
    // Cmd on a Mac does what Ctrl does on the cloud computer's Linux.
    return { modifier: mac && e.code.startsWith('Meta') ? MODIFIERS.ControlLeft : MODIFIERS[e.code] };
  }
  const shortcut = (e.ctrlKey || e.altKey || e.metaKey) && !e.getModifierState?.('AltGraph');
  if (!shortcut && [...e.key].length === 1) return { text: e.key };
  if (/^[a-z]$/i.test(e.key)) return { key: 4 + e.key.toLowerCase().charCodeAt(0) - 97 };
  if (/^[0-9]$/.test(e.key)) return { key: e.key === '0' ? 0x27 : 0x1d + Number(e.key) };
  return HID[e.code] ? { key: HID[e.code] } : null;
}

/** What changed between two values of the hidden text box: how many characters to delete, and what to type. */
export function textChange(before, after) {
  const [a, b] = [[...before], [...after]];
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same += 1;
  return { remove: a.length - same, add: b.slice(same).join('') };
}

export function packet(type, generation, sequence, payload = new Uint8Array(0)) {
  const bytes = new Uint8Array(20 + payload.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x4e, 0x53, 0x4c, 0x31, 1, type]); // "NSL1", version 1
  view.setUint32(8, generation);
  view.setUint32(12, sequence);
  view.setUint32(16, payload.length);
  bytes.set(payload, 20);
  return bytes;
}

function record(type, code = 0, value = 0, x = 0, y = 0) {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  bytes[0] = type;
  view.setUint16(2, code);
  view.setInt32(4, value);
  view.setUint16(8, x);
  view.setUint16(10, y);
  return bytes;
}

/**
 * Sends input records in exactly the order they were made: a key must never overtake the text typed before it.
 * A long paste goes in parts, about as fast as the cloud computer can type it, and what follows waits its turn.
 */
export function inputQueue(put) {
  let queue = [];
  let timer = null;
  const flush = () => {
    timer = null;
    queue.splice(0, 100).forEach(put);
    if (queue.length) timer = setTimeout(flush, 400);
  };
  return {
    add(records) {
      for (const r of records) queue.push(r);
      if (!timer) flush();
    },
    clear() {
      clearTimeout(timer);
      timer = null;
      queue = [];
    },
  };
}

/** The codec name, read from the first "sequence parameter set" in the H.264 data. */
function codecOf(data) {
  for (let i = 0; i + 6 < data.length; i += 1) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1 && (data[i + 3] & 31) === 7) {
      return `avc1.${[4, 5, 6].map((k) => data[i + k].toString(16).padStart(2, '0')).join('')}`;
    }
  }
  return '';
}

/**
 * Shows the cloud computer on `canvas` until close(). With `control`, input on the canvas and in `pad` (a hidden
 * text box, which also opens a phone's keyboard) drives it.
 * `always`: it goes on in a hidden tab, for a live talk about the screen.
 * onState: 'connecting' | 'live' | 'off' (paused or gone) | 'taken' (by another device) | 'release' (asked by keyboard)
 */
export function openCloudScreen({ canvas, pad, control, always = false, onState, onInput }) {
  const ctx = canvas.getContext('2d');
  const mac = /^(Mac|iP)/.test(navigator.platform);
  const undo = [];
  const hidden = () => document.hidden && !always;
  let ws = null;
  let decoder = null;
  let codec = '';
  let generation = 0;
  let waiting = []; // frames to acknowledge once the decoder has caught up
  let pictures = !('VideoDecoder' in window);
  let closed = false;
  let failures = 0;
  let attempt = 0;
  let picTimer = null;
  let retryTimer = null;
  let state = '';
  const outgoing = inputQueue((r) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(packet(INPUT, generation, 0, r));
  });
  const tell = (next) => {
    if (next !== state && !closed) onState((state = next));
  };

  /* Picture ------------------------------------------------------------- */

  function draw(image, width, height) {
    if (closed) return;
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    ctx.drawImage(image, 0, 0);
    failures = 0;
    tell('live');
  }

  function acknowledge() {
    if (decoder?.decodeQueueSize > 2) return; // a slow phone: the cloud computer sends less until this shrinks
    for (const [g, seq] of waiting) if (ws?.readyState === WebSocket.OPEN) ws.send(packet(ACK, g, seq));
    waiting = [];
  }

  function stopDecoder() {
    if (decoder && decoder.state !== 'closed') decoder.close();
    decoder = null;
  }

  function startDecoder(name) {
    stopDecoder();
    codec = name;
    decoder = new VideoDecoder({
      output(frame) {
        draw(frame, frame.displayWidth, frame.displayHeight);
        frame.close();
      },
      error(err) {
        if (err.name === 'NotSupportedError') usePictures();
        else ws?.close(); // connects again with a fresh start
      },
    });
    decoder.ondequeue = acknowledge;
    decoder.configure({ codec, optimizeForLatency: true });
  }

  function usePictures() {
    pictures = true;
    stopDecoder();
    connect();
  }

  async function picture() {
    if (closed || hidden()) return;
    try {
      const res = await fetch('/api/cloud/screenshot', { credentials: 'include' });
      if (res.status === 409) return tell('off');
      if (res.ok) {
        const image = await createImageBitmap(await res.blob());
        try {
          draw(image, image.width, image.height);
        } finally {
          image?.close?.();
        }
      }
    } catch {
      /* the next one may work */
    }
    if (closed || hidden()) return;
    clearTimeout(picTimer);
    picTimer = setTimeout(picture, PICTURE_MS);
  }

  function showCursor(view, buffer) {
    const [width, height, x, y] = [20, 22, 24, 26].map((at) => view.getUint16(at));
    if (!width || !height) {
      canvas.style.cursor = '';
      return;
    }
    const image = Object.assign(document.createElement('canvas'), { width, height });
    image.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(buffer, 28, width * height * 4), width, height), 0, 0);
    canvas.style.cursor = `url(${image.toDataURL()}) ${x} ${y}, auto`;
  }

  function onMessage({ data: buffer }) {
    const view = new DataView(buffer);
    const type = view.getUint8(5);
    if (type === CURSOR && control) showCursor(view, buffer);
    if (type !== FRAME) return;
    const isKey = Boolean(view.getUint16(6) & 1);
    const fresh = view.getUint32(8) !== generation;
    generation = view.getUint32(8);
    waiting.push([generation, view.getUint32(12)]);
    if (!pictures) {
      const data = new Uint8Array(buffer, 32);
      try {
        if (isKey) {
          const name = codecOf(data) || codec;
          if (!decoder || fresh || name !== codec) startDecoder(name);
        }
        if (decoder?.state === 'configured') {
          decoder.decode(new EncodedVideoChunk({ type: isKey ? 'key' : 'delta', timestamp: performance.now() * 1000, data }));
        }
      } catch {
        ws.close();
      }
    }
    acknowledge();
  }

  /* Connection ---------------------------------------------------------- */

  function disconnect() {
    clearTimeout(picTimer);
    clearTimeout(retryTimer);
    outgoing.clear();
    stopDecoder();
    waiting = [];
    generation = 0;
    if (ws) {
      ws.onclose = null;
      ws.close();
      ws = null;
    }
  }

  function again() {
    failures += 1;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, Math.min(8000, 400 * 2 ** failures));
  }

  async function connect() {
    disconnect();
    attempt += 1;
    const mine = attempt;
    if (closed || hidden()) return;
    tell('connecting');
    if (pictures) picture();
    if (pictures && !control) return;
    let pass;
    try {
      pass = await api.post('/cloud/pass', { control });
    } catch (err) {
      if (closed || mine !== attempt) return;
      if (err.code === 'cloud_off') tell('off');
      else again();
      return;
    }
    if (closed || mine !== attempt) return;
    const socket = new WebSocket(pass.url, ['nsl1', `bearer.${pass.token}`]);
    socket.binaryType = 'arraybuffer';
    socket.onmessage = onMessage;
    socket.onclose = ({ code }) => {
      if (closed || ws !== socket) return;
      if (code === TAKEN) {
        disconnect();
        tell('taken');
      } else {
        tell('connecting');
        again();
      }
    };
    ws = socket;
  }

  /* Input --------------------------------------------------------------- */

  function send(...records) {
    if (ws?.readyState !== WebSocket.OPEN || !generation) return;
    outgoing.add(records);
    onInput?.();
  }
  const tap = (usage) => send(record(KEY_DOWN, usage), record(KEY_UP, usage));
  const type = (text) => send(...[...text.replace(/\r\n?/g, '\n')].slice(0, 5000).map((ch) => record(TEXT, 0, ch.codePointAt(0))));

  const spot = (e) => {
    const box = canvas.getBoundingClientRect();
    const part = (v, size) => Math.round(Math.min(1, Math.max(0, v / size)) * 65535);
    return [part(e.clientX - box.left, box.width), part(e.clientY - box.top, box.height)];
  };

  function on(target, name, handler, options) {
    target.addEventListener(name, handler, options);
    undo.push(() => target.removeEventListener(name, handler, options));
  }

  function listen() {
    let next = null; // newest mouse position, sent once per screen refresh
    let touch = null; // { x, y, at, scrolled, rest }
    let wheel = [0, 0];

    const flushMove = () => {
      if (next) send(record(MOVE, 0, 0, ...next));
      next = null;
    };
    const scroll = (axis, notches, at) => {
      wheel[axis] += notches;
      const whole = Math.trunc(wheel[axis]);
      if (!whole) return;
      wheel[axis] -= whole;
      send(record(WHEEL, axis, whole * 120, ...at));
    };
    const click = (button, at) => send(record(MOVE, 0, 0, ...at), record(BUTTON_DOWN, button, 0, ...at), record(BUTTON_UP, button, 0, ...at));

    on(canvas, 'pointerdown', (e) => {
      e.preventDefault();
      if (e.button > 2) return; // the Back and Forward buttons of some mice
      canvas.setPointerCapture(e.pointerId);
      if (e.pointerType === 'touch') {
        if (e.isPrimary) touch = { x: e.clientX, y: e.clientY, at: Date.now(), scrolled: false };
        return;
      }
      pad.focus({ preventScroll: true });
      const at = spot(e);
      next = null;
      send(record(MOVE, 0, 0, ...at), record(BUTTON_DOWN, e.button + 1, 0, ...at));
    });
    on(canvas, 'pointermove', (e) => {
      if (e.pointerType !== 'touch') {
        if (!next) requestAnimationFrame(flushMove);
        next = spot(e);
        return;
      }
      if (!touch || !e.isPrimary) return;
      const [dx, dy] = [touch.x - e.clientX, touch.y - e.clientY];
      if (!touch.scrolled && Math.hypot(dx, dy) < TOUCH_SLOP) return;
      const at = spot(e);
      if (!touch.scrolled) send(record(MOVE, 0, 0, ...at)); // so the part under the finger scrolls
      touch.scrolled = true;
      scroll(1, dx / 30, at);
      scroll(0, dy / 30, at);
      Object.assign(touch, { x: e.clientX, y: e.clientY });
    });
    on(canvas, 'pointerup', (e) => {
      if (e.button > 2) return;
      if (e.pointerType !== 'touch') {
        flushMove();
        send(record(BUTTON_UP, e.button + 1, 0, ...spot(e)));
      } else if (touch && e.isPrimary) {
        if (!touch.scrolled) click(Date.now() - touch.at > LONG_PRESS_MS ? 3 : 1, spot(e));
        touch = null;
      }
    });
    on(canvas, 'pointercancel', () => {
      touch = null;
      send(record(RELEASE_ALL));
    });
    on(canvas, 'contextmenu', (e) => e.preventDefault());
    on(
      canvas,
      'wheel',
      (e) => {
        e.preventDefault();
        const unit = [100, 3, 1][e.deltaMode] || 100; // pixels, lines or pages in one notch
        scroll(1, e.deltaX / unit, spot(e));
        scroll(0, e.deltaY / unit, spot(e));
      },
      { passive: false },
    );

    const refill = () => {
      pad.value = FILLER;
      pad.setSelectionRange(FILLER.length, FILLER.length);
    };
    let before = FILLER;
    refill();
    on(pad, 'keydown', (e) => {
      e.stopPropagation(); // BolBhai's own shortcuts must not react to keys meant for the cloud computer
      if (e.ctrlKey && e.altKey && e.code === 'KeyG') {
        e.preventDefault();
        tell('release'); // the way out for people who use only a keyboard
        return;
      }
      if (e.isComposing || e.key === 'Unidentified' || e.key === 'Process' || e.key === 'Dead') return; // arrives as text below
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyV') return; // pastes this device's clipboard below
      const action = keyAction(e, mac);
      if (!action) return;
      e.preventDefault();
      if (action.text) type(action.text);
      else if (action.key) tap(action.key);
      else if (!e.repeat) send(record(KEY_DOWN, action.modifier));
    });
    on(pad, 'keyup', (e) => {
      e.stopPropagation();
      const { modifier } = keyAction(e, mac) || {};
      if (modifier) send(record(KEY_UP, modifier));
    });
    on(pad, 'input', (e) => {
      const { remove, add } = textChange(before, pad.value);
      for (let i = 0; i < remove; i += 1) tap(HID.Backspace);
      if (add) type(add);
      before = pad.value;
      if (!e.isComposing) {
        refill();
        before = FILLER;
      }
    });
    on(pad, 'blur', () => send(record(RELEASE_ALL)));
  }

  if (!always) on(document, 'visibilitychange', connect); // hidden: disconnects, so the computer can pause; visible again: reconnects
  if (control) listen();
  connect();

  return {
    close() {
      closed = true;
      disconnect();
      undo.forEach((off) => off());
      canvas.style.cursor = '';
    },
  };
}
