// Trains BolBhai's own small network (server/src/services/understand.js) and writes understand.bin. Takes about a minute.
//   node server/training/train.mjs [folder with en-US.jsonl, hi-IN.jsonl and bn-BD.jsonl of Amazon MASSIVE]
// It learns from orders.txt and, when the folder is given, from MASSIVE 1.1 (Amazon, CC BY 4.0,
// https://github.com/alexa/massive). It is measured on test.tsv and other orders it never learns from.
import fs from 'node:fs';
import path from 'node:path';
import { BUCKETS, KINDS, SIZE, pieces, understand, unpack, weigh } from '../src/services/understand.js';

const here = (name) => new URL(name, import.meta.url);
const PER_LINE = 100; // examples made from one line of orders.txt
const ROUNDS = Number(process.env.ROUNDS || 12);
const MASSIVE = {
  play: ['play_music', 'play_podcasts', 'play_radio', 'play_audiobook'],
  web: ['weather_query', 'news_query', 'qa_currency', 'qa_stock', 'transport_traffic', 'recommendation_locations', 'recommendation_events', 'recommendation_movies'],
  remind: ['calendar_set', 'alarm_set'],
  account: ['email_query', 'email_sendemail', 'social_post', 'social_query', 'takeaway_order', 'transport_ticket', 'transport_taxi'],
  talk: ['general_joke', 'general_greet', 'qa_definition', 'cooking_recipe'],
};

let seed = 7; // the same numbers every time, so that two trainings can be compared
const random = () => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const oneOf = (list) => list[Math.floor(random() * list.length)];
const shuffle = (list) => {
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
};

const tests = fs.readFileSync(here('test.tsv'), 'utf8').trim().split('\n').map((line) => line.trim().split('\t')).map(([kind, text]) => ({ kind, text }));
const triples = (text) => new Set(Array.from({ length: Math.max(1, text.length - 2) }, (_, i) => text.toLowerCase().slice(i, i + 3)));
const testTriples = tests.map((t) => triples(t.text));
/** Almost the same as a test order: learning it would make the measurement worthless. */
const givesAway = (text) => {
  const mine = triples(text);
  return testTriples.some((theirs) => {
    let both = 0;
    for (const t of mine) if (theirs.has(t)) both += 1;
    return both / (mine.size + theirs.size - both) > 0.6;
  });
};

const words = {};
const learn = [];
const check = []; // from lines that nothing is learnt from
let kind = '';
let number = 0;
for (const line of fs.readFileSync(here('orders.txt'), 'utf8').split('\n').map((l) => l.trimEnd())) {
  if (!line || line.startsWith('#')) continue;
  const list = /^@(\w+) = (.+)$/.exec(line);
  if (list) words[list[1]] = list[2].split(' | ');
  else if (/^\[\w+\]$/.test(line)) kind = line.slice(1, -1);
  else {
    const made = new Set();
    for (let i = 0; i < PER_LINE * 3 && made.size < PER_LINE; i += 1) {
      const text = line.replace(/\{([^{}]*)\}/g, (_, choices) => oneOf(choices.split('|'))).replace(/@([a-z]+)/g, (all, name) => (words[name] ? oneOf(words[name]) : all));
      made.add(text.replace(/\s+/g, ' ').trim());
    }
    number += 1;
    const into = !process.env.ALL && number % 7 === 0 ? check : learn;
    for (const text of made) if (!givesAway(text)) into.push({ kind, text });
  }
}
const theirs = []; // MASSIVE's own test orders
const folder = process.argv[2];
if (folder) {
  const kindOf = Object.fromEntries(Object.entries(MASSIVE).flatMap(([k, intents]) => intents.map((i) => [i, k])));
  for (const lang of ['en-US', 'hi-IN', 'bn-BD']) {
    for (const line of fs.readFileSync(path.join(folder, `${lang}.jsonl`), 'utf8').trim().split('\n')) {
      const { partition, intent, utt } = JSON.parse(line);
      if (!kindOf[intent] || partition === 'dev') continue;
      if (partition === 'test') theirs.push({ kind: kindOf[intent], text: utt });
      else if (!givesAway(utt)) learn.push({ kind: kindOf[intent], text: utt });
    }
  }
}

const count = Object.fromEntries(KINDS.map((k) => [k, learn.filter((x) => x.kind === k).length]));
console.log(`${learn.length} orders to learn from:`, count);
const weight = KINDS.map((k) => (learn.length / KINDS.length / count[k]) ** 0.8); // the rare kinds count more
const rows = learn.map((x) => ({ c: KINDS.indexOf(x.kind), found: pieces(x.text) }));
const net = { about: Float32Array.from({ length: BUCKETS * SIZE }, () => (random() - 0.5) * 0.1), out: Float32Array.from({ length: SIZE * KINDS.length }, () => (random() - 0.5) * 0.5), bias: new Float32Array(KINDS.length) };
const n = KINDS.length;
for (let round = 0; round < ROUNDS; round += 1) {
  const step = 0.12 * (1 - round / ROUNDS) + 0.005;
  for (const { c, found } of shuffle(rows)) {
    const seen = found.filter(() => random() > 0.45); // some pieces are hidden each time, so that it does not hang on single words
    if (!seen.length) continue;
    const { sum, scale, chances } = weigh(net, seen);
    const back = new Float32Array(SIZE);
    for (let k = 0; k < n; k += 1) {
      const off = (chances[k] - (k === c ? 0.95 : 0.05 / (n - 1))) * step * weight[c];
      for (let s = 0; s < SIZE; s += 1) {
        back[s] += off * net.out[s * n + k];
        net.out[s * n + k] -= off * sum[s] * scale;
      }
      net.bias[k] -= off;
    }
    for (const piece of seen) for (let s = 0; s < SIZE; s += 1) net.about[piece * SIZE + s] -= back[s] * scale;
  }
}

const top = net.about.reduce((a, b) => Math.max(a, Math.abs(b)), 0) / 127;
const file = Buffer.concat([Buffer.from(Float32Array.from([top, ...net.out, ...net.bias]).buffer), Buffer.from(Int8Array.from(net.about, (v) => Math.round(v / top)).buffer)]);
const packed = unpack(file);

function measure(name, set, show) {
  const got = set.map(({ kind: right, text }) => {
    const { chances } = weigh(packed, pieces(text));
    const sure = Math.max(...chances);
    return { text, right, kind: KINDS[chances.indexOf(sure)], sure };
  });
  const ok = got.filter((g) => g.kind === g.right).length;
  const at = [0.5, 0.6, 0.7, 0.8].map((limit) => {
    const said = got.filter((g) => g.sure >= limit);
    return `${limit}: says ${Math.round((100 * said.length) / got.length)}%, right ${Math.round((1000 * said.filter((g) => g.kind === g.right).length) / (said.length || 1)) / 10}%`;
  });
  console.log(`${name}: ${ok} of ${got.length} right (${Math.round((1000 * ok) / got.length) / 10}%) | when at least this sure ${at.join(' | ')}`);
  if (show) for (const g of got.filter((x) => x.kind !== x.right)) console.log(`   ${g.right} -> ${g.kind} ${g.sure.toFixed(2)}  ${g.text}`);
}
if (check.length) measure('Lines it never saw', check);
if (theirs.length) measure("MASSIVE's test orders", theirs);
measure('test.tsv', tests, true);
if (!process.env.DRY) {
  fs.writeFileSync(here('../src/services/understand.bin'), file);
  const t = performance.now();
  for (const { text } of tests) understand(text);
  console.log(`written: ${Math.round(file.length / 1024)} KB, ${((performance.now() - t) / tests.length).toFixed(2)} ms an order`);
}
