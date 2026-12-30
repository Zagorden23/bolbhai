import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../config.js';
import { Device } from '../models/Device.js';
import { User } from '../models/User.js';
import { cleanString } from '../utils/validate.js';
import { cloudAvailable } from './cloudComputer.js';
import { bridgeStatus, forgetBridge, hashBridgeToken, newBridgeToken } from './desktopBridge.js';
import { isVersionOlder } from './doctor.js';

// Which computer the AI may operate for a user: their cloud computer, or one of their own (the "physical" mode).
export const COMPUTER_MODES = ['cloud', 'physical'];
const MAX_DEVICES = 10;
export const BRIDGE_VERSION = /^const VERSION = '([^']+)'/m.exec(readFileSync(path.join(ROOT_DIR, 'bridge', 'bolbhai-bridge.mjs'), 'utf8'))?.[1];

/** The user's own choice. Before they choose: the cloud one, because it needs nothing installed. */
export const computerMode = (user) => (cloudAvailable() && user.prefs?.computerMode !== 'physical' ? 'cloud' : 'physical');

/** The id of the user's selected computer, as desktopBridge.js knows it. 'none' is never online. */
export const activeDevice = (user) => user.prefs?.deviceId || 'none';

const setPrefs = (userId, prefs) =>
  User.updateOne({ _id: userId }, { $set: Object.fromEntries(Object.entries(prefs).map(([k, v]) => [`prefs.${k}`, v])) });

export async function listDevices(user) {
  const devices = await Device.find({ userId: user._id }).sort({ createdAt: 1 }).lean();
  return devices.map((d) => {
    const { online, info, lastSeen } = bridgeStatus(d._id);
    return {
      id: String(d._id),
      name: d.name,
      platform: info?.platform || d.platform,
      screen: info?.screen || '',
      timezone: info?.timezone || '',
      location: info?.location || null,
      online,
      monitors: info?.monitors || 1,
      settings: Array.isArray(info?.settings) ? info.settings : [],
      outdated: Boolean(online && isVersionOlder(info?.version, BRIDGE_VERSION)), // the connect command always downloads the newest one
      active: String(d._id) === activeDevice(user),
      lastSeenAt: lastSeen || d.lastSeenAt,
    };
  });
}

/** Adds a device. Until it connects, BolBhai keeps using the one it uses now. */
export async function addDevice(user, name) {
  // Commands that were made but never run, so they do not fill up the list.
  await Device.deleteMany({ userId: user._id, lastSeenAt: null, createdAt: { $lt: new Date(Date.now() - 3_600_000) } });
  const count = await Device.countDocuments({ userId: user._id });
  if (count >= MAX_DEVICES) return null;
  const { token, hash } = newBridgeToken();
  const device = await Device.create({ userId: user._id, name: cleanString(name, 40) || `Computer ${count + 1}`, tokenHash: hash });
  return { token, id: String(device._id) };
}

/** A new token for a device in the list. Its old one stops working. */
export async function renewDevice(id) {
  const { token, hash } = newBridgeToken();
  await Device.updateOne({ _id: id }, { $set: { tokenHash: hash } });
  forgetBridge(id);
  return { token, id };
}

/** A device's bridge has started. The first time, BolBhai begins to use that device. */
export async function deviceStarted(device, platform) {
  await Device.updateOne({ _id: device._id }, { $set: { platform, lastSeenAt: new Date() } });
  if (!device.lastSeenAt) await selectDevice({ _id: device.userId }, String(device._id));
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

const SYSTEM_NAMES = { win32: 'Windows PC', darwin: 'Mac', linux: 'Linux computer', android: 'Android phone or tablet', chromeos: 'Chrome browser, on a Chromebook or another computer' };

/** The connected devices in words, for an AI. */
export const deviceList = (online) =>
  online
    .map((d) => `"${d.name}" (${SYSTEM_NAMES[d.platform] || d.platform || 'computer'}, screen ${d.screen || 'unknown'}${d.monitors > 1 ? `, ${d.monitors} monitors` : ''}${d.active ? ', the selected one' : ''})`)
    .join('; ');

/** What an AI has to know to use the kinds of devices that are connected. */
export function deviceNotes(online) {
  const has = (platform) => online.some((d) => d.platform === platform);
  return [
    online.some((d) => d.platform !== 'chromeos') &&
      '- Volume, mute, brightness, dark mode, Wi-Fi, Bluetooth, battery, network details (connectivity type Wi-Fi/Ethernet/VPN, SSID, signal, band, link speed, adapter, IP/gateway/DNS, latency), system specs (OS, CPU, RAM, GPU, drives, audio devices, uptime), running apps/processes, the music player, a Settings page or screen lock: ALWAYS call `device_control` directly, never the mouse and never Device Manager, Task Manager, or Settings to guess from screenshots. Report ONLY what `device_control` measured. NOT REACHED means it did not work: say so.',
    has('android') &&
      '- On an Android device: "click" is a tap, "right_click" is press and hold, "scroll" swipes, and the keys "back", "home" and "recents" move around. "open" takes an app name or a URL. Typing works in plain English letters only. It has no `files` tool.',
    has('chromeos') &&
      '- On a "Chrome browser" device you see and use only web pages: not the tab strip, the address bar, other apps, system settings or files. "open" takes a web address, never an app name (YouTube is https://www.youtube.com). "alt+left" goes back, "ctrl+tab" shows the next page, "ctrl+w" closes one.',
    has('darwin') && '- On a Mac, shortcuts use "cmd" where Windows uses "ctrl" (cmd+c, cmd+v, cmd+l).',
    has('darwin') &&
      '- The user\'s iPhone can be used through their Mac: open the app "iPhone Mirroring" there (the iPhone has to be locked and near the Mac). In its window "click" is a tap and "scroll" swipes; "cmd+1" is Home, "cmd+2" the open apps, "cmd+3" the search, where you type an app\'s name. If it asks for a passcode or a first setup, stop and let the user do that.',
  ].filter(Boolean);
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
    { upsert: true, returnDocument: 'after' },
  ).lean();
  await setPrefs(user._id, { computerMode: 'physical', deviceId: String(moved._id) });
  await User.updateOne({ _id: user._id }, { $unset: { bridgeTokenHash: 1 } });
  return moved;
}
