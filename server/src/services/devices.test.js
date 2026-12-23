import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Device } from '../models/Device.js';
import { deviceId, heldDevice } from './computers.js';
import { deliverDesktopResult, pollForCommand } from './desktopBridge.js';
import { desktopCommand, executeTool, screenAnswer } from './tools.js';

const user = { _id: 'u1', prefs: { deviceId: 'pc' } };

test('a device is found by the name the user gave it; no name means the selected one', async (t) => {
  t.mock.method(Device, 'find', () => ({ lean: async () => [{ _id: 'pc', name: 'My laptop' }, { _id: 'ph', name: 'Pixel phone' }] }));
  assert.equal(await deviceId(user), 'pc');
  assert.equal(await deviceId(user, 'pixel PHONE'), 'ph');
  assert.equal(await deviceId(user, 'phone'), 'ph');
  await assert.rejects(deviceId(user, 'tv'), /no device called "tv".*My laptop, Pixel phone/s);
});

test('a screen action is checked the same way whoever asks for it', () => {
  assert.deepEqual(desktopCommand({ action: 'click', x: 1200, y: -5 }), { action: 'click', label: '', x: 1000, y: 0 });
  assert.deepEqual(desktopCommand({ action: 'scroll' }), { action: 'scroll', label: '', x: 500, y: 500, direction: 'down', amount: 5 });
  assert.deepEqual(desktopCommand({ action: 'type', text: ' a ' }), { action: 'type', label: '', text: ' a ' });
  assert.throws(() => desktopCommand({ action: 'click' }), /x and y/);
  assert.throws(() => desktopCommand({ action: 'format' }), /Invalid desktop action/);
  assert.throws(() => desktopCommand({ action: 'open', target: 'C:\\Windows\\cmd.exe' }), /plain app name/);
  assert.throws(() => desktopCommand({ action: 'type', text: 'x'.repeat(2001) }), /2,000/);
});

test('a picture the browser already has is not sent again, and only a real picture is passed on', () => {
  const shot = { ok: true, image: 'data:image/png;base64,AAAA', width: 540, height: 1200 };
  const first = screenAnswer(shot);
  assert.deepEqual(first, { image: shot.image, tag: first.tag, width: 540, height: 1200 });
  assert.equal(screenAnswer(shot, first.tag).image, '');
  assert.equal(screenAnswer({ ...shot, image: 'data:image/png;base64,BBBB' }, first.tag).image, 'data:image/png;base64,BBBB');
  assert.equal(screenAnswer({ ...shot, image: 'data:text/html;base64,AAAA' }).image, '');
});

test('each picture of a screen says which device it shows', async () => {
  const waiting = Object.assign(new EventEmitter(), { headersSent: false });
  waiting.json = (cmd) => setImmediate(() => deliverDesktopResult('pc', { id: cmd.id, ok: true, image: 'data:image/png;base64,AAAA', width: 10, height: 20 }));
  pollForCommand('pc', { boot: 'd1' }, waiting);
  const said = [];
  await executeTool('desktop', { action: 'screenshot', computer: 'own' }, { mode: 'agent', user, emit: (e) => said.push(e) });
  assert.deepEqual(said.filter((e) => e.type === 'desktop_frame').map((e) => [e.device, e.width]), [['pc', 10]]);
  waiting.emit('close');
});

test('what the user holds comes from the browser, or else from its name', () => {
  assert.deepEqual(heldDevice({ kind: 'tablet', os: 'ios' }, 'Mozilla (Macintosh)'), { kind: 'tablet', os: 'ios' });
  assert.deepEqual(heldDevice(undefined, 'Mozilla/5.0 (iPhone; CPU iPhone OS)'), { kind: 'phone', os: 'ios' });
  assert.deepEqual(heldDevice({ kind: '<script>', os: 'beos' }, 'Mozilla/5.0 (Linux; Android 15) Mobile'), { kind: 'phone', os: 'android' });
  assert.deepEqual(heldDevice(null, 'Mozilla/5.0 (Windows NT 10.0)'), { kind: 'computer', os: '' });
});
