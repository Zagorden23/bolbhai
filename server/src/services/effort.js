// How hard the AI works on one request. "auto" is turned into a real level per message by autoEffort().
export const EFFORTS = ['auto', 'low', 'medium', 'high', 'very_high', 'max'];

export const cleanEffort = (value, fallback = 'auto') => (EFFORTS.includes(value) ? value : fallback);

const HARD =
  /\b(prove|debug|root cause|refactor|architect\w*|algorithm|optimi[sz]e|analy[sz]e|compare|trade-?offs?|strateg\w+|step[- ]by[- ]step|in depth|thorough\w*|complete app|full app)\b/i;

// A short question for a fact needs a quick answer, not deep thought.
const QUICK =
  /^\W*(who|whose|whom|what|when|where|which|how (much|many|old|far|tall|big)|is|are|was|were|did|does|kaun|kab|kahan|kitn[aei])\b/i;

export function autoEffort({ mode = 'agent', text = '', attachments = 0 } = {}) {
  const hard = HARD.test(text) || text.length > 700;
  if (mode === 'research' || mode === 'create') return 'high';
  if (mode === 'guide') return hard ? 'medium' : 'low';
  if (mode === 'chat') return hard ? 'high' : attachments ? 'medium' : 'low';
  if (mode === 'agent' && !hard && !attachments && text.length <= 160 && QUICK.test(text)) return 'low';
  return hard ? 'high' : 'medium'; // agent, act
}

const LADDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const WANTED = { low: 'low', medium: 'medium', high: 'high', very_high: 'xhigh', max: 'max' };

/** The model's own thinking level for an effort: the highest it supports that is not above the ask, else its lowest. */
export function thinkingLevel(levels, effort) {
  if (!levels?.length) return undefined;
  const wanted = LADDER.indexOf(WANTED[effort] || 'medium');
  const sorted = [...levels].sort((a, b) => LADDER.indexOf(a) - LADDER.indexOf(b));
  return sorted.filter((l) => LADDER.indexOf(l) <= wanted).at(-1) || sorted[0];
}

/** Very high and max also get more tool steps than the mode's normal limit. */
export const stepLimit = (base, effort) => Math.round(base * (effort === 'max' ? 2 : effort === 'very_high' ? 1.5 : 1));
