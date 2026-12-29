import { Memory } from '../models/Memory.js';
import { Message } from '../models/Message.js';
import { pruneSynapsesTo } from './brainMemory.js';

const UNUSED_MS = 90 * 86_400_000;
const UNUSED_MESSAGES = 100; // whoever was away for months has not stopped needing what Karjak knows

/**
 * Clears what Karjak noted by itself about passing things ("is making a poster for the fest") and never used again.
 * Facts, preferences, rules, what the user typed in and what helped stay for good. Returns how many are gone.
 */
export async function forgetUnused(now = new Date()) {
  const before = (date) => ({ createdAt: { $lt: date }, lastUsedAt: { $not: { $gte: date } }, lastStimulatedAt: { $not: { $gte: date } } });
  const passing = { category: 'context', source: 'agent', helpful: { $not: { $gt: 0 } } };
  const old = new Date(now - UNUSED_MS);
  let gone = 0;
  for (const userId of await Memory.distinct('userId', { ...passing, ...before(old) })) {
    const since = await Message.findOne({ userId, role: 'user' }).sort({ createdAt: -1 }).skip(UNUSED_MESSAGES - 1).select('createdAt').lean();
    if (!since) continue;
    const unused = await Memory.find({ userId, ...passing, ...before(new Date(Math.min(old, since.createdAt))) }).select('_id').lean();
    for (const { _id } of unused) {
      await Memory.deleteOne({ _id });
      await pruneSynapsesTo(userId, _id);
      gone += 1;
    }
  }
  return gone;
}
