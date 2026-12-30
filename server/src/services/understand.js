import fs from 'node:fs';
import { rulePosterior } from './intentRules.js';

// BolBhai's deep residual neural intent & semantic embedding network (UnderstandNet v3).
// Architecture: Sparse subword + bigram + skip-bigram + structural-logic features (16,384 buckets)
//   -> 48-dim embedding aggregation -> Two Residual SiLU blocks (48x48 each)
//   -> 16-class logits (linear head + cosine prototype head, calibrated temperature)
//   -> Softmax intent posterior + Shannon entropy + L2-normalized 48-dim dense embedding.
// Trained via AdamW + Focal Label-Smoothed Cross-Entropy + Cosine Annealing + hard-example mining
// (server/training/engine.mjs) and continuously adapted per-user via EWC-anchored online updates.
// A pure multilingual rule layer (intentRules.js) blends calibrated priors with the neural posterior.
// Backward compatible: unpack() reads v1 (24-dim linear), v2 (one residual block) and v3 nets.

export const KINDS = ['papers', 'file', 'play', 'web', 'screen', 'myfiles', 'account', 'build', 'talk', 'calc', 'remind', 'remember', 'other', 'weather', 'song_id', 'device'];
export const BUCKETS = 1 << 14;
export const SIZE = 48;
const MAGIC2 = 0x324e4242; // 'BBN2' little-endian
const MAGIC3 = 0x334e4242; // 'BBN3' little-endian
const LONGEST = 400; // characters: a longer message is a text or a task of its own, not one plain order

const META_TIME_RE = /\b\d{1,2}(?::\d{2})?\s*(?:am|pm|o'?clock|baje|tay|tar)\b|(?:সকাল|বিকেল|রাত)\s*[০-৯0-9]+/iu;
const META_YEAR_RE = /\b(?:19|20)\d{2}\b/u;
const META_MATH_RE =
  /[%+*/=]|(?:\b(?:percent|pratishat|shotangsho|gst|emi|interest|byaj|sud|average|mean|median|sum|square|cube|root|factorial|divide|multiply|split|convert|days?\s+(?:between|after|from|until)|din\s+baad|gun|guna|bhag|jog|biyog|borgo|borgomul|ordhek|aadha)\b)|(?:प्रतिशत|ब्याज|जोड़|गुणा|अंतर|শতাংশ|সুদ|বর্গ|গুণ|ভাগ|যোগ)/iu;
const META_PATH_RE =
  /\b(?:[a-z]:\\|[a-z]\s+drive|downloads?|desktop|documents?|pictures?|videos?|folder|recycle\s+bin|hard\s+disk|usb\s+drive)\b|(?:डाउनलोड|डेस्कटॉप|फोल्डर|ডাউনলোড|ডেস্কটপ|ফোল্ডার|ডি\s*ড্রাইভ)/iu;
const META_LOGIN_RE =
  /\b(?:log\s*in|sign\s*in|account|inbox|unread|gmail|whatsapp|instagram|insta|facebook|linkedin|swiggy|zomato|flipkart|amazon|irctc|classroom|portal|notification|notifications|order\s+kahan|college\s+ka\s+login|my\s+login)\b|(?:लॉगिन|व्हाट्सएप|जीमेल|इंस्टाग्राम|क्लासरूम|লগইন|ক্লাসরুমে|জিমেল|ফেসবুক|হোয়াটসঅ্যাপ|ইনস্টাগ্রাম|অর্ডার)/iu;
const META_COMPOSE_RE =
  /\b(?:write|draft|compose|explain|describe|define|translate|summarize|rewrite|poem|essay|letter|application\s+to|leave\s+application|story|speech|joke|wish|likho|lekho|samjhao|bojhao|golpo|kobita|kahani|shayari|kavita)\b|(?:लिखो|समझाओ|निबंध|कविता|कहानी|লেখো|বোঝাও|গল্প|কবিতা|রচনা)/iu;
const META_NEG_RE = /\b(?:not|no|never|without|don'?t|doesn'?t|didn'?t|wrong|nahi|mat|na|bhul|galat)\b|(?:नहीं|मत|गलत|না|নয়|ভুল)/iu;
const META_WEATHER_RE = /\b(?:weather|forecast|temperature|rain|humidity|aqi|mausam|taapmaan|barish|baarish|abohawa|brishti|gorom|thanda)\b|(?:मौसम|बारिश|तापमान|आर्द्रता|আবহাওয়া|বৃষ্টি|তাপমাত্রা|গরম|ঠান্ডা)/iu;
const META_SONG_ID_RE = /\b(?:which\s+song|what\s+song|identify\s+(?:this\s+|the\s+)?song|original\s+song|song\s+name|lyrics?\s+(?:of|from)|kon\s+gaan|gaan(?:ta|er)?\s+naam|kaunsa\s+gaana|gaane\s+ka\s+naam|singing\s+(?:a\s+)?line)\b|(?:কোন\s*গান|গানটার\s*নাম|कौन\s*सा\s*गाना|गाने\s*का\s*नाम)/iu;
const META_UNINSTALL_RE = /\b(?:control\s+panel|programs\s+and\s+features|installed\s+apps?|uninstall|remove\s+(?:the\s+)?app|task\s+manager|device\s+manager)\b|(?:কন্ট্রোল\s*প্যানেল|আনইনস্টল|कंट्रोल\s*पैनल|अनइंस्टॉल)/iu;
const META_TASKBAR_APP_RE = /\b(?:taskbar|task\s*bar|pinned\s+(?:apps?|icons?)|desktop\s+(?:apps?|icons?|shortcut)|windows\s+app|native\s+app|app\s+icon|which\s+(?:app|icon)|what\s+(?:apps?|icons?)|next\s+to\s+[\w\s]{2,24}\s+(?:on\s+)?(?:the\s+)?taskbar)\b|(?:টাস্কবার|অ্যাপ\s*আইকন|टास्कबार|ऐप\s*आइकन)/iu;
const META_DEVICE_RE = /\b(?:volume|volum|volme|sound|soud|soung|audio|speaker|speakers|mute|unmute|unmut|silence|brightness|brightnes|brigtness|backlight|dim\s+screen|dark\s*mode|light\s*mode|night\s+light|wi-?fi|bluetooth|blutooth|battery|batery|battary|charging|awaz|aawaz|awaaz|network\s+(?:connectivity|type|details?|status|info|adapter|speed)|ethernet|ipv4|ipv6|ip\s+address|default\s+gateway|dns\s+server|link\s+speed|system\s+(?:info|specs?|details?)|hardware\s+specs?|running\s+(?:apps?|processes?)|pause\s+(?:music|song|video|media)|resume\s+(?:music|song|video|media)|next\s+(?:song|track)|previous\s+(?:song|track)|prev\s+track|lock\s+(?:pc|laptop|computer|screen|device)|settings\s+page)\b|(?:সাউন্ড|ভলিউম|আওয়াজ|মিউট|আনমিউট|ব্রাইটনেস|ডার্ক\s*মোড|ওয়াইফাই|ব্লুটুথ|ব্যাটারি|নেটওয়ার্ক|ইথারনেট|আवाज़|आवाज़|आवाज|साउंड|वॉल्यूम|म्यूट|अनम्यूट|ब्राइटनेस|डार्क\s*मोड|वाईफाई|ब्लूटूथ|बैटरी|नेटवर्क|इथरनेट)/iu;
const META_URL_RE = /https?:\/\/\S+/i;

const CANON_TYPO = new Map([
  ['increse', 'increase'], ['incrase', 'increase'], ['increas', 'increase'], ['incresed', 'increase'], ['increaze', 'increase'],
  ['decrese', 'decrease'], ['decrase', 'decrease'], ['decreas', 'decrease'], ['decresed', 'decrease'],
  ['sevice', 'device'], ['devce', 'device'], ['devic', 'device'], ['deivce', 'device'], ['divece', 'device'],
  ['volum', 'volume'], ['volme', 'volume'], ['valume', 'volume'], ['voulme', 'volume'], ['volumn', 'volume'],
  ['soud', 'sound'], ['soung', 'sound'], ['sond', 'sound'], ['suond', 'sound'],
  ['brightnes', 'brightness'], ['brigtness', 'brightness'], ['brighness', 'brightness'], ['bightness', 'brightness'],
  ['blutooth', 'bluetooth'], ['bluethooth', 'bluetooth'], ['bluetoth', 'bluetooth'],
  ['batery', 'battery'], ['battary', 'battery'], ['battry', 'battery'],
  ['fuly', 'fully'], ['fullly', 'fully'], ['maxium', 'maximum'], ['maximun', 'maximum'],
  ['unmut', 'unmute'], ['mut', 'mute'], ['thr', 'the'], ['teh', 'the'],
  ['skreen', 'screen'], ['scren', 'screen'], ['wether', 'weather'], ['waether', 'weather'],
  ['reasearch', 'research'], ['reserch', 'research'], ['pappers', 'papers'], ['papaers', 'papers'],
  ['rember', 'remember'], ['remembr', 'remember'], ['reminde', 'remind'], ['remnd', 'remind'],
  ['youtbe', 'youtube'], ['youtub', 'youtube'], ['yotube', 'youtube'], ['utube', 'youtube'],
  ['taskbr', 'taskbar'], ['taskber', 'taskbar'], ['wattsapp', 'whatsapp'], ['watsapp', 'whatsapp'],
  ['whatsap', 'whatsapp'], ['chorme', 'chrome'], ['crome', 'chrome'], ['spotfy', 'spotify'],
  ['notpad', 'notepad'], ['explorere', 'explorer'], ['icno', 'icon'], ['icoon', 'icon'], ['apss', 'apps'],
  ['conectivity', 'connectivity'], ['connectivty', 'connectivity'], ['ethrenet', 'ethernet'], ['ethernat', 'ethernet'],
  ['adaptr', 'adapter'], ['latncy', 'latency'], ['spces', 'specs'], ['proccess', 'process'], ['netwrk', 'network'],
]);

const sigmoid = (z) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));

function hashFeature(piece) {
  let h = 0x811c9dc5;
  for (let i = 0; i < piece.length; i += 1) h = Math.imul(h ^ piece.charCodeAt(i), 0x01000193);
  return (h ^ (h >>> 15)) & (BUCKETS - 1);
}

/**
 * Extracts sparse hashed features: words, adjacent bigrams, distance-2 skip-bigrams,
 * 2-4 char subwords, positional anchors, and multilingual structural-logic meta-tokens.
 */
export function pieces(text) {
  const raw = String(text || '').normalize('NFC');
  const lower = raw.toLowerCase();
  const words = lower
    .replace(/https?:\S+/g, ' url ')
    .replace(/\p{Nd}+/gu, '0')
    .replace(/([%+*/=])/g, ' $1 ')
    .replace(/[^\p{L}\p{M}\p{N}%+*/=]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  const found = new Set();
  const add = (piece) => found.add(hashFeature(piece));

  words.forEach((word, i) => {
    const canon = CANON_TYPO.get(word) || word;
    add(`w ${word}`);
    if (canon !== word) add(`w ${canon}`);
    if (i >= 1) {
      const prevCanon = CANON_TYPO.get(words[i - 1]) || words[i - 1];
      add(`p ${words[i - 1]} ${word}`);
      if (canon !== word || prevCanon !== words[i - 1]) add(`p ${prevCanon} ${canon}`);
    }
    if (i >= 2) add(`s ${words[i - 2]} ${word}`);
    const whole = `<${canon}>`;
    for (let n = 2; n <= 4; n += 1) {
      for (let at = 0; at + n <= whole.length; at += 1) add(whole.slice(at, at + n));
    }
  });
  if (words.length) {
    add(`first ${words[0]}`);
    add(`last ${words.at(-1)}`);
    if (words.length >= 2) add(`first2 ${words[0]} ${words[1]}`);
  }

  // Structural & pragmatic meta-features for sharp non-linear conjunctions in the MLP layers.
  if (/\?/.test(raw)) add('m:qmark');
  const nums = raw.match(/[\d০-৯०-९]+/gu) || [];
  if (nums.length >= 1) add('m:num');
  if (nums.length >= 2) add('m:multi_num');
  if (META_MATH_RE.test(lower)) add('m:math');
  if (META_YEAR_RE.test(raw)) add('m:year');
  if (META_TIME_RE.test(lower)) add('m:time');
  if (META_PATH_RE.test(lower)) add('m:path');
  if (META_LOGIN_RE.test(lower)) add('m:login');
  if (META_COMPOSE_RE.test(lower)) add('m:compose');
  if (META_NEG_RE.test(lower)) add('m:neg');
  if (META_WEATHER_RE.test(lower)) add('m:weather');
  if (META_SONG_ID_RE.test(lower)) add('m:song_id');
  if (META_UNINSTALL_RE.test(lower)) add('m:uninstall');
  if (META_TASKBAR_APP_RE.test(lower)) add('m:taskbar_app');
  if (META_DEVICE_RE.test(lower)) add('m:device');
  if (META_URL_RE.test(raw)) add('m:url');
  if (/[\u0900-\u097F]/.test(raw)) add('m:hi');
  if (/[\u0980-\u09FF]/.test(raw)) add('m:bn');
  if (/[a-z]/i.test(raw)) add('m:en');
  add(words.length <= 4 ? 'm:len_s' : words.length <= 12 ? 'm:len_m' : 'm:len_l');

  return [...found];
}

function protoNorm(net, c, dim) {
  let ps = 0;
  const off = c * dim;
  for (let j = 0; j < dim; j += 1) {
    const v = net.proto[off + j];
    ps += v * v;
  }
  return Math.sqrt(ps) + 1e-8;
}

/**
 * Forward pass through UnderstandNet v3 (two residual SiLU blocks + cosine prototype head + temperature),
 * and seamlessly through v2 (one residual block) or v1 (linear). Returns intermediate activations too.
 */
export function weigh(net, found) {
  const dim = net.size || SIZE;
  const n = KINDS.length;
  const sum = new Float32Array(dim);
  for (const piece of found) {
    const off = piece * dim;
    for (let k = 0; k < dim; k += 1) sum[k] += net.about[off + k];
  }
  const scale = 1 / Math.sqrt(found.length || 1);
  const x = new Float32Array(dim);
  for (let k = 0; k < dim; k += 1) x[k] = sum[k] * scale;

  let h1 = x;
  let pre1 = null;
  if (net.w1 && net.b1) {
    pre1 = new Float32Array(dim);
    h1 = new Float32Array(dim);
    for (let j = 0; j < dim; j += 1) {
      let acc = net.b1[j];
      for (let k = 0; k < dim; k += 1) acc += x[k] * net.w1[k * dim + j];
      pre1[j] = acc;
      h1[j] = x[j] + acc * sigmoid(acc); // Residual SiLU
    }
  }
  let h2 = h1;
  let pre2 = null;
  if (net.w2 && net.b2 && net.w1 && net.b1) {
    pre2 = new Float32Array(dim);
    h2 = new Float32Array(dim);
    for (let j = 0; j < dim; j += 1) {
      let acc = net.b2[j];
      for (let k = 0; k < dim; k += 1) acc += h1[k] * net.w2[k * dim + j];
      pre2[j] = acc;
      h2[j] = h1[j] + acc * sigmoid(acc); // Second residual SiLU block
    }
  }

  // L2-normalized dense semantic embedding for cosine similarities, prototypes & episodic memory
  let normSq = 0;
  for (let j = 0; j < dim; j += 1) normSq += h2[j] * h2[j];
  const normH = Math.sqrt(normSq) + 1e-8;
  const invNorm = 1 / normH;
  const embedding = new Float32Array(dim);
  for (let j = 0; j < dim; j += 1) embedding[j] = h2[j] * invNorm;

  const logits = new Float32Array(n);
  for (let c = 0; c < n; c += 1) {
    let score = net.bias[c];
    for (let j = 0; j < dim; j += 1) score += h2[j] * net.out[j * n + c];
    if (net.proto && net.proto.length >= n * dim) {
      const off = c * dim;
      const pn = protoNorm(net, c, dim);
      let cos = 0;
      for (let j = 0; j < dim; j += 1) cos += embedding[j] * net.proto[off + j];
      score += cos / pn; // Cosine prototype head (normalized in use)
    }
    logits[c] = score;
  }
  const temperature = net.proto && net.temperature > 0.15 ? net.temperature : 1;
  let top = -Infinity;
  for (let c = 0; c < n; c += 1) {
    const scaled = logits[c] / temperature;
    if (scaled > top) top = scaled;
  }
  const powers = new Float32Array(n);
  let all = 0;
  for (let c = 0; c < n; c += 1) {
    powers[c] = Math.exp(logits[c] / temperature - top);
    all += powers[c];
  }
  const chances = new Array(n);
  let ent = 0;
  for (let c = 0; c < n; c += 1) {
    const p = powers[c] / all;
    chances[c] = p;
    if (p > 1e-12) ent -= p * Math.log(p);
  }
  const entropy = ent / Math.log(n); // normalized to [0, 1]
  return { sum, x, pre: pre1, pre1, pre2, h1, h2, hidden: h2, embedding, logits, scale, temperature, chances, entropy };
}

/**
 * Exact backpropagation step through Softmax + Residual SiLU blocks + sparse embeddings.
 * Supports focal loss weighting (gamma > 0), EWC anchor pull, negative contrastive updates,
 * and optional prototype updates (trainProto: true during offline training).
 */
export function learnStep(net, found, right, step, { gamma = 0, anchor = null, ewc = 0, negative = false, trainProto = false } = {}) {
  const fwd = weigh(net, found);
  const { x, pre1, pre2, h1, h2, embedding, scale, chances } = fwd;
  const dim = net.size || SIZE;
  const n = KINDS.length;
  const temperature = net.proto && net.temperature > 0.15 ? net.temperature : 1;
  const invTemp = net.proto ? 1 / temperature : 1;

  // Focal modulating factor on cross-entropy for hard examples (or contrastive push-away when negative=true).
  const pt = Math.max(1e-6, Math.min(1, chances[right]));
  const focal = gamma > 0 && !negative ? (1 - pt) ** gamma : 1;
  const lr = step * focal;

  const dHidden = new Float32Array(dim);
  const dzProto = net.proto ? new Float32Array(dim) : null;
  let normH = 0;
  for (let j = 0; j < dim; j += 1) normH += h2[j] * h2[j];
  normH = Math.sqrt(normH) + 1e-8;

  for (let c = 0; c < n; c += 1) {
    let grad;
    if (negative) {
      grad = c === right ? pt * lr : -((pt * chances[c]) / Math.max(1e-6, 1 - pt)) * lr;
    } else {
      const target = c === right ? 0.95 : 0.05 / (n - 1);
      grad = (chances[c] - target) * lr;
    }
    const gradC = grad * invTemp;
    for (let j = 0; j < dim; j += 1) {
      const idx = j * n + c;
      dHidden[j] += gradC * net.out[idx];
      const reg = anchor && ewc ? ewc * (net.out[idx] - anchor.out[idx]) : 0;
      net.out[idx] -= gradC * h2[j] + reg * step;
    }
    const bReg = anchor && ewc ? ewc * (net.bias[c] - anchor.bias[c]) : 0;
    net.bias[c] -= gradC + bReg * step;

    if (net.proto && net.proto.length >= n * dim) {
      const off = c * dim;
      const pn = protoNorm(net, c, dim);
      let cos = 0;
      for (let j = 0; j < dim; j += 1) {
        const ph = net.proto[off + j] / pn;
        cos += embedding[j] * ph;
        dzProto[j] += gradC * ph;
      }
      if (trainProto) {
        for (let j = 0; j < dim; j += 1) {
          const ph = net.proto[off + j] / pn;
          const dRaw = (gradC * (embedding[j] - cos * ph)) / pn;
          const pReg = anchor?.proto && ewc ? ewc * (net.proto[off + j] - anchor.proto[off + j]) : 0;
          net.proto[off + j] -= dRaw + pReg * step;
        }
      }
    }
  }

  // Backprop through L2 normalization of the embedding into h2 (cosine head path).
  if (dzProto) {
    let dotZ = 0;
    for (let j = 0; j < dim; j += 1) dotZ += dzProto[j] * embedding[j];
    for (let j = 0; j < dim; j += 1) dHidden[j] += (dzProto[j] - dotZ * embedding[j]) / normH;
  }

  // Second residual block backward (if v3)
  const dH1 = new Float32Array(dim);
  for (let j = 0; j < dim; j += 1) dH1[j] = dHidden[j]; // residual skip connection
  if (net.w2 && net.b2 && pre2) {
    for (let j = 0; j < dim; j += 1) {
      const u = pre2[j];
      const s = sigmoid(u);
      const dSiLU = s * (1 + u * (1 - s));
      const du = dHidden[j] * dSiLU;
      const b2Reg = anchor?.b2 && ewc ? ewc * (net.b2[j] - anchor.b2[j]) : 0;
      net.b2[j] -= du + b2Reg * step;
      for (let k = 0; k < dim; k += 1) {
        const idx = k * dim + j;
        dH1[k] += du * net.w2[idx];
        const w2Reg = anchor?.w2 && ewc ? ewc * (net.w2[idx] - anchor.w2[idx]) : 0;
        net.w2[idx] -= du * h1[k] + w2Reg * step;
      }
    }
  }

  // First residual block backward (if v2 or v3)
  const dX = new Float32Array(dim);
  for (let j = 0; j < dim; j += 1) dX[j] = dH1[j]; // residual skip connection
  if (net.w1 && net.b1 && pre1) {
    for (let j = 0; j < dim; j += 1) {
      const u = pre1[j];
      const s = sigmoid(u);
      const dSiLU = s * (1 + u * (1 - s));
      const du = dH1[j] * dSiLU;
      const b1Reg = anchor?.b1 && ewc ? ewc * (net.b1[j] - anchor.b1[j]) : 0;
      net.b1[j] -= du + b1Reg * step;
      for (let k = 0; k < dim; k += 1) {
        const idx = k * dim + j;
        dX[k] += du * net.w1[idx];
        const w1Reg = anchor?.w1 && ewc ? ewc * (net.w1[idx] - anchor.w1[idx]) : 0;
        net.w1[idx] -= du * x[k] + w1Reg * step;
      }
    }
  }

  for (const piece of found) {
    const off = piece * dim;
    for (let k = 0; k < dim; k += 1) {
      const eReg = anchor && ewc ? ewc * (net.about[off + k] - anchor.about[off + k]) : 0;
      net.about[off + k] -= dX[k] * scale + eReg * step;
    }
  }
}

const maxAbsScale = (arr) => (arr.reduce((a, b) => Math.max(a, Math.abs(b)), 0) || 1) / 127;

/** Packs UnderstandNet v3 (or v2) into a compact quantized binary buffer (~0.8 MB for v3). */
export function pack(net) {
  const dim = net.size || SIZE;
  const n = KINDS.length;
  const buckets = net.about.length / dim;
  const aboutScale = maxAbsScale(net.about);

  if (net.version === 3 || (net.w2 && net.b2 && net.proto)) {
    const w1Scale = maxAbsScale(net.w1);
    const w2Scale = maxAbsScale(net.w2);
    const header = Buffer.alloc(16);
    header.writeUInt32LE(MAGIC3, 0);
    header.writeUInt32LE(buckets, 4);
    header.writeUInt32LE(dim, 8);
    header.writeUInt32LE(n, 12);
    const a = [
      aboutScale,
      w1Scale,
      w2Scale,
      1,
      net.temperature > 0.15 ? net.temperature : 1,
      ...net.b1,
      ...net.b2,
      ...net.out,
      ...net.bias,
      ...net.proto,
    ];
    const floats = Float32Array.from(a);
    const w1Bytes = Int8Array.from(net.w1, (v) => Math.max(-127, Math.min(127, Math.round(v / w1Scale))));
    const w2Bytes = Int8Array.from(net.w2, (v) => Math.max(-127, Math.min(127, Math.round(v / w2Scale))));
    const aboutBytes = Int8Array.from(net.about, (v) => Math.max(-127, Math.min(127, Math.round(v / aboutScale))));
    return Buffer.concat([
      header,
      Buffer.from(floats.buffer),
      Buffer.from(w1Bytes.buffer),
      Buffer.from(w2Bytes.buffer),
      Buffer.from(aboutBytes.buffer),
    ]);
  }

  const w1Scale = maxAbsScale(net.w1);
  const header = Buffer.alloc(16);
  header.writeUInt32LE(MAGIC2, 0);
  header.writeUInt32LE(buckets, 4);
  header.writeUInt32LE(dim, 8);
  header.writeUInt32LE(n, 12);
  const floats = Float32Array.from([aboutScale, w1Scale, ...net.b1, ...net.out, ...net.bias]);
  const w1Bytes = Int8Array.from(net.w1, (v) => Math.max(-127, Math.min(127, Math.round(v / w1Scale))));
  const aboutBytes = Int8Array.from(net.about, (v) => Math.max(-127, Math.min(127, Math.round(v / aboutScale))));
  return Buffer.concat([
    header,
    Buffer.from(floats.buffer),
    Buffer.from(w1Bytes.buffer),
    Buffer.from(aboutBytes.buffer),
  ]);
}

/** Unpacks v3 ('BBN3'), v2 ('BBN2' Residual MLP) or legacy v1 (24-dim linear) understand.bin cleanly. */
export function unpack(file) {
  const buf = Buffer.isBuffer(file) ? file : Buffer.from(file);
  if (buf.length >= 16) {
    const magic = buf.readUInt32LE(0);
    if (magic === MAGIC3) {
      const buckets = buf.readUInt32LE(4);
      const dim = buf.readUInt32LE(8);
      const n = buf.readUInt32LE(12);
      const floatCount = 5 + 2 * dim + 2 * dim * n + n;
      const fStart = 16;
      const fEnd = fStart + floatCount * 4;
      const fArr = new Float32Array(buf.buffer.slice(buf.byteOffset + fStart, buf.byteOffset + fEnd));
      let p = 0;
      const aboutScale = fArr[p++];
      const w1Scale = fArr[p++];
      const w2Scale = fArr[p++];
      const protoScale = fArr[p++];
      const temperature = fArr[p++];
      const b1 = fArr.slice(p, (p += dim));
      const b2 = fArr.slice(p, (p += dim));
      const rawOut = fArr.slice(p, (p += dim * n));
      const rawBias = fArr.slice(p, (p += n));
      const rawProto = Float32Array.from(fArr.slice(p, (p += n * dim)), (v) => v * protoScale);
      const targetN = KINDS.length;
      let out = rawOut;
      let bias = rawBias;
      let proto = rawProto;
      if (n !== targetN) {
        const keep = Math.min(n, targetN);
        out = new Float32Array(dim * targetN);
        for (let j = 0; j < dim; j += 1) {
          for (let c = 0; c < keep; c += 1) out[j * targetN + c] = rawOut[j * n + c];
        }
        bias = new Float32Array(targetN);
        for (let c = 0; c < keep; c += 1) bias[c] = rawBias[c];
        proto = new Float32Array(targetN * dim);
        for (let c = 0; c < keep; c += 1) {
          for (let k = 0; k < dim; k += 1) proto[c * dim + k] = rawProto[c * dim + k];
        }
      }
      const w1Start = fEnd;
      const w2Start = w1Start + dim * dim;
      const aboutStart = w2Start + dim * dim;
      const w1Raw = new Int8Array(buf.buffer, buf.byteOffset + w1Start, dim * dim);
      const w2Raw = new Int8Array(buf.buffer, buf.byteOffset + w2Start, dim * dim);
      const aboutRaw = new Int8Array(buf.buffer, buf.byteOffset + aboutStart, buckets * dim);
      return {
        version: 3,
        size: dim,
        w1: Float32Array.from(w1Raw, (b) => b * w1Scale),
        b1,
        w2: Float32Array.from(w2Raw, (b) => b * w2Scale),
        b2,
        about: Float32Array.from(aboutRaw, (b) => b * aboutScale),
        out,
        bias,
        proto,
        temperature,
      };
    }
    if (magic === MAGIC2) {
      const buckets = buf.readUInt32LE(4);
      const dim = buf.readUInt32LE(8);
      const n = buf.readUInt32LE(12);
      const floatCount = 2 + dim + dim * n + n;
      const fStart = 16;
      const fEnd = fStart + floatCount * 4;
      const fArr = new Float32Array(buf.buffer.slice(buf.byteOffset + fStart, buf.byteOffset + fEnd));
      const aboutScale = fArr[0];
      const w1Scale = fArr[1];
      let p = 2;
      const b1 = fArr.slice(p, (p += dim));
      const rawOut = fArr.slice(p, (p += dim * n));
      const rawBias = fArr.slice(p, (p += n));
      const targetN = KINDS.length;
      let out = rawOut;
      let bias = rawBias;
      if (n !== targetN) {
        const keep = Math.min(n, targetN);
        out = new Float32Array(dim * targetN);
        for (let j = 0; j < dim; j += 1) {
          for (let c = 0; c < keep; c += 1) out[j * targetN + c] = rawOut[j * n + c];
        }
        bias = new Float32Array(targetN);
        for (let c = 0; c < keep; c += 1) bias[c] = rawBias[c];
      }
      const w1End = fEnd + dim * dim;
      const w1Raw = new Int8Array(buf.buffer, buf.byteOffset + fEnd, dim * dim);
      const aboutRaw = new Int8Array(buf.buffer, buf.byteOffset + w1End, buckets * dim);
      return {
        version: 2,
        size: dim,
        w1: Float32Array.from(w1Raw, (b) => b * w1Scale),
        b1,
        w2: null,
        b2: null,
        about: Float32Array.from(aboutRaw, (b) => b * aboutScale),
        out,
        bias,
        proto: null,
        temperature: 1,
      };
    }
  }
  // Legacy v1 fallback (24-dim linear)
  const dim = 24;
  const floats = 1 + (dim + 1) * KINDS.length;
  const head = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + floats * 4));
  const bytes = new Int8Array(buf.buffer, buf.byteOffset + floats * 4, BUCKETS * dim);
  return {
    version: 1,
    size: dim,
    w1: null,
    b1: null,
    w2: null,
    b2: null,
    about: Float32Array.from(bytes, (b) => b * head[0]),
    out: head.slice(1, 1 + dim * KINDS.length),
    bias: head.slice(1 + dim * KINDS.length),
    proto: null,
    temperature: 1,
  };
}

let net;
let taughtCache = new Map();
const EMBED_CACHE_MAX = 1024;
let embedCache = new Map();

export function baseNet() {
  net ||= unpack(fs.readFileSync(new URL('./understand.bin', import.meta.url)));
  return net;
}

/** Reloads understand.bin from disk (used after offline retraining or tests). */
export function resetNetCache() {
  net = null;
  taughtCache = new Map();
  embedCache = new Map();
}

/** Clone a network for safe EWC-anchored per-user online adaptation without mutating base weights. */
export function cloneNet(source = baseNet()) {
  return {
    version: source.version,
    size: source.size,
    w1: source.w1 ? source.w1.slice() : null,
    b1: source.b1 ? source.b1.slice() : null,
    w2: source.w2 ? source.w2.slice() : null,
    b2: source.b2 ? source.b2.slice() : null,
    about: source.about.slice(),
    out: source.out.slice(),
    bias: source.bias.slice(),
    proto: source.proto ? source.proto.slice() : null,
    temperature: source.temperature || 1,
  };
}

function cacheKeyOf(orders) {
  let key = '';
  for (const o of orders) {
    if (!o?.text) continue;
    key += `${o.text}\u0001${o.kind || ''}\u0001${o.wrongKind || ''}\u0001${o.rating || ''}\u0002`;
    if (key.length > 6000) break;
  }
  return key;
}

/**
 * Online EWC-anchored adaptation from a user's verified orders (both positive successes AND
 * negative contrastive corrections). Preserves base knowledge while specializing to the user's vocabulary.
 * Results are cached by the order set so repeated understand() calls stay fast.
 */
const MAX_ONLINE_ORDERS = 48;

function taughtBy(orders) {
  // Prioritize explicit user feedback (rated or corrected orders) + newest unique orders so online EWC
  // adaptation stays responsive even with long histories.
  const prioritized = [];
  const seen = new Set();
  const pushOrder = (o) => {
    if (!o?.text || prioritized.length >= MAX_ONLINE_ORDERS) return;
    const sig = `${o.text.trim().toLowerCase()}\u0001${o.kind || ''}\u0001${o.wrongKind || ''}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    prioritized.push(o);
  };
  for (const o of orders) if (o?.rating || o?.wrongKind) pushOrder(o);
  for (const o of orders) pushOrder(o);

  const key = cacheKeyOf(prioritized);
  if (key && taughtCache.has(key)) return taughtCache.get(key);
  const base = baseNet();
  const own = cloneNet(base);
  const rows = [];
  for (const o of prioritized) {
    const found = pieces(o.text);
    const right = KINDS.indexOf(o.kind);
    if (right >= 0) rows.push({ found, right, negative: false, weight: o.rating === 1 ? 1.4 : 1.0 });
    if (o.wrongKind) {
      const wrong = KINDS.indexOf(o.wrongKind);
      if (wrong >= 0 && wrong !== right) rows.push({ found, right: wrong, negative: true, weight: 0.75 });
    }
  }
  const rounds = rows.length > 24 ? 3 : 5;
  for (let round = 0; round < rounds; round += 1) {
    const step = 0.085 * (1 - round * 0.12);
    for (const r of rows) {
      learnStep(own, r.found, r.right, step * r.weight, { anchor: base, ewc: 0.04, negative: r.negative });
    }
  }
  if (key) {
    if (taughtCache.size >= 16) taughtCache.delete(taughtCache.keys().next().value);
    taughtCache.set(key, own);
  }
  return own;
}

/**
 * Computes the L2-normalized 48-dimensional semantic embedding of any text (< 0.3 ms; cached hits < 0.01 ms).
 * Used for dense episodic memory retrieval, semantic rule deduplication, and prototype clustering.
 */
export function embed(text, customNet = null) {
  const clean = String(text || '').trim();
  if (!clean) return new Float32Array(baseNet().size || SIZE);
  const slice = clean.slice(0, 1200);
  if (!customNet) {
    const hit = embedCache.get(slice);
    if (hit) return hit;
    const vec = weigh(baseNet(), pieces(slice)).embedding;
    if (embedCache.size >= EMBED_CACHE_MAX) embedCache.delete(embedCache.keys().next().value);
    embedCache.set(slice, vec);
    return vec;
  }
  return weigh(customNet, pieces(slice)).embedding;
}

/** Cosine similarity between two equal-length Float32Array or numeric vectors. */
export function cosineSim(a, b) {
  if (!a?.length || !b?.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na * nb) + 1e-8);
}

function sharpenRuleScores(rules, power) {
  const vals = KINDS.map((k) => Math.max(0, rules.scores[k] || 0) ** power);
  let total = 0;
  for (const v of vals) total += v;
  return vals.map((v) => v / (total || 1));
}

function blendWithRules(neural, rules) {
  if (!rules?.active) return neural;
  let ni = 0;
  for (let i = 1; i < neural.length; i += 1) if (neural[i] > neural[ni]) ni = i;
  const agree = rules.top === KINDS[ni];
  const topCueCount = rules.topCueCount ?? (rules.cues?.filter((c) => c.kind === rules.top).length || 0);
  const sharp = Math.max(rules.score, rules.margin);
  const rawAlpha = Math.min(0.9, Math.max(0, ((sharp - 0.28) / 0.42) * 0.95));
  const alpha = topCueCount >= 2 || rules.strong ? rawAlpha : Math.min(0.55, rawAlpha);

  if (agree) {
    // Agreeing weak rules never dilute an already confident neural posterior.
    if (alpha < 0.02) return neural;
    const rt = rules.scores[KINDS[ni]] || 0;
    if (rt <= neural[ni]) return neural;
    const ruleSharp = sharpenRuleScores(rules, 1.6);
    let total = 0;
    const out = neural.map((p, i) => {
      const v = (1 - alpha) * p + alpha * ruleSharp[i];
      total += v;
      return v;
    });
    return out.map((v) => v / (total || 1));
  }

  // Only explicit structural constructions or multi-cue clusters may overrule the neural posterior.
  // A single ambiguous keyword (e.g. "music", "book", "google") must never hijack a confident prediction.
  const topNeural = neural[ni];
  if (rules.score < 0.5) return neural;
  if (!rules.strong) {
    if (topCueCount < 2) {
      if (topNeural >= 0.42 || rules.score < 0.85) return neural;
    } else {
      if (topNeural >= 0.78 || rules.score < 0.72) return neural;
    }
  }
  const a = rules.strong
    ? Math.min(0.9, 0.74 + (rules.score - 0.5) * 0.5)
    : Math.min(0.82, 0.58 + (rules.score - 0.5) * 0.5);
  const ruleSharp = sharpenRuleScores(rules, 2.2);
  let total = 0;
  const out = neural.map((p, i) => {
    const v = (1 - a) * p + a * ruleSharp[i];
    total += v;
    return v;
  });
  return out.map((v) => v / (total || 1));
}

/**
 * Full neural + rule intent posterior for an explicit network, without reading understand.bin.
 * Used by offline training/evolution to measure the exact runtime (rules-blended) behaviour.
 */
export function understandWith(text, activeNet) {
  if (!text?.trim() || text.length > LONGEST) return null;
  const fwd = weigh(activeNet, pieces(text));
  const rules = rulePosterior(text);
  const chances = blendWithRules(fwd.chances, rules);
  let bestIdx = 0;
  for (let i = 1; i < chances.length; i += 1) if (chances[i] > chances[bestIdx]) bestIdx = i;
  let ent = 0;
  for (const p of chances) if (p > 1e-12) ent -= p * Math.log(p);
  const candidates = KINDS.map((kind, i) => ({ kind, prob: chances[i] }))
    .sort((a, b) => b.prob - a.prob)
    .slice(0, 3);
  return {
    kind: KINDS[bestIdx],
    sure: chances[bestIdx],
    entropy: ent / Math.log(KINDS.length),
    chances,
    candidates,
    embedding: fwd.embedding,
    rules: rules.active
      ? { top: rules.top, score: rules.score, margin: rules.margin, cues: rules.cues.map((c) => c.name) }
      : null,
  };
}

/**
 * Full neural + rule intent posterior: { kind, sure, entropy, chances, candidates, embedding, rules }.
 * Returns null for empty text or very long documents (> 400 chars).
 */
export function understand(text, orders = []) {
  if (!text?.trim() || text.length > LONGEST) return null;
  const active = orders?.length ? taughtBy(orders) : baseNet();
  return understandWith(text, active);
}

/** Whether BolBhai can surely do this order without any account of the user. */
export function needsNoAccount(text) {
  const guess = understand(text);
  return guess?.sure >= 0.6 && ['build', 'talk', 'calc', 'remind', 'remember', 'weather', 'device'].includes(guess.kind);
}

// For each kind the tools that fit, best first, and what the AI is told. Without any of them there is nothing to tell.
const HINTS = {
  papers: [['find_papers', 'wants research papers: call `find_papers`']],
  file: [['find_file', 'wants a document from the web: call `find_file`']],
  play: [['play_video', 'wants to hear or watch something: call `play_video`']],
  song_id: [['identify_song', 'wants to identify a song from lyrics or a sung line: call `identify_song` first (never guess from memory), then offer/open the verified YouTube link']],
  weather: [['get_weather', 'wants current weather, forecast, rain, temperature, AQI or local time: call `get_weather` directly (never web-scrape weather or guess location)']],
  device: [
    ['device_control', 'wants to read or set something of their computer or phone itself (volume, brightness, Wi-Fi/Bluetooth, battery, or native diagnostics: setting="network" for connectivity type Wi-Fi/Ethernet/VPN, SSID, link speed, IP, gateway, DNS & latency; setting="system" for OS/CPU/RAM/GPU/drives/audio specs; setting="processes" for open windows & top RAM apps): call `device_control` directly, NOT Device Manager, Task Manager, or the mouse'],
  ],
  web: [['web_search', 'needs something from the live web: call `web_search`']],
  screen: [['desktop', 'wants an app opened or something done/identified on their computer screen or taskbar: use `desktop`, beginning with "open" (for named apps), "taskbar" (for taskbar icons), or "screenshot"/"find_ui"']],
  myfiles: [['files', 'is about files on their own computer: use `files`, beginning with "find" or "list" (for temp or junk files "clear_temp"), not the screen']],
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

/**
 * A line for the AI about what the user most likely wants, or ''. `can` says whether a tool would work right now, `guess`
 * is what the network says about this text after learning from the user's own orders.
 */
export function hintFor(text, can, guess = understand(text)) {
  if (!(guess?.sure >= 0.6)) return '';
  const hintOf = ({ kind, sure }) => sure >= 0.6 && HINTS[kind]?.find(([tool]) => !tool || can(tool));
  let hint = hintOf(guess);
  // Those orders do not decide that no tool is needed: perhaps the AI did not think of one.
  if (!hint?.[0]) hint = hintOf(understand(text));
  return hint ? `[A first guess, which can be wrong: this message ${hint[1]}.]` : '';
}
