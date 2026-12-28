import { isDbReady } from '../db.js';
import { ModelRecord } from '../models/ModelRecord.js';
import { log } from '../utils/logger.js';
import { modelKey } from './modelRatings.js';

/* BolBhai watches how each AI model does in real work — both globally and per task domain
   (Contextual Empirical-Bayes / Beta-Bernoulli Bandit) — so Auto routes coding, research,
   desktop control, math, and chat to the models that actually perform best on each domain. */

let records = new Map(); // shortcut: a copy per server process, read once at the start; read it again now and then if there are ever several

export async function loadRecords() {
  records = new Map((await ModelRecord.find().lean()).map((r) => [r._id, r]));
}

export const recordOf = (id) => records.get(modelKey(id)) || {};

/** Test/reset helper to clear or seed in-memory bandit records cleanly. */
export function _setRecords(next = new Map()) {
  records = next instanceof Map ? next : new Map(Object.entries(next));
}

function change(id, update, here) {
  const _id = modelKey(id);
  records.set(_id, here(records.get(_id) || { _id }));
  return ModelRecord.updateOne({ _id }, update, { upsert: true }).catch((err) => log.warn(`The record of ${_id} was not saved: ${err?.message}`));
}

/** Saves the result of an exam, an exam retry plan, or of a test: { exam }, { examAttempt } or { free }. */
export const saveRecord = (id, what) => change(id, { $set: what }, (r) => ({ ...r, ...what }));

const month = (ago) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - ago)).toISOString().slice(0, 7);
};

/**
 * Adds what a model did: asked, failed (down/silent), runs, bad (user unhappy / dead links),
 * calls, slips (invalid tool calls). When `opts.kind` is supplied, also updates the
 * contextual per-domain bandit statistics for `(model, kind)`.
 */
export function noteModel(id, seen, { kind = '' } = {}) {
  if (!id || !isDbReady() || /^(own|agy|opencode):/.test(id)) return;
  const add = Object.entries(seen || {}).filter(([, n]) => n);
  if (!add.length) return;
  const now = month(0);
  const cleanKind = typeof kind === 'string' && /^[a-z_]{2,16}$/.test(kind) ? kind : '';
  const inc = Object.fromEntries(add.map(([what, n]) => [`counts.${now}.${what}`, n]));
  if (cleanKind) {
    for (const [what, n] of add) inc[`byKind.${cleanKind}.${now}.${what}`] = n;
  }
  change(id, { $inc: inc }, (r) => {
    const counts = { ...r.counts?.[now] };
    for (const [what, n] of add) counts[what] = (counts[what] || 0) + n;
    const next = { ...r, counts: { ...r.counts, [now]: counts } };
    if (cleanKind) {
      const kAll = r.byKind?.[cleanKind] || {};
      const kNow = { ...kAll[now] };
      for (const [what, n] of add) kNow[what] = (kNow[what] || 0) + n;
      next.byKind = { ...r.byKind, [cleanKind]: { ...kAll, [now]: kNow } };
    }
    return next;
  });
}

// What can go wrong, how often it does with a usual model, and out of what.
const USUAL = [
  ['failed', 'asked', 0.05],
  ['bad', 'runs', 0.08],
  ['slips', 'calls', 0.03],
];
const DOUBT = 20; // global empirical-Bayes pseudo-count
const KIND_DOUBT = 10; // contextual per-domain Beta prior pseudo-count

function scoreCounts(bucket, doubt, { contextual = false } = {}) {
  if (!bucket) return null;
  const m0 = month(0);
  const m1 = month(1);
  // Contextual per-domain arms decay last month by 0.65 so recovering or degrading models adapt swiftly.
  const decay = contextual ? 0.65 : 1;
  const sum = (what) => (bucket[m0]?.[what] || 0) + decay * (bucket[m1]?.[what] || 0);
  const obs = sum('asked') + sum('runs') + sum('calls');
  if (obs <= 0) return null;
  const worse = USUAL.reduce((n, [wrong, all, usual]) => n + (sum(wrong) + usual * doubt) / (sum(all) + doubt) - usual, 0);
  // Gentle UCB exploration bonus for promising under-sampled contextual domain arms.
  const ucb = contextual && obs >= 2 ? 0.03 * Math.sqrt(Math.log(obs + 2) / (obs + 6)) : 0;
  return { score: Math.min(1.12, Math.max(0.58, 1 - worse + ucb)), obs };
}

/**
 * Contextual Empirical-Bayes standing of a model globally, and when `kind` is passed,
 * blended with its Beta-Bernoulli performance specifically on that task kind.
 * Returns 1.0 when unobserved so cold-start routing follows public intelligence benchmarks cleanly.
 */
export function standing(id, kind = '') {
  const rec = recordOf(id);
  const global = scoreCounts(rec.counts, DOUBT, { contextual: false });
  const cleanKind = typeof kind === 'string' && /^[a-z_]{2,16}$/.test(kind) ? kind : '';
  const contextual = cleanKind ? scoreCounts(rec.byKind?.[cleanKind], KIND_DOUBT, { contextual: true }) : null;

  if (!global && !contextual) return 1;
  if (!contextual) return Math.min(1.1, Math.max(0.6, global.score));
  const base = global ? global.score : 1;
  // Blend weight increases smoothly with per-kind sample count: w = obs / (obs + 8), up to 0.75.
  const w = Math.min(0.75, contextual.obs / (contextual.obs + 8));
  return Math.min(1.15, Math.max(0.55, (1 - w) * base + w * contextual.score));
}

/** Returns top empirically-learned model leaders per task kind (for Insights telemetry). */
export function banditLeaders(catalogModels = []) {
  const nameByKey = new Map();
  for (const m of catalogModels) {
    const k = modelKey(m.id);
    if (!nameByKey.has(k)) nameByKey.set(k, m.name || m.id);
  }
  const byDomain = new Map();
  for (const [k, rec] of records.entries()) {
    for (const [kind, bucket] of Object.entries(rec.byKind || {})) {
      const stats = scoreCounts(bucket, KIND_DOUBT, { contextual: true });
      if (!stats || stats.obs < 2) continue;
      if (!byDomain.has(kind)) byDomain.set(kind, []);
      byDomain.get(kind).push({
        model: nameByKey.get(k) || k,
        score: Number(stats.score.toFixed(3)),
        samples: Math.round(stats.obs),
      });
    }
  }
  return [...byDomain.entries()]
    .map(([kind, list]) => {
      list.sort((a, b) => b.score - a.score || b.samples - a.samples);
      return { kind, leader: list[0].model, score: list[0].score, samples: list[0].samples };
    })
    .sort((a, b) => b.samples - a.samples)
    .slice(0, 6);
}
