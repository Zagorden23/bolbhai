import mongoose from 'mongoose';
import { isDbReady } from '../db.js';
import { Memory } from '../models/Memory.js';
import { UserCognition } from '../models/UserCognition.js';
import { keyWords } from './habits.js';
import { cosineSim, embed } from './understand.js';

/**
 * Bi-Hemispheric Neural Memory & Nervous System Architecture for BolBhai / Karjak.
 *
 * Models memory after human functional neuroanatomy:
 * - Left Hemisphere (Analytical / Symbolic / Procedural Cortex): exact rules, structured facts,
 *   technical constraints, code/commands, schedules — recalled with high lexical/symbolic precision.
 * - Right Hemisphere (Holistic / Associative / Episodic / Affective Cortex): preferences, style,
 *   life/project context, creative sensibilities — recalled via dense semantic resonance and gist.
 * - Bilateral Hubs: engrams combining explicit analytical constraints with holistic context/style.
 * - Corpus Callosum: weighted inter-hemispheric bridges propagating activation between Left and Right
 *   engrams so an analytical cue wakes up relevant preferences/context and vice-versa.
 * - Synaptic Connectome & Spreading Activation: 2-hop damped propagation over intra-hemispheric
 *   (`associative`, `causal`), inter-hemispheric (`callosal`), and `inhibitory` (contradiction) links.
 * - Neuromodulation & Plasticity: Amygdala arousal weighting, Ebbinghaus stability-modulated retention,
 *   Dopamine Long-Term Potentiation (LTP) + Hebbian co-firing wiring, and bounded Long-Term Depression (LTD).
 */

export const HEMISPHERES = ['left', 'right', 'bilateral'];
export const CORTICES = ['procedural', 'semantic', 'episodic', 'affective'];
export const SYNAPSE_KINDS = ['associative', 'callosal', 'causal', 'inhibitory'];

const DAY_MS = 86_400_000;
const MAX_SYNAPSES = 8;
const MAX_CALLOSAL_PER_NODE = 4;
const EMBED_DIM = 48;
const BM25_K1 = 1.2;
const BM25_B = 0.75;

// Warm per-user bi-hemispheric engram cache (active when DB is connected; invalidated on every write).
// Eliminates repeated Atlas fetches, regex re-classification, embedding recomputation, and O(N²) wiring.
const MEMORY_CACHE_TTL_MS = 3 * 60_000;
const MEMORY_CACHE_MAX = 200;
const memoryCache = new Map(); // userId -> { at, docs, engrams, avgLen }

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const sigmoid = (x) => 1 / (1 + Math.exp(-x));

function tokenizeFast(text) {
  return String(text || '').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
}

function buildTokenProfile(text) {
  const tokens = tokenizeFast(text);
  const tf = new Map();
  for (const tok of tokens) tf.set(tok, (tf.get(tok) || 0) + 1);
  return { tokens, tokenLen: tokens.length, tf };
}

function fastBm25(queryText, engrams, precomputedAvgLen = 0) {
  if (!engrams.length) return [];
  const qWords = keyWords(queryText);
  const terms = qWords.length ? qWords : [...new Set(tokenizeFast(queryText))];
  if (!terms.length) return engrams.map(() => 0);

  const N = engrams.length;
  let avgLen = precomputedAvgLen;
  if (!avgLen) {
    let totalLen = 0;
    for (const e of engrams) totalLen += e.tokenLen || 0;
    avgLen = totalLen / Math.max(1, N);
  }

  const df = new Map();
  for (const term of terms) {
    let c = 0;
    for (const e of engrams) if (e.tf?.has(term)) c += 1;
    df.set(term, c);
  }

  let max = 0;
  const raw = new Float64Array(N);
  for (let i = 0; i < N; i += 1) {
    const e = engrams[i];
    if (!e.tokenLen) continue;
    let score = 0;
    const lenNorm = BM25_K1 * (1 - BM25_B + BM25_B * (e.tokenLen / Math.max(1, avgLen)));
    for (const term of terms) {
      const f = e.tf.get(term) || 0;
      if (!f) continue;
      const n = df.get(term) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((f * (BM25_K1 + 1)) / (f + lenNorm));
    }
    raw[i] = score;
    if (score > max) max = score;
  }

  const out = new Array(N);
  if (max <= 1e-9) {
    out.fill(0);
    return out;
  }
  const inv = 1 / max;
  for (let i = 0; i < N; i += 1) out[i] = raw[i] * inv;
  return out;
}

const LEFT_CUES =
  /\b(always|never|must|only|exact|strict|rule|format|cite|citation|doi|ieee|springer|arxiv|pdf|csv|json|yaml|sql|html|css|code|script|api|cli|git|docker|python|node|react|algorithm|equation|math|formula|calculate|schedule|cron|24h|utc|timezone|deadline|step|command|shortcut|path|port|http|https|url|link|version|year|number|table|bullet|weather|forecast|aqi|control\s+panel|uninstall|volume|sound|brightness|mute|unmute|wifi|wi-fi|bluetooth|battery|dark\s*mode|device_control|verify|verified|hamesha|kabhi\s+mat|sob\s*somoy)\b|(?:সবসময়|কখনই\s*না|আবহাওয়া|কন্ট্রোল\s*প্যানেল|সাউন্ড|ভলিউম|ব্রাইটনেস|ব্যাটারি|हमेशा|मौसम|आवाज़|साउंड|ब्राइटनेस|बैटरी)|\d{4}|\.[a-z]{2,4}\b/gi;

const RIGHT_CUES =
  /\b(prefer|prefers|like|likes|love|hate|dislike|enjoy|taste|style|tone|aesthetic|visual|theme|color|colour|palette|design|creative|story|music|song|lyrics|singer|art|mood|feel|feeling|friendly|warm|concise|brief|short|detailed|casual|formal|goal|dream|passion|project|working\s+on|building|studying|living|live\s+in|from|city|home|family|hobby|routine|habit|pasand|bhalo|bhalobashi|gaan|bangla)\b|(?:পছন্দ|ভালোবাসি|গান|বাংলা|গল্প|কবিতা|पसंद|गाना|कहानी)/gi;

const CAUTION_CUES =
  /\b(never|don'?t|do\s+not|stop|avoid|wrong|broken|incorrect|without|exclude|no\s+longer|not\s+allowed|kabhi\s+mat|mat\s+karo|galat|bhul)\b/i;

const POSITIVE_CUES =
  /\b(prefer|prefers|love|like|likes|favorite|favourite|best|always\s+use|helpful|great|ideal|pasand|bhalo)\b/i;

const NEG_POLARITY = /\b(never|don'?t|do\s+not|stop|avoid|without|no\s+|exclude|omit|skip|not\s+use|kabhi\s+mat|mat\s+)\b/i;
const POS_POLARITY = /\b(always|must|use|include|prefer|give|keep|show|answer\s+in|write\s+in|hamesha|sob\s*somoy)\b/i;

const STYLE_ANTONYMS = [
  [/\b(concise|brief|short|terse|compact)\b/i, /\b(detailed|long|verbose|exhaustive|thorough)\b/i],
  [/\b(formal|professional|academic)\b/i, /\b(casual|informal|playful|slang)\b/i],
  [/\b(dark|black|cocoa|night)\b/i, /\b(light|white|bright|day)\b/i],
];

const LANG_DIRECTIVE = /\b(?:answer|reply|respond|write|speak|talk)\s+(?:only\s+)?in\s+([a-z]{3,16})\b/i;

function countMatches(re, text) {
  re.lastIndex = 0;
  let n = 0;
  while (re.exec(text)) {
    n += 1;
    if (n >= 6) break;
  }
  return n;
}

/**
 * Classifies a memory engram into its functional hemisphere, cortical system,
 * amygdala arousal level, and affective valence.
 */
export function classifyHemisphere(content, category = 'fact', { fromCorrection = false, explicitHemisphere = '' } = {}) {
  const text = String(content || '').trim();
  const cat = ['fact', 'preference', 'context', 'instruction'].includes(category) ? category : 'fact';

  const leftHits = countMatches(LEFT_CUES, text);
  const rightHits = countMatches(RIGHT_CUES, text);

  let leftScore = cat === 'instruction' ? 0.62 : cat === 'fact' ? 0.36 : cat === 'context' ? 0.16 : 0.12;
  let rightScore = cat === 'preference' ? 0.64 : cat === 'context' ? 0.50 : cat === 'fact' ? 0.22 : 0.14;

  leftScore = clamp(leftScore + leftHits * 0.14, 0, 1);
  rightScore = clamp(rightScore + rightHits * 0.14, 0, 1);

  let hemisphere;
  if (HEMISPHERES.includes(explicitHemisphere)) {
    hemisphere = explicitHemisphere;
  } else if (leftScore >= 0.46 && rightScore >= 0.46 && Math.abs(leftScore - rightScore) <= 0.24) {
    hemisphere = 'bilateral';
  } else {
    hemisphere = leftScore >= rightScore ? 'left' : 'right';
  }

  const cortex =
    cat === 'instruction'
      ? 'procedural'
      : cat === 'preference'
        ? 'affective'
        : cat === 'context'
          ? 'episodic'
          : 'semantic';

  const cautionary = fromCorrection || CAUTION_CUES.test(text);
  const positive = !cautionary && POSITIVE_CUES.test(text);
  const valence = cautionary ? -1 : positive ? 1 : 0;
  const arousal = fromCorrection
    ? 1.65
    : cat === 'instruction' && cautionary
      ? 1.5
      : cat === 'instruction' || cat === 'preference'
        ? 1.2
        : 1.0;

  return { hemisphere, cortex, valence, arousal, leftScore, rightScore };
}

/**
 * Computes normalized dense 48-dim engram vector via UnderstandNet v3.
 */
export function engramVector(content) {
  const vec = embed(String(content || ''));
  return Array.from(vec, (v) => Number(v.toFixed(5)));
}

/**
 * Thalamic sensory gating: maps incoming multi-sensory channels (verbal text, pragmatic
 * constraints, live screen context, mood, execution mode) into hemispheric drive and
 * Corpus Callosum cross-transfer gain.
 */
export function sensoryDrive(queryText, { interpretation = null, screenContext = null, mood = null, mode = 'agent' } = {}) {
  const text = String(queryText || '').trim();
  let left = 0.5;
  let right = 0.5;

  const leftHits = countMatches(LEFT_CUES, text);
  const rightHits = countMatches(RIGHT_CUES, text);
  left += leftHits * 0.05;
  right += rightHits * 0.05;

  if (mode === 'research' || mode === 'act') left += 0.08;
  if (mode === 'create' || mode === 'guide' || mode === 'chat') right += 0.08;

  const kind = interpretation?.kind || '';
  if (['papers', 'calc', 'file', 'myfiles', 'screen', 'device', 'remind', 'weather', 'account'].includes(kind)) left += 0.1;
  if (['build', 'play', 'song_id', 'talk'].includes(kind)) right += 0.1;

  const constraintCount =
    (interpretation?.count ? 1 : 0) +
    (interpretation?.years ? 1 : 0) +
    (interpretation?.sites?.length ? 1 : 0) +
    (interpretation?.format ? 1 : 0) +
    (interpretation?.exclusions?.length ? 1 : 0);
  if (constraintCount > 0) left += Math.min(0.14, constraintCount * 0.05);

  const moodLabel = mood?.tone || mood?.mood || '';
  if (screenContext) right += 0.08; // visuospatial right-hemisphere channel
  if (moodLabel && moodLabel !== 'neutral') right += 0.06; // limbic/affective channel

  const sum = left + right || 1;
  const leftDrive = clamp(left / sum, 0.3, 0.7);
  const rightDrive = Number((1 - leftDrive).toFixed(4));

  const multiIntent = Array.isArray(interpretation?.intents) && interpretation.intents.length >= 2;
  const isCorrection = interpretation?.reference?.type === 'correction';
  const crossModal = Boolean(
    (constraintCount > 0 && (rightHits > 0 || screenContext || mode === 'create')) ||
      (kind === 'device' && (rightHits > 0 || Boolean(screenContext))),
  );
  const callosalGain = clamp(0.32 + (multiIntent ? 0.1 : 0) + (isCorrection ? 0.12 : 0) + (crossModal ? 0.08 : 0), 0.25, 0.62);
  const affectiveGain = clamp(0.22 + (isCorrection ? 0.2 : 0) + (moodLabel && moodLabel !== 'neutral' ? 0.1 : 0), 0.18, 0.52);

  return {
    leftDrive: Number(leftDrive.toFixed(4)),
    rightDrive,
    callosalGain: Number(callosalGain.toFixed(4)),
    affectiveGain: Number(affectiveGain.toFixed(4)),
  };
}

function keywordOverlap(aWords, bWords, bWordSet = null) {
  if (!aWords.length || !bWords.length) return 0;
  const bSet = bWordSet || new Set(bWords);
  let shared = 0;
  for (const w of aWords) if (bSet.has(w)) shared += 1;
  return shared / Math.min(aWords.length, bWords.length);
}

/**
 * Detects whether two memories express contradictory rules or preferences about the same topic.
 */
export function isContradictory(aContent, bContent, sim = 0, kwOverlap = 0) {
  const a = String(aContent || '');
  const b = String(bContent || '');
  if (!a || !b) return false;

  const langA = LANG_DIRECTIVE.exec(a)?.[1]?.toLowerCase();
  const langB = LANG_DIRECTIVE.exec(b)?.[1]?.toLowerCase();
  if (langA && langB && langA !== langB) return true;

  for (const [re1, re2] of STYLE_ANTONYMS) {
    if ((re1.test(a) && re2.test(b)) || (re2.test(a) && re1.test(b))) {
      if (kwOverlap >= 0.15 || sim >= 0.45) return true;
    }
  }

  if (kwOverlap >= 0.34 || sim >= 0.68) {
    const aNeg = NEG_POLARITY.test(a);
    const bNeg = NEG_POLARITY.test(b);
    const aPos = POS_POLARITY.test(a);
    const bPos = POS_POLARITY.test(b);
    if ((aNeg && bPos && !bNeg) || (bNeg && aPos && !aNeg)) return true;
  }
  return false;
}

function memId(m) {
  return String(m?._id || m?.id || '');
}

function memTime(m) {
  const ts = m?.updatedAt || m?.createdAt;
  const t = ts ? new Date(ts).getTime() : 0;
  return Number.isFinite(t) ? t : 0;
}

/**
 * Hydrates raw or legacy memory docs into normalized cortical engram nodes without mutating inputs.
 * Skips redundant regex classification when cortical fields are already stored on the doc.
 */
export function hydrateEngrams(memories) {
  if (!Array.isArray(memories)) return [];
  return memories.map((m, idx) => {
    const id = memId(m) || `mem_${idx}`;
    const hasMeta =
      HEMISPHERES.includes(m.hemisphere) &&
      CORTICES.includes(m.cortex) &&
      Number.isFinite(Number(m.arousal)) &&
      Number.isFinite(Number(m.valence));
    const cls = hasMeta
      ? null
      : classifyHemisphere(m.content, m.category, {
          explicitHemisphere: HEMISPHERES.includes(m.hemisphere) ? m.hemisphere : '',
        });
    const content = String(m.content || '');
    const vec = Array.isArray(m.embedding) && m.embedding.length === EMBED_DIM ? m.embedding : embed(content);
    const words = keyWords(content);
    const wordSet = new Set(words);
    const { tokenLen, tf } = buildTokenProfile(content);
    return {
      id,
      raw: m,
      content,
      category: m.category || 'fact',
      hemisphere: hasMeta ? m.hemisphere : cls.hemisphere,
      cortex: hasMeta ? m.cortex : cls.cortex,
      vec,
      words,
      wordSet,
      tokenLen,
      tf,
      salience: Number.isFinite(Number(m.salience)) ? Number(m.salience) : 1.0,
      helpful: Number(m.helpful) || 0,
      stability: Math.max(3, Number(m.stability) || 21),
      arousal: hasMeta ? Number(m.arousal) : cls.arousal,
      valence: hasMeta ? Number(m.valence) : cls.valence,
      fires: Number(m.fires) || 0,
      updatedMs: memTime(m),
      lastUsedMs: m.lastStimulatedAt || m.lastUsedAt ? new Date(m.lastStimulatedAt || m.lastUsedAt).getTime() : memTime(m),
      synapses: Array.isArray(m.synapses)
        ? m.synapses
            .filter((s) => s?.targetId && String(s.targetId) !== id)
            .map((s) => ({
              targetId: String(s.targetId),
              weight: clamp(Number(s.weight) || 0.35, 0.05, 1.0),
              kind: SYNAPSE_KINDS.includes(s.kind) ? s.kind : 'associative',
              hemisphere: HEMISPHERES.includes(s.hemisphere) ? s.hemisphere : 'left',
              coFires: Number(s.coFires) || 0,
            }))
        : [],
    };
  });
}

function hydrateAndWirePool(docs) {
  const engrams = hydrateEngrams(docs);
  for (const node of engrams) {
    if (!node.synapses.length && engrams.length > 1) {
      node.synapses = buildSynapses(node, engrams);
    }
  }
  let totalLen = 0;
  for (const e of engrams) totalLen += e.tokenLen || 0;
  return { docs, engrams, avgLen: totalLen / Math.max(1, engrams.length) };
}

function setCachedPool(userId, docs) {
  const key = String(userId || '');
  if (!key) return null;
  const entry = { at: Date.now(), ...hydrateAndWirePool(docs) };
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  while (memoryCache.size > MEMORY_CACHE_MAX) memoryCache.delete(memoryCache.keys().next().value);
  return entry;
}

/** Clears cached memory connectome for one user (or all users when omitted). */
export function invalidateUserMemoryCache(userId = null) {
  if (userId == null) memoryCache.clear();
  else memoryCache.delete(String(userId));
}

/**
 * Loads a user's memories with pre-hydrated cortical engrams & BM25 profiles (< 0.01ms on warm hit).
 * Falls back cleanly to a single lean MongoDB query on cache miss (and bypasses cache when DB is mocked/off).
 */
export async function getCachedMemories(userId, { limit = 120 } = {}) {
  const key = String(userId || '');
  if (!key) return { docs: [], engrams: [], avgLen: 0 };
  if (isDbReady()) {
    const hit = memoryCache.get(key);
    if (hit && Date.now() - hit.at < MEMORY_CACHE_TTL_MS) return hit;
  }
  const docs = await Memory.find({ userId }).sort({ updatedAt: -1 }).limit(limit).lean();
  return isDbReady() ? setCachedPool(key, docs) : hydrateAndWirePool(docs);
}

/** Immediately reflects a created/edited memory in the warm cache so the very next turn/tool sees it in 0ms. */
export function upsertCachedMemory(userId, doc) {
  const key = String(userId || '');
  if (!key || !doc || !isDbReady()) return;
  const hit = memoryCache.get(key);
  if (!hit) return;
  const plain = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  const id = memId(plain);
  const nextDocs = [plain, ...hit.docs.filter((d) => memId(d) !== id)].slice(0, 120);
  setCachedPool(key, nextDocs);
}

/** Immediately removes a deleted memory from the warm cache. */
export function removeCachedMemory(userId, deletedId) {
  const key = String(userId || '');
  if (!key || !isDbReady()) return;
  const hit = memoryCache.get(key);
  if (!hit) return;
  const target = String(deletedId || '');
  const nextDocs = hit.docs
    .filter((d) => memId(d) !== target)
    .map((d) =>
      Array.isArray(d.synapses)
        ? { ...d, synapses: d.synapses.filter((s) => String(s?.targetId || '') !== target) }
        : d,
    );
  setCachedPool(key, nextDocs);
}

function crossesHemisphere(h1, h2) {
  return (h1 === 'left' && h2 === 'right') || (h1 === 'right' && h2 === 'left') || h1 === 'bilateral' || h2 === 'bilateral';
}

/**
 * Computes bounded top-K synaptic connections (`callosal`, `associative`, `inhibitory`, preserving `causal`)
 * from `target` to siblings in `pool`.
 */
export function buildSynapses(target, pool, { maxLinks = MAX_SYNAPSES } = {}) {
  const existingByTarget = new Map();
  for (const s of target.synapses || []) {
    if (s.kind === 'causal' || (s.kind === 'callosal' && (s.coFires || 0) > 0)) {
      existingByTarget.set(String(s.targetId), { ...s });
    }
  }

  const callosalCandidates = [];
  const intraCandidates = [];
  const inhibitoryCandidates = [];

  for (const other of pool) {
    if (!other || other.id === target.id) continue;
    const sim = Math.max(0, cosineSim(target.vec, other.vec));
    const kw = keywordOverlap(target.words, other.words, other.wordSet);
    const aff = 0.65 * sim + 0.35 * kw;

    if (
      (target.category === 'instruction' || target.category === 'preference') &&
      other.category === target.category &&
      isContradictory(target.content, other.content, sim, kw)
    ) {
      // Newer rule inhibits older contradicting rule.
      if (target.updatedMs >= other.updatedMs) {
        inhibitoryCandidates.push({
          targetId: other.id,
          weight: Number(clamp(0.5 + 0.4 * Math.max(sim, kw), 0.45, 0.95).toFixed(3)),
          kind: 'inhibitory',
          hemisphere: other.hemisphere,
          coFires: 0,
        });
      }
      continue;
    }

    const cross = crossesHemisphere(target.hemisphere, other.hemisphere);
    const prev = existingByTarget.get(other.id);
    if (cross && aff >= 0.28) {
      callosalCandidates.push({
        targetId: other.id,
        weight: Number(clamp(Math.max(aff, prev?.weight || 0), 0.15, 0.95).toFixed(3)),
        kind: 'callosal',
        hemisphere: other.hemisphere,
        coFires: prev?.coFires || 0,
      });
    } else if (!cross && aff >= 0.34) {
      intraCandidates.push({
        targetId: other.id,
        weight: Number(clamp(Math.max(aff, prev?.weight || 0), 0.15, 0.95).toFixed(3)),
        kind: prev?.kind === 'causal' ? 'causal' : 'associative',
        hemisphere: other.hemisphere,
        coFires: prev?.coFires || 0,
      });
    } else if (prev) {
      // Preserve Hebbian co-fired pathways even when raw textual similarity is low.
      if (prev.kind === 'callosal') callosalCandidates.push(prev);
      else intraCandidates.push(prev);
    }
  }

  callosalCandidates.sort((a, b) => b.weight - a.weight);
  intraCandidates.sort((a, b) => b.weight - a.weight);
  inhibitoryCandidates.sort((a, b) => b.weight - a.weight);

  const picked = [];
  const seen = new Set();
  const add = (list, cap) => {
    let added = 0;
    for (const s of list) {
      if (picked.length >= maxLinks || added >= cap) break;
      if (seen.has(s.targetId)) continue;
      seen.add(s.targetId);
      picked.push(s);
      added += 1;
    }
  };

  add(inhibitoryCandidates, 2);
  add(callosalCandidates, MAX_CALLOSAL_PER_NODE);
  add(intraCandidates, maxLinks);
  // Fill any remaining slots with additional callosal links if intra had fewer.
  add(callosalCandidates, maxLinks);
  return picked;
}

/**
 * Inherent Bi-Hemispheric Neural Stimulation & 2-Hop Spreading Activation Engine.
 *
 * 1. Sensory thalamic gating sets Left/Right hemispheric drive and Corpus Callosum gain.
 * 2. Each engram receives lateralized direct stimulation (Left = lexical/symbolic precision,
 *    Right = dense semantic/affective resonance, Bilateral = balanced fusion) weighted by
 *    Ebbinghaus stability retention and Amygdala arousal.
 * 3. Two damped spreading-activation hops propagate signals along intra-hemispheric synapses,
 *    Corpus Callosum bridges (cross-hemisphere), and inhibitory contradiction links.
 * 4. Prefrontal working-memory gate collapses near-duplicates and partitions active engrams
 *    into Left, Right, Bilateral, and fired Corpus Callosum bridges.
 */
export function stimulateMemoryNetwork(
  queryText,
  memories,
  { now = Date.now(), limit = 40, interpretation = null, screenContext = null, mood = null, mode = 'agent', prehydrated = null } = {},
) {
  const drive = sensoryDrive(queryText, { interpretation, screenContext, mood, mode });
  const hasPrehydrated = Array.isArray(prehydrated?.engrams);
  if (!hasPrehydrated && (!Array.isArray(memories) || !memories.length)) {
    return {
      ranked: [],
      left: [],
      right: [],
      bilateral: [],
      callosalBridges: [],
      stimulatedIds: [],
      drive,
      nodes: [],
    };
  }
  if (hasPrehydrated && !prehydrated.engrams.length) {
    return {
      ranked: [],
      left: [],
      right: [],
      bilateral: [],
      callosalBridges: [],
      stimulatedIds: [],
      drive,
      nodes: [],
    };
  }

  const engrams = hasPrehydrated ? prehydrated.engrams : hydrateEngrams(memories);
  const byId = new Map(engrams.map((e) => [e.id, e]));

  // Ensure legacy or newly created un-wired memories still have live connectome edges during stimulation.
  if (!hasPrehydrated) {
    for (const node of engrams) {
      if (!node.synapses.length && engrams.length > 1) {
        node.synapses = buildSynapses(node, engrams);
      }
    }
  }

  const cleanQuery = String(queryText || '').trim();
  const qVec = cleanQuery ? embed(cleanQuery) : null;
  const qKeywords = cleanQuery ? keyWords(cleanQuery) : [];
  const bm25 = cleanQuery ? fastBm25(cleanQuery, engrams, prehydrated?.avgLen || 0) : engrams.map(() => 0);

  // Step 1: Direct thalamic sensory stimulation a^(0) + spontaneous entity/keyword resonance
  const baseAct = new Map();
  const directMetrics = new Map();
  for (let i = 0; i < engrams.length; i += 1) {
    const e = engrams[i];
    const sem = qVec ? Math.max(0, cosineSim(qVec, e.vec)) : 0;
    const lex = bm25[i] || 0;
    let entityHit = 0;
    if (qKeywords.length && e.wordSet?.size) {
      let matched = 0;
      for (const w of qKeywords) if (e.wordSet.has(w)) matched += 1;
      if (matched > 0) entityHit = Math.min(1, matched / Math.min(3, qKeywords.length));
    }
    const ageDays = e.lastUsedMs ? Math.max(0, (now - e.lastUsedMs) / DAY_MS) : 0;
    const retention = Math.exp(-ageDays / e.stability);
    const amygdala = sigmoid((e.salience - 1) + Math.min(2, e.helpful * 0.25) + (e.arousal - 1) * 0.45);

    let sensory;
    if (e.hemisphere === 'left') {
      sensory = (0.50 * lex + 0.36 * sem + 0.14 * retention) * (0.76 + 0.48 * drive.leftDrive);
    } else if (e.hemisphere === 'right') {
      sensory = (0.56 * sem + 0.24 * lex + 0.20 * retention) * (0.76 + 0.48 * drive.rightDrive);
    } else {
      sensory = (0.45 * sem + 0.40 * lex + 0.15 * retention) * 1.04;
    }

    // Direct entity/keyword hits spontaneously fire regardless of hemisphere so specific names, paths,
    // cities, projects, and explicit user facts immediately activate and trigger Corpus Callosum spread.
    const spontaneousBoost = entityHit > 0 ? 0.26 * entityHit : 0;
    const ruleBias = e.category === 'instruction' ? (e.valence < 0 ? 0.2 : 0.16) : 0;
    const a0 = Math.max(0, sensory + spontaneousBoost + drive.affectiveGain * 0.36 * amygdala + ruleBias);
    baseAct.set(e.id, a0);
    directMetrics.set(e.id, { sem, lex, entityHit, retention, amygdala, a0 });
  }

  // Step 2: 2-hop damped spreading activation across intra-hemispheric, callosal & inhibitory synapses
  let act = new Map(baseAct);
  const bridgeMap = new Map();
  const inhibited = new Set();

  for (let hop = 0; hop < 2; hop += 1) {
    const incoming = new Map();
    const hopDecay = hop === 0 ? 1.0 : 0.55;

    for (const src of engrams) {
      const aSrc = act.get(src.id) || 0;
      if (aSrc < 0.22) continue;

      for (const syn of src.synapses) {
        const dst = byId.get(syn.targetId);
        if (!dst) continue;

        let delta = 0;
        if (syn.kind === 'inhibitory') {
          delta = -0.68 * syn.weight * aSrc * hopDecay;
          const inhibitFloor = src.category === 'instruction' ? 0.22 : 0.35;
          if (aSrc >= inhibitFloor && syn.weight >= 0.45) inhibited.add(dst.id);
        } else if (syn.kind === 'callosal') {
          delta = drive.callosalGain * syn.weight * aSrc * hopDecay;
          if (delta >= 0.06) {
            const pairKey = [src.id, dst.id].sort().join('::');
            const prev = bridgeMap.get(pairKey);
            if (!prev || delta > prev.transfer) {
              bridgeMap.set(pairKey, {
                fromId: src.id,
                toId: dst.id,
                fromHemisphere: src.hemisphere,
                toHemisphere: dst.hemisphere,
                fromContent: src.content,
                toContent: dst.content,
                weight: syn.weight,
                transfer: Number(delta.toFixed(3)),
              });
            }
          }
        } else if (syn.kind === 'causal') {
          delta = 0.42 * syn.weight * aSrc * hopDecay;
        } else {
          delta = 0.30 * syn.weight * aSrc * hopDecay;
        }
        incoming.set(dst.id, (incoming.get(dst.id) || 0) + delta);
      }
    }

    const next = new Map();
    for (const e of engrams) {
      const prev = act.get(e.id) || 0;
      const net = incoming.get(e.id) || 0;
      const updated = net < 0 ? Math.max(0, prev + net) : Math.max(0, prev * 0.86 + (baseAct.get(e.id) || 0) * 0.14 + 0.42 * Math.tanh(net));
      next.set(e.id, updated);
    }
    act = next;
  }

  // Step 3: Lateral inhibition & working-memory selection
  const scored = engrams
    .map((e) => {
      const m = directMetrics.get(e.id);
      const activation = act.get(e.id) || 0;
      const spreadBoost = Math.max(0, activation - (m?.a0 || 0));
      return {
        node: e,
        activation,
        baseActivation: m?.a0 || 0,
        spreadBoost,
        inhibited: inhibited.has(e.id),
      };
    })
    .sort((a, b) => b.activation - a.activation);

  const kept = [];
  for (const item of scored) {
    if (kept.length >= limit) break;
    if (item.inhibited && item.activation < 0.25) continue;
    const dup = kept.some((prev) => prev.node.category === item.node.category && cosineSim(prev.node.vec, item.node.vec) >= 0.91);
    if (!dup) kept.push(item);
  }

  const ranked = kept.map((k) => k.node.raw);
  const left = kept.filter((k) => k.node.hemisphere === 'left').map((k) => k.node.raw);
  const right = kept.filter((k) => k.node.hemisphere === 'right').map((k) => k.node.raw);
  const bilateral = kept.filter((k) => k.node.hemisphere === 'bilateral').map((k) => k.node.raw);

  const callosalBridges = [...bridgeMap.values()]
    .filter((b) => kept.some((k) => k.node.id === b.fromId) && kept.some((k) => k.node.id === b.toId))
    .sort((a, b) => b.transfer - a.transfer)
    .slice(0, 4);

  const stimulatedIds = kept
    .filter((k) => k.activation >= 0.28 && mongoose.isValidObjectId(k.node.id))
    .slice(0, 8)
    .map((k) => k.node.id);

  const nodes = scored.map((s) => ({
    id: s.node.id,
    hemisphere: s.node.hemisphere,
    cortex: s.node.cortex,
    activation: Number(s.activation.toFixed(3)),
    baseActivation: Number(s.baseActivation.toFixed(3)),
    spreadBoost: Number(s.spreadBoost.toFixed(3)),
    inhibited: s.inhibited,
  }));

  return { ranked, left, right, bilateral, callosalBridges, stimulatedIds, drive, nodes };
}

/**
 * Formats stimulated bi-hemispheric working memory into crisp prompt sections:
 * Spontaneously fired task engrams, Left analytical rules/facts, Right holistic preferences/context,
 * and active Corpus Callosum bridges.
 */
export function formatBrainMemoryPrompt(network) {
  if (!network?.ranked?.length) return '';
  const fmt = (items) =>
    items.map((m) => `- ${m.category === 'instruction' ? '' : `[${m.category}] `}${m.content} (id: ${m._id || m.id})`).join('\n');

  const nodeById = new Map((network.nodes || []).map((n) => [n.id, n]));
  const rules = network.ranked.filter((m) => m.category === 'instruction');
  const nonRules = network.ranked.filter((m) => m.category !== 'instruction');
  const hot = nonRules
    .filter((m) => {
      const n = nodeById.get(memId(m));
      return n && !n.inhibited && (n.activation >= 0.62 || n.spreadBoost >= 0.08);
    })
    .slice(0, 6);
  const leftFacts = nonRules.filter((m) => (m.hemisphere || classifyHemisphere(m.content, m.category).hemisphere) !== 'right');
  const rightCtx = nonRules.filter((m) => (m.hemisphere || classifyHemisphere(m.content, m.category).hemisphere) === 'right');

  const sections = [];
  if (hot.length) {
    sections.push(
      '## Spontaneous Recall — Directly relevant memories for this request (apply immediately without extra lookups)',
      fmt(hot),
    );
  }
  if (rules.length) {
    if (sections.length) sections.push('');
    sections.push(
      '## Left Hemisphere — Rules taught by this user (follow strictly; where two rules disagree, the newer one wins)',
      fmt(rules),
    );
  }
  if (leftFacts.length) {
    if (sections.length) sections.push('');
    sections.push('## Left Hemisphere — Analytical facts & structured context', fmt(leftFacts));
  }
  if (rightCtx.length) {
    if (sections.length) sections.push('');
    sections.push('## Right Hemisphere — Preferences, style & holistic context', fmt(rightCtx));
  }
  if (network.callosalBridges?.length) {
    const bridges = network.callosalBridges
      .slice(0, 3)
      .map(
        (b) =>
          `- ${b.fromHemisphere.toUpperCase()} "${b.fromContent.slice(0, 80)}" ↔ ${b.toHemisphere.toUpperCase()} "${b.toContent.slice(0, 80)}"`,
      )
      .join('\n');
    sections.push('', '## Corpus Callosum — Active cross-hemispheric links (combine both sides when relevant)', bridges);
  }
  return sections.join('\n').trim();
}

/**
 * Pure neuromodulatory plasticity update (Dopamine LTP + Hebbian co-firing wiring, or Noradrenaline LTD).
 * Returns updates per memory ID without performing I/O so it is directly testable.
 */
export function computePlasticityUpdates(memories, stimulatedIds, { outcome = 'positive', explicitRating = false, now = Date.now() } = {}) {
  const idSet = new Set((stimulatedIds || []).map(String));
  if (!idSet.size || !Array.isArray(memories) || !memories.length) return [];

  const engrams = hydrateEngrams(memories);
  const fired = engrams.filter((e) => idSet.has(e.id));
  if (!fired.length) return [];

  const nowDate = new Date(now);
  const coFireGroup = fired.slice(0, 4);
  const updates = [];

  for (const e of fired) {
    const nextSynapses = e.synapses.map((s) => ({ ...s }));
    let stability = e.stability;
    let salience = e.salience;
    let helpful = e.helpful;
    let activation = Number.isFinite(Number(e.raw?.activation)) ? Number(e.raw.activation) : 0.5;
    let fires = e.fires + 1;

    if (outcome === 'positive') {
      // Dopamine Long-Term Potentiation (LTP)
      stability = clamp(stability * 1.15 + 1.5, 3, 365);
      salience = clamp(salience + (explicitRating ? 0.14 : 0.04), 0.2, 3.0);
      if (explicitRating) helpful += 1;
      activation = clamp(activation + 0.14, 0.1, 2.0);

      // Hebbian co-activation wiring: neurons that fire together wire together (including across Corpus Callosum)
      if (coFireGroup.some((c) => c.id === e.id)) {
        for (const partner of coFireGroup) {
          if (partner.id === e.id) continue;
          const cross = crossesHemisphere(e.hemisphere, partner.hemisphere);
          const linkKind = cross ? 'callosal' : 'causal';
          const existing = nextSynapses.find((s) => s.targetId === partner.id);
          if (existing) {
            if (existing.kind !== 'inhibitory') {
              const rate = cross ? 0.14 : 0.11;
              existing.weight = Number(clamp(existing.weight + rate * (1 - existing.weight), 0.05, 1.0).toFixed(3));
              existing.coFires = (existing.coFires || 0) + 1;
              if (cross) existing.kind = 'callosal';
              else if (existing.kind === 'associative') existing.kind = 'causal';
            }
          } else {
            nextSynapses.push({
              targetId: partner.id,
              weight: cross ? 0.36 : 0.34,
              kind: linkKind,
              hemisphere: partner.hemisphere,
              coFires: 1,
            });
          }
        }
      }
    } else if (outcome === 'negative') {
      // Noradrenaline / Cortisol bounded Long-Term Depression (LTD) — dampens gain, never deletes
      salience = clamp(salience - (explicitRating ? 0.14 : 0.05), 0.25, 3.0);
      stability = clamp(stability * 0.94, 3, 365);
      activation = clamp(activation * 0.82, 0.1, 2.0);
    }

    nextSynapses.sort((a, b) => b.weight - a.weight);
    updates.push({
      id: e.id,
      hemisphere: e.hemisphere,
      cortex: e.cortex,
      embedding: Array.from(e.vec, (v) => Number(v.toFixed(5))),
      stability: Number(stability.toFixed(2)),
      salience: Number(salience.toFixed(3)),
      helpful,
      activation: Number(activation.toFixed(3)),
      fires,
      lastStimulatedAt: nowDate,
      lastUsedAt: nowDate,
      synapses: nextSynapses.slice(0, MAX_SYNAPSES),
    });
  }
  return updates;
}

/**
 * Prepares cortical metadata fields for a new/updated memory document before DB save.
 * When `userId` has a warm memory cache, also pre-computes outgoing synapses in < 1ms so
 * Memory.create persists a live-wired engram in a single DB round-trip.
 */
export function prepareEngramFields(content, category = 'fact', opts = {}) {
  const cls = classifyHemisphere(content, category, opts);
  const fields = {
    hemisphere: cls.hemisphere,
    cortex: cls.cortex,
    embedding: engramVector(content),
    arousal: cls.arousal,
    valence: cls.valence,
  };
  const key = opts.userId ? String(opts.userId) : '';
  const hit = key && isDbReady() ? memoryCache.get(key) : null;
  if (hit?.engrams?.length) {
    const draftId = opts.existingId ? String(opts.existingId) : '__draft__';
    const [draft] = hydrateEngrams([
      {
        _id: draftId,
        content,
        category,
        ...fields,
        updatedAt: new Date(),
      },
    ]);
    const synapses = buildSynapses(draft, hit.engrams);
    fields.synapses = synapses
      .filter((s) => mongoose.isValidObjectId(s.targetId))
      .map((s) => ({ ...s, targetId: new mongoose.Types.ObjectId(s.targetId) }));
  }
  return fields;
}

/**
 * Wires a newly created or edited Memory document into the user's bi-hemispheric connectome
 * (both outgoing and reciprocal synapses, including Corpus Callosum bridges & inhibitory rules).
 * Updates the warm in-memory cache immediately so subsequent calls see the new engram in 0ms.
 * Best-effort: safe no-op when DB is unavailable or during mocked unit tests.
 */
export async function wireMemoryDoc(userId, doc, { background = false } = {}) {
  if (!userId || !doc?._id || !isDbReady() || !mongoose.isValidObjectId(doc._id)) return null;
  upsertCachedMemory(userId, doc);
  const run = async () => {
    try {
      const pool = await getCachedMemories(userId);
      const engrams = pool.engrams;
      if (!engrams.length) return null;
      const target = engrams.find((e) => e.id === String(doc._id));
      if (!target) return null;

      const synapses = buildSynapses(target, engrams);
      const ops = [
        {
          updateOne: {
            filter: { _id: doc._id, userId },
            update: {
              $set: {
                hemisphere: target.hemisphere,
                cortex: target.cortex,
                embedding: Array.from(target.vec, (v) => Number(v.toFixed(5))),
                arousal: target.arousal,
                valence: target.valence,
                synapses: synapses
                  .filter((s) => mongoose.isValidObjectId(s.targetId))
                  .map((s) => ({ ...s, targetId: new mongoose.Types.ObjectId(s.targetId) })),
              },
            },
          },
        },
      ];

      // Reciprocal wiring for excitatory/callosal connections so spreading activation works bidirectionally.
      for (const s of synapses) {
        if (s.kind === 'inhibitory' || !mongoose.isValidObjectId(s.targetId)) continue;
        const peer = engrams.find((e) => e.id === s.targetId);
        if (!peer) continue;
        const merged = peer.synapses.filter((p) => p.targetId !== target.id);
        merged.push({
          targetId: target.id,
          weight: s.weight,
          kind: s.kind,
          hemisphere: target.hemisphere,
          coFires: s.coFires || 0,
        });
        merged.sort((a, b) => b.weight - a.weight);
        ops.push({
          updateOne: {
            filter: { _id: new mongoose.Types.ObjectId(peer.id), userId },
            update: {
              $set: {
                hemisphere: peer.hemisphere,
                cortex: peer.cortex,
                synapses: merged
                  .slice(0, MAX_SYNAPSES)
                  .filter((x) => mongoose.isValidObjectId(x.targetId))
                  .map((x) => ({ ...x, targetId: new mongoose.Types.ObjectId(x.targetId) })),
              },
            },
          },
        });
      }

      if (ops.length) await Memory.bulkWrite(ops, { ordered: false });
      invalidateUserMemoryCache(userId);
      return synapses;
    } catch {
      return null;
    }
  };
  if (background) {
    run().catch(() => {});
    return null;
  }
  return run();
}

/**
 * Removes dangling synaptic links pointing at a deleted memory engram.
 */
export async function pruneSynapsesTo(userId, deletedId) {
  removeCachedMemory(userId, deletedId);
  if (!userId || !deletedId || !isDbReady() || !mongoose.isValidObjectId(deletedId)) return;
  try {
    await Memory.updateMany(
      { userId },
      { $pull: { synapses: { targetId: new mongoose.Types.ObjectId(deletedId) } } },
    );
  } catch {
    /* best-effort cleanup */
  }
}

/**
 * Runs post-turn or post-feedback neuromodulatory reinforcement (Hebbian LTP/LTD + callosal
 * co-wiring + UserCognition neural counters). Fire-and-forget; never throws.
 */
export async function reinforceStimulatedMemories(
  userId,
  stimulatedIds,
  { outcome = 'positive', explicitRating = false, callosalTransfers = 0, drive = null } = {},
) {
  if (!userId || !isDbReady()) return;
  try {
    const validIds = (stimulatedIds || []).filter((id) => mongoose.isValidObjectId(id));
    let leftFires = 0;
    let rightFires = 0;
    let bilateralFires = 0;

    if (validIds.length) {
      const docs = await Memory.find({ userId, _id: { $in: validIds } }).lean();
      const updates = computePlasticityUpdates(docs, validIds, { outcome, explicitRating });
      const ops = updates.map((u) => {
        if (u.hemisphere === 'left') leftFires += 1;
        else if (u.hemisphere === 'right') rightFires += 1;
        else bilateralFires += 1;
        return {
          updateOne: {
            filter: { _id: new mongoose.Types.ObjectId(u.id), userId },
            update: {
              $set: {
                hemisphere: u.hemisphere,
                cortex: u.cortex,
                embedding: u.embedding,
                stability: u.stability,
                salience: u.salience,
                helpful: u.helpful,
                activation: u.activation,
                fires: u.fires,
                lastStimulatedAt: u.lastStimulatedAt,
                lastUsedAt: u.lastUsedAt,
                synapses: u.synapses
                  .filter((s) => mongoose.isValidObjectId(s.targetId))
                  .map((s) => ({ ...s, targetId: new mongoose.Types.ObjectId(s.targetId) })),
              },
            },
          },
        };
      });
      if (ops.length) {
        await Memory.bulkWrite(ops, { ordered: false });
        invalidateUserMemoryCache(userId);
      }
    }

    const inc = {
      'neural.totalStimulations': 1,
      'neural.callosalTransfers': Math.max(0, Number(callosalTransfers) || 0),
      'neural.leftFires': leftFires,
      'neural.rightFires': rightFires,
      'neural.bilateralFires': bilateralFires,
      ...(outcome === 'positive' ? { 'neural.ltpEvents': 1 } : { 'neural.ltdEvents': 1 }),
    };
    const set = drive
      ? { 'neural.lastLeftDrive': drive.leftDrive, 'neural.lastRightDrive': drive.rightDrive }
      : {};
    await UserCognition.updateOne(
      { userId },
      { $inc: inc, ...(Object.keys(set).length ? { $set: set } : {}) },
      { upsert: true },
    );
  } catch {
    /* neuromodulation is best-effort */
  }
}

/**
 * Builds the public bi-hemispheric connectome graph & stats for Library and Insights UI.
 */
export function buildBrainConnectome(memories, cogProfile = null, { prehydrated = null } = {}) {
  const engrams = Array.isArray(prehydrated?.engrams) ? prehydrated.engrams : hydrateEngrams(memories || []);
  if (!Array.isArray(prehydrated?.engrams)) {
    for (const e of engrams) {
      if (!e.synapses.length && engrams.length > 1) e.synapses = buildSynapses(e, engrams);
    }
  }

  let leftCount = 0;
  let rightCount = 0;
  let bilateralCount = 0;
  let totalStability = 0;
  const edgeMap = new Map();

  for (const e of engrams) {
    if (e.hemisphere === 'left') leftCount += 1;
    else if (e.hemisphere === 'right') rightCount += 1;
    else bilateralCount += 1;
    totalStability += e.stability;

    for (const s of e.synapses) {
      if (!engrams.some((x) => x.id === s.targetId)) continue;
      const key = s.kind === 'inhibitory' ? `${e.id}->${s.targetId}` : [e.id, s.targetId].sort().join('--');
      const prev = edgeMap.get(key);
      if (!prev || s.weight > prev.weight) {
        edgeMap.set(key, {
          source: e.id,
          target: s.targetId,
          kind: s.kind,
          weight: Number(s.weight.toFixed(2)),
          coFires: s.coFires || 0,
        });
      }
    }
  }

  const edges = [...edgeMap.values()].sort((a, b) => b.weight - a.weight).slice(0, 120);
  const callosalEdges = edges.filter((e) => e.kind === 'callosal').length;
  const inhibitoryEdges = edges.filter((e) => e.kind === 'inhibitory').length;
  const neural = cogProfile?.neural || {};

  return {
    nodes: engrams.map((e) => ({
      id: e.id,
      content: e.content,
      category: e.category,
      hemisphere: e.hemisphere,
      cortex: e.cortex,
      salience: Number(e.salience.toFixed(2)),
      stability: Math.round(e.stability),
      arousal: Number(e.arousal.toFixed(2)),
      valence: e.valence,
      fires: e.fires,
      synapseCount: e.synapses.length,
    })),
    edges,
    stats: {
      totalMemories: engrams.length,
      leftCount,
      rightCount,
      bilateralCount,
      totalSynapses: edges.length,
      callosalBridges: callosalEdges,
      inhibitoryLinks: inhibitoryEdges,
      avgStabilityDays: engrams.length ? Math.round(totalStability / engrams.length) : 21,
      totalStimulations: Number(neural.totalStimulations) || 0,
      callosalTransfers: Number(neural.callosalTransfers) || 0,
      ltpEvents: Number(neural.ltpEvents) || 0,
      ltdEvents: Number(neural.ltdEvents) || 0,
      leftFires: Number(neural.leftFires) || 0,
      rightFires: Number(neural.rightFires) || 0,
      bilateralFires: Number(neural.bilateralFires) || 0,
      lastLeftDrive: Number.isFinite(neural.lastLeftDrive) ? neural.lastLeftDrive : 0.5,
      lastRightDrive: Number.isFinite(neural.lastRightDrive) ? neural.lastRightDrive : 0.5,
    },
  };
}
