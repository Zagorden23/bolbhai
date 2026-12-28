// Turns BolBhai's desktop actions into the 16-byte input records of screen-relay 0.2.0 (POST /input).
const KEY_DOWN = 1;
const KEY_UP = 2;
const MOVE = 3;
const BUTTON_DOWN = 4;
const BUTTON_UP = 5;
const WHEEL = 6;
const RELEASE_ALL = 7;
const TEXT = 8;

// USB HID usage numbers: they name physical keys, so they mean the same on every system.
const KEYS = {
  enter: 0x28, return: 0x28, esc: 0x29, escape: 0x29, backspace: 0x2a, tab: 0x2b, space: 0x2c,
  '-': 0x2d, minus: 0x2d, '=': 0x2e, plus: 0x2e, '[': 0x2f, ']': 0x30, '\\': 0x31, ';': 0x33, "'": 0x34, '`': 0x35, ',': 0x36, '.': 0x37, '/': 0x38,
  capslock: 0x39, printscreen: 0x46, insert: 0x49, home: 0x4a, pageup: 0x4b, pgup: 0x4b, delete: 0x4c, del: 0x4c,
  end: 0x4d, pagedown: 0x4e, pgdn: 0x4e, right: 0x4f, left: 0x50, down: 0x51, up: 0x52, menu: 0x65,
  ctrl: 0xe0, control: 0xe0, shift: 0xe1, alt: 0xe2, option: 0xe2, win: 0xe3, meta: 0xe3, super: 0xe3, cmd: 0xe0, command: 0xe0,
};
for (let i = 0; i < 26; i += 1) KEYS[String.fromCharCode(97 + i)] = 4 + i;
for (let i = 1; i <= 9; i += 1) KEYS[i] = 0x1d + i;
KEYS[0] = 0x27;
for (let i = 1; i <= 12; i += 1) KEYS[`f${i}`] = 0x39 + i;

export function keysToUsages(keys) {
  const names = String(keys).toLowerCase().split('+').map((k) => k.trim().replace(/^arrow/, ''));
  const unknown = names.find((k) => !Object.hasOwn(KEYS, k));
  if (unknown !== undefined) throw new Error(`Unknown key "${unknown}". Use names like "enter", "ctrl+l" or "alt+tab".`);
  return names.map((k) => KEYS[k]);
}

const spot = (v) => Math.round((v / 1000) * 65535);

/** [type, code, value, x, y] for each step of an action. */
export function actionRecords(cmd) {
  const [x, y] = [spot(cmd.x || 0), spot(cmd.y || 0)];
  const press = (button, times = 1) => [
    [MOVE, 0, 0, x, y],
    ...Array.from({ length: times }, () => [[BUTTON_DOWN, button, 0, x, y], [BUTTON_UP, button, 0, x, y]]).flat(),
  ];
  switch (cmd.action) {
    case 'click':
      return press(1);
    case 'double_click':
      return press(1, 2);
    case 'right_click':
      return press(3);
    case 'move':
      return [[MOVE, 0, 0, x, y]];
    case 'drag': {
      const [toX, toY] = [spot(cmd.toX), spot(cmd.toY)];
      const way = Array.from({ length: 10 }, (_, i) => [MOVE, 0, 0, Math.round(x + ((toX - x) * (i + 1)) / 10), Math.round(y + ((toY - y) * (i + 1)) / 10)]);
      return [[MOVE, 0, 0, x, y], [BUTTON_DOWN, 1, 0, x, y], ...way, [BUTTON_UP, 1, 0, toX, toY]];
    }
    case 'scroll':
      return [
        [MOVE, 0, 0, x, y],
        ...Array.from({ length: cmd.amount }, () => [WHEEL, 0, cmd.direction === 'up' ? -120 : 120, x, y]),
      ];
    case 'type':
      return [...cmd.text.replace(/\r\n?/g, '\n')].map((ch) => [TEXT, 0, ch.codePointAt(0), 0, 0]);
    case 'key': {
      const usages = keysToUsages(cmd.keys);
      return [...usages.map((u) => [KEY_DOWN, u, 0, 0, 0]), ...usages.toReversed().map((u) => [KEY_UP, u, 0, 0, 0])];
    }
    case 'open': // done by a program, but this harmless step is refused, like the others, while the user has control
      return [[RELEASE_ALL, 0, 0, 0, 0]];
    case 'screenshot':
    case 'wait':
    case 'clear_marks':
      return [];
    case 'setting':
      throw new Error('The cloud computer has no sound, screen brightness, battery or radios to set. Settings work on the user\'s own devices only.');
    default:
      throw new Error(`The cloud computer cannot do "${cmd.action}". Look at the picture instead.`);
  }
}

export function encodeRecords(records) {
  const buf = Buffer.alloc(records.length * 16);
  records.forEach(([type, code, value, x, y], i) => {
    const at = i * 16;
    buf.writeUInt8(type, at);
    buf.writeUInt16BE(code, at + 2);
    buf.writeInt32BE(value, at + 4);
    buf.writeUInt16BE(x, at + 8);
    buf.writeUInt16BE(y, at + 10);
  });
  return buf;
}
