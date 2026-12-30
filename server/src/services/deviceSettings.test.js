import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cannotSet, cutsOff, describeHits, describeMeasuredSettings, describeOpened, notForDevice, ownSlider, settingCommand, settingOrder, unmoved } from './deviceSettings.js';

test('what an AI writes for a setting becomes one exact order', () => {
  const orders = [
    [['volume', 'max'], { value: 100 }],
    [['volume', 100], { value: 100 }],
    [['volume', '80%'], { value: 80 }],
    [['volume', 'down to 30'], { value: 30 }],
    [['volume', 'fully up'], { value: 100 }],
    [['volume', 'all the way down'], { value: 0 }],
    [['volume', 'half'], { value: 50 }],
    [['volume', 'up'], { change: 20 }],
    [['volume', 'a little lower'], { change: -10 }],
    [['volume', '+15'], { change: 15 }],
    [['volume', -15], { change: -15 }],
    [['volume', 'increase by 10%'], { change: 10 }],
    [['Sound', 'full'], { setting: 'volume', value: 100 }],
    [['screen brightness', 'min'], { setting: 'brightness', value: 0 }],
    [['volume', 'off'], { setting: 'mute', value: 'on' }],
    [['volume', 'unmute'], { setting: 'mute', value: 'off' }],
    [['mute', true], { value: 'on' }],
    [['Wi-Fi', 'enable'], { setting: 'wifi', value: 'on' }],
    [['dark mode', 'light'], { setting: 'dark_mode', value: 'off' }],
    [['dark_mode', 'toggle'], { value: 'toggle' }],
    [['media', 'pause'], { value: 'play_pause' }],
    [['media', 'next track'], { value: 'next' }],
    [['page', 'Night light settings'], { value: 'night_light' }],
    [['lock', ''], { value: 'on' }],
  ];
  for (const [[setting, value], order] of orders) assert.deepEqual(settingCommand({ setting, value }), { setting, ...order }, `${setting}: ${value}`);
  for (const nothing of [undefined, null, '', 'read']) assert.deepEqual(settingCommand({ setting: 'volume', value: nothing }), { setting: 'volume' }, 'only read');
  assert.deepEqual(settingCommand({ target: 'volume', text: '100' }), { setting: 'volume', value: 100 }, 'small models mix the fields up');
  assert.deepEqual(settingCommand({ setting: 'volume', change: '+15%' }), { setting: 'volume', change: 15 });
  assert.deepEqual(settingCommand({ setting: 'volume', value: '20', change: -20 }), { setting: 'volume', change: -20 }, '"20 lower" with both fields filled in');
  assert.deepEqual(settingCommand({ setting: 'volume', value: 80, change: 0 }), { setting: 'volume', value: 80 });
  assert.deepEqual(settingCommand({ setting: 'unmute' }), { setting: 'mute', value: 'off' });
  assert.deepEqual(settingCommand({ setting: 'light_mode' }), { setting: 'dark_mode', value: 'off' });
  assert.throws(() => settingCommand({ setting: 'seat heating', value: 'on' }), /volume, mute, brightness/);
  for (const value of ['banana', 150, '-5 to 300']) assert.throws(() => settingCommand({ setting: 'volume', value }), /0 to 100/, String(value));
  assert.throws(() => settingCommand({ setting: 'wifi', change: 10 }), /only volume and brightness/i);
  assert.throws(() => settingCommand({ setting: 'battery', value: 50 }), /only be read/);
  assert.throws(() => settingCommand({ setting: 'media' }), /play_pause/);
  for (const value of [undefined, 'evil;cmd', '../x']) assert.throws(() => settingCommand({ setting: 'page', value }), /plain settings page/, String(value));
  assert.throws(() => settingCommand({ setting: 'wifi', value: '50' }), /on or off/);
});

test('an order in words, for the user and the history', () => {
  const words = [
    [{ setting: 'volume', value: 100 }, 'Set volume to 100%'],
    [{ setting: 'brightness', change: -10 }, 'Turn brightness down by 10'],
    [{ setting: 'wifi', value: 'off' }, 'Turn Wi-Fi off'],
    [{ setting: 'battery' }, 'Check battery'],
    [{ setting: 'media', value: 'next' }, 'Player: next'],
    [{ setting: 'page', value: 'sound' }, 'Open settings: sound'],
    [{ setting: 'lock', value: 'on' }, 'Lock the screen'],
  ];
  for (const [order, said] of words) assert.equal(settingOrder(order), said);
});

test('the AI hears only what was measured, and is told plainly when it did not work', () => {
  const say = (...results) => describeMeasuredSettings(results);
  assert.equal(say({ setting: 'volume', before: 45, now: 100, wanted: 100, reached: true }), 'volume: 45% -> 100% (verified)');
  assert.match(say({ setting: 'volume', before: 100, now: 100, wanted: 100, reached: true }), /already 100%/);
  assert.match(say({ setting: 'volume', before: 45, now: 45, wanted: 100, reached: false }), /NOT REACHED.*wanted 100%.*still 45%/);
  assert.match(say({ setting: 'volume', before: 45, now: 60, wanted: 100, reached: false }), /NOT REACHED.*wanted 100%.*now 60%/);
  assert.equal(say({ setting: 'dark_mode', now: 'on' }), 'dark mode is on');
  assert.match(say({ setting: 'media', wanted: 'next' }), /sent.*cannot be measured/);
  assert.match(say({ setting: 'volume', before: 0, now: 50, wanted: 50, reached: true, note: 'The sound was muted.' }), /The sound was muted\./);
  assert.equal(say({ setting: 'battery', now: 80 }, { setting: 'mute', now: 'off' }), 'battery is 80%; mute is off');
  assert.equal(say({ setting: 'rm -rf', now: 1 }), '', 'a device says only what BolBhai knows');
  assert.ok(say({ setting: 'battery', now: 'x'.repeat(5000) }).length < 300);
  assert.equal(describeMeasuredSettings(undefined), '');
});

test('what a click really landed on, in words; a program that tells nothing about itself is not judged', () => {
  const say = (hit) => describeHits([{ step: 1, ...hit }]);
  assert.equal(say({ role: 'Button', name: 'Cancel' }), 'step 1 landed on the button "Cancel"');
  assert.equal(say({ role: 'Slider', name: 'Sound', before: '45%', now: '45%' }), 'step 1 landed on the slider "Sound", state UNCHANGED at 45%');
  assert.equal(say({ role: 'CheckBox', name: 'Night light', before: 'off', now: 'on' }), 'step 1 landed on the switch "Night light", off -> on');
  assert.equal(say({ role: 'TabItem', name: 'Home', before: 'selected', now: 'selected' }), 'step 1 landed on the tab "Home", selected');
  assert.equal(say({ role: 'MenuItem', name: 'Close', now: 'gone' }), 'step 1 landed on the menu item "Close", which is gone now');
  for (const unknown of [{ role: 'Pane', name: '' }, { role: 'Window', name: 'BolBhai' }, {}]) assert.equal(say(unknown), '');
  assert.equal(describeHits([null]), '');
  assert.equal(say({ role: 'Button', name: 'New mail', wanted: 'compose' }), 'step 1, meant for "compose", landed on the button "New mail"', 'the AI judges whether that is the same');
  assert.equal(say({ role: 'Button', name: 'WhatsApp', wanted: 'WhatsApp icon' }), 'step 1 landed on the button "WhatsApp"');
  assert.match(say({ role: 'ListItem', name: 'Recovery', wanted: 'Temp folder' }), /^step 1, meant for "Temp folder", landed on the list item "Recovery" .*find_ui.*"Temp folder"/, 'and how not to do the same again');
  assert.equal(say({ role: 'ListItem', name: 'Temp', wanted: 'Temp folder' }), 'step 1 landed on the list item "Temp"');
  const stuck = (hit) => unmoved([{ step: 1, ...hit }]);
  assert.equal(stuck({ role: 'Slider', name: 'Sound', before: '45%', now: '45%' }), true);
  assert.equal(stuck({ role: 'Button', name: 'Wi-Fi', before: 'on', now: 'on' }), true);
  assert.equal(stuck({ role: 'TabItem', name: 'Home', before: 'selected', now: 'selected' }), false, 'it was open already');
  assert.equal(stuck({ role: 'Slider', name: 'Sound', before: '45%', now: '80%' }), false);
  assert.equal(stuck({ role: 'Pane', before: 'on', now: 'on' }), false);
  assert.equal(unmoved(undefined), false);
});

test('an app that was opened: its real name, and whether its window is in front, as the device measured it', () => {
  assert.match(describeOpened({ openedApp: 'YouTube Music', openedInFront: true, frontmostTitle: 'Home' }), /^"YouTube Music" is open and in front now\. .*another app than the user asked for/);
  const behind = describeOpened({ openedApp: 'YouTube', openedInFront: false, frontmostTitle: 'notes.txt - Visual Studio Code', frontmostApp: 'Code' });
  assert.match(behind, /^"YouTube" was started, but the window in front is "notes\.txt - Visual Studio Code"\. .*only when you see it/);
  assert.match(describeOpened({ openedApp: 'YouTube', openedInFront: false, frontmostApp: 'Code' }), /in front is "Code"/);
  assert.match(describeOpened({ openedApp: 'YouTube', openedInFront: false }), /not in front/);
  for (const nothing of [{ frontmostApp: 'brave' }, { openedApp: 'YouTube' }, undefined]) assert.equal(describeOpened(nothing), '', 'a website, or an older program that measures nothing');
});

test('the sliders of the device itself are left alone, because it can set them exactly', () => {
  const of = (action, label) => ownSlider({ action, label });
  for (const label of ['volume slider', 'Sound level bar', 'drag the volume to the right', 'speaker slider']) assert.equal(of('drag', label), 'volume', label);
  assert.equal(of('click', 'right end of the volume slider'), 'volume');
  assert.equal(of('drag', 'screen brightness'), 'brightness');
  for (const label of ['YouTube volume slider', 'video player volume', 'Spotify sound bar', 'Chrome in the volume mixer', 'microphone volume', 'timeline', '']) assert.equal(of('drag', label), '', label);
  assert.equal(of('click', 'volume icon in the taskbar'), '', 'a click there opens the panel, which the user may want to see');
  assert.equal(of('type', 'volume slider'), '');
});

test('what cuts a device off is asked first; the rest is harmless', () => {
  for (const order of [['lock', 'on'], ['wifi', 'off'], ['bluetooth', 'off'], ['wifi', 'toggle']]) assert.equal(cutsOff({ setting: order[0], value: order[1] }), true, order.join(' '));
  for (const order of [['volume', 0], ['mute', 'on'], ['wifi', 'on'], ['wifi', undefined], ['dark_mode', 'toggle']]) assert.equal(cutsOff({ setting: order[0], value: order[1] }), false, order.join(' '));
});

test('a device that cannot do it is named, with the way out', () => {
  assert.equal(cannotSet('Laptop', { platform: 'win32', settings: ['volume'] }), '');
  assert.match(cannotSet('Laptop', { platform: 'win32', settings: [] }), /"Laptop".*updated once.*My Computer/s);
  assert.match(cannotSet('Chromebook', { platform: 'chromeos', settings: [] }), /Chrome browser/);
});

test('read-only device diagnostics (network, system, processes) normalize aliases, preserve rich text, and never cut off the device', () => {
  for (const [args, want] of [
    [{ setting: 'network' }, { setting: 'network' }],
    [{ setting: 'network', value: 'details' }, { setting: 'network' }],
    [{ setting: 'ethernet' }, { setting: 'network' }],
    [{ setting: 'network_info' }, { setting: 'network' }],
    [{ setting: 'wifi_details' }, { setting: 'network' }],
    [{ setting: 'ip_address' }, { setting: 'network' }],
    [{ setting: 'wifi', value: 'details' }, { setting: 'network' }],
    [{ setting: 'wifi', value: 'speed and latency' }, { setting: 'network' }],
    [{ setting: 'system' }, { setting: 'system' }],
    [{ setting: 'system_info', value: 'all' }, { setting: 'system' }],
    [{ setting: 'hardware' }, { setting: 'system' }],
    [{ setting: 'cpu' }, { setting: 'system' }],
    [{ setting: 'ram' }, { setting: 'system' }],
    [{ setting: 'storage' }, { setting: 'system' }],
    [{ setting: 'processes' }, { setting: 'processes' }],
    [{ setting: 'running_apps' }, { setting: 'processes' }],
    [{ setting: 'task_manager' }, { setting: 'processes' }],
  ]) {
    assert.deepEqual(settingCommand(args), want, JSON.stringify(args));
  }
  // Plain wifi toggle/read stays wifi.
  assert.deepEqual(settingCommand({ setting: 'wifi', value: 'off' }), { setting: 'wifi', value: 'off' });
  assert.deepEqual(settingCommand({ setting: 'wifi' }), { setting: 'wifi' });

  for (const s of ['network', 'system', 'processes']) {
    assert.equal(cutsOff({ setting: s }), false, s);
  }
  assert.equal(settingOrder({ setting: 'network' }), 'Check network');
  assert.equal(settingOrder({ setting: 'system' }), 'Check system info');
  assert.equal(settingOrder({ setting: 'processes' }), 'Check running apps');

  const richNet =
    'Primary connectivity: Ethernet. Ethernet [Ethernet], Adapter: Realtek PCIe GbE Family Controller, Link speed: 1 Gbps, IPv4: 192.168.31.104, Gateway: 192.168.31.1, DNS: 192.168.31.1 | Latency: gateway 2 ms, internet 54 ms (1.1.1.1)';
  const summary = describeMeasuredSettings([{ setting: 'network', now: richNet }]);
  assert.equal(summary, `network is ${richNet}`);
  assert.ok(summary.length > 200, 'rich diagnostics are not clipped to 60 chars');
  assert.ok(describeMeasuredSettings([{ setting: 'network', now: 'a'.repeat(4000) }]).length <= 2020);
  assert.match(
    notForDevice('Laptop', { platform: 'win32', settings: ['volume', 'wifi'] }, [{ action: 'setting', setting: 'network' }]),
    /older BolBhai bridge.*reading network directly/i,
  );
});
