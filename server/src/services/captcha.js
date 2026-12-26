import { randomInt } from 'node:crypto';
import { randomToken } from '../utils/crypto.js';
import { HttpError } from '../utils/validate.js';
import { NAMES, drawSheet } from './captchaArt.js';

// The puzzle behind the “I’m not a robot” box: nine pictures, and the user picks all that show one thing. It stops
// ordinary bots. A bot that is made for this site and uses AI can still solve it; the code by email is the real lock.
const LIFE_MS = 10 * 60 * 1000;
const USES = 5; // so that a wrong password does not bring up a new puzzle
const MAX_ENTRIES = 5000;

// shortcut: this process alone knows the open puzzles and the passes; keep them in the database once there is a second server.
export const puzzles = new Map(); // id → { answer, until }
const passes = new Map(); // id → { left, until }

function keep(map, value) {
  const now = Date.now();
  for (const [id, { until }] of map) if (until < now) map.delete(id);
  while (map.size >= MAX_ENTRIES) map.delete(map.keys().next().value);
  const id = randomToken(16);
  map.set(id, { ...value, until: now + LIFE_MS });
  return id;
}

function shuffled(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function pictures() {
  const [thing, ...others] = shuffled(NAMES);
  const right = randomInt(2, 5);
  // The other tiles repeat things too. Otherwise the thing that is there several times would be the answer.
  const tiles = shuffled(Array.from({ length: 9 }, (_, i) => (i < right ? thing : others[randomInt(4)])));
  return {
    thing,
    image: `data:image/png;base64,${drawSheet(tiles).toString('base64')}`,
    answer: tiles.flatMap((name, i) => (name === thing ? [i] : [])).join(''),
  };
}

const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

/** For people who cannot see the pictures: a screen reader can read this out. */
function sum() {
  const [a, b] = [randomInt(12), randomInt(12)];
  return { question: `How much is ${NUMBERS[a]} plus ${NUMBERS[b]}?`, answer: String(a + b + 2) };
}

export function newPuzzle(kind) {
  const { answer, ...shown } = kind === 'words' ? sum() : pictures();
  return { id: keep(puzzles, { answer }), ...shown };
}

/** What a right answer gives: it lets a few requests through. */
export const newPass = () => keep(passes, { left: USES });

/** Each puzzle can be tried once. */
export function solvePuzzle({ id, answer } = {}) {
  const puzzle = puzzles.get(id);
  puzzles.delete(id);
  if (!(puzzle?.until > Date.now())) throw new HttpError(400, 'That took too long. Please try this new one.', 'puzzle');
  if (puzzle.answer !== answer) throw new HttpError(400, 'That was not right. Please try this new one.', 'puzzle');
  return newPass();
}

/** Lets a request through only with a pass that is not used up. */
export function requireCaptcha(req, res, next) {
  const pass = passes.get(req.body?.captcha);
  if (!(pass?.until > Date.now() && pass.left > 0)) {
    return next(new HttpError(400, 'Please tick “I’m not a robot” again.', 'captcha'));
  }
  pass.left -= 1;
  return next();
}
