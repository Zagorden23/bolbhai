import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addCommand, connectOptions, heldDevice, hostPlatform, isThisScreen, pictureWait, platformName, pressAction, remotePoint, screenSharing } from './deviceControl.js';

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

test('an Android tablet that asks for desktop sites says it is Linux, and only touch as its main input gives it away', () => {
  const linux = { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36', platform: 'Linux x86_64' };
  assert.deepEqual(heldDevice(linux, true), { kind: 'tablet', os: 'android' });
  assert.deepEqual(heldDevice(linux, false), { kind: 'computer', os: 'linux' }, 'a laptop, with a touch screen or without');
  const chromebook = { userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/147.0.0.0', platform: 'Linux x86_64' };
  assert.equal(hostPlatform(chromebook, true), 'chromeos', 'folded into a tablet it is still a Chromebook');
});

test('a page knows when it is open on the very screen it would show', () => {
  const windows = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/147.0.0.0', platform: 'Win32' };
  const pc = { id: 'a', platform: 'win32', screen: '1920x1080', monitors: 1 };
  // A laptop at 125 %: Chrome counts 1536 x 864 points and 1.25 pixels in each.
  const view = (more = {}) => ({ screen: { width: 1536, height: 864 }, devicePixelRatio: 1.25, outerWidth: 1536, innerWidth: 1536, ...more });
  assert.equal(isThisScreen(pc, windows, view()), true);
  assert.equal(isThisScreen(pc, windows, view({ innerWidth: 1100 })), true, 'a side panel makes the page narrow');
  assert.equal(isThisScreen(pc, windows, view({ devicePixelRatio: 1.375, innerWidth: 1396 })), true, 'the page is at 110 %');
  assert.equal(isThisScreen({ ...pc, screen: '2560x1440' }, windows, view()), false, 'another PC');
  assert.equal(isThisScreen({ ...pc, screen: '1366x768' }, windows, view()), false);
  assert.equal(isThisScreen({ ...pc, monitors: 2 }, windows, view()), false, 'the page can be on the other monitor');
  assert.equal(isThisScreen({ ...pc, platform: 'linux' }, windows, view()), false);
  assert.equal(isThisScreen({ ...pc, screen: '' }, windows, view()), false, 'nothing is known about it');
  assert.equal(isThisScreen(null, windows, view()), false);
  const mac = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 0 };
  assert.equal(isThisScreen({ platform: 'darwin', screen: '1512x982' }, mac, { screen: { width: 1512, height: 982 }, devicePixelRatio: 2, outerWidth: 1512, innerWidth: 1512 }), true, 'a Mac counts in points');
  const phone = { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Safari', platform: 'Linux armv8l' };
  const held = { screen: { width: 412, height: 915 }, devicePixelRatio: 2.625, outerWidth: 412, innerWidth: 412 };
  assert.equal(isThisScreen({ platform: 'android', screen: '1080x2400' }, phone, held), true);
  assert.equal(isThisScreen({ platform: 'android', screen: '2400x1080' }, phone, held), true, 'turned on its side');
  assert.equal(isThisScreen(pc, phone, held), false, 'the usual case: a PC watched from a phone');
});

test('screen sharing: a browser on Android can have the function, but it always refuses', () => {
  const mediaDevices = { getDisplayMedia() {} };
  assert.equal(screenSharing({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32', mediaDevices }, false), true);
  assert.equal(screenSharing({ userAgent: 'Mozilla/5.0 (Linux; Android 10; K) Mobile Safari/537.36', platform: 'Linux armv81', mediaDevices }, true), false);
  assert.equal(screenSharing({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', platform: 'Linux x86_64', mediaDevices }, true), false, 'a tablet that asks for desktop sites');
  assert.equal(screenSharing({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone', mediaDevices: {} }, true), false);
  assert.equal(screenSharing({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32' }, false), false, 'without https there is none');
});

test('platform names read like words', () => {
  assert.equal(platformName('win32'), 'Windows');
  assert.equal(platformName('darwin'), 'macOS');
  assert.equal(platformName('linux'), 'Linux');
  assert.equal(platformName('android'), 'Android');
  assert.equal(platformName(''), '');
});

test('the connect tab starts on what the user is holding', () => {
  assert.equal(hostPlatform({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32' }), 'windows');
  assert.equal(hostPlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', platform: 'MacIntel' }), 'mac');
  assert.equal(hostPlatform({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', platform: 'Linux x86_64' }), 'linux');
  assert.equal(hostPlatform({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)', platform: 'Linux armv8l' }), 'android');
  assert.equal(hostPlatform({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone' }), 'ios');
  const chromebook = hostPlatform({ userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/140.0', platform: 'Linux x86_64' });
  assert.equal(chromebook, 'chromeos', 'its Linux cannot reach the screen of the Chromebook');
  const tabs = connectOptions({ origin: 'https://bolbhai.example', token: 'tok123' }).map((o) => o.id);
  assert.deepEqual(tabs, ['windows', 'mac', 'linux', 'android', 'chromeos', 'ios'], 'every system has its tab');
});

test('every OS gets a command that downloads the bridge and pairs this device', () => {
  const origin = 'https://bolbhai.example';
  const win = connectOptions({ origin, token: 'tok123', host: 'windows' });
  const byId = Object.fromEntries(win.map((o) => [o.id, o]));
  assert.match(byId.windows.command, /^irm "https:\/\/bolbhai\.example\/api\/bridge\/script" -OutFile bolbhai-bridge\.mjs; node bolbhai-bridge\.mjs --server https:\/\/bolbhai\.example --token tok123$/);
  assert.match(byId.mac.command, /^curl -fsSL "https:\/\/bolbhai\.example\/api\/bridge\/script" -o bolbhai-bridge\.mjs && node bolbhai-bridge\.mjs --server https:\/\/bolbhai\.example --token tok123$/);
  assert.equal(byId.linux.command, byId.mac.command);
  assert.match(byId.android.command, /--token tok123 --android$/);
  assert.match(byId.android.command, /^irm /); // Windows PowerShell downloads the file for the phone's bridge

  const mac = Object.fromEntries(connectOptions({ origin, token: 'tok123', host: 'mac' }).map((o) => [o.id, o]));
  assert.match(mac.android.command, /^curl -fsSL /);
  assert.match(mac.android.command, /--android$/);
  assert.equal(mac.android.where, 'Terminal');
});

test('the steps fit the system to connect and the device they are read on', () => {
  const steps = (host, id) => connectOptions({ origin: 'https://bolbhai.example', token: 'tok123', host }).find((o) => o.id === id).steps;
  for (const id of ['windows', 'mac', 'linux', 'android', 'chromeos', 'ios']) {
    for (const host of ['windows', 'mac', 'linux', 'android', 'ios', 'chromeos']) assert.match(steps(host, id), /1\. .*\n2\. /s, `${id} read on ${host}`);
  }
  assert.match(steps('mac', 'mac'), /Screen Recording.*Accessibility/s);
  assert.match(steps('linux', 'linux'), /apt install.*xdotool imagemagick.*X11/s);

  // From a computer the phone is connected with a cable. On the phone itself there is only Termux.
  assert.match(steps('windows', 'android'), /winget install .*Google\.PlatformTools.*USB debugging/s);
  assert.doesNotMatch(steps('mac', 'android'), /winget/);
  assert.match(steps('mac', 'android'), /USB debugging/);
  assert.match(steps('android', 'android'), /Termux.*pkg install -y nodejs android-tools.*adb pair localhost:.*adb connect localhost:/s);
  assert.doesNotMatch(steps('android', 'android'), /USB/);

  // Nobody can paste from a phone into a computer: the same page opened there has the command ready to copy.
  assert.match(steps('ios', 'windows'), /^1\. .*open BolBhai on that PC/i);
  assert.match(steps('android', 'mac'), /^1\. .*open BolBhai on that Mac/i);
  assert.doesNotMatch(steps('windows', 'windows'), /open BolBhai/i);

  // A Chromebook loads a file into Chrome; an iPhone has neither a command nor a file, only what Apple allows.
  assert.match(steps('ios', 'chromeos'), /^1\. Open BolBhai on that Chromebook/);
  assert.match(steps('chromeos', 'chromeos'), /^1\. Press \*\*Download.*chrome:\/\/extensions.*Load unpacked/s);
  const [chrome, iphone] = ['chromeos', 'ios'].map((id) => connectOptions({ origin: 'https://bolbhai.example', token: 'tok123' }).find((o) => o.id === id));
  assert.deepEqual([chrome.command, chrome.file, chrome.label], [undefined, 'bolbhai-chrome.zip', platformName('chromeos')]);
  assert.deepEqual([iphone.command, iphone.file, iphone.target], [undefined, undefined, undefined]);
  assert.match(iphone.steps, /Apple lets no app control an iPhone.*iPhone Mirroring/s);
});

test('a screen in motion and a screen left alone get fewer pictures', () => {
  assert.deepEqual([pictureWait(false, 0), pictureWait(true, 0), pictureWait(false, 61_000), pictureWait(true, 61_000)], [2500, 5000, 5000, 10_000]);
});
