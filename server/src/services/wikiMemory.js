import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { isDbReady } from '../db.js';
import { WikiKnowledge } from '../models/WikiKnowledge.js';
import { cleanString } from '../utils/validate.js';
import { safeFetch } from '../utils/web.js';
import { classifyHemisphere } from './brainMemory.js';
import { keyWords } from './habits.js';
import { cosineSim, embed, understand } from './understand.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const POOL_PATH = path.resolve(__dirname, '../data/wikiKnowledge.json');

const USER_AGENT = 'BolBhaiKnowledgeMemory/1.0 (https://github.com/Zagorden23/bolbhai; long-term encyclopedia memory)';
const LONG_TERM_STABILITY = 365;
const MAX_USER_WIKI = 500;
const USER_CACHE_TTL_MS = 5 * 60_000;
const USER_CACHE_MAX = 200;
const BM25_K1 = 1.2;
const BM25_B = 0.7;

// Ambiguous short acronyms that collide with everyday English words (e.g. "who is...", "un...", "os", "ai").
// Require uppercase or exact full-form match unless explicitly unambiguous.
const CASE_SENSITIVE_SHORT = new Set(['who', 'un', 'pi', 'ic', 'os', 'ev', 'ml', 'rl', 'ph', 'ai', 'us', 'it']);

// Queries that are clearly casual chat, desktop control, reminders, or local weather/time — never inject encyclopedia trivia spontaneously.
const NON_ENCYCLOPEDIC_RE =
  /^(?:hi|hey|hello|hola|namaste|nomoshkar|thanks|thank\s+you|thx|ok|okay|bye|good\s+(?:morning|afternoon|evening|night)|how\s+are\s+you|kemon\s+acho|kaise\s+ho)\b[!?. ]*$/i;

const OPERATIONAL_RE =
  /\b(?:increase|decrease|turn\s+(?:up|down|on|off)|mute|unmute|set\s+(?:the\s+)?(?:volume|sound|brightness)|volume|brightness|dark\s*mode|wi-?fi|bluetooth|battery|taskbar|click|double\s*click|scroll|screenshot|open\s+(?:the\s+)?(?:youtube|chrome|whatsapp|spotify|notepad|calculator|explorer|settings|control\s+panel)|uninstall|remind\s+me|set\s+(?:a\s+)?(?:timer|alarm|reminder)|current\s+weather|weather\s+(?:in|at|today|now|forecast)|what\s+time\s+is\s+it|local\s+time)\b/i;

const STOP_WORDS = new Set(
  'a an the and or of in on at to for with by from about into is are was were be been being what who where when why how which tell me explain define describe give know about does do did can could would should please bolbhai karjak wikipedia wiki long term memory remember learn'.split(
    ' ',
  ),
);

const normText = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

const stripParens = (title) => String(title || '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();

function tokenize(text) {
  return normText(text).match(/[\p{L}\p{M}\p{N}]+/gu) || [];
}

// What people say around the thing they ask about, in English, Hinglish, Banglish, Hindi and Bengali.
const ASKING_WORDS = new Set(
  tokenize(
    `you your me my can screen joke difference between happen happens come comes came out stand stands many much name named call called like work works start started begin end ended high long old make makes made meaning
    history first live lives near rise year every also use used find found
    kya kaise kaisa kyu kyun kyon kab kaun kahan kitna kitne kitni hai hain ho hota hoti hote hua hui tha thi the ka ki ke ko se me mein par aur batao bata samjhao samjha matlab karo karta karte karti kaam shuru
    keno kobe kothay koto kemon holo hoy hoyeche hoyechilo bolo bolun bojhao shomporke somporke sohoj bhashay er ta
    क्या कैसे क्यों कब कौन कहाँ कहां कितना कितने कितनी है हैं हो होता होती होते हुआ हुई हुए था थी थे का की के को से में पर और बताओ बताइए समझाओ मतलब काम करता करती करते शुरू खत्म
    কী কি কে কেন কবে কোথায় কোনটা কোন কত কেমন হয় হলো হয়েছে হয়েছিল সম্পর্কে বলো বলুন বোঝাও এর করে তৈরি`,
  ),
);

function contentTokens(text) {
  const all = tokenize(text).map((w) => (/^[a-z]{4,}s$/.test(w) && !/(ss|us|is)$/.test(w) ? w.slice(0, -1) : w)); // tigers and tiger
  const filtered = all.filter((w) => w.length >= 2 && !STOP_WORDS.has(w) && !ASKING_WORDS.has(w));
  return filtered.length ? filtered : all;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compilePhrase(phraseNorm, originalPhrase = '') {
  if (!phraseNorm || phraseNorm.length < 2) return null;
  const isAscii = /^[a-z0-9][a-z0-9 .\-']*$/i.test(phraseNorm);
  if (isAscii && phraseNorm.length <= 3 && CASE_SENSITIVE_SHORT.has(phraseNorm)) {
    const target = phraseNorm === 'ph' ? 'pH' : phraseNorm.toUpperCase();
    return {
      norm: phraseNorm,
      orig: originalPhrase,
      isShortSensitive: true,
      rawRe: new RegExp(`(?<![A-Za-z0-9])${escapeRe(target)}(?![A-Za-z0-9])`),
      re: null,
    };
  }
  if (isAscii) {
    return {
      norm: phraseNorm,
      orig: originalPhrase,
      isShortSensitive: false,
      rawRe: null,
      re: new RegExp(`(?<![a-z0-9])${escapeRe(phraseNorm)}(?![a-z0-9])`, 'i'),
    };
  }
  return { norm: phraseNorm, orig: originalPhrase, isShortSensitive: false, rawRe: null, re: null };
}

const PI_CONTEXT_RE = /\b(?:value\s+of\s+pi|pi\s+digits|number\s+pi|circle|circumference|irrational)\b/i;

function matchesCompiledPhrase(haystackNorm, haystackRaw, p) {
  if (p.isShortSensitive) {
    if (p.rawRe.test(haystackRaw)) return true;
    if (p.norm === 'pi' && PI_CONTEXT_RE.test(haystackRaw)) return true;
    if (p.orig === 'π' && haystackRaw.includes('π')) return true;
    return false;
  }
  if (p.re) return p.re.test(haystackNorm);
  return haystackNorm.includes(p.norm);
}

function buildEntry(raw, domainLabels, source = 'trained') {
  const title = String(raw.title || '').trim();
  const baseTitle = stripParens(title);
  const aliases = Array.isArray(raw.aliases) ? raw.aliases.filter(Boolean) : [];
  const description = String(raw.description || '').trim();
  const summary = String(raw.summary || '').trim();
  const titleNorm = normText(baseTitle);
  const fullTitleNorm = normText(title);

  const phraseSet = new Map(); // norm -> original
  if (titleNorm) phraseSet.set(titleNorm, baseTitle);
  if (fullTitleNorm && fullTitleNorm !== titleNorm) phraseSet.set(fullTitleNorm, title);
  for (const a of aliases) {
    const an = normText(a);
    if (an && !phraseSet.has(an)) phraseSet.set(an, a);
  }

  const titleToks = contentTokens(`${baseTitle} ${aliases.join(' ')}`);
  const bodyToks = contentTokens(`${description} ${summary}`);
  const tf = new Map();
  // Title and aliases get 3x field weight in BM25 so exact subject articles dominate passing mentions.
  for (const t of titleToks) tf.set(t, (tf.get(t) || 0) + 3);
  for (const t of bodyToks) tf.set(t, (tf.get(t) || 0) + 1);

  // Words of the rest of the introduction: they only help to find the article.
  for (const t of new Set(contentTokens(raw.more || ''))) if (!tf.has(t)) tf.set(t, 1);

  const vec =
    Array.isArray(raw.embedding) && raw.embedding.length === 48
      ? Float32Array.from(raw.embedding)
      : embed(`${title}. ${description}. ${aliases.join(' ')}. ${summary}`);

  return {
    id: String(raw.id || `wiki_${titleNorm.replace(/[^a-z0-9]+/g, '_')}`),
    slug: String(raw.slug || ''),
    pageId: Number(raw.pageId) || 0,
    title,
    baseTitle,
    titleNorm,
    domain: String(raw.domain || 'general'),
    domainLabel: domainLabels.get(raw.domain) || String(raw.domain || 'General Knowledge').replace(/_/g, ' '),
    description,
    summary,
    aliases,
    phrases: [...phraseSet.entries()].map(([pNorm, pOrig]) => compilePhrase(pNorm, pOrig)).filter(Boolean),
    url: String(raw.url || ''),
    lang: String(raw.lang || 'en'),
    revisionAt: String(raw.revisionAt || ''),
    hemisphere: raw.hemisphere || 'left',
    cortex: raw.cortex || 'semantic',
    stability: Math.max(30, Number(raw.stability) || LONG_TERM_STABILITY),
    fires: Number(raw.fires) || 0,
    embedding: vec,
    titleWordSet: new Set(titleToks),
    tf,
    tokenLen: titleToks.length * 3 + bodyToks.length,
    synapses: Array.isArray(raw.synapses) ? raw.synapses : [],
    source,
  };
}

let cachedBasePool = null;

/**
 * Loads and indexes the trained multi-domain Wikipedia Knowledge Pool into RAM once.
 * Subsequent calls return the warm in-memory index in ~0.001ms.
 */
export function getWikiPool({ reload = false } = {}) {
  if (cachedBasePool && !reload) return cachedBasePool;
  let data = null;
  try {
    if (fs.existsSync(POOL_PATH)) {
      data = JSON.parse(fs.readFileSync(POOL_PATH, 'utf8'));
    }
  } catch {
    data = null;
  }

  const domains = Array.isArray(data?.domains) ? data.domains : [];
  const domainLabels = new Map(domains.map((d) => [d.id, d.label]));
  const rawArticles = Array.isArray(data?.articles) ? data.articles : [];
  const articles = rawArticles.map((a) => buildEntry(a, domainLabels, 'trained'));
  const byId = new Map(articles.map((a) => [a.id, a]));

  // Inverted index for sub-millisecond BM25 candidate retrieval
  const postings = new Map(); // token -> Array<{ idx, tf }>
  let totalLen = 0;
  for (let idx = 0; idx < articles.length; idx += 1) {
    const a = articles[idx];
    totalLen += a.tokenLen;
    for (const [tok, count] of a.tf) {
      let list = postings.get(tok);
      if (!list) {
        list = [];
        postings.set(tok, list);
      }
      list.push({ idx, tf: count });
    }
  }

  const centroids = {};
  for (const [dom, vec] of Object.entries(data?.centroids || {})) {
    if (Array.isArray(vec) && vec.length === 48) centroids[dom] = Float32Array.from(vec);
  }

  cachedBasePool = {
    version: data?.version || 1,
    trainedAt: data?.trainedAt || '',
    sha256: data?.sha256 || '',
    stabilityDays: data?.stabilityDays || LONG_TERM_STABILITY,
    stats: data?.stats || {
      totalArticles: articles.length,
      totalDomains: domains.length,
      totalSynapses: 0,
      callosalBridges: 0,
      leftCount: 0,
      rightCount: 0,
      bilateralCount: 0,
    },
    domains,
    domainLabels,
    centroids,
    articles,
    byId,
    postings,
    avgLen: totalLen / Math.max(1, articles.length),
  };
  return cachedBasePool;
}

// Per-user warm RAM cache for dynamically learned long-term Wikipedia articles
const userWikiCache = new Map(); // userId -> { at, entries }

export function invalidateUserWikiCache(userId = null) {
  if (userId == null) userWikiCache.clear();
  else userWikiCache.delete(String(userId));
}

function setUserWikiCache(userId, entries) {
  const key = String(userId || '');
  if (!key) return [];
  userWikiCache.delete(key);
  userWikiCache.set(key, { at: Date.now(), entries });
  while (userWikiCache.size > USER_CACHE_MAX) userWikiCache.delete(userWikiCache.keys().next().value);
  return entries;
}

/**
 * Loads a user's dynamically learned long-term Wikipedia engrams (cached in RAM).
 * Fast no-op when DB is disconnected (offline tests / no user).
 */
export async function getUserWikiEntries(userId) {
  const key = String(userId || '');
  if (!key) return [];
  const hit = userWikiCache.get(key);
  if (hit && Date.now() - hit.at < USER_CACHE_TTL_MS) return hit.entries;
  if (!isDbReady() || !mongoose.isValidObjectId(key)) return hit?.entries || [];
  try {
    const docs = await WikiKnowledge.find({ userId: key }).sort({ updatedAt: -1 }).limit(MAX_USER_WIKI).lean();
    const { domainLabels } = getWikiPool();
    const entries = docs.map((d) =>
      buildEntry(
        {
          ...d,
          id: `user_wiki_${d.slug}`,
        },
        domainLabels,
        'learned',
      ),
    );
    return setUserWikiCache(key, entries);
  } catch {
    return hit?.entries || [];
  }
}

/** Synchronous peek into the warm user wiki cache (0ms, zero I/O). */
export function peekUserWikiEntries(userId) {
  const key = String(userId || '');
  if (!key) return [];
  return userWikiCache.get(key)?.entries || [];
}

function isNonEncyclopedicSpontaneous(text) {
  const raw = String(text || '').trim();
  if (raw.length < 3) return true;
  if (NON_ENCYCLOPEDIC_RE.test(raw)) return true;
  if (OPERATIONAL_RE.test(raw) && !/\b(?:explain|what\s+is|who\s+is|history\s+of|define|wikipedia|theory|law\s+of|how\s+does)\b/i.test(raw)) {
    return true;
  }
  return false;
}

const isOrder = (text) => {
  const guess = understand(text);
  return guess?.sure >= 0.6 && ORDERS.has(guess.kind);
};
const ASKS_RE = /^(?:who|what|when|where|why|how|which|explain|define|describe|tell\s+me\s+about)\b/i;

const ORDERS = new Set(['play', 'screen', 'myfiles', 'account', 'remind', 'remember', 'weather', 'song_id', 'device', 'other']);

/**
 * Sub-millisecond multi-domain long-term Wikipedia knowledge recall.
 *
 * Combines:
 * 1. Exact Unicode/multilingual title & alias phrase match
 * 2. Inverted-index BM25 (3x title/alias weighting)
 * 3. Title word coverage precision
 * 4. UnderstandNet v3 48-dim dense semantic cosine resonance + domain centroid alignment
 * 5. 1-hop associative & Corpus Callosum synaptic spreading activation
 */
export function recallWikiKnowledge(
  query,
  { limit = 3, domain = '', spontaneous = true, minScore = null, userId = null, extraEntries = null } = {},
) {
  const rawQuery = String(query || '').trim();
  if (!rawQuery) return [];
  if (spontaneous && isNonEncyclopedicSpontaneous(rawQuery)) return [];

  const pool = getWikiPool();
  const userEntries = Array.isArray(extraEntries) ? extraEntries : userId ? peekUserWikiEntries(userId) : [];
  const totalDocs = pool.articles.length + userEntries.length;
  if (!totalDocs) return [];

  const qNorm = normText(rawQuery);
  const qTokens = contentTokens(rawQuery);
  if (!qTokens.length || (spontaneous && qTokens.every((w) => STOP_WORDS.has(w) || ASKING_WORDS.has(w)))) return [];

  const domainFilter = domain ? String(domain).trim().toLowerCase() : '';
  const threshold = minScore ?? (!spontaneous ? 0.25 : isOrder(rawQuery) ? 0.85 : 0.45);

  // Step 1: Collect BM25 scores using the inverted index for base pool
  const bm25Raw = new Map(); // idx -> rawScore
  const N = Math.max(1, pool.articles.length);
  const avgLen = Math.max(1, pool.avgLen);
  const uniqQ = [...new Set(qTokens)];

  for (const tok of uniqQ) {
    const list = pool.postings.get(tok);
    if (!list?.length) continue;
    const df = list.length;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    for (let i = 0; i < list.length; i += 1) {
      const { idx, tf } = list[i];
      const doc = pool.articles[idx];
      if (domainFilter && doc.domain !== domainFilter) continue;
      const lenNorm = BM25_K1 * (1 - BM25_B + BM25_B * (doc.tokenLen / avgLen));
      const inc = idf * ((tf * (BM25_K1 + 1)) / (tf + lenNorm));
      bm25Raw.set(idx, (bm25Raw.get(idx) || 0) + inc);
    }
  }

  // Also check exact phrase matches across base articles (precompiled regexes; suppresses phrases subsumed by longer matches)
  const rawExactHits = []; // { id, phrase, score }
  const checkPhrases = (entry) => {
    if (domainFilter && entry.domain !== domainFilter) return;
    let best = 0;
    let bestPhrase = '';
    for (const p of entry.phrases) {
      if (matchesCompiledPhrase(qNorm, rawQuery, p)) {
        const specificity = p.norm === qNorm ? 1.0 : Math.min(0.96, 0.72 + Math.min(0.24, p.norm.length * 0.015));
        if (specificity > best) {
          best = specificity;
          bestPhrase = p.norm;
        }
      }
    }
    if (best > 0) rawExactHits.push({ id: entry.id, phrase: bestPhrase, score: best });
  };

  for (let i = 0; i < pool.articles.length; i += 1) checkPhrases(pool.articles[i]);
  for (const ue of userEntries) checkPhrases(ue);

  const exactHits = new Map(); // id -> phraseScore
  const exactPhrases = new Map(); // id -> the name that the question says
  for (const hit of rawExactHits) {
    const subsumed = rawExactHits.some(
      (other) => other.id !== hit.id && other.phrase.length > hit.phrase.length && other.phrase.includes(hit.phrase),
    );
    if (!subsumed) {
      exactHits.set(hit.id, hit.score);
      exactPhrases.set(hit.id, hit.phrase);
    }
  }

  // Compute user-entry BM25 directly (small set <= 500)
  const userBm25 = new Map();
  for (const ue of userEntries) {
    if (domainFilter && ue.domain !== domainFilter) continue;
    let raw = 0;
    const lenNorm = BM25_K1 * (1 - BM25_B + BM25_B * (ue.tokenLen / avgLen));
    for (const tok of uniqQ) {
      const tf = ue.tf.get(tok) || 0;
      if (!tf) continue;
      const df = (pool.postings.get(tok)?.length || 0) + 1;
      const idf = Math.log(1 + (N + userEntries.length - df + 0.5) / (df + 0.5));
      raw += idf * ((tf * (BM25_K1 + 1)) / (tf + lenNorm));
    }
    if (raw > 0) userBm25.set(ue.id, raw);
  }

  let maxBm25 = 0;
  for (const v of bm25Raw.values()) if (v > maxBm25) maxBm25 = v;
  for (const v of userBm25.values()) if (v > maxBm25) maxBm25 = v;

  // Candidate set: any article with BM25 > 0 or exact phrase hit (fast sparse shortlist!)
  const candidates = new Map(); // id -> { entry, bm25, exact }
  for (const [idx, rawScore] of bm25Raw) {
    const entry = pool.articles[idx];
    const norm = maxBm25 > 1e-9 ? rawScore / maxBm25 : 0;
    // Also factor absolute BM25 strength so single weak stop-ish tokens don't saturate to 1.0
    const strength = Math.min(1, rawScore / 6.5);
    candidates.set(entry.id, { entry, bm25: norm * (0.45 + 0.55 * strength), exact: exactHits.get(entry.id) || 0 });
  }
  for (const [id, exact] of exactHits) {
    if (!candidates.has(id)) {
      const entry = pool.byId.get(id) || userEntries.find((u) => u.id === id);
      if (entry) candidates.set(id, { entry, bm25: 0, exact });
    }
  }
  for (const ue of userEntries) {
    const rawScore = userBm25.get(ue.id) || 0;
    if (rawScore > 0 && !candidates.has(ue.id)) {
      const norm = maxBm25 > 1e-9 ? rawScore / maxBm25 : 0;
      const strength = Math.min(1, rawScore / 6.5);
      candidates.set(ue.id, { entry: ue, bm25: norm * (0.45 + 0.55 * strength), exact: exactHits.get(ue.id) || 0 });
    }
  }

  if (!candidates.size) return [];

  // Step 2: Dense UnderstandNet v3 semantic scoring + title precision
  const qVec = embed(rawQuery);
  const asksSomething = ASKS_RE.test(rawQuery);
  const scored = [];
  const scoreById = new Map();

  for (const { entry, bm25, exact } of candidates.values()) {
    let matchedTitleWords = 0;
    for (const tok of uniqQ) {
      if (entry.titleWordSet.has(tok)) matchedTitleWords += 1;
    }
    const titleCovQ = uniqQ.length ? matchedTitleWords / Math.min(4, uniqQ.length) : 0;
    const titleCovT = entry.titleWordSet.size ? matchedTitleWords / entry.titleWordSet.size : 0;
    const titleScore = 0.55 * titleCovQ + 0.45 * titleCovT;

    const sem = Math.max(0, cosineSim(qVec, entry.embedding));
    const domCentroid = pool.centroids[entry.domain];
    const domAlign = domCentroid ? Math.max(0, cosineSim(qVec, domCentroid)) : 0;

    // Require genuine lexical/title/phrase grounding (never hallucinate a topic from dense similarity alone)
    const lexicalEvidence = exact > 0 || matchedTitleWords > 0 || bm25 >= 0.48;
    if (spontaneous && !lexicalEvidence) continue;

    // How much of what the question says is this article about? Rare words say more than common ones.
    let covered = 0;
    let asked = 0;
    for (const tok of uniqQ) {
      const df = pool.postings.get(tok)?.length || 0;
      const weight = df ? Math.log(1 + N / df) : 0.4 * Math.log(1 + N); // a word that no article has may be a filler in another language
      asked += weight;
      if (entry.titleWordSet.has(tok)) covered += weight;
      else if (entry.tf.has(tok)) covered += 0.75 * weight;
    }
    const cover = asked ? covered / asked : 0;
    const phrase = exactPhrases.get(entry.id) || '';
    const wholeName = exact > 0 && (/\s/.test(phrase) || CASE_SENSITIVE_SHORT.has(phrase)); // "black hole" and "WHO" are no accident, "work" can be
    const askedFor = spontaneous && asksSomething && contentTokens(entry.baseTitle).every((w) => uniqQ.includes(w)); // "why do things fall because of gravity"
    let score = Math.max(cover, wholeName ? 0.9 : askedFor ? 0.5 : 0) + 0.1 * titleScore + 0.02 * sem;
    // Slight preference for user-explicitly-learned articles when tied on score
    if (entry.source === 'learned') score += 0.04;

    const row = { entry, score, exact, bm25, sem };
    scored.push(row);
    scoreById.set(entry.id, row);
  }

  scored.sort((a, b) => b.score - a.score);

  // Step 3: 1-hop damped spreading activation across intra-hemispheric & Corpus Callosum synapses
  const topSeeds = scored.slice(0, 2).filter((s) => s.score >= threshold);
  const spreadNotes = new Map(); // id -> fromTitle
  for (const seed of topSeeds) {
    for (const syn of seed.entry.synapses || []) {
      const boost = 0.16 * (Number(syn.weight) || 0.4) * seed.score;
      const existing = scoreById.get(syn.targetId);
      if (existing) {
        existing.score += boost;
        if (!spreadNotes.has(syn.targetId)) spreadNotes.set(syn.targetId, seed.entry.title);
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);

  const byIdAll = new Map(pool.byId);
  for (const ue of userEntries) byIdAll.set(ue.id, ue);

  const results = [];
  const seenTitles = new Set();
  for (const item of scored) {
    if (results.length >= limit) break;
    if (item.score < threshold || (spontaneous && item.score < 0.7 * scored[0].score)) break;
    const key = item.entry.title.toLowerCase();
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);

    const related = (item.entry.synapses || [])
      .slice(0, 4)
      .map((s) => {
        const target = byIdAll.get(s.targetId);
        return target ? { title: target.title, kind: s.kind } : null;
      })
      .filter(Boolean);

    results.push({
      id: item.entry.id,
      title: item.entry.title,
      domain: item.entry.domain,
      domainLabel: item.entry.domainLabel,
      description: item.entry.description,
      summary: item.entry.summary,
      url: item.entry.url,
      revisionAt: item.entry.revisionAt,
      hemisphere: item.entry.hemisphere,
      stability: item.entry.stability,
      source: item.entry.source,
      score: Number(item.score.toFixed(3)),
      viaSynapseFrom: spreadNotes.get(item.entry.id) || '',
      related,
    });
  }

  return results;
}

/**
 * Formats recalled long-term Wikipedia knowledge engrams for system prompt injection.
 */
export function formatWikiMemoryPrompt(items) {
  if (!Array.isArray(items) || !items.length) return '';
  const lines = [
    '## Long-Term Wikipedia Knowledge Pool (verified encyclopedic memory — stability 365 days)',
    '- Use these verified long-term facts immediately for established science, history, geography, math, culture, and concepts, citing the Wikipedia link when helpful.',
    '- For current/changing facts (officeholders, live prices, recent news, scores, releases), STILL verify with `web_search`.',
  ];
  for (const it of items) {
    const rel = it.related?.length ? ` · Linked: ${it.related.slice(0, 3).map((r) => r.title).join(', ')}` : '';
    lines.push(
      `- **${it.title}** [${it.domainLabel} · ${it.hemisphere} cortex · ${it.stability}d]: ${it.summary} ([Wikipedia](${it.url})${it.revisionAt ? `, rev ${it.revisionAt}` : ''}${rel})`,
    );
  }
  return lines.join('\n');
}

function inferDomain(vec, text, pool) {
  let bestDom = 'general';
  let bestScore = -1;
  for (const [dom, centroid] of Object.entries(pool.centroids || {})) {
    const s = cosineSim(vec, centroid);
    if (s > bestScore) {
      bestScore = s;
      bestDom = dom;
    }
  }
  if (bestScore >= 0.25) return bestDom;
  const lower = normText(text);
  if (/\b(physics|quantum|star|galaxy|planet|relativity)\b/.test(lower)) return 'physics_astronomy';
  if (/\b(software|algorithm|neural|computer|programming|network|ai)\b/.test(lower)) return 'computer_science_ai';
  if (/\b(india|bengal|kolkata|delhi|indian|sanskrit)\b/.test(lower)) return 'india_bengal_heritage';
  return 'general';
}

function wireToPool(entryVec, entryWords, hemisphere, pool, userEntries = []) {
  const wordSet = new Set(entryWords);
  const all = [...pool.articles, ...userEntries];
  const scored = [];
  for (const other of all) {
    const sim = Math.max(0, cosineSim(entryVec, other.embedding));
    let shared = 0;
    for (const w of wordSet) if (other.tf?.has(w)) shared += 1;
    const kw = wordSet.size ? shared / Math.min(8, wordSet.size) : 0;
    const aff = 0.62 * sim + 0.38 * kw;
    if (aff < 0.34) continue;
    const cross =
      (hemisphere === 'left' && other.hemisphere === 'right') ||
      (hemisphere === 'right' && other.hemisphere === 'left') ||
      hemisphere === 'bilateral' ||
      other.hemisphere === 'bilateral';
    scored.push({
      targetId: other.id,
      weight: Math.min(0.95, Math.round(aff * 1000) / 1000),
      kind: cross ? 'callosal' : 'associative',
    });
  }
  scored.sort((a, b) => b.weight - a.weight);
  return scored.slice(0, 6);
}

function detectWikiLang(text, explicitLang = '') {
  if (['en', 'bn', 'hi'].includes(explicitLang)) return explicitLang;
  if (/\p{Script=Bengali}/u.test(text)) return 'bn';
  if (/\p{Script=Devanagari}/u.test(text)) return 'hi';
  return 'en';
}

async function fetchSingleWikipediaArticle(topic, { lang = 'en', signal } = {}) {
  const host = `${lang}.wikipedia.org`;
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: topic,
    gsrlimit: '3',
    prop: 'extracts|description|info|revisions',
    inprop: 'url',
    exintro: '1',
    explaintext: '1',
    exchars: '650',
    exlimit: 'max',
    rvprop: 'timestamp',
    format: 'json',
    formatversion: '2',
  });
  const url = `https://${host}/w/api.php?${params}`;
  const { res } = await safeFetch(url, {
    signal,
    timeoutMs: 9000,
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Wikipedia returned HTTP ${res.status}`);
  }
  const j = await res.json();
  const pages = (j?.query?.pages || [])
    .filter((p) => !p.missing && p.extract && !/may refer to:/i.test(p.extract.slice(0, 140)))
    .sort((a, b) => (a.index || 0) - (b.index || 0));
  if (!pages.length) return null;
  const page = pages[0];
  return {
    pageId: Number(page.pageid) || 0,
    title: cleanString(page.title, 200),
    description: cleanString(page.description || '', 180),
    summary: cleanString(String(page.extract || '').replace(/\s+/g, ' '), 650),
    url: page.fullurl || `https://${host}/wiki/${encodeURIComponent(String(page.title).replace(/ /g, '_'))}`,
    lang,
    revisionAt: page.revisions?.[0]?.timestamp?.slice(0, 10) || new Date().toISOString().slice(0, 10),
  };
}

/**
 * Fetches a real Wikipedia topic and consolidates it into permanent long-term memory
 * (stability = 365 days, UnderstandNet v3 embedding, bi-hemispheric & Corpus Callosum synapses,
 * persisted in MongoDB `WikiKnowledge` and hot-indexed in RAM immediately).
 */
export async function learnWikipediaTopic(userId, topic, { domain = '', lang = '', aliases = [], signal } = {}) {
  const cleanTopic = cleanString(topic, 180);
  if (!cleanTopic) throw new Error('A Wikipedia topic name is required.');

  const preferredLang = detectWikiLang(cleanTopic, lang);
  let article = await fetchSingleWikipediaArticle(cleanTopic, { lang: preferredLang, signal });
  if (!article && preferredLang !== 'en') {
    article = await fetchSingleWikipediaArticle(cleanTopic, { lang: 'en', signal });
  }
  if (!article || !article.summary) {
    throw new Error(`No verified Wikipedia article was found for "${cleanTopic}".`);
  }

  return consolidateWikiArticle(userId, {
    ...article,
    domain,
    aliases: [...new Set([cleanTopic !== article.title ? cleanTopic : '', ...(aliases || [])].filter(Boolean))],
  });
}

/**
 * Encodes, wires, caches in RAM, and persists a verified Wikipedia article into long-term memory.
 * Used by both explicit `learnWikipediaTopic` and passive consolidation from `web_search`.
 */
export async function consolidateWikiArticle(userId, article) {
  if (!article?.title || !article?.summary || !article?.url) return null;
  const pool = getWikiPool();
  const slug =
    normText(article.title)
      .replace(/[^a-z0-9\p{L}\p{N}]+/gu, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 100) || `topic_${Date.now()}`;

  const existingBase = pool.articles.find((a) => a.titleNorm === normText(stripParens(article.title)));
  const aliases = Array.isArray(article.aliases) ? article.aliases.map((a) => cleanString(a, 100)).filter(Boolean).slice(0, 10) : [];
  const embedText = `${article.title}. ${article.description || ''}. ${aliases.join(' ')}. ${article.summary}`;
  const vec = embed(embedText);
  const embedding = Array.from(vec, (v) => Math.round(v * 10000) / 10000);
  const domain = article.domain || existingBase?.domain || inferDomain(vec, embedText, pool);
  const cls = classifyHemisphere(`${article.title}: ${article.summary}`, 'fact');
  const userEntries = userId ? peekUserWikiEntries(userId) : [];
  const synapses = wireToPool(vec, keyWords(embedText), cls.hemisphere, pool, userEntries);

  const payload = {
    slug,
    pageId: Number(article.pageId) || 0,
    title: cleanString(article.title, 200),
    domain,
    description: cleanString(article.description || '', 200),
    summary: cleanString(article.summary, 850),
    aliases,
    url: cleanString(article.url, 400),
    lang: cleanString(article.lang || 'en', 8) || 'en',
    revisionAt: cleanString(article.revisionAt || new Date().toISOString().slice(0, 10), 20),
    hemisphere: cls.hemisphere,
    cortex: 'semantic',
    stability: LONG_TERM_STABILITY,
    embedding,
    synapses,
  };

  let saved = payload;
  if (userId && isDbReady() && mongoose.isValidObjectId(String(userId))) {
    const doc = await WikiKnowledge.findOneAndUpdate(
      { userId, slug },
      {
        $set: { ...payload, lastRecalledAt: new Date() },
        $inc: { fires: 1 },
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (doc) saved = doc.toObject();
  }

  // Hot-update warm RAM cache immediately so the very next turn recalls it in < 1ms
  if (userId) {
    const entry = buildEntry({ ...saved, id: `user_wiki_${slug}` }, pool.domainLabels, 'learned');
    const prev = peekUserWikiEntries(userId);
    const next = [entry, ...prev.filter((e) => e.slug !== slug && e.id !== entry.id)].slice(0, MAX_USER_WIKI);
    setUserWikiCache(userId, next);
  }

  return {
    id: `user_wiki_${slug}`,
    title: payload.title,
    domain: payload.domain,
    domainLabel: pool.domainLabels.get(payload.domain) || payload.domain.replace(/_/g, ' '),
    description: payload.description,
    summary: payload.summary,
    url: payload.url,
    revisionAt: payload.revisionAt,
    hemisphere: payload.hemisphere,
    stability: payload.stability,
    synapseCount: payload.synapses.length,
    alreadyInBasePool: Boolean(existingBase),
  };
}

/**
 * Passive background consolidation: when `web_search` fetches fresh Wikipedia results for a user,
 * save clean encyclopedic summaries into the user's long-term Wikipedia memory without blocking search.
 */
export function consolidateWikiFromSearch(userId, wikiResults) {
  if (!userId || !Array.isArray(wikiResults) || !wikiResults.length) return;
  if (!isDbReady() || !mongoose.isValidObjectId(String(userId))) return;
  const pool = getWikiPool();
  for (const r of wikiResults.slice(0, 2)) {
    if (!r?.title || !r?.snippet || r.snippet.length < 60) continue;
    // Skip fast-changing officeholder articles from long-term caching so we never freeze stale incumbents
    if (/^Current holder:/i.test(r.snippet)) continue;
    const normTitle = normText(stripParens(r.title));
    if (pool.articles.some((a) => a.titleNorm === normTitle)) continue;
    const langMatch = /^([a-z]{2,3})\.wikipedia\.org$/i.exec(r.source || '');
    consolidateWikiArticle(userId, {
      title: r.title,
      summary: r.snippet,
      url: r.url,
      lang: langMatch?.[1] || 'en',
    }).catch(() => {});
  }
}

/**
 * Dopamine LTP reinforcement for recalled user-learned Wikipedia engrams (fire-and-forget).
 */
export function reinforceWikiRecalls(userId, recalledItems) {
  if (!userId || !Array.isArray(recalledItems) || !recalledItems.length) return;
  if (!isDbReady() || !mongoose.isValidObjectId(String(userId))) return;
  const slugs = recalledItems
    .filter((it) => it.source === 'learned' && String(it.id || '').startsWith('user_wiki_'))
    .map((it) => String(it.id).slice('user_wiki_'.length));
  if (!slugs.length) return;
  WikiKnowledge.updateMany(
    { userId, slug: { $in: slugs } },
    { $inc: { fires: 1 }, $set: { lastRecalledAt: new Date(), stability: LONG_TERM_STABILITY } },
  ).catch(() => {});
}

/**
 * Summary statistics of the trained + user-learned Wikipedia Knowledge Pool for UI/Insights.
 */
export async function getWikiPoolStats(userId = null) {
  const pool = getWikiPool();
  const userEntries = userId ? await getUserWikiEntries(userId) : [];
  return {
    trainedArticles: pool.articles.length,
    learnedArticles: userEntries.length,
    totalArticles: pool.articles.length + userEntries.length,
    domains: pool.domains,
    totalDomains: pool.domains.filter((d) => d.count > 0).length,
    totalSynapses: pool.stats.totalSynapses || 0,
    callosalBridges: pool.stats.callosalBridges || 0,
    stabilityDays: pool.stabilityDays || LONG_TERM_STABILITY,
    trainedAt: pool.trainedAt || '',
  };
}
