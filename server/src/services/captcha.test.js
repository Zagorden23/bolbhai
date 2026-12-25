import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { newPass, newPuzzle, puzzles, requireCaptcha, solvePuzzle } from './captcha.js';
import { NAMES, drawSheet } from './captchaArt.js';

const refused = (captcha) => {
  let err;
  requireCaptcha({ body: { captcha } }, {}, (e) => (err = e));
  return err?.code === 'captcha';
};
const failed = { code: 'puzzle' };

test('the right pictures give a pass for five requests', () => {
  const puzzle = newPuzzle();
  assert.deepEqual(Object.keys(puzzle), ['id', 'thing', 'image'], 'the answer stays on the server');
  const { answer } = puzzles.get(puzzle.id);
  assert.match(answer, /^\d{2,4}$/);
  const pass = solvePuzzle({ id: puzzle.id, answer });
  assert.deepEqual(Array.from({ length: 6 }, () => refused(pass)), [false, false, false, false, false, true]);
});

test('a puzzle can be tried once', () => {
  const { id } = newPuzzle('words');
  const { answer } = puzzles.get(id);
  assert.throws(() => solvePuzzle({ id, answer: `${answer}0` }), failed);
  assert.throws(() => solvePuzzle({ id, answer }), failed);
  assert.throws(() => solvePuzzle(), failed);
});

test('the question in words has the right answer', () => {
  const words = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
  for (let i = 0; i < 50; i += 1) {
    const { id, question } = newPuzzle('words');
    const [, a, b] = /^How much is (\w+) plus (\w+)\?$/.exec(question);
    assert.equal(puzzles.get(id).answer, String(words.indexOf(a) + words.indexOf(b)));
  }
});

test('a missing, made-up or old pass is refused, and an old puzzle too', (t) => {
  for (const pass of [undefined, '', 'made-up', {}, ['x']]) assert.equal(refused(pass), true);
  const pass = newPass();
  const { id } = newPuzzle('words');
  const { answer } = puzzles.get(id);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 10 * 60 * 1000 + 1 });
  assert.equal(refused(pass), true);
  assert.throws(() => solvePuzzle({ id, answer }), failed);
});

/** The colours of a PNG of ours, row by row. */
function colours(png) {
  const size = png.readUInt32BE(16);
  const rows = zlib.inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
  const line = size * 3;
  const out = Buffer.alloc(size * line);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < line; x += 1) out[y * line + x] = rows[y * (line + 1) + 1 + x] + (y ? out[(y - 1) * line + x] : 0);
  }
  return { size, at: (x, y) => out.readUIntBE((y * size + x) * 3, 3) };
}

test('every thing can be seen in its picture', () => {
  for (const name of NAMES) {
    const { size, at } = colours(drawSheet(Array(9).fill(name)));
    const tile = size / 3;
    for (let k = 0; k < 9; k += 1) {
      const [left, top] = [(k % 3) * tile, Math.floor(k / 3) * tile];
      let drawn = 0; // the background has one colour per row
      for (let y = 0; y < tile; y += 1) for (let x = 0; x < tile; x += 1) if (at(left + x, top + y) !== at(left, top + y)) drawn += 1;
      const share = drawn / tile ** 2;
      assert.ok(share > 0.07 && share < 0.8, `${name} fills ${Math.round(share * 100)}% of its picture`);
    }
  }
});
