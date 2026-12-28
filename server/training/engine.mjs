// Reusable training & evaluation engine for BolBhai's UnderstandNet v3.
// - Data loading with strict test leakage guard (synthetic templates + optional Amazon MASSIVE)
// - Two residual SiLU blocks + linear & cosine prototype heads + temperature calibration
// - Mini-batch AdamW + cosine LR warmup + focal label-smoothed CE + feature dropout
// - Fast sparse embedding gradient accumulation (no per-feature allocations) + hard-example mining
// - Recursive warm-start support (mutate / fine-tune from a parent network with optional EWC anchor)
import fs from 'node:fs';
import path from 'node:path';
import { BUCKETS, KINDS, SIZE, cloneNet, pack, pieces, understandWith, unpack, weigh } from '../src/services/understand.js';

const here = (name) => new URL(name, import.meta.url);

export const MASSIVE = {
  play: ['play_music', 'play_podcasts', 'play_radio', 'play_audiobook'],
  weather: ['weather_query'],
  web: ['news_query', 'qa_currency', 'qa_stock', 'transport_traffic', 'recommendation_locations', 'recommendation_events', 'recommendation_movies'],
  remind: ['calendar_set', 'alarm_set'],
  account: ['email_query', 'email_sendemail', 'social_post', 'social_query', 'takeaway_order', 'transport_ticket', 'transport_taxi'],
  talk: ['general_joke', 'general_greet', 'qa_definition', 'cooking_recipe'],
  device: ['audio_volume_up', 'audio_volume_down', 'audio_volume_mute', 'audio_volume_other'],
};

export function rng(seed = 7) {
  let s = (Number(seed) >>> 0) || 7;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

const sigmoid = (z) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));

export function gaussian(random) {
  // Box-Muller transform using uniform RNG
  const u = Math.max(1e-9, random());
  const v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Loads tests.tsv, synthetic orders.txt templates and optional MASSIVE jsonl folder. */
export function loadData({
  ordersPath = here('orders.txt'),
  testPath = here('test.tsv'),
  massiveFolder = null,
  perLine = Number(process.env.PER_LINE || 120),
  all = false,
  seed = Number(process.env.DATA_SEED || 7),
} = {}) {
  const random = rng(seed);
  const oneOf = (list) => list[Math.floor(random() * list.length)];
  const tests = fs
    .readFileSync(testPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => line.trim().split('\t'))
    .filter((pair) => pair.length >= 2 && KINDS.includes(pair[0]))
    .map(([kind, text]) => ({ kind, text }));
  const triples = (text) => new Set(Array.from({ length: Math.max(1, text.length - 2) }, (_, i) => text.toLowerCase().slice(i, i + 3)));
  const testTriples = tests.map((t) => triples(t.text));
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
  const check = [];
  let kind = '';
  let number = 0;
  const lines = fs.readFileSync(ordersPath, 'utf8').split('\n').map((l) => l.trimEnd());
  for (const line of lines) {
    if (!line || line.startsWith('#')) continue;
    const list = /^@(\w+) = (.+)$/.exec(line);
    if (list) words[list[1]] = list[2].split(' | ');
    else if (/^\[\w+\]$/.test(line)) kind = line.slice(1, -1);
    else {
      const made = new Set();
      for (let i = 0; i < perLine * 3 && made.size < perLine; i += 1) {
        const text = line
          .replace(/\{([^{}]*)\}/g, (_, choices) => oneOf(choices.split('|')))
          .replace(/@([a-z]+)/g, (allMatch, name) => (words[name] ? oneOf(words[name]) : allMatch));
        made.add(text.replace(/\s+/g, ' ').trim());
      }
      number += 1;
      const into = !all && number % 7 === 0 ? check : learn;
      for (const text of made) if (!givesAway(text)) into.push({ kind, text });
    }
  }

  const theirs = [];
  if (massiveFolder) {
    const kindOf = Object.fromEntries(Object.entries(MASSIVE).flatMap(([k, intents]) => intents.map((i) => [i, k])));
    for (const lang of ['en-US', 'hi-IN', 'bn-BD']) {
      const file = path.join(massiveFolder, `${lang}.jsonl`);
      if (!fs.existsSync(file)) continue;
      for (const line of fs.readFileSync(file, 'utf8').trim().split('\n')) {
        const { partition, intent, utt } = JSON.parse(line);
        if (!kindOf[intent] || partition === 'dev') continue;
        if (partition === 'test') theirs.push({ kind: kindOf[intent], text: utt });
        else if (!givesAway(utt)) learn.push({ kind: kindOf[intent], text: utt });
      }
    }
  }
  const counts = Object.fromEntries(KINDS.map((k) => [k, learn.filter((x) => x.kind === k).length]));
  return { learn, check, tests, theirs, counts, givesAway };
}

/** Creates a fresh UnderstandNet v3 (two residual blocks + cosine prototype head). */
export function createNet({ seed = 7, version = 3 } = {}) {
  const random = rng(seed);
  const n = KINDS.length;
  const heW1 = Math.sqrt(2 / SIZE) * 0.35;
  const heW2 = Math.sqrt(2 / SIZE) * 0.28;
  const heOut = Math.sqrt(2 / (SIZE + n));
  const net = {
    version: version === 2 ? 2 : 3,
    size: SIZE,
    about: Float32Array.from({ length: BUCKETS * SIZE }, () => (random() - 0.5) * 0.08),
    w1: Float32Array.from({ length: SIZE * SIZE }, () => (random() - 0.5) * 2 * heW1),
    b1: new Float32Array(SIZE),
    out: Float32Array.from({ length: SIZE * n }, () => (random() - 0.5) * 2 * heOut),
    bias: new Float32Array(n),
    w2: null,
    b2: null,
    proto: null,
    temperature: 1,
  };
  if (net.version === 3) {
    net.w2 = Float32Array.from({ length: SIZE * SIZE }, () => (random() - 0.5) * 2 * heW2);
    net.b2 = new Float32Array(SIZE);
    net.proto = Float32Array.from({ length: n * SIZE }, () => (random() - 0.5) * 0.16);
  }
  return net;
}

/** Upgrades a v1/v2 network object to v3, preserving old logits (v1 24-dim expands to 48-dim; handles new classes cleanly). */
export function upgradeToV3(source, { seed = 7 } = {}) {
  const random = rng(seed);
  const n = KINDS.length;
  const srcDim = source.size || SIZE;
  const dim = srcDim === SIZE ? SIZE : Math.max(srcDim, SIZE);
  const oldN = source.bias?.length || n;
  const keepN = Math.min(oldN, n);
  const out = cloneNet(source);
  out.version = 3;
  out.size = dim;
  if (srcDim !== dim || !out.w1 || !out.b1 || out.w1.length !== dim * dim) {
    // Expand embedding/logit width (legacy v1 24 -> v3 48) keeping the old linear head exactly.
    const keep = Math.min(srcDim, dim);
    const about = new Float32Array(BUCKETS * dim);
    for (let b = 0; b < BUCKETS; b += 1) {
      for (let k = 0; k < keep; k += 1) about[b * dim + k] = source.about[b * srcDim + k];
    }
    const outWeights = new Float32Array(dim * n);
    for (let j = 0; j < keep; j += 1) {
      for (let c = 0; c < keepN; c += 1) outWeights[j * n + c] = source.out[j * oldN + c];
    }
    const bias = new Float32Array(n);
    for (let c = 0; c < keepN; c += 1) bias[c] = source.bias[c];
    out.about = about;
    out.w1 = new Float32Array(dim * dim);
    out.b1 = new Float32Array(dim);
    out.out = outWeights;
    out.bias = bias;
  } else if (oldN !== n || out.out.length !== dim * n) {
    // Same embedding/hidden width, expanded class count: preserve existing classes, zero-init new ones.
    const outWeights = new Float32Array(dim * n);
    for (let j = 0; j < dim; j += 1) {
      for (let c = 0; c < keepN; c += 1) outWeights[j * n + c] = source.out[j * oldN + c];
    }
    const bias = new Float32Array(n);
    for (let c = 0; c < keepN; c += 1) bias[c] = source.bias[c];
    out.out = outWeights;
    out.bias = bias;
  }
  if (!out.w2 || out.w2.length !== dim * dim) out.w2 = new Float32Array(dim * dim); // zero => identity at start
  if (!out.b2 || out.b2.length !== dim) out.b2 = new Float32Array(dim);
  if (!out.proto || out.proto.length !== n * dim) {
    const proto = new Float32Array(n * dim);
    if (source.proto && oldN !== n && srcDim === dim) {
      for (let c = 0; c < keepN; c += 1) {
        for (let k = 0; k < dim; k += 1) proto[c * dim + k] = source.proto[c * dim + k];
      }
    }
    out.proto = proto;
  }
  if (!out.temperature) out.temperature = 1;
  void random;
  return out;
}

/** Clones a parent net and injects Gaussian weight noise for recursive exploration. */
export function mutateNet(parent, { seed = 7, noise = 0.015, resetProtoNoise = 0.01, aboutNoise = 0.004 } = {}) {
  const random = rng(seed);
  const base = upgradeToV3(parent, { seed });
  const net = cloneNet(base);
  const jitter = (arr, amount) => {
    if (!arr) return;
    for (let i = 0; i < arr.length; i += 1) arr[i] += gaussian(random) * amount;
  };
  jitter(net.w1, noise);
  jitter(net.b1, noise * 0.5);
  jitter(net.w2, noise);
  jitter(net.b2, noise * 0.5);
  jitter(net.out, noise);
  jitter(net.bias, noise * 0.5);
  jitter(net.proto, resetProtoNoise);
  if (aboutNoise > 0) jitter(net.about, aboutNoise);
  net.temperature = 1;
  return net;
}

/** Loads an initial network from a .bin file, JSON, or object and prepares it for training/fine-tuning. */
export function prepareNet({ parentFile = null, parentNet = null, seed = 7, noise = 0, mutate = false } = {}) {
  let base = parentNet || null;
  if (!base && parentFile) {
    const raw = fs.readFileSync(parentFile);
    if (/\.json$/i.test(parentFile)) base = unpackFromJson(JSON.parse(raw.toString('utf8')));
    else base = unpack(raw);
  }
  if (!base) return createNet({ seed, version: 3 });
  base = upgradeToV3(base, { seed });
  if (mutate || noise > 0) return mutateNet(base, { seed, noise: noise || 0.015 });
  const net = cloneNet(base);
  net.temperature = 1;
  return net;
}

/** Compact JSON snapshot for checkpoints/lineage (dense layers only; about is optional). */
export function netToJson(net, { includeAbout = false } = {}) {
  const out = {
    version: 3,
    size: net.size || SIZE,
    temperature: net.temperature || 1,
    w1: Array.from(net.w1 || []),
    b1: Array.from(net.b1 || []),
    w2: Array.from(net.w2 || []),
    b2: Array.from(net.b2 || []),
    out: Array.from(net.out || []),
    bias: Array.from(net.bias || []),
    proto: Array.from(net.proto || []),
  };
  if (includeAbout) out.about = Array.from(net.about || []);
  return out;
}

export function unpackFromJson(obj) {
  const dim = obj.size || SIZE;
  const n = KINDS.length;
  return {
    version: 3,
    size: dim,
    about: obj.about ? Float32Array.from(obj.about) : new Float32Array(BUCKETS * dim),
    w1: Float32Array.from(obj.w1 || new Array(dim * dim).fill(0)),
    b1: Float32Array.from(obj.b1 || new Array(dim).fill(0)),
    w2: Float32Array.from(obj.w2 || new Array(dim * dim).fill(0)),
    b2: Float32Array.from(obj.b2 || new Array(dim).fill(0)),
    out: Float32Array.from(obj.out || new Array(dim * n).fill(0)),
    bias: Float32Array.from(obj.bias || new Array(n).fill(0)),
    proto: Float32Array.from(obj.proto || new Array(n * dim).fill(0)),
    temperature: obj.temperature || 1,
  };
}

function clipDenseGrads(grads, invBatch, maxNorm) {
  if (!(maxNorm > 0)) return 1;
  let sq = 0;
  for (const g of grads) {
    for (let i = 0; i < g.length; i += 1) {
      const v = g[i] * invBatch;
      sq += v * v;
    }
  }
  const norm = Math.sqrt(sq);
  return norm > maxNorm ? maxNorm / norm : 1;
}

function adamW(param, grad, m, v, lr, wd, b1Corr, b2Corr, gradScale, anchor = null, ewc = 0) {
  for (let i = 0; i < param.length; i += 1) {
    const g = grad[i] * gradScale;
    m[i] = 0.9 * m[i] + 0.1 * g;
    v[i] = 0.999 * v[i] + 0.001 * g * g;
    const mHat = m[i] / b1Corr;
    const vHat = v[i] / b2Corr;
    let update = mHat / (Math.sqrt(vHat) + 1e-8);
    if (anchor && ewc) update += ewc * (param[i] - (anchor[i] || 0));
    param[i] = param[i] * (1 - lr * wd) - lr * update;
    grad[i] = 0;
  }
}

/**
 * Trains a network with mini-batch AdamW + cosine LR + global gradient clipping + focal
 * label-smoothed CE + CosFace additive prototype margin + feature dropout + Polyak/EMA
 * dense weight averaging + hard-example curriculum replay. Returns { net, history, elapsedMs }.
 */
function perturbWord(word, random) {
  if (word.length < 4 || !/^[a-z]+$/.test(word)) return word;
  const r = random();
  if (r < 0.4) {
    // Drop one interior letter (e.g. increase -> increse, brightness -> brigtness)
    const i = 1 + Math.floor(random() * (word.length - 2));
    return word.slice(0, i) + word.slice(i + 1);
  }
  if (r < 0.72) {
    // Swap two adjacent interior letters (e.g. volume -> voulme, device -> deivce)
    const i = 1 + Math.floor(random() * (word.length - 2));
    return word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2);
  }
  // Adjacent QWERTY key slip on one letter (e.g. device -> sevice, the -> thr)
  const near = { a: 'sq', s: 'ad', d: 'sf', f: 'dg', e: 'wr', r: 'et', t: 'ry', i: 'uo', o: 'ip', n: 'bm', m: 'nk', c: 'xv', v: 'cb', l: 'k' };
  const cands = [];
  for (let i = 0; i < word.length; i += 1) if (near[word[i]]) cands.push(i);
  if (!cands.length) return word;
  const idx = cands[Math.floor(random() * cands.length)];
  const alts = near[word[idx]];
  return word.slice(0, idx) + alts[Math.floor(random() * alts.length)] + word.slice(idx + 1);
}

export function injectTypoNoise(text, random) {
  const words = String(text || '').split(/\s+/);
  const idxs = [];
  for (let i = 0; i < words.length; i += 1) if (/^[a-z]{4,}$/.test(words[i])) idxs.push(i);
  if (!idxs.length) return '';
  const flips = idxs.length >= 3 && random() < 0.35 ? 2 : 1;
  const copy = words.slice();
  for (let k = 0; k < flips; k += 1) {
    const pos = idxs[Math.floor(random() * idxs.length)];
    copy[pos] = perturbWord(copy[pos], random);
  }
  const out = copy.join(' ');
  return out !== text ? out : '';
}

export function trainNet(net, learn, {
  rounds = Number(process.env.ROUNDS || 5),
  batch = 32,
  gamma = 1.5,
  smooth = 0.05,
  weightDecay = 2e-4,
  lr = 0.0025,
  lrMin = 0.0002,
  embLrMult = 2,
  warmupFrac = 0.08,
  seed = 11,
  hardMine = 0.08,
  dropEarly = 0.45,
  dropLate = 0.18,
  protoMargin = 0.08,
  maxGradNorm = 5.0,
  emaDecay = 0.992,
  typoAugment = 0.14,
  ewcAnchor = null,
  ewc = 0,
  onEpoch = null,
} = {}) {
  const started = performance.now();
  const random = rng(seed);
  const dim = net.size || SIZE;
  const n = KINDS.length;
  const baseRows = learn
    .map((x, id) => ({ id, c: KINDS.indexOf(x.kind), text: x.text, found: pieces(x.text) }))
    .filter((r) => r.c >= 0);
  const rows = baseRows.map(({ id, c, found }) => ({ id, c, found }));
  // Stochastic typo & noisy-ASR augmentation (~14% of Latin-script rows) so misspellings
  // like "increse thr sevice sound fully" generalize natively inside the neural weights.
  if (typoAugment > 0) {
    let nextId = rows.length;
    for (const r of baseRows) {
      if (random() >= typoAugment) continue;
      const noisy = injectTypoNoise(r.text, random);
      if (noisy) rows.push({ id: nextId++, c: r.c, found: pieces(noisy) });
    }
  }
  const counts = new Array(n).fill(0);
  for (const r of rows) counts[r.c] += 1;
  const otherIdx = KINDS.indexOf('other');
  const classWeight = counts.map((cnt, ci) => {
    const w = Math.min(2.6, Math.max(0.55, (rows.length / n / Math.max(1, cnt)) ** 0.5));
    // Never over-weight `other` or unknown phrases collapse into it instead of staying high-entropy.
    return ci === otherIdx ? Math.min(0.95, w) : w;
  });

  // Outlier Exposure (Hendrycks et al., ICLR 2019): synthetic unseen pseudo-word sequences trained
  // toward a uniform 1/K target so out-of-distribution / unknown-language inputs stay humble & high-entropy.
  const oodSyllables = [
    'zqx', 'kpt', 'vnb', 'wry', 'fgl', 'qmv', 'pxk', 'bzt', 'jvk', 'lqw',
    'xtr', 'gpf', 'dzk', 'vch', 'mfx', 'qbl', 'tzk', 'nvw', 'kzx', 'plq',
    'vru', 'klo', 'zpa', 'qti', 'fnu', 'bvo', 'jxa', 'wzu', 'rqi', 'dvo',
  ];
  const makeOodRow = (id) => {
    const wc = 2 + Math.floor(random() * 5);
    const words = [];
    for (let wi = 0; wi < wc; wi += 1) {
      const syls = 1 + Math.floor(random() * 3);
      let w = '';
      for (let si = 0; si < syls; si += 1) w += oodSyllables[Math.floor(random() * oodSyllables.length)];
      words.push(w);
    }
    return { id: -1 - id, c: -1, found: pieces(words.join(' ')) };
  };
  const oodCount = Math.min(1200, Math.max(24, Math.floor(rows.length * 0.035)));
  const oodRows = Array.from({ length: oodCount }, (_, i) => makeOodRow(i));

  // Ensure v3 fields exist
  if (!net.w2) net.w2 = new Float32Array(dim * dim);
  if (!net.b2) net.b2 = new Float32Array(dim);
  if (!net.proto) net.proto = new Float32Array(n * dim);
  if (net.w1.length !== dim * dim) throw new Error('net dimension mismatch');
  net.version = 3;
  net.temperature = 1;

  const mW1 = new Float32Array(dim * dim), vW1 = new Float32Array(dim * dim);
  const mB1 = new Float32Array(dim), vB1 = new Float32Array(dim);
  const mW2 = new Float32Array(dim * dim), vW2 = new Float32Array(dim * dim);
  const mB2 = new Float32Array(dim), vB2 = new Float32Array(dim);
  const mOut = new Float32Array(dim * n), vOut = new Float32Array(dim * n);
  const mBias = new Float32Array(n), vBias = new Float32Array(n);
  const mProto = new Float32Array(n * dim), vProto = new Float32Array(n * dim);
  const vAbout = new Float32Array(BUCKETS);

  const gW1 = new Float32Array(dim * dim), gB1 = new Float32Array(dim);
  const gW2 = new Float32Array(dim * dim), gB2 = new Float32Array(dim);
  const gOut = new Float32Array(dim * n), gBias = new Float32Array(n);
  const gProto = new Float32Array(n * dim);
  const gAbout = new Float32Array(BUCKETS * dim);
  const denseGrads = [gW1, gB1, gW2, gB2, gOut, gBias, gProto];
  const touchedFlag = new Int32Array(BUCKETS);
  const touchedList = [];
  let stepMark = 0;

  // Polyak / EMA shadow copies for smooth generalization on dense layers + prototypes.
  const useEma = emaDecay > 0 && emaDecay < 1;
  let emaActive = false;
  let emaW1 = null, emaB1 = null, emaW2 = null, emaB2 = null, emaOut = null, emaBias = null, emaProto = null;

  // Reusable per-sample buffers
  const sum = new Float32Array(dim);
  const x = new Float32Array(dim);
  const pre1 = new Float32Array(dim), h1 = new Float32Array(dim);
  const pre2 = new Float32Array(dim), h2 = new Float32Array(dim);
  const z = new Float32Array(dim);
  const dH2 = new Float32Array(dim), dZ = new Float32Array(dim);
  const dH1 = new Float32Array(dim), dX = new Float32Array(dim);
  const logits = new Float32Array(n), probs = new Float32Array(n);
  const pHat = new Float32Array(n * dim), pNorm = new Float32Array(n), cosC = new Float32Array(n);

  const anchor = ewcAnchor || null;
  const anchorFor = (key) => (anchor && anchor[key] ? anchor[key] : null);

  const totalSteps = Math.ceil(rows.length / batch) * rounds;
  const warmupSteps = Math.max(1, Math.floor(totalSteps * warmupFrac));
  const emaStartStep = Math.floor(totalSteps * 0.45);
  let stepNum = 0;
  let prevHard = new Float32Array(rows.length);
  const history = [];

  for (let round = 0; round < rounds; round += 1) {
    const ordered = rows.slice();
    // Inject Outlier Exposure uniform-target rows each epoch for calibrated OOD uncertainty.
    for (let i = 0; i < oodRows.length; i += 1) ordered.push(oodRows[i]);
    for (let i = ordered.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    }
    // Hard-example curriculum replay: repeat low-confidence samples in later epochs.
    if (round >= 3 && hardMine > 0) {
      const pool = rows.filter((r) => prevHard[r.id] > 0.45);
      for (let i = pool.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const extra = Math.min(pool.length, Math.floor(rows.length * hardMine));
      for (let i = 0; i < extra; i += 1) ordered.push(pool[i]);
    }
    const epochHard = new Float32Array(rows.length);
    let epochLoss = 0;
    let seenCount = 0;

    for (let start = 0; start < ordered.length; start += batch) {
      stepNum += 1;
      const end = Math.min(start + batch, ordered.length);
      const batchSize = end - start;
      const lrDense =
        stepNum <= warmupSteps
          ? lr * (stepNum / warmupSteps)
          : lrMin + (lr - lrMin) * 0.5 * (1 + Math.cos(Math.PI * Math.min(1, (stepNum - warmupSteps) / Math.max(1, totalSteps - warmupSteps))));
      const lrEmb = lrDense * embLrMult;
      stepMark += 1;

      // Prototype directions are fixed for the whole mini-batch (updates happen after gradients).
      for (let c = 0; c < n; c += 1) {
        const off = c * dim;
        let ps = 0;
        for (let j = 0; j < dim; j += 1) {
          const val = net.proto[off + j];
          ps += val * val;
        }
        const pn = Math.sqrt(ps) + 1e-8;
        pNorm[c] = pn;
        for (let j = 0; j < dim; j += 1) pHat[off + j] = net.proto[off + j] / pn;
      }

      const drop = round < rounds - 2 ? dropEarly : dropLate;
      for (let idx = start; idx < end; idx += 1) {
        const row = ordered[idx];
        const right = row.c;
        const isOod = right < 0;
        let seen = isOod ? row.found : row.found.filter(() => random() > drop);
        if (!seen.length) seen = row.found;

        sum.fill(0);
        for (const bucket of seen) {
          const off = bucket * dim;
          for (let k = 0; k < dim; k += 1) sum[k] += net.about[off + k];
        }
        const scale = 1 / Math.sqrt(seen.length || 1);
        for (let k = 0; k < dim; k += 1) x[k] = sum[k] * scale;

        // First residual SiLU block
        for (let j = 0; j < dim; j += 1) {
          let acc = net.b1[j];
          for (let k = 0; k < dim; k += 1) acc += x[k] * net.w1[k * dim + j];
          pre1[j] = acc;
          h1[j] = x[j] + acc * sigmoid(acc);
        }
        // Second residual SiLU block
        for (let j = 0; j < dim; j += 1) {
          let acc = net.b2[j];
          for (let k = 0; k < dim; k += 1) acc += h1[k] * net.w2[k * dim + j];
          pre2[j] = acc;
          h2[j] = h1[j] + acc * sigmoid(acc);
        }
        // L2 normalize embedding
        let normSq = 0;
        for (let j = 0; j < dim; j += 1) normSq += h2[j] * h2[j];
        const normH = Math.sqrt(normSq) + 1e-8;
        const invNorm = 1 / normH;
        for (let j = 0; j < dim; j += 1) z[j] = h2[j] * invNorm;

        // Logits: bias + linear head + CosFace additive-margin cosine prototype head; temperature = 1 during training
        let maxLog = -Infinity;
        for (let c = 0; c < n; c += 1) {
          let score = net.bias[c];
          for (let j = 0; j < dim; j += 1) score += h2[j] * net.out[j * n + c];
          const off = c * dim;
          let cos = 0;
          for (let j = 0; j < dim; j += 1) cos += z[j] * pHat[off + j];
          cosC[c] = cos;
          score += !isOod && c === right ? cos - protoMargin : cos;
          logits[c] = score;
          if (score > maxLog) maxLog = score;
        }
        let all = 0;
        for (let c = 0; c < n; c += 1) {
          const p = Math.exp(logits[c] - maxLog);
          probs[c] = p;
          all += p;
        }
        for (let c = 0; c < n; c += 1) probs[c] /= all;

        const pt = isOod ? 1 / n : Math.max(1e-6, Math.min(1, probs[right]));
        if (!isOod) {
          if (1 - pt > epochHard[row.id]) epochHard[row.id] = 1 - pt;
          epochLoss -= Math.log(pt);
          seenCount += 1;
        }
        const focal = isOod
          ? 0.55
          : gamma > 0
            ? (1 - pt) ** gamma * classWeight[right]
            : classWeight[right];

        // Backward through heads
        dH2.fill(0);
        dZ.fill(0);
        for (let c = 0; c < n; c += 1) {
          const target = isOod ? 1 / n : c === right ? 1 - smooth : smooth / (n - 1);
          const gradC = (probs[c] - target) * focal;
          gBias[c] += gradC;
          for (let j = 0; j < dim; j += 1) {
            const oi = j * n + c;
            dH2[j] += gradC * net.out[oi];
            gOut[oi] += gradC * h2[j];
          }
          const off = c * dim;
          const pn = pNorm[c];
          const cos = cosC[c];
          for (let j = 0; j < dim; j += 1) {
            dZ[j] += gradC * pHat[off + j];
            gProto[off + j] += (gradC * (z[j] - cos * pHat[off + j])) / pn;
          }
        }
        // Backprop through L2 normalization of the prototype path
        let dotZ = 0;
        for (let j = 0; j < dim; j += 1) dotZ += dZ[j] * z[j];
        for (let j = 0; j < dim; j += 1) dH2[j] += (dZ[j] - dotZ * z[j]) / normH;

        // Backward through second residual block
        for (let j = 0; j < dim; j += 1) dH1[j] = dH2[j];
        for (let j = 0; j < dim; j += 1) {
          const u = pre2[j];
          const s = sigmoid(u);
          const du = dH2[j] * s * (1 + u * (1 - s));
          gB2[j] += du;
          for (let k = 0; k < dim; k += 1) {
            const wi = k * dim + j;
            dH1[k] += du * net.w2[wi];
            gW2[wi] += du * h1[k];
          }
        }
        // Backward through first residual block
        for (let j = 0; j < dim; j += 1) dX[j] = dH1[j];
        for (let j = 0; j < dim; j += 1) {
          const u = pre1[j];
          const s = sigmoid(u);
          const du = dH1[j] * s * (1 + u * (1 - s));
          gB1[j] += du;
          for (let k = 0; k < dim; k += 1) {
            const wi = k * dim + j;
            dX[k] += du * net.w1[wi];
            gW1[wi] += du * x[k];
          }
        }
        // Sparse embedding gradients accumulated in a flat buffer by touched bucket
        for (const bucket of seen) {
          if (touchedFlag[bucket] !== stepMark) {
            touchedFlag[bucket] = stepMark;
            touchedList.push(bucket);
          }
          const off = bucket * dim;
          for (let k = 0; k < dim; k += 1) gAbout[off + k] += dX[k] * scale;
        }
      }

      const invBatch = 1 / batchSize;
      const clipScale = clipDenseGrads(denseGrads, invBatch, maxGradNorm);
      const denseScale = invBatch * clipScale;
      const b1Corr = 1 - 0.9 ** stepNum;
      const b2Corr = 1 - 0.999 ** stepNum;
      adamW(net.w1, gW1, mW1, vW1, lrDense, weightDecay, b1Corr, b2Corr, denseScale, anchorFor('w1'), ewc);
      adamW(net.b1, gB1, mB1, vB1, lrDense, 0, b1Corr, b2Corr, denseScale, anchorFor('b1'), ewc);
      adamW(net.w2, gW2, mW2, vW2, lrDense, weightDecay, b1Corr, b2Corr, denseScale, anchorFor('w2'), ewc);
      adamW(net.b2, gB2, mB2, vB2, lrDense, 0, b1Corr, b2Corr, denseScale, anchorFor('b2'), ewc);
      adamW(net.out, gOut, mOut, vOut, lrDense, weightDecay, b1Corr, b2Corr, denseScale, anchorFor('out'), ewc);
      adamW(net.bias, gBias, mBias, vBias, lrDense, 0, b1Corr, b2Corr, denseScale, anchorFor('bias'), ewc);
      adamW(net.proto, gProto, mProto, vProto, lrDense, weightDecay * 0.5, b1Corr, b2Corr, denseScale, anchorFor('proto'), ewc);

      if (useEma && stepNum >= emaStartStep) {
        if (!emaActive) {
          emaActive = true;
          emaW1 = net.w1.slice();
          emaB1 = net.b1.slice();
          emaW2 = net.w2.slice();
          emaB2 = net.b2.slice();
          emaOut = net.out.slice();
          emaBias = net.bias.slice();
          emaProto = net.proto.slice();
        } else {
          const k = 1 - emaDecay;
          const blend = (dst, src) => {
            for (let i = 0; i < dst.length; i += 1) dst[i] = dst[i] * emaDecay + src[i] * k;
          };
          blend(emaW1, net.w1);
          blend(emaB1, net.b1);
          blend(emaW2, net.w2);
          blend(emaB2, net.b2);
          blend(emaOut, net.out);
          blend(emaBias, net.bias);
          blend(emaProto, net.proto);
        }
      }

      const decay = 1 - lrEmb * weightDecay * 0.25;
      for (let ti = 0; ti < touchedList.length; ti += 1) {
        const bucket = touchedList[ti];
        const off = bucket * dim;
        let sq = 0;
        for (let k = 0; k < dim; k += 1) {
          const g = gAbout[off + k] * invBatch;
          sq += g * g;
        }
        vAbout[bucket] = 0.92 * vAbout[bucket] + 0.08 * (sq / dim);
        const stepB = lrEmb / (Math.sqrt(vAbout[bucket]) + 1e-4);
        for (let k = 0; k < dim; k += 1) {
          const pos = off + k;
          net.about[pos] = net.about[pos] * decay - stepB * gAbout[pos] * invBatch;
          gAbout[pos] = 0;
        }
      }
      touchedList.length = 0;
    }

    prevHard = epochHard;
    const info = {
      round: round + 1,
      rows: ordered.length,
      loss: seenCount ? epochLoss / seenCount : 0,
      hard: rows.filter((r) => epochHard[r.id] > 0.45).length,
      elapsedMs: Math.round(performance.now() - started),
    };
    history.push(info);
    if (onEpoch) onEpoch(info);
  }
  if (emaActive) {
    net.w1 = emaW1;
    net.b1 = emaB1;
    net.w2 = emaW2;
    net.b2 = emaB2;
    net.out = emaOut;
    net.bias = emaBias;
    net.proto = emaProto;
  }
  return { net, history, elapsedMs: Math.round(performance.now() - started) };
}

/**
 * Model Soup (Wortsman et al., ICML 2022): averages weights of multiple fine-tuned networks
 * sharing the same parent loss basin. Strictly reduces variance and improves calibration at zero runtime cost.
 */
export function soupNets(nets, weights = null) {
  if (!nets?.length) throw new Error('soupNets requires at least one network');
  const w = weights?.length === nets.length ? weights : nets.map(() => 1 / nets.length);
  const wSum = w.reduce((a, b) => a + b, 0) || 1;
  const normW = w.map((v) => v / wSum);
  const out = cloneNet(nets[0]);
  const keys = ['about', 'w1', 'b1', 'w2', 'b2', 'out', 'bias', 'proto'];
  for (const key of keys) {
    if (!out[key]) continue;
    const acc = new Float32Array(out[key].length);
    for (let m = 0; m < nets.length; m += 1) {
      const src = nets[m][key];
      const wm = normW[m];
      for (let i = 0; i < acc.length; i += 1) acc[i] += src[i] * wm;
    }
    out[key] = acc;
  }
  out.temperature = 1;
  return out;
}

export const OOD_SAMPLES = [
  'Ilaiyaraaja paattu podu',
  'oru nalla paattu podu',
  'naalai mazhai varuma chennai la',
  'konnichiwa genki desu ka',
  'bonjour comment allez vous',
  'zqxj kptv mnbw rtyf',
];

/** Measures out-of-distribution humility on unseen languages/gibberish (lower maxSure = safer OOD behavior). */
export function evaluateOod(net, samples = OOD_SAMPLES) {
  let maxSure = 0;
  let sumSure = 0;
  let worst = '';
  const details = [];
  for (const text of samples) {
    const g = understandWith(text, net);
    const sure = g?.sure ?? 0;
    sumSure += sure;
    if (sure > maxSure) {
      maxSure = sure;
      worst = `${text} -> ${g?.kind} (${sure.toFixed(3)})`;
    }
    details.push({ text, kind: g?.kind || '', sure: Number(sure.toFixed(3)) });
  }
  return {
    maxSure: Number(maxSure.toFixed(4)),
    meanSure: Number((sumSure / Math.max(1, samples.length)).toFixed(4)),
    worst,
    details,
  };
}

/**
 * Finds the softmax temperature >= 1 minimizing NLL on a held-out calibration set.
 * When `maxOodSure` is provided (e.g. 0.52), raises T up to `maxT` if needed so
 * out-of-distribution confidence stays bounded (`evaluateOod(net).maxSure <= maxOodSure`).
 */
export function calibrateTemperature(net, set, {
  maxOodSure = null,
  oodSamples = OOD_SAMPLES,
  minT = 1.0,
  maxT = 2.6,
  step = 0.05,
} = {}) {
  if (!net?.proto || !set?.length) return net?.temperature || 1;
  const rawNet = { ...net, temperature: 1 };
  const samples = [];
  for (const item of set) {
    const right = KINDS.indexOf(item.kind);
    if (right < 0) continue;
    const fwd = weigh(rawNet, pieces(item.text));
    samples.push({ right, logits: Array.from(fwd.logits) });
  }
  if (!samples.length) return 1;
  const start = Math.max(100, Math.round(minT * 100));
  const end = Math.max(start, Math.round(maxT * 100));
  const stride = Math.max(1, Math.round(step * 100));
  const nllAt = (T) => {
    let nll = 0;
    for (const s of samples) {
      let mx = -Infinity;
      for (const v of s.logits) {
        const sc = v / T;
        if (sc > mx) mx = sc;
      }
      let sumExp = 0;
      for (const v of s.logits) sumExp += Math.exp(v / T - mx);
      nll -= s.logits[s.right] / T - mx - Math.log(sumExp);
    }
    return nll;
  };
  let bestT = start / 100;
  let bestNll = Infinity;
  // Never sharpen past the trained temperature: on unseen languages/phrases a sharper softmax
  // makes an unsure guess look confident enough to trigger a hint.
  for (let ti = start; ti <= end; ti += stride) {
    const T = ti / 100;
    const nll = nllAt(T);
    if (nll < bestNll) {
      bestNll = nll;
      bestT = T;
    }
  }
  if (maxOodSure != null && Number.isFinite(maxOodSure) && maxOodSure > 0) {
    const oodMaxAt = (T) => evaluateOod({ ...net, temperature: T }, oodSamples).maxSure;
    const startOod = oodMaxAt(bestT);
    if (startOod > maxOodSure) {
      let fallbackT = bestT;
      let fallbackOod = startOod;
      let fallbackNll = bestNll;
      let cappedT = null;
      for (let ti = Math.round(bestT * 100) + stride; ti <= end; ti += stride) {
        const T = ti / 100;
        const oodMax = oodMaxAt(T);
        if (oodMax <= maxOodSure) {
          cappedT = T;
          break;
        }
        const nll = nllAt(T);
        if (oodMax < fallbackOod - 1e-6 || (Math.abs(oodMax - fallbackOod) <= 1e-6 && nll < fallbackNll)) {
          fallbackOod = oodMax;
          fallbackNll = nll;
          fallbackT = T;
        }
      }
      bestT = cappedT ?? fallbackT;
    }
  }
  net.temperature = bestT;
  return bestT;
}

function summarizeEvaluated(got, show) {
  const total = got.length || 1;
  const ok = got.filter((g) => g.kind === g.right).length;
  let nll = 0;
  const bins = Array.from({ length: 10 }, () => ({ n: 0, conf: 0, acc: 0 }));
  for (const g of got) {
    nll -= Math.log(Math.max(1e-12, g.rp));
    const b = Math.min(9, Math.max(0, Math.floor(g.sure * 10)));
    bins[b].n += 1;
    bins[b].conf += g.sure;
    bins[b].acc += g.kind === g.right ? 1 : 0;
  }
  let ece = 0;
  for (const b of bins) {
    if (!b.n) continue;
    ece += (b.n / total) * Math.abs(b.acc / b.n - b.conf / b.n);
  }
  const thresholds = [0.5, 0.6, 0.7, 0.8].map((limit) => {
    const said = got.filter((g) => g.sure >= limit);
    return {
      limit,
      coverage: said.length / total,
      precision: said.length ? said.filter((g) => g.kind === g.right).length / said.length : 0,
    };
  });
  const errors = got.filter((g) => g.kind !== g.right);
  if (show) {
    for (const g of errors) console.log(`   ${g.right} -> ${g.kind} ${g.sure.toFixed(2)} (H=${g.entropy.toFixed(2)})  ${g.text}`);
  }
  return { total: got.length, correct: ok, accuracy: ok / total, nll: nll / total, ece, thresholds, errors, got };
}

/** Evaluates the pure neural network on a labelled set: accuracy, NLL, ECE, confidence table, errors. */
export function evaluateNet(net, set, { show = false } = {}) {
  const got = [];
  for (const { kind: right, text } of set) {
    const fwd = weigh(net, pieces(text));
    let idx = 0;
    for (let i = 1; i < fwd.chances.length; i += 1) if (fwd.chances[i] > fwd.chances[idx]) idx = i;
    const rightIdx = KINDS.indexOf(right);
    got.push({
      text,
      right,
      kind: KINDS[idx],
      sure: fwd.chances[idx],
      rp: rightIdx >= 0 ? fwd.chances[rightIdx] : 1e-12,
      entropy: fwd.entropy,
    });
  }
  return summarizeEvaluated(got, show);
}

/** Evaluates the exact runtime pipeline (neural + multilingual rule blending) for an explicit net. */
export function evaluateRuntime(net, set, { show = false } = {}) {
  const got = [];
  for (const { kind: right, text } of set) {
    const guess = understandWith(text, net);
    const rightIdx = KINDS.indexOf(right);
    if (!guess) {
      got.push({ text, right, kind: '', sure: 0, rp: 1e-12, entropy: 1 });
      continue;
    }
    got.push({
      text,
      right,
      kind: guess.kind,
      sure: guess.sure,
      rp: rightIdx >= 0 ? guess.chances[rightIdx] : 1e-12,
      entropy: guess.entropy,
    });
  }
  return summarizeEvaluated(got, show);
}

export function formatReport(name, res) {
  const at = res.thresholds
    .map((t) => `${t.limit}: says ${Math.round(100 * t.coverage)}%, right ${Math.round(1000 * t.precision) / 10}%`)
    .join(' | ');
  return `${name}: ${res.correct} of ${res.total} right (${Math.round(1000 * res.accuracy) / 10}%) | NLL ${res.nll.toFixed(3)} | ECE ${res.ece.toFixed(3)} | when at least this sure ${at}`;
}

export function reportSet(net, set, name, show = false) {
  if (!set?.length) return null;
  const res = evaluateNet(net, set, { show });
  console.log(formatReport(name, res));
  return res;
}

export function reportRuntimeSet(net, set, name, show = false) {
  if (!set?.length) return null;
  const res = evaluateRuntime(net, set, { show });
  console.log(formatReport(name, res));
  return res;
}

/** Packs then unpacks to measure the quantized artifact exactly as runtime uses it. */
export function quantized(net) {
  return unpack(pack(net));
}

export { pack, unpack };
