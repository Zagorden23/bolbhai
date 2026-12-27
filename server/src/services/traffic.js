import { subscribe } from 'node:diagnostics_channel';
import { Traffic } from '../models/Traffic.js';
import { log } from '../utils/logger.js';

// Render's free plan sends 5 GB a month, and after that it switches the whole site off until the next one. So the server
// counts what it sends to browsers and to AI services, and near the end it stops the pictures of devices, by far the
// biggest part. Chat and the rest go on.
// shortcut: what goes to the database is not counted, the last GB leaves room for it; count it when that gets tight.
const LIMIT = process.env.RENDER ? 4e9 : Infinity;
const SAVE_MS = 60_000;

export const NO_PICTURES =
  "This month's free data is almost used up, so BolBhai cannot show or operate a device until the 1st of next month. Chat and everything else still work.";

const sockets = new Map(); // open connection -> how much of it is counted
let unsaved = 0;
let saved = 0; // this month, as the database had it last
let month = '';
let timer = null;

function count(socket) {
  const written = socket.bytesWritten || 0;
  unsaved += written - sockets.get(socket);
  sockets.set(socket, written);
}

export function watchSocket(socket) {
  if (sockets.has(socket)) return;
  sockets.set(socket, socket.bytesWritten || 0);
  socket.once('close', () => {
    count(socket);
    sockets.delete(socket);
  });
}

/** Adds what was sent since the last time to this month's total. */
export async function saveTraffic(now = new Date()) {
  for (const socket of sockets.keys()) count(socket);
  const current = now.toISOString().slice(0, 7);
  if (!unsaved && month === current) return;
  const bytes = unsaved;
  unsaved = 0;
  try {
    const doc = await Traffic.findByIdAndUpdate(current, { $inc: { bytes } }, { upsert: true, returnDocument: 'after' }).lean();
    saved = doc.bytes;
    month = current;
  } catch (err) {
    unsaved += bytes;
    log.warn(`The data use could not be saved: ${err?.message || err}`);
  }
}

/** Whether this month still has room for pictures of devices. */
export const picturesAllowed = (limit = LIMIT) => saved + unsaved < limit;
/** Files that BolBhai passes on to a browser stop earlier: those can also come straight from their own website. */
export const downloadsAllowed = () => picturesAllowed(LIMIT * 0.6);

export async function startTraffic(server) {
  server.on('connection', watchSocket);
  subscribe('undici:client:connected', ({ socket }) => watchSocket(socket)); // every fetch()
  timer = setInterval(saveTraffic, SAVE_MS);
  timer.unref();
  await saveTraffic();
}

export async function stopTraffic() {
  clearInterval(timer);
  await saveTraffic();
}
