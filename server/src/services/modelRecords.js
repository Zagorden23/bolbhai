import { isDbReady } from '../db.js';
import { ModelRecord } from '../models/ModelRecord.js';
import { log } from '../utils/logger.js';
import { modelKey } from './modelRatings.js';

/* BolBhai watches how each AI model does in real work, so that Auto turns to those that do well and away from those that
   fail. Public tests cannot tell that: they do not know when a free model is overloaded, or how it handles BolBhai's tools. */

let records = new Map(); // shortcut: a copy per server process, read once at the start; read it again now and then if there are ever several

export async function loadRecords() {
  records = new Map((await ModelRecord.find().lean()).map((r) => [r._id, r]));
}

export const recordOf = (id) => records.get(modelKey(id)) || {};

function change(id, update, here) {
  const _id = modelKey(id);
  records.set(_id, here(records.get(_id) || { _id }));
  return ModelRecord.updateOne({ _id }, update, { upsert: true }).catch((err) => log.warn(`The record of ${_id} was not saved: ${err?.message}`));
}

/** Saves the result of an exam or of a test: { exam } or { free }. */
export const saveRecord = (id, what) => change(id, { $set: what }, (r) => ({ ...r, ...what }));

const month = (ago) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - ago)).toISOString().slice(0, 7);
};

/**
 * Adds what a model did: asked, failed (it was down or silent), runs, bad (the user was not happy), calls, slips (tool
 * calls that could not be used). The user's own AIs are their own business and are not counted.
 */
export function noteModel(id, seen) {
  if (!id || !isDbReady() || /^(own|agy|opencode):/.test(id)) return;
  const add = Object.entries(seen).filter(([, n]) => n);
  if (!add.length) return;
  const now = month(0);
  change(id, { $inc: Object.fromEntries(add.map(([what, n]) => [`counts.${now}.${what}`, n])) }, (r) => {
    const counts = { ...r.counts?.[now] };
    for (const [what, n] of add) counts[what] = (counts[what] || 0) + n;
    return { ...r, counts: { ...r.counts, [now]: counts } };
  });
}

// What can go wrong, how often it does with a usual model, and out of what.
const USUAL = [
  ['failed', 'asked', 0.05],
  ['bad', 'runs', 0.08],
  ['slips', 'calls', 0.03],
];
const DOUBT = 20; // that many usual cases are added, so that a few bad ones change little

/** How a model did here this month and last, next to a usual one: 1 as usual or unknown, 0.6 at worst, 1.1 at best. */
export function standing(id) {
  const { counts } = recordOf(id);
  if (!counts) return 1;
  const sum = (what) => (counts[month(0)]?.[what] || 0) + (counts[month(1)]?.[what] || 0);
  const worse = USUAL.reduce((n, [wrong, all, usual]) => n + (sum(wrong) + usual * DOUBT) / (sum(all) + DOUBT) - usual, 0);
  return Math.min(1.1, Math.max(0.6, 1 - worse));
}
