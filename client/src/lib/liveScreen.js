import { api } from './api.js';
import { openCloudScreen } from './cloudScreen.js';
import { pictureWait } from './deviceControl.js';

// What the voice sees in a live talk: the newest picture of one screen. That is one of the user's own devices, their
// cloud computer, or what they share in Karjak Live. The pictures stay in this browser until the voice needs one.
// tick() drives it, not a timer: browsers slow the timers of a hidden tab down, but not the microphone.

const WIDE = 1280; // enough to read the text on a screen
const SMALL = { width: 320, height: 180 }; // for finding out whether something changed
const CHANGED = 12; // points; a blinking text cursor is less
const STATUS_MS = 10_000;
const VIDEO_MS = 500;
const SOON_MS = 900; // after steps, because apps and pages go on loading
const START_MS = 20_000;

/** While the blindfold is on, no picture of a screen leaves this browser. */
export const blindfold = { on: false };
export function setBlindfold(on) {
  blindfold.on = on;
  window.dispatchEvent(new CustomEvent('bb:vision-held', { detail: { held: on } }));
}

let shared = null; // { stream, camera }
let onShared = null;

/** Karjak Live hands over the screen or camera the user shares there. Null: no longer. */
export function shareLive(stream, camera = false) {
  shared = stream && { stream, camera };
  onShared?.();
}

/** The screen to look at, from the answer of /bridge/status: the one with the name `wanted`, else the one in use. */
export function pickScreen(status, wanted = '') {
  const online = (status?.devices || []).filter((d) => d.online);
  const cloud = status?.cloud?.available ? { id: 'cloud', name: 'Cloud computer', cloud: true, running: status.cloud.state === 'running' } : null;
  const own = (d) => (d ? { id: d.id, name: d.name, cloud: false, own: d } : null);
  const name = String(wanted).trim().toLowerCase();
  if (name) {
    const has = (test) => online.find((d) => test(d.name.toLowerCase()));
    return own(has((n) => n === name)) || (/\bcloud\b/.test(name) ? cloud : own(has((n) => n.includes(name) || name.includes(n))));
  }
  return (status?.mode === 'cloud' && cloud) || own(online.find((d) => d.active) || online[0]);
}

/** How many points differ between two small pictures (RGBA): in all, or around one place `at` (0-1000). */
export function difference(a, b, at = null, { width, height } = SMALL) {
  const span = (n, size) => (at ? [n - 40, n + 40].map((edge) => Math.max(0, Math.min(size, Math.round((edge / 1000) * size)))) : [0, size]);
  const [left, right] = span(at?.x, width);
  const [top, bottom] = span(at?.y, height);
  let count = 0;
  for (let y = top; y < bottom; y += 1) {
    for (let i = (y * width + left) * 4; i < (y * width + right) * 4; i += 4) {
      if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60) count += 1;
    }
  }
  return count;
}

const newCanvas = (width = 1, height = 1) => Object.assign(document.createElement('canvas'), { width, height });
// Not Image.decode(): in a hidden tab it never ends.
const bitmapOf = (url) => createImageBitmap(new Blob([Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0))]));

/** `canvas`, or the part { x, y, width, height } of it (0-1000), as a JPEG data URL. */
function jpeg(canvas, { x = 0, y = 0, width = 1000, height = 1000 } = {}) {
  const [left, top] = [(x / 1000) * canvas.width, (y / 1000) * canvas.height];
  const [w, h] = [Math.max(1, Math.min(canvas.width - left, (width / 1000) * canvas.width)), Math.max(1, Math.min(canvas.height - top, (height / 1000) * canvas.height))];
  const scale = Math.min(WIDE / w, width < 1000 ? 4 : 1);
  const out = newCanvas(Math.round(w * scale), Math.round(h * scale));
  out.getContext('2d').drawImage(canvas, left, top, w, h, 0, 0, out.width, out.height);
  return out.toDataURL('image/jpeg', 0.7);
}

function watchVideo(stream) {
  const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, srcObject: stream });
  video.play().catch(() => {});
  const canvas = newCanvas();
  return {
    canvas,
    ready() {
      const { videoWidth: width, videoHeight: height } = video;
      if (!width) return false;
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
      canvas.getContext('2d').drawImage(video, 0, 0);
      return true;
    },
    close: () => (video.srcObject = null),
  };
}

function watchCloud() {
  const canvas = newCanvas();
  let live = false;
  const screen = openCloudScreen({ canvas, control: false, always: true, onState: (state) => (live = state === 'live') });
  return { canvas, ready: () => live, close: screen.close };
}

/** `onPicture` gets { id, name, cloud, own, look, canvas } whenever there is a new picture, and null when there is no screen. */
export function liveScreen(onPicture) {
  const own = newCanvas(); // the screen of an own device, of which only the changed parts are sent
  const small = newCanvas(SMALL.width, SMALL.height).getContext('2d', { willReadFrequently: true });
  const gone = new AbortController();
  let now = Date.now();
  let status = null;
  let statusAt = 0;
  let source = null; // what pickScreen gives, or what the user shares ({ look: true }: it cannot be clicked)
  let view = null; // the video of a cloud computer or a shared screen
  let wanted = ''; // the screen the voice asked for by name
  let tag = ''; // names the picture on `own`, so that only what changed since then is sent
  let pictureAt = 0; // 0: there is none yet
  let shownAt = 0;
  let dueAt = 0;
  let usedAt = now;
  let whole = false;
  let working = null; // one request at a time, or old and new pictures get mixed up
  let seen = null; // what the voice saw last: { id, small, at }

  const canvas = () => (view ? view.canvas : own);
  const post = (path, body) => api.post(path, body, { signal: gone.signal });
  const show = () => {
    pictureAt = now;
    onPicture({ ...source, canvas: canvas() });
  };
  const shrink = () => {
    small.drawImage(canvas(), 0, 0, SMALL.width, SMALL.height);
    return small.getImageData(0, 0, SMALL.width, SMALL.height).data;
  };

  const choose = () => {
    const sharing = shared && !wanted;
    let next = sharing ? { id: 'shared', name: shared.camera ? 'Your camera' : 'Your shared screen', cloud: false, look: true, stream: shared.stream } : pickScreen(status, wanted);
    if (blindfold.on || gone.signal.aborted) next = null;
    if (next?.id === source?.id && next?.stream === source?.stream && next?.running === source?.running) return;
    view?.close();
    source = next;
    view = next?.look ? watchVideo(next.stream) : next?.running ? watchCloud() : null;
    [tag, pictureAt, dueAt, shownAt] = ['', 0, 0, 0];
    onPicture(null);
  };

  const load = async () => {
    statusAt = now;
    const before = pickScreen(status)?.id;
    status = await api.get('/bridge/status', { signal: gone.signal }).catch(() => status);
    // The user chose another computer, or the one the voice asked for is off.
    if ((before && pickScreen(status)?.id !== before) || !pickScreen(status, wanted)) wanted = '';
    choose();
  };

  const paint = async (id, { image, parts = [], tag: next }) => {
    tag = ''; // until it is painted: after a failure a whole picture comes
    const settled = await Promise.allSettled((image ? [{ image, x: 0, y: 0 }] : parts).map(async (p) => ({ ...p, bitmap: await bitmapOf(p.image) })));
    const pieces = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    try {
      if (pieces.length !== settled.length || !pieces.length) return;
      if (source?.id !== id || view) return;
      if (image) Object.assign(own, { width: pieces[0].bitmap.width, height: pieces[0].bitmap.height });
      for (const { bitmap, x, y } of pieces) own.getContext('2d').drawImage(bitmap, x, y);
      tag = next || '';
      whole = Boolean(image);
      show();
    } finally {
      for (const { bitmap } of pieces) bitmap?.close?.();
    }
  };

  /** Runs one request for a picture after the other. */
  const alone = async (request) => {
    while (working) await working;
    const { id } = source || { id: '' };
    let done;
    working = new Promise((resolve) => (done = resolve));
    try {
      const res = await request(id);
      if (res.image || res.parts) await paint(id, res);
      return res;
    } finally {
      working = null;
      done();
    }
  };
  const picture = () => {
    dueAt = Infinity;
    return alone((id) => (id ? post(`/bridge/devices/${id}/control`, { action: 'screenshot', have: tag }) : {}))
      .catch(() => {})
      .then(() => (dueAt = now + pictureWait(whole, now - usedAt)));
  };
  /** Waits for the first picture of the screen that was just chosen. */
  const appear = async () => {
    const until = Date.now() + START_MS;
    while (source && !pictureAt && !gone.signal.aborted && Date.now() < until) await new Promise((done) => setTimeout(done, 200));
  };

  onShared = () => {
    wanted = '';
    choose();
  };
  window.addEventListener('bb:vision-held', choose);

  return {
    /** `began`: the user starts to talk, so the voice will want a fresh picture. */
    tick(time, began) {
      now = time;
      if (began) usedAt = now;
      if (now - statusAt > STATUS_MS) load();
      if (view && now - shownAt >= VIDEO_MS) {
        shownAt = now;
        if (view.ready()) show();
      }
      if (!source || source.cloud || source.look || working) return;
      if (now >= dueAt || (began && now - pictureAt > 1000)) picture();
    },
    covered: () => blindfold.on,
    /** Something is on show that the voice has not seen, or not for a minute. */
    news: () => Boolean(pictureAt) && (seen?.id !== source.id || now - seen.at > 60_000 || difference(seen.small, shrink()) > CHANGED),
    /** The picture for the voice, as a data URL. '' when there is none. */
    take() {
      if (!pictureAt) return '';
      seen = { id: source.id, small: shrink(), at: now };
      return jpeg(canvas());
    },
    /** After a broken line: the new voice has seen nothing yet. */
    forget: () => (seen = null),
    /** Turns to the screen to work on: the one called `name`, else the one on show. Null when there is none. */
    aim(name = '') {
      const target = name || !source || source.look ? pickScreen(status, name) : source;
      if (!target) return null;
      if (name || source?.look) wanted = target.name;
      choose();
      return { name: target.name, cloud: target.cloud, seen: seen?.id === target.id };
    },
    /** Gets the first picture of a screen that was just chosen. A cloud computer that is off starts for it. */
    async open(run) {
      if (source?.cloud && !view) {
        const res = await post('/voice/act', { run, device: 'cloud', steps: [{ action: 'wait', target: 'start', text: '1' }] });
        if (res.error) throw new Error(res.error);
        await load();
      }
      await appear();
    },
    /** Whether the place `at` looks different now from the last picture the voice saw. */
    async moved(at) {
      if (!view && now - pictureAt > 1500) await picture();
      return Boolean(pictureAt && seen) && difference(seen.small, shrink(), at) > CHANGED;
    },
    /** Carries out steps, or answers the question of a held step. The answer brings the new picture. */
    async act(body) {
      const { cloud } = source || {};
      usedAt = now;
      const res = await alone((device) => post('/voice/act', { device, ...body, have: tag }));
      dueAt = now + SOON_MS;
      const noPictureNeeded = Boolean(res.dryRun || res.error || res.stopped || res.rejected || Array.isArray(res.settings) || Array.isArray(res.taskbar));
      if (cloud && !view && !noPictureNeeded) {
        await load();
        await appear();
      } else if (source && !cloud && !source.look && !noPictureNeeded && !res.image && !res.parts) await picture();
      return res;
    },
    /** Sets or reads something of a device itself, such as its volume. That needs no picture, and the one on show stays. */
    async set({ device: name = '', ...body }) {
      if (!status) await load();
      const target = name || !source || source.look ? pickScreen(status, name) : source;
      if (!target) return { error: name ? `No connected device is called "${name}".` : 'No device of the user is connected. Tell them to connect one in Karjak Live, under My Computer.' };
      return post('/voice/act', { ...body, device: target.id });
    },
    /** What the device in use is: 'phone' or 'computer'. */
    kind: () => ((source?.own || pickScreen(status)?.own)?.platform === 'android' ? 'phone' : 'computer'),
    /** One part of the screen (0-1000), as sharp as it gets. */
    async zoom(area) {
      if (!pictureAt) return '';
      const { image } = view ? {} : await post('/voice/zoom', { ...area, device: source.id }).catch(() => ({}));
      return image || jpeg(canvas(), area);
    },
    /** Marks on the picture, and on the real screen when the device can draw them. */
    mark: (marks) => post('/voice/marks', { marks, device: view ? '' : source?.id }),
    close() {
      gone.abort();
      onShared = null;
      window.removeEventListener('bb:vision-held', choose);
      choose();
    },
  };
}
