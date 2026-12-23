import { LADDER } from './effort.js';

// What the world knows about AI models: how smart each one is, when it came out, what it costs and which thinking
// levels it has. All of it comes from OpenRouter's public model list, which carries the test results of Artificial
// Analysis (0-100, higher is smarter). providers.js reads that list twice a day and hands it to readRatings().

/** Free models older than this are not offered: the newest free models are far better than last season's. */
export const MAX_FREE_AGE_DAYS = 92; // three months

export const isRecent = (released, now = Date.now()) => now - Date.parse(released) <= MAX_FREE_AGE_DAYS * 24 * 3600_000;

/** One model has many ids ("a/glm-5.4:free", "glm-5p4", "claude-haiku-5-5-20261001"). This is what they share. */
export const modelKey = (id) =>
  String(id || '')
    .toLowerCase()
    .split('/')
    .pop()
    .split(':')[0]
    .replace(/(\d)[._p](?=\d)/g, '$1-')
    .replace(/-(free|it|instruct|\d{8}|\d{4}-\d{2}-\d{2})$/, '');

// Not every model has the main score. The other tests run this much higher (median over 75 models, 2026-12-23).
const OTHER_TESTS = {
  coding_agent_index: 2,
  engineering_index: 5,
  healthcare_and_medical_index: 6,
  legal_index: 7,
  economics_index: 10,
  finance_and_accounting_index: 11,
  strategy_and_ops_index: 15,
};

function scoreIn(tests) {
  if (tests?.intelligence_index > 0) return tests.intelligence_index;
  const guesses = Object.entries(OTHER_TESTS)
    .filter(([name]) => tests?.[name] > 0)
    .map(([name, above]) => tests[name] - above)
    .sort((a, b) => a - b);
  return guesses.length ? Math.max(1, guesses[Math.floor(guesses.length / 2)]) : undefined;
}

let ratings = new Map();
let top = 65; // the smartest model of today (Claude Opus 5.6, December 2026), until the list has been read

export function readRatings(list) {
  const next = new Map();
  for (const m of Array.isArray(list) ? list : []) {
    if (!m?.id || m.id.startsWith('~')) continue; // "latest" names move from model to model
    const known = next.get(modelKey(m.id)) || {};
    const released = m.created > 0 ? new Date(m.created * 1000).toISOString().slice(0, 10) : undefined;
    const price = Number(m.pricing?.completion) * 1e6;
    next.set(modelKey(m.id), {
      score: known.score ?? scoreIn(m.benchmarks?.artificial_analysis),
      released: [known.released, released].filter(Boolean).sort()[0], // the model's own age, not that of a new variant
      price: Math.max(known.price || 0, price || 0), // dollars per million tokens it writes
      levels: known.levels || m.reasoning?.supported_efforts?.filter((l) => LADDER.includes(l)),
    });
  }
  if (!next.size) return; // a strange answer changes nothing
  ratings = next;
  top = Math.max(...[...next.values()].map((r) => r.score || 0)) || top;
}

/** { score, released, price, levels } as far as they are known. */
export const ratingOf = (id) => ratings.get(modelKey(id)) || {};

export const topScore = () => top;

/** How smart a model is next to the best of today: 4 brilliant, 3 very smart, 2 smart, 1 basic, undefined unknown. */
export function levelOf(score) {
  if (!score) return undefined;
  const share = score / top;
  if (share >= 0.72) return 4;
  if (share >= 0.45) return 3;
  return share >= 0.3 ? 2 : 1;
}
