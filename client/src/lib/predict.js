const WORD = /^[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*$/u;

/** Only plain words count. Anything with digits or symbols (links, codes, passwords) is never learned. */
function wordsOf(text) {
  return String(text || '')
    .split(/\s+/)
    .map((raw) => {
      const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
      return WORD.test(word) && word.length <= 24 ? word : null;
    });
}

/**
 * Learns how often each word is used and which word follows which. `texts` starts with the newest, and newer
 * texts weigh more, so the suggestions follow what the user is busy with now.
 */
export function train(texts) {
  const model = { count: new Map(), total: 0, next: new Map(), shown: new Map() };
  texts.forEach((text, age) => {
    const weight = 1 + 2 / (1 + age / 10);
    let before = '';
    for (const word of wordsOf(text)) {
      if (!word) {
        before = '';
        continue;
      }
      const key = word.toLowerCase();
      model.count.set(key, (model.count.get(key) || 0) + weight);
      model.total += weight;
      if (!model.shown.has(key) || word === key) model.shown.set(key, word); // keeps "India", but not "Make"
      if (before) {
        const after = model.next.get(before) || new Map();
        after.set(key, (after.get(key) || 0) + weight);
        model.next.set(before, after);
      }
      before = key;
    }
  });
  return model;
}

/**
 * The most probable words for what is being typed: the rest of an unfinished word, or the word after a space.
 * P(word) = 75% how often it follows the word before + 25% how often the user writes it at all.
 */
export function predict(model, input, limit = 3) {
  const parts = String(input || '').toLowerCase().split(/\s+/);
  const typed = parts.pop();
  const after = model.next.get(parts.at(-1)) || new Map();
  if (!typed && !after.size) return [];
  let seen = 0;
  for (const n of after.values()) seen += n;
  const chance = (word) => 0.75 * ((after.get(word) || 0) / (seen || 1)) + 0.25 * (model.count.get(word) / model.total);
  return [...(typed ? model.count : after).keys()]
    .filter((word) => word.startsWith(typed) && word !== typed && word.length > 1)
    .map((word) => [word, chance(word)])
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([word]) => model.shown.get(word));
}

/** Puts the chosen word in place of the unfinished one. */
export function complete(input, word) {
  const typed = /\S*$/.exec(input)[0];
  return `${input.slice(0, input.length - typed.length)}${typed}${word.slice(typed.length)} `;
}
