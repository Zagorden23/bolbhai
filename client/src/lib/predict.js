// Multilingual Interpolated Trigram + Bigram + Unigram Word Predictor.
// Combines the user's own recent vocabulary (strongly weighted, recency-decayed) with a compact
// pre-trained multilingual base corpus (English, Bengali বাংলা, Banglish, Hindi हिन्दी, Hinglish)
// plus script-coherent filtering and 1-edit typo fallback.

const WORD = /^[\p{L}\p{M}]+(?:['’\u200c\u200d-][\p{L}\p{M}]+)*$/u;

// Compact high-utility multilingual conversational & command prior (weighted lightly so user's own history always wins).
const BASE_PHRASES = [
  // English core + weather + music + PC
  'what is the weather today', 'what is the weather in my location', 'check the weather forecast',
  'identify this song from lyrics', 'which song is this', 'play this song on youtube', 'open youtube app',
  'open control panel and uninstall', 'find the app in control panel', 'uninstall this app from my pc',
  'find research papers on', 'download the pdf of', 'remind me tomorrow at', 'remember that I prefer',
  'explain this in simple words', 'summarize this article for me', 'create a dashboard for',
  // Bengali (বাংলা) core + weather + music + PC
  'আজকের আবহাওয়া কেমন আছে', 'আমার লোকেশনের আবহাওয়া বলো', 'আজ বৃষ্টি হবে কি', 'এখন তাপমাত্রা কত',
  'এই গানটার নাম কী', 'কোন গান এটা বলো', 'গানটা ইউটিউবে চালিয়ে দাও', 'একটা ভালো বাংলা গান চালাও',
  'অরিজিৎ সিং এর গান চালাও', 'রবীন্দ্রসঙ্গীত চালাও', 'অনুপম রায়ের গান শোনাও',
  'কন্ট্রোল প্যানেল খোলো', 'এই অ্যাপটা আনইনস্টল করো', 'আমার ল্যাপটপে ফাইলটা খুঁজে দাও',
  'আমাকে সহজ ভাষায় বোঝাও', 'একটা ছোট গল্প বলো', 'বাংলায় উত্তর দাও', 'মনে রেখো আমি বাংলায় কথা বলি',
  // Banglish (Romanized Bengali)
  'ajker abohawa kemon ache', 'amar location er weather bolo', 'aaj brishti hobe ki', 'ekhon temperature koto',
  'ei gaan tar naam ki', 'kon gaan eta bolo', 'gaan ta youtube e chaliye dao', 'ekta bhalo bangla gaan chalao',
  'control panel kholo', 'ei app ta uninstall koro', 'amar laptop e file ta khuje dao',
  'amake sohoj bhashay bojhao', 'banglay uttor dao', 'mone rekho ami kolkatay thaki',
  // Hindi (हिन्दी) & Hinglish
  'आज का मौसम कैसा है', 'मेरे लोकेशन का मौसम बताओ', 'आज बारिश होगी क्या',
  'यह कौन सा गाना है', 'इस गाने का नाम बताओ', 'गाना यूट्यूब पर चलाओ', 'कंट्रोल पैनल खोलो',
  'aaj ka mausam kaisa hai', 'mere location ka weather batao', 'ye kaunsa gaana hai',
  'is gaane ka naam batao', 'youtube par gaana chalao', 'control panel kholo aur uninstall karo',
];

/** Only plain words count. Anything with digits or symbols (links, codes, passwords) is never learned. */
function wordsOf(text) {
  return String(text || '')
    .split(/\s+/)
    .map((raw) => {
      const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
      return WORD.test(word) && word.length <= 28 ? word : null;
    });
}

function scriptOf(word) {
  if (/[\u0980-\u09FF]/.test(word)) return 'bn';
  if (/[\u0900-\u097F]/.test(word)) return 'hi';
  return 'latin';
}

function editDistanceAtMostOne(a, b) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  let j = 0;
  let diffs = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else {
      diffs += 1;
      if (diffs > 1) return false;
      if (la > lb) i += 1;
      else if (lb > la) j += 1;
      else {
        i += 1;
        j += 1;
      }
    }
  }
  return diffs + (la - i) + (lb - j) <= 1;
}

function ingest(model, text, weight, isBase = false) {
  let prev2 = '';
  let prev1 = '';
  for (const word of wordsOf(text)) {
    if (!word) {
      prev2 = '';
      prev1 = '';
      continue;
    }
    const key = word.toLowerCase();
    const targetCount = isBase ? model.baseCount : model.count;
    targetCount.set(key, (targetCount.get(key) || 0) + weight);
    if (isBase) model.baseTotal += weight;
    else model.total += weight;

    if (!isBase) {
      if (!model.shown.has(key) || word === key) model.shown.set(key, word); // keeps "India", but not "Make"
    } else if (!model.baseShown.has(key)) {
      model.baseShown.set(key, word);
    }

    if (prev1) {
      const nextMap = isBase ? model.baseNext : model.next;
      const after = nextMap.get(prev1) || new Map();
      after.set(key, (after.get(key) || 0) + weight);
      nextMap.set(prev1, after);
    }
    if (prev2 && prev1) {
      const biKey = `${prev2}\u0001${prev1}`;
      const triMap = isBase ? model.baseTri : model.tri;
      const after2 = triMap.get(biKey) || new Map();
      after2.set(key, (after2.get(key) || 0) + weight);
      triMap.set(biKey, after2);
    }
    prev2 = prev1;
    prev1 = key;
  }
}

let cachedBase = null;
function baseModel() {
  if (cachedBase) return cachedBase;
  const m = {
    count: new Map(),
    total: 0,
    next: new Map(),
    tri: new Map(),
    shown: new Map(),
    baseCount: new Map(),
    baseTotal: 0,
    baseNext: new Map(),
    baseTri: new Map(),
    baseShown: new Map(),
  };
  for (const phrase of BASE_PHRASES) ingest(m, phrase, 0.35, true);
  cachedBase = m;
  return m;
}

/**
 * Learns how often each word is used and which words follow 1- and 2-word contexts.
 * `texts` starts with the newest, and newer texts weigh more so suggestions follow what the user is busy with now.
 */
export function train(texts) {
  const base = baseModel();
  const model = {
    count: new Map(),
    total: 0,
    next: new Map(),
    tri: new Map(),
    shown: new Map(),
    baseCount: base.baseCount,
    baseTotal: base.baseTotal,
    baseNext: base.baseNext,
    baseTri: base.baseTri,
    baseShown: base.baseShown,
  };
  (Array.isArray(texts) ? texts : []).forEach((text, age) => {
    const weight = 1 + 2 / (1 + age / 10);
    ingest(model, text, weight, false);
  });
  return model;
}

/**
 * The most probable words for what is being typed: the rest of an unfinished word, or the word after a space.
 * Interpolates Trigram + Bigram + Unigram from the user's own history first, falling back smoothly to the
 * multilingual base language model (English, Bengali, Banglish, Hindi, Hinglish) when user history lacks context.
 */
export function predict(model, input, limit = 3) {
  if (!model) return [];
  const raw = String(input || '');
  if (!raw.trim() && !raw) return [];
  const parts = raw.toLowerCase().split(/\s+/);
  const typed = parts.pop() || '';
  const prev1 = parts.at(-1) || '';
  const prev2 = parts.at(-2) || '';
  const biKey = prev2 && prev1 ? `${prev2}\u0001${prev1}` : '';

  const userAfter2 = biKey ? model.tri?.get(biKey) : null;
  const userAfter1 = prev1 ? model.next?.get(prev1) : null;
  const baseAfter2 = biKey ? model.baseTri?.get(biKey) : null;
  const baseAfter1 = prev1 ? model.baseNext?.get(prev1) : null;

  const hasUserContext = Boolean((userAfter2 && userAfter2.size) || (userAfter1 && userAfter1.size));
  const hasBaseContext = Boolean((baseAfter2 && baseAfter2.size) || (baseAfter1 && baseAfter1.size));
  if (!typed && !hasUserContext && !hasBaseContext) return [];

  const targetScript = typed ? scriptOf(typed) : prev1 ? scriptOf(prev1) : 'latin';

  const sumMap = (m) => {
    if (!m) return 0;
    let s = 0;
    for (const v of m.values()) s += v;
    return s;
  };
  const seenU2 = sumMap(userAfter2);
  const seenU1 = sumMap(userAfter1);
  const seenB2 = sumMap(baseAfter2);
  const seenB1 = sumMap(baseAfter1);

  const scoreWord = (word) => {
    const pU2 = seenU2 ? (userAfter2.get(word) || 0) / seenU2 : 0;
    const pU1 = seenU1 ? (userAfter1.get(word) || 0) / seenU1 : 0;
    const pU0 = model.total ? (model.count.get(word) || 0) / model.total : 0;
    const userScore = seenU2 ? 0.55 * pU2 + 0.30 * pU1 + 0.15 * pU0 : 0.75 * pU1 + 0.25 * pU0;

    // Base multilingual prior is intentionally scaled down (0.18x) so any real user vocabulary always wins.
    const pB2 = seenB2 ? (baseAfter2.get(word) || 0) / seenB2 : 0;
    const pB1 = seenB1 ? (baseAfter1.get(word) || 0) / seenB1 : 0;
    const pB0 = model.baseTotal ? (model.baseCount.get(word) || 0) / model.baseTotal : 0;
    const baseScore = (seenB2 ? 0.55 * pB2 + 0.30 * pB1 + 0.15 * pB0 : 0.75 * pB1 + 0.25 * pB0) * 0.18;

    return userScore + baseScore;
  };

  // Candidate pool: prefer user vocabulary; include base multilingual prior only when user has fewer than `limit` matches.
  const collect = (pool, fuzzy = false) => {
    const out = [];
    for (const word of pool) {
      if (word === typed || word.length <= 1) continue;
      if (scriptOf(word) !== targetScript) continue;
      if (typed) {
        const match = fuzzy
          ? (word.length >= typed.length - 1 &&
              (editDistanceAtMostOne(typed, word) ||
                editDistanceAtMostOne(typed, word.slice(0, typed.length)) ||
                (word.length > typed.length && editDistanceAtMostOne(typed, word.slice(0, typed.length + 1)))))
          : word.startsWith(typed);
        if (!match) continue;
      }
      out.push([word, scoreWord(word)]);
    }
    return out;
  };

  const userPool = new Set(typed ? model.count.keys() : [...(userAfter2?.keys() || []), ...(userAfter1?.keys() || [])]);
  let hits = collect(userPool, false);

  // Add base multilingual suggestions when user pool didn't fill `limit` (e.g. cold start, new Bengali/Hindi phrase)
  if (hits.length < limit) {
    const basePool = new Set(typed ? (model.baseCount?.keys() || []) : [...(baseAfter2?.keys() || []), ...(baseAfter1?.keys() || [])]);
    for (const k of userPool) basePool.delete(k);
    const baseHits = collect(basePool, false);
    // Only include base hits on prefix typing when prefix is >= 2 chars (or has context) so tiny random prefixes don't spam.
    if (!typed || typed.length >= 3 || hasBaseContext || model.total === 0) {
      hits.push(...baseHits);
    }
  }

  // 1-edit typo fallback when typing >= 4 chars with zero exact matches (e.g., "wether" -> "weather", "abohwa" -> "abohawa")
  if (!hits.length && typed.length >= 4) {
    const allPool = new Set([...userPool, ...(model.baseCount?.keys() || [])]);
    hits = collect(allPool, true);
  }

  const seenOut = new Set();
  return hits
    .sort((a, b) => b[1] - a[1])
    .filter(([word]) => {
      if (seenOut.has(word)) return false;
      seenOut.add(word);
      return true;
    })
    .slice(0, limit)
    .map(([word]) => model.shown.get(word) || model.baseShown?.get(word) || word);
}

/** Puts the chosen word in place of the unfinished one. */
export function complete(input, word) {
  const typed = /\S*$/.exec(input)[0];
  const prefix = input.slice(0, input.length - typed.length);
  if (typed && word.toLowerCase().startsWith(typed.toLowerCase())) {
    return `${prefix}${typed}${word.slice(typed.length)} `;
  }
  const cased =
    typed && typed[0] === typed[0].toUpperCase() && typed[0] !== typed[0].toLowerCase()
      ? word[0].toUpperCase() + word.slice(1)
      : word;
  return `${prefix}${cased} `;
}
