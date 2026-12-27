import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AZURE } from '../config.js';
import { limitReached } from './cloudComputer.js';
import { seal, unseal } from './cloudIdentity.js';
import { actionRecords, encodeRecords } from './cloudInput.js';
import { activeDevice, computerMode, deviceNotes } from './computers.js';

test('cloud is the starting choice only where it is set up, and the user can always pick their own computer', () => {
  const before = { ...AZURE };
  Object.assign(AZURE, { endpoint: '', imageId: '' });
  assert.equal(computerMode({}), 'physical');
  assert.equal(computerMode({ prefs: { computerMode: 'cloud' } }), 'physical'); // chosen earlier, then switched off on the server
  Object.assign(AZURE, { endpoint: 'https://x', group: '/g', useCli: true, imageId: 'img' });
  assert.equal(computerMode({}), 'cloud');
  assert.equal(computerMode({ prefs: { computerMode: 'physical' } }), 'physical');
  Object.assign(AZURE, before);
  assert.equal(activeDevice({ prefs: { deviceId: '' } }), 'none');
});

test('an AI is told once to set a device without the mouse, and never for a Chrome browser, which has no settings', () => {
  const rules = (...platforms) => deviceNotes(platforms.map((platform) => ({ name: 'X', platform }))).filter((line) => line.includes('device_control'));
  assert.equal(rules('win32', 'android', 'darwin').length, 1);
  assert.match(rules('win32')[0], /never the mouse.*NOT REACHED/);
  assert.deepEqual([rules('chromeos'), rules()], [[], []]);
});

test('cloud time stops at the daily and the monthly limit', () => {
  assert.equal(limitReached({ today: 3599, month: 50 * 3600 - 1 }), '');
  assert.match(limitReached({ today: 3600, month: 0 }), /60 minutes/);
  assert.match(limitReached({ today: 0, month: 50 * 3600 }), /this month/);
});

test('sealed text opens again and a changed one does not', () => {
  const sealed = seal('secret ₹');
  assert.equal(unseal(sealed), 'secret ₹');
  assert.ok(!sealed.includes('secret'));
  const raw = Buffer.from(sealed, 'base64');
  raw[14] ^= 1;
  assert.throws(() => unseal(raw.toString('base64')));
});

test('what the cloud computer cannot do is an error, never a step that counts as done', () => {
  for (const action of ['controls', 'find_ui', 'installed_apps']) assert.throws(() => actionRecords({ action, query: 'Save' }), /cannot do/);
  assert.throws(() => actionRecords({ action: 'setting', setting: 'volume', value: 100 }), /no sound.*own devices/);
  for (const action of ['screenshot', 'wait', 'clear_marks']) assert.deepEqual(actionRecords({ action }), []);
});

test('desktop actions become 16-byte records, with every key and button released again', () => {
  const count = (records, type) => records.filter(([t]) => t === type).length;
  const click = actionRecords({ action: 'double_click', x: 500, y: 250 });
  assert.equal(count(click, 4), 2);
  assert.equal(count(click, 5), 2);
  const keys = actionRecords({ action: 'key', keys: 'ctrl+shift+t' });
  assert.equal(count(keys, 1), 3);
  assert.equal(count(keys, 2), 3);
  assert.equal(encodeRecords(keys).length, 16 * keys.length);
  assert.throws(() => actionRecords({ action: 'key', keys: 'ctrl+banana' }));
  // Opening a page must also ask the desktop first: that is how the AI learns that the user has control.
  assert.equal(actionRecords({ action: 'open', target: 'browser' }).length, 1);
  assert.equal(actionRecords({ action: 'screenshot' }).length, 0);
});
