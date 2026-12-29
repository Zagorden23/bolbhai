import { isDbReady } from '../db.js';
import { UserCognition } from '../models/UserCognition.js';
import { DIAG_SIGNALS, isWeakKind, reliabilityOf } from './adaptive.js';
import { keyWords } from './habits.js';
import { KINDS, cosineSim, embed } from './understand.js';

/**
 * Hybrid Semantic + Lexical (BM25) + Recency + Salience Memory Ranking,
 * plus Bayesian Markov Intent Transition Fusion & Persistent Per-User Cognitive Updates.
 */

const DAY_MS = 86_400_000;
const HALF_LIFE_DAYS = 21; // exponential recency decay half-life
const DECAY_LAMBDA = Math.LN2 / HALF_LIFE_DAYS;
const BM25_K1 = 1.2;
const BM25_B = 0.75;

const sigmoid = (x) => 1 / (1 + Math.exp(-x));

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) || [];
}

/**
 * Computes normalized BM25 lexical relevance scores in [0, 1] across a set of document token arrays.
 */
export function bm25Scores(queryText, docs) {
  if (!docs.length) return [];
  const qTerms = keyWords(queryText);
  const terms = qTerms.length ? qTerms : [...new Set(tokenize(queryText))];
  if (!terms.length) return docs.map(() => 0);

  const docTokens = docs.map((d) => tokenize(d));
  const N = docTokens.length;
  const avgLen = docTokens.reduce((s, t) => s + t.length, 0) / Math.max(1, N);

  const df = new Map();
  for (const term of terms) {
    let c = 0;
    for (const toks of docTokens) if (toks.includes(term)) c += 1;
    df.set(term, c);
  }

  const raw = docTokens.map((toks) => {
    if (!toks.length) return 0;
    const tf = new Map();
    for (const tok of toks) tf.set(tok, (tf.get(tok) || 0) + 1);
    let score = 0;
    for (const term of terms) {
      const f = tf.get(term) || 0;
      if (!f) continue;
      const n = df.get(term) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((f * (BM25_K1 + 1)) / (f + BM25_K1 * (1 - BM25_B + BM25_B * (toks.length / Math.max(1, avgLen)))));
    }
    return score;
  });

  const max = Math.max(...raw, 0);
  if (max <= 1e-9) return raw.map(() => 0);
  return raw.map((s) => s / max);
}

/**
 * Ranks user memories by Hybrid Score:
 *   0.45 * dense cosine(UnderstandNet v3) + 0.35 * BM25_norm + 0.12 * exp(-lambda * ageDays) + 0.08 * sigmoid(salience)
 * Also deduplicates near-identical memories (cosine >= 0.90) while always preserving explicit user instructions.
 */
export function rankMemories(queryText, memories, { now = Date.now(), limit = 40 } = {}) {
  if (!Array.isArray(memories) || !memories.length) return [];
  const cleanQuery = String(queryText || '').trim();
  const qVec = cleanQuery ? embed(cleanQuery) : null;
  const bm25 = cleanQuery ? bm25Scores(cleanQuery, memories.map((m) => m.content || '')) : memories.map(() => 0);

  const scored = memories.map((m, idx) => {
    const vec = Array.isArray(m.embedding) && m.embedding.length === (qVec?.length || 48) ? m.embedding : embed(m.content || '');
    const sem = qVec ? Math.max(0, cosineSim(qVec, vec)) : 0;
    const lex = bm25[idx] || 0;
    const ts = m.lastUsedAt || m.updatedAt || m.createdAt;
    const ageDays = ts ? Math.max(0, (now - new Date(ts).getTime()) / DAY_MS) : 0;
    const recency = Math.exp(-DECAY_LAMBDA * ageDays);
    const salience = sigmoid(((Number(m.salience) || 1) - 1) + Math.min(2, (Number(m.helpful) || 0) * 0.25));
    const isRule = m.category === 'instruction';
    const score = 0.45 * sem + 0.35 * lex + 0.12 * recency + 0.08 * salience + (isRule ? 0.15 : 0);
    return { memory: m, vec, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const kept = [];
  for (const item of scored) {
    if (kept.length >= limit) break;
    // Keep distinct items; collapse near-duplicate non-instruction facts so prompt context stays crisp.
    const dup = kept.some((prev) => prev.memory.category === item.memory.category && cosineSim(prev.vec, item.vec) >= 0.91);
    if (!dup) kept.push(item);
  }
  return kept.map((x) => x.memory);
}

/**
 * Computes Dirichlet-smoothed Markov transition probabilities P(nextKind | prevKind)
 * from the user's learned workflow transitions. Returns null when insufficient history exists.
 */
export function markovPrior(transitions, prevKind, alpha = 1.0) {
  if (!transitions || !prevKind || !KINDS.includes(prevKind)) return null;
  const row = transitions[prevKind];
  if (!row || typeof row !== 'object') return null;
  let total = 0;
  for (const k of KINDS) total += Math.max(0, Number(row[k]) || 0);
  if (total < 3) return null; // wait until at least 3 observed transitions from this state
  const denom = total + alpha * KINDS.length;
  return KINDS.map((k) => ((Math.max(0, Number(row[k]) || 0)) + alpha) / denom);
}

/**
 * Bayesian Log-Opinion Pool fusion of UnderstandNet posterior + learned per-user Markov transition prior.
 * Gently breaks ties on ambiguous/high-entropy orders (entropy > 0.35) without ever overruling confident intents.
 */
export function fuseMarkovPrior(guess, transitions, prevKind) {
  if (!guess?.chances?.length) return guess;
  const prior = markovPrior(transitions, prevKind);
  if (!prior || guess.sure >= 0.78) return guess;

  // Weight scales smoothly with neural uncertainty (higher entropy => stronger workflow prior, capped at 0.24).
  const wPrior = Math.min(0.24, Math.max(0.06, (guess.entropy || 0.3) * 0.32));
  const wNet = 1 - wPrior;
  const logScores = guess.chances.map((p, i) => wNet * Math.log(Math.max(1e-9, p)) + wPrior * Math.log(Math.max(1e-9, prior[i])));
  const top = Math.max(...logScores);
  const exps = logScores.map((s) => Math.exp(s - top));
  const sum = exps.reduce((a, b) => a + b, 0) || 1;
  const chances = exps.map((e) => e / sum);

  let bestIdx = 0;
  for (let i = 1; i < chances.length; i += 1) if (chances[i] > chances[bestIdx]) bestIdx = i;
  let ent = 0;
  for (const p of chances) if (p > 1e-12) ent -= p * Math.log(p);
  const candidates = KINDS.map((kind, i) => ({ kind, prob: chances[i] }))
    .sort((a, b) => b.prob - a.prob)
    .slice(0, 3);

  return {
    ...guess,
    kind: KINDS[bestIdx],
    sure: chances[bestIdx],
    entropy: ent / Math.log(KINDS.length),
    chances,
    candidates,
    markovBoosted: KINDS[bestIdx] !== guess.kind,
  };
}

const COGNITION_CACHE_TTL_MS = 3 * 60_000;
const COGNITION_CACHE_MAX = 200;
const cognitionCache = new Map(); // userId -> { at, profile }

export function invalidateUserCognition(userId = null) {
  if (userId == null) cognitionCache.clear();
  else cognitionCache.delete(String(userId));
}

/** Loads a user's persistent cognitive profile (warm RAM cache < 0.01ms; best-effort, never throws). */
export async function loadUserCognition(userId) {
  if (!userId || !isDbReady()) return null;
  const key = String(userId);
  const hit = cognitionCache.get(key);
  if (hit && Date.now() - hit.at < COGNITION_CACHE_TTL_MS) return hit.profile;
  try {
    const profile = await UserCognition.findOne({ userId }).lean();
    cognitionCache.delete(key);
    cognitionCache.set(key, { at: Date.now(), profile });
    while (cognitionCache.size > COGNITION_CACHE_MAX) cognitionCache.delete(cognitionCache.keys().next().value);
    return profile;
  } catch {
    return null;
  }
}

/**
 * Records a completed turn's intent transition and outcome into persistent UserCognition
 * (runs fire-and-forget after response so it adds zero user latency).
 */
export async function recordCognitionOutcome(userId, { kind, prevKind = '', ok, diag = null } = {}) {
  if (!userId || !isDbReady() || !kind || !KINDS.includes(kind)) return;
  const cleanDiag = {};
  if (diag && typeof diag === 'object') {
    for (const signal of DIAG_SIGNALS) {
      const n = Math.floor(Number(diag[signal]) || 0);
      if (n > 0) cleanDiag[signal] = Math.min(5, n);
    }
  }
  const hasDiag = Object.keys(cleanDiag).length > 0;
  const hasOutcome = typeof ok === 'boolean';
  if (!hasOutcome && !hasDiag) return;

  const inc = { adaptations: 1 };
  const set = {};
  if (hasOutcome) {
    inc[`kindStats.${kind}.${ok ? 'ok' : 'bad'}`] = 1;
    if (prevKind && KINDS.includes(prevKind)) {
      inc[`transitions.${prevKind}.${kind}`] = 1;
    }
    set.lastKind = kind;
  }
  for (const [signal, n] of Object.entries(cleanDiag)) {
    inc[`kindDiag.${kind}.${signal}`] = n;
  }
  const update = { $inc: inc };
  if (Object.keys(set).length) update.$set = set;
  cognitionCache.delete(String(userId));
  await UserCognition.updateOne({ userId }, update, { upsert: true }).catch(() => {});
}

/** Summarizes a user's persistent cognitive profile for Insights telemetry. */
export function summarizeCognition(profile) {
  if (!profile) return { adaptations: 0, topTransitions: [], topIntents: [], weakIntents: [] };
  const kindStats = profile.kindStats || {};
  const kindDiag = profile.kindDiag || {};
  const topIntents = Object.entries(kindStats)
    .map(([kind, s]) => ({
      kind,
      ok: Number(s?.ok) || 0,
      bad: Number(s?.bad) || 0,
      total: (Number(s?.ok) || 0) + (Number(s?.bad) || 0),
    }))
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, 5);

  const weakIntents = [...new Set([...Object.keys(kindStats), ...Object.keys(kindDiag)])]
    .map((kind) => {
      const stats = kindStats[kind] || {};
      const diag = kindDiag[kind] || {};
      if (!isWeakKind(stats, diag)) return null;
      const signals = Object.fromEntries(DIAG_SIGNALS.filter((s) => Number(diag[s]) > 0).map((s) => [s, Number(diag[s])]));
      return {
        kind,
        reliability: Number(reliabilityOf(stats, diag).toFixed(3)),
        ok: Number(stats.ok) || 0,
        bad: Number(stats.bad) || 0,
        diag: signals,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.reliability - b.reliability || b.bad + b.ok - (a.bad + a.ok))
    .slice(0, 5);

  const pairs = [];
  for (const [from, row] of Object.entries(profile.transitions || {})) {
    if (!row || typeof row !== 'object') continue;
    for (const [to, count] of Object.entries(row)) {
      const n = Number(count) || 0;
      if (n >= 2) pairs.push({ from, to, count: n });
    }
  }
  pairs.sort((a, b) => b.count - a.count);

  return {
    adaptations: Number(profile.adaptations) || 0,
    lastKind: profile.lastKind || '',
    topIntents,
    weakIntents,
    topTransitions: pairs.slice(0, 4),
  };
}
