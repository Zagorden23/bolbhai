import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addCommand, connectOptions, defaultTarget, heldDevice, hostPlatform, platformName, pressAction, remotePoint } from './deviceControl.js';

test('a tap on the picture lands on the same spot of the device screen (0-1000)', () => {
  const rect = { left: 100, top: 50, width: 200, height: 100 };
  assert.deepEqual(remotePoint(200, 100, rect), { x: 500, y: 500 });
  assert.deepEqual(remotePoint(100, 50, rect), { x: 0, y: 0 });
  assert.deepEqual(remotePoint(300, 150, rect), { x: 1000, y: 1000 });
  assert.deepEqual(remotePoint(20, 500, rect), { x: 0, y: 1000 }); // outside the picture: clamped
  assert.deepEqual(remotePoint(150, 75, { left: 0, top: 0, width: 0, height: 0 }), { x: 500, y: 500 });
});

test('a press on the picture is a tap, a long press or a swipe', () => {
  const rect = { left: 0, top: 0, width: 200, height: 400 };
  const from = { x: 100, y: 200, at: 0 };
  const to = (x, y, at, button = 0) => pressAction(from, { x, y, at, button }, rect, 'click');
  assert.deepEqual(to(103, 202, 90), { action: 'click', x: 500, y: 500 }, 'a finger never holds quite still');
  assert.deepEqual(pressAction(from, { x: 100, y: 200, at: 90, button: 0 }, rect, 'double_click').action, 'double_click');
  assert.equal(to(100, 200, 700).action, 'right_click', 'press and hold');
  assert.equal(to(100, 200, 90, 2).action, 'right_click', 'the right mouse button');
  assert.deepEqual(to(100, 100, 200), { action: 'scroll', direction: 'down', amount: 3, x: 500, y: 500 }, 'swiping up moves the page down');
  assert.deepEqual(to(100, 212, 200).direction, 'up');
  assert.equal(to(100, 212, 200).amount, 1);
  assert.equal(to(190, 205, 200), null, 'sideways: nothing to scroll');
});

test('commands wait in line: two quick taps on one spot are a double click, and scrolls add up', () => {
  const line = [];
  assert.equal(addCommand(line, { action: 'click', x: 500, y: 500 }), true);
  addCommand(line, { action: 'click', x: 505, y: 497 });
  assert.deepEqual(line, [{ action: 'double_click', x: 500, y: 500 }]);
  addCommand(line, { action: 'click', x: 100, y: 100 });
  addCommand(line, { action: 'click', x: 160, y: 100 });
  assert.deepEqual(line.map((c) => c.action), ['double_click', 'click', 'click'], 'another spot is another click');
  addCommand(line, { action: 'scroll', direction: 'down', amount: 12, x: 1, y: 1 });
  addCommand(line, { action: 'scroll', direction: 'down', amount: 12, x: 1, y: 1 });
  addCommand(line, { action: 'scroll', direction: 'up', amount: 1, x: 1, y: 1 });
  assert.deepEqual(line.slice(3).map((c) => [c.direction, c.amount]), [['down', 20], ['up', 1]]);
  assert.equal(addCommand(line, { action: 'key', keys: 'enter' }), false, 'five at most: the user no longer sees what they do');
  assert.equal(line.length, 5);
});

test('what the user holds: an iPad says it is a Mac, and only its touch screen gives it away', () => {
  assert.deepEqual(heldDevice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone' }), { kind: 'phone', os: 'ios' });
  assert.deepEqual(heldDevice({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 }), { kind: 'tablet', os: 'ios' });
  assert.deepEqual(heldDevice({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 0 }), { kind: 'computer', os: 'mac' });
  assert.deepEqual(heldDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Safari', platform: 'Linux armv8l' }), { kind: 'phone', os: 'android' });
  assert.deepEqual(heldDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel Tablet) Safari', platform: 'Linux armv8l' }), { kind: 'tablet', os: 'android' });
});

test('platform names read like words', () => {
  assert.equal(platformName('win32'), 'Windows');
  assert.equal(platformName('darwin'), 'macOS');
  assert.equal(platformName('linux'), 'Linux');
  assert.equal(platformName('android'), 'Android');
  assert.equal(platformName(''), '');
});

test('the connect tab starts on what the user is holding, but an iPhone connects a computer', () => {
  assert.equal(defaultTarget(hostPlatform({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32' })), 'windows');
  assert.equal(defaultTarget(hostPlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', platform: 'MacIntel' })), 'mac');
  assert.equal(defaultTarget(hostPlatform({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', platform: 'Linux x86_64' })), 'linux');
  assert.equal(defaultTarget(hostPlatform({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)', platform: 'Linux armv8l' })), 'android');
  assert.equal(hostPlatform({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone' }), 'ios');
  assert.equal(defaultTarget('ios'), 'windows');
});

test('every OS gets a command that downloads the bridge and pairs this device', () => {
  const origin = 'https://bolbhai.example';
  const win = connectOptions({ origin, token: 'tok123', host: 'windows' });
  const byId = Object.fromEntries(win.map((o) => [o.id, o]));
  assert.deepEqual(Object.keys(byId), ['windows', 'mac', 'linux', 'android']);
  assert.match(byId.windows.command, /^irm "https:\/\/bolbhai\.example\/api\/bridge\/script" -OutFile bolbhai-bridge\.mjs; node bolbhai-bridge\.mjs --server https:\/\/bolbhai\.example --token tok123$/);
  assert.match(byId.mac.command, /^curl -fsSL "https:\/\/bolbhai\.example\/api\/bridge\/script" -o bolbhai-bridge\.mjs && node bolbhai-bridge\.mjs --server https:\/\/bolbhai\.example --token tok123$/);
  assert.equal(byId.linux.command, byId.mac.command);
  assert.match(byId.android.command, /--token tok123 --android$/);
  assert.match(byId.android.command, /^irm /); // Windows PowerShell downloads the file for the phone's bridge
  assert.match(byId.android.note, /USB debugging/);
  assert.match(byId.android.note, /Termux/);

  const mac = Object.fromEntries(connectOptions({ origin, token: 'tok123', host: 'mac' }).map((o) => [o.id, o]));
  assert.match(mac.android.command, /^curl -fsSL /);
  assert.match(mac.android.command, /--android$/);
  assert.equal(mac.android.where, 'Terminal');
});
