import fs from 'node:fs';

// BolBhai's own small network: it reads an order and says what kind it is, in English, Hindi, Bengali and the mixes of
// them, within a millisecond. The free AI models get that as a hint, because the light ones often take a wrong first step.
// It is trained by server/training/train.mjs, which writes understand.bin.
export const KINDS = ['papers', 'file', 'play', 'web', 'screen', 'myfiles', 'account', 'build', 'talk', 'calc', 'remind', 'remember', 'other'];
export const BUCKETS = 1 << 14;
export const SIZE = 24; // numbers the network keeps about every piece of a word
const LONGEST = 400; // characters: a longer message is a text or a task of its own, not one plain order

/** The pieces of a text the network looks at: words, pairs of words, and 2 to 4 letters in a row, so that spelling does not matter much. */
export function pieces(text) {
  const words = text
    .normalize('NFC')
    .toLowerCase()
    .replace(/https?:\S+/g, ' url ')
    .replace(/\p{Nd}+/gu, '0')
    .replace(/([%+*/=])/g, ' $1 ')
    .replace(/[^\p{L}\p{M}\p{N}%+*/=]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  const found = new Set();
  const add = (piece) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < piece.length; i += 1) h = Math.imul(h ^ piece.charCodeAt(i), 0x01000193);
    found.add((h ^ (h >>> 15)) & (BUCKETS - 1));
  };
  words.forEach((word, i) => {
    add(`w ${word}`);
    if (i) add(`p ${words[i - 1]} ${word}`);
    const whole = `<${word}>`;
    for (let n = 2; n <= 4; n += 1) for (let at = 0; at + n <= whole.length; at += 1) add(whole.slice(at, at + n));
  });
  if (words.length) {
    add(`first ${words[0]}`);
    add(`last ${words.at(-1)}`);
  }
  return [...found];
}

/** How likely each kind is. `net`: { about: BUCKETS x SIZE, out: SIZE x KINDS, bias: KINDS } */
export function weigh(net, found) {
  const sum = new Float32Array(SIZE);
  for (const piece of found) for (let k = 0; k < SIZE; k += 1) sum[k] += net.about[piece * SIZE + k];
  const scale = 1 / Math.sqrt(found.length || 1);
  const scores = KINDS.map((_, c) => {
    let score = net.bias[c];
    for (let k = 0; k < SIZE; k += 1) score += sum[k] * scale * net.out[k * KINDS.length + c];
    return score;
  });
  const top = Math.max(...scores);
  const powers = scores.map((s) => Math.exp(s - top));
  const all = powers.reduce((a, b) => a + b, 0);
  return { sum, scale, chances: powers.map((p) => p / all) };
}

/** understand.bin: one number to scale `about` with, `out` and `bias` as they are, then `about` in one byte each. */
export function unpack(file) {
  const floats = 1 + (SIZE + 1) * KINDS.length;
  const head = new Float32Array(file.buffer.slice(file.byteOffset, file.byteOffset + floats * 4));
  const bytes = new Int8Array(file.buffer, file.byteOffset + floats * 4, BUCKETS * SIZE);
  return { about: Float32Array.from(bytes, (b) => b * head[0]), out: head.slice(1, 1 + SIZE * KINDS.length), bias: head.slice(1 + SIZE * KINDS.length) };
}

let net;

/** { kind, sure } of an order, `sure` from 0 to 1. null for what is no plain order. */
export function understand(text) {
  if (!text?.trim() || text.length > LONGEST) return null;
  net ||= unpack(fs.readFileSync(new URL('./understand.bin', import.meta.url)));
  const { chances } = weigh(net, pieces(text));
  const sure = Math.max(...chances);
  return { kind: KINDS[chances.indexOf(sure)], sure };
}

/** Whether BolBhai can surely do this order without any account of the user. */
export function needsNoAccount(text) {
  const guess = understand(text);
  return guess?.sure >= 0.6 && ['build', 'talk', 'calc', 'remind', 'remember'].includes(guess.kind);
}

// For each kind the tools that fit, best first, and what the AI is told. Without any of them there is nothing to tell.
const HINTS = {
  papers: [['find_papers', 'wants research papers: call `find_papers`']],
  file: [['find_file', 'wants a document from the web: call `find_file`']],
  play: [['play_video', 'wants to hear or watch something: call `play_video`']],
  web: [['web_search', 'needs something from the live web: call `web_search`']],
  screen: [['desktop', 'wants something done on their computer: use `desktop`, beginning with "open" or "screenshot"']],
  myfiles: [['files', 'is about files on their own computer: use `files`, beginning with "find" or "list", not the screen']],
  account: [
    ['desktop', 'is about one of their accounts: open that website with `desktop` first. When it asks for a sign-in, call `ask_sign_in`'],
    ['ask_sign_in', 'is about one of their accounts: call `ask_sign_in` for that website, then go on'],
  ],
  build: [['create_artifact', 'wants something made: call `create_artifact` with the finished thing. Do not ask for missing details: put in fitting examples, which the user can change']],
  talk: [['', 'wants an answer from you in words, without any tool']],
  calc: [['run_javascript', 'is a calculation: use `run_javascript` unless it is trivial']],
  remind: [['create_schedule', 'is for a later time, or repeats: call `create_schedule`']],
  remember: [['save_memory', 'wants you to keep something in mind: call `save_memory`']],
};

/** A line for the AI about what the user most likely wants, or ''. `can` says whether a tool would work right now. */
export function hintFor(text, can) {
  const guess = understand(text);
  const hint = guess?.sure >= 0.6 && HINTS[guess.kind]?.find(([tool]) => !tool || can(tool));
  return hint ? `[A first guess, which can be wrong: this message ${hint[1]}.]` : '';
}
