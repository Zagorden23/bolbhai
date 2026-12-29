import { understand } from './understand.js';

// How hard the AI works on one request. "auto" is turned into a real level per message by autoEffort().
export const EFFORTS = ['auto', 'low', 'medium', 'high', 'very_high', 'max'];

// How fast BolBhai moves the mouse and types on a computer.
export const SPEEDS = ['careful', 'balanced', 'fast'];

export const cleanEffort = (value, fallback = 'auto') => (EFFORTS.includes(value) ? value : fallback);

const HARD =
  /\b(prove|debug|root cause|refactor|architect\w*|algorithm|optimi[sz]e|analy[sz]e|compare|trade-?offs?|strateg\w+|step[- ]by[- ]step|in depth|thorough\w*|complete app|full app)\b/i;

// A short question for a fact needs a quick answer, not deep thought.
const QUICK =
  /^\W*(who|whose|whom|what|when|where|which|how (much|many|old|far|tall|big)|is|are|was|were|did|does|kaun|kab|kahan|kitn[aei])\b/i;

/** What kind of order this is, when that is clear enough to count on. */
const kindOf = (text) => {
  const guess = understand(text);
  return guess?.sure >= 0.5 ? guess.kind : '';
};

/** An order to find or fetch something. The lightest models forget half of its conditions. */
export const wantsFetching = (text) => ['papers', 'file', 'play', 'weather', 'song_id'].includes(kindOf(text));
// The same goes for work on the user's computer or in their accounts, also when it is put as a question.
const wantsWork = (text) => ['screen', 'myfiles', 'account', 'build'].includes(kindOf(text));
// Short casual chat, single native device settings, and simple math do not need deep reasoning.
const QUICK_KINDS = new Set(['talk', 'device', 'calc']);

export function autoEffort({ mode = 'agent', text = '', attachments = 0 } = {}) {
  const hard = HARD.test(text) || text.length > 700;
  const fetching = wantsFetching(text);
  if (mode === 'research' || mode === 'create') return 'high';
  if (mode === 'guide') return hard || fetching ? 'medium' : 'low';
  if (mode === 'chat') return hard ? 'high' : attachments || fetching ? 'medium' : 'low';
  if (mode === 'agent' && !hard && !attachments && !fetching && !wantsWork(text) && text.length <= 160 && (QUICK.test(text) || QUICK_KINDS.has(kindOf(text)))) return 'low';
  return hard ? 'high' : 'medium'; // agent, act
}

export const LADDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const WANTED = { low: 'low', medium: 'medium', high: 'high', very_high: 'xhigh', max: 'max' };

/** The model's own thinking level for an effort: the highest it supports that is not above the ask, else its lowest. */
export function thinkingLevel(levels, effort) {
  if (!levels?.length) return undefined;
  const wanted = LADDER.indexOf(WANTED[effort] || 'medium');
  const sorted = [...levels].sort((a, b) => LADDER.indexOf(a) - LADDER.indexOf(b));
  return sorted.filter((l) => LADDER.indexOf(l) <= wanted).at(-1) || sorted[0];
}

/**
 * Very high and max also get more tool steps than the mode's normal limit. So does a brilliant model (level 4, see
 * modelRatings.js): it keeps long jobs on track, while a weaker one only gets lost in them.
 */
export const stepLimit = (base, effort, level) =>
  Math.round(base * Math.max(level === 4 ? 1.5 : 1, effort === 'max' ? 2 : effort === 'very_high' ? 1.5 : 1));

/** Who looks at the finished answer once more: everybody at max, and the weaker models on any hard work. */
export const checksItself = (effort, level) => effort === 'max' || (level <= 2 && ['high', 'very_high'].includes(effort));

/** What a model is told about how to work, from how smart it is. '' = nothing special. */
export function workStyle(level) {
  if (level === 4) {
    return 'You are one of the strongest AI models there are, so use it. Plan the whole job before you start, call tools that do not depend on each other together in one step, think of the cases the user forgot, and find out yourself whatever you can instead of asking.';
  }
  if (level <= 2) {
    return 'Work in small, safe steps. Call one tool at a time, read its result, and only then decide what comes next. Fill in tool parameters exactly as they are described. Look facts up instead of recalling them, and say plainly when you are not sure. Keep the answer simple and to the point.';
  }
  return '';
}
