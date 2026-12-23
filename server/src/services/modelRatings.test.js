import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRecent, levelOf, modelKey, ratingOf, readRatings, topScore } from './modelRatings.js';

test('isRecent: free models may be three months old, and one without a date is not taken on trust', () => {
  const now = Date.parse('2026-12-23');
  assert.equal(isRecent('2026-09-23', now), true);
  assert.equal(isRecent('2026-09-20', now), false);
  assert.equal(isRecent('', now), false);
  assert.equal(isRecent(undefined, now), false);
});

test('one model is recognised under the names different companies give it', () => {
  const same = [
    ['z-ai/glm-5.4:free', 'accounts/fireworks/models/glm-5p4', 'GLM-5.4'],
    ['anthropic/claude-haiku-5.5', 'claude-haiku-5-5-20261001'],
    ['openai/gpt-6.2-sol', 'gpt-6.2-sol-2026-10-01'],
    ['upstage/solar-mini-4-5', 'kilo:upstage/solar-mini-4-5-free'],
  ];
  for (const names of same) assert.equal(new Set(names.map(modelKey)).size, 1, names.join(', '));
  assert.notEqual(modelKey('a/glm-5.4'), modelKey('a/glm-5.4-flash'));
});

test('readRatings: score, age, price and thinking levels; a strange answer changes nothing', () => {
  const seconds = (day) => Date.parse(day) / 1000;
  const row = (id, tests, more) => ({ id, created: seconds('2026-12-01'), pricing: { completion: '0.00001' }, benchmarks: { artificial_analysis: tests }, ...more });
  readRatings([
    row('a/best', { intelligence_index: 60 }, { reasoning: { supported_efforts: ['high', 'low', 'none'] } }),
    row('a/other-tests', { intelligence_index: null, engineering_index: 35, legal_index: 47, coding_agent_index: 30 }),
    row('a/unknown', null),
    row('a/old:free', { intelligence_index: 20 }),
    row('a/old', null, { created: seconds('2026-01-01') }),
    row('~a/best-latest', { intelligence_index: 99 }),
  ]);
  assert.equal(topScore(), 60);
  assert.deepEqual(ratingOf('b/best'), { score: 60, released: '2026-12-01', price: 10, levels: ['high', 'low'] });
  assert.equal(ratingOf('a/other-tests').score, 30, 'the middle of 28, 30 and 40');
  assert.equal(ratingOf('a/unknown').score, undefined);
  assert.equal(ratingOf('a/old').released, '2026-01-01', 'a new free variant does not make an old model new');
  assert.deepEqual(ratingOf('a/nobody'), {});
  assert.deepEqual([60, 44, 43, 27, 26, 18, 17, undefined].map(levelOf), [4, 4, 3, 3, 2, 2, 1, undefined]);
  readRatings({ error: 'down' });
  assert.equal(topScore(), 60);
});
