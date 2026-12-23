import { Device } from '../models/Device.js';
import { User } from '../models/User.js';
import { cleanString } from '../utils/validate.js';
import { cloudAvailable } from './cloudComputer.js';
import { bridgeStatus, forgetBridge, hashBridgeToken, newBridgeToken } from './desktopBridge.js';

// Which computer the AI may operate for a user: their cloud computer, or one of their own (the "physical" mode).
export const COMPUTER_MODES = ['cloud', 'physical'];
const MAX_DEVICES = 10;

/** The user's own choice. Before they choose: the cloud one, because it needs nothing installed. */
export const computerMode = (user) => (cloudAvailable() && user.prefs?.computerMode !== 'physical' ? 'cloud' : 'physical');

/** The id of the user's selected computer, as desktopBridge.js knows it. 'none' is never online. */
export const activeDevice = (user) => user.prefs?.deviceId || 'none';

const setPrefs = (userId, prefs) =>
  User.updateOne({ _id: userId }, { $set: Object.fromEntries(Object.entries(prefs).map(([k, v]) => [`prefs.${k}`, v])) });

export async function listDevices(user) {
  const devices = await Device.find({ userId: user._id }).sort({ createdAt: 1 }).lean();
  return devices.map((d) => {
    const { online, info } = bridgeStatus(d._id);
    return {
      id: String(d._id),
      name: d.name,
      platform: info?.platform || d.platform,
      screen: info?.screen || '',
      online,
      active: String(d._id) === activeDevice(user),
      lastSeenAt: d.lastSeenAt,
    };
  });
}

/** Adds a computer and selects it. The computers already connected stay connected. */
export async function addDevice(user, name) {
  // Commands that were made but never run, so they do not fill up the list.
  await Device.deleteMany({ userId: user._id, lastSeenAt: null, createdAt: { $lt: new Date(Date.now() - 3_600_000) } });
  const count = await Device.countDocuments({ userId: user._id });
  if (count >= MAX_DEVICES) return null;
  const { token, hash } = newBridgeToken();
  const device = await Device.create({ userId: user._id, name: cleanString(name, 40) || `Computer ${count + 1}`, tokenHash: hash });
  await setPrefs(user._id, { computerMode: 'physical', deviceId: String(device._id) });
  return { token, id: String(device._id) };
}

/** The id of the user's computer or phone called `name`; without a name, the selected one. */
export async function deviceId(user, name) {
  const want = cleanString(name, 40).toLowerCase();
  if (!want) return activeDevice(user);
  const devices = await Device.find({ userId: user._id }).lean();
  const found = devices.find((d) => d.name.toLowerCase() === want) || devices.find((d) => d.name.toLowerCase().includes(want));
  if (!found) throw new Error(`There is no device called "${name}". The user's devices: ${devices.map((d) => d.name).join(', ') || 'none yet'}.`);
  return String(found._id);
}

const KINDS = ['phone', 'tablet', 'computer'];
const SYSTEMS = ['ios', 'android', 'windows', 'mac', 'linux', 'chromeos'];

/** What the user is holding, as their browser says it; a browser that says nothing is judged by its name. */
export function heldDevice(said, agent = '') {
  if (KINDS.includes(said?.kind)) return { kind: said.kind, os: SYSTEMS.includes(said.os) ? said.os : '' };
  const os = /iPhone|iPad|iPod/.test(agent) ? 'ios' : /Android/.test(agent) ? 'android' : '';
  return { kind: /iPad/.test(agent) ? 'tablet' : os || /Mobile/.test(agent) ? 'phone' : 'computer', os };
}

export async function selectDevice(user, id) {
  await setPrefs(user._id, { computerMode: 'physical', deviceId: id });
}

export async function removeDevice(user, id) {
  await Device.deleteOne({ _id: id, userId: user._id });
  forgetBridge(id);
  if (activeDevice(user) === id) {
    const next = await Device.findOne({ userId: user._id }).sort({ lastSeenAt: -1 }).lean();
    await setPrefs(user._id, { deviceId: next ? String(next._id) : '' });
  }
}

/** The device a bridge's token belongs to. */
export async function deviceByToken(token) {
  const tokenHash = hashBridgeToken(token);
  const device = await Device.findOne({ tokenHash }).lean();
  if (device) return device;
  // Paired before accounts could have several computers: move it over, so that bridge keeps working as it is.
  // The new record is written before the old one goes, because the bridge gives up for good on a refused token.
  const user = await User.findOne({ bridgeTokenHash: tokenHash }).select('_id').lean();
  if (!user) return Device.findOne({ tokenHash }).lean(); // another request has just moved it
  const moved = await Device.findOneAndUpdate(
    { tokenHash },
    { $setOnInsert: { userId: user._id, name: 'My computer' } },
    { upsert: true, new: true },
  ).lean();
  await setPrefs(user._id, { computerMode: 'physical', deviceId: String(moved._id) });
  await User.updateOne({ _id: user._id }, { $unset: { bridgeTokenHash: 1 } });
  return moved;
}
