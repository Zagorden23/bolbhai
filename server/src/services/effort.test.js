import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoEffort, checksItself, stepLimit, thinkingLevel, workStyle } from './effort.js';

test('autoEffort: quick chat stays light, hard or build work gets more thinking', () => {
  assert.equal(autoEffort({ mode: 'chat', text: 'What is the capital of Japan?' }), 'low');
  assert.equal(autoEffort({ mode: 'chat', text: 'Compare these two contracts step by step' }), 'high');
  assert.equal(autoEffort({ mode: 'chat', text: 'What is this?', attachments: 1 }), 'medium');
  assert.equal(autoEffort({ mode: 'agent', text: 'Remind me at 6' }), 'medium');
  assert.equal(autoEffort({ mode: 'agent', text: 'who is the current chief minister of Bengal?' }), 'low');
  assert.equal(autoEffort({ mode: 'agent', text: 'Hello, how are you?' }), 'low');
  assert.equal(autoEffort({ mode: 'agent', text: 'Tell me one short motivational sentence.' }), 'low');
  assert.equal(autoEffort({ mode: 'agent', text: 'Turn volume to 80' }), 'low');
  assert.equal(autoEffort({ mode: 'agent', text: 'What are the trade-offs between these two plans?' }), 'high');
  assert.equal(autoEffort({ mode: 'agent', text: 'Can you build me a portfolio website?' }), 'medium');
  assert.equal(autoEffort({ mode: 'act', text: 'What is on my desktop?' }), 'medium');
  assert.equal(autoEffort({ mode: 'agent', text: 'x'.repeat(701) }), 'high');
  assert.equal(autoEffort({ mode: 'research', text: 'hi' }), 'high');
  assert.equal(autoEffort({ mode: 'guide', text: 'Where is Save?' }), 'low');
  // Finding things has several conditions at once, so it is not for the lightest model.
  for (const text of ['Give me 8 links of papers on the 17 SDGs', 'kesariya gaana chalao', 'which site has the NEET syllabus pdf?', 'একটা গান চালাও', 'मुझे यह किताब दो']) {
    for (const mode of ['guide', 'chat', 'agent']) assert.equal(autoEffort({ mode, text }), 'medium', `${mode}: ${text}`);
  }
});

test('thinkingLevel: never above the ask, and the lowest level when the ask is below all of them', () => {
  const helium = ['minimal', 'low', 'medium', 'high', 'xhigh'];
  assert.equal(thinkingLevel(helium, 'very_high'), 'xhigh');
  assert.equal(thinkingLevel(helium, 'low'), 'low');
  assert.equal(thinkingLevel(['low', 'medium', 'high'], 'max'), 'high');
  assert.equal(thinkingLevel(['high'], 'low'), 'high');
  assert.deepEqual(['low', 'medium', 'very_high', 'max'].map((e) => thinkingLevel(['low', 'high', 'max'], e)), ['low', 'low', 'high', 'max']);
  assert.equal(thinkingLevel(undefined, 'high'), undefined);
});

test('stepLimit: only very high and max get extra steps', () => {
  assert.deepEqual(['low', 'medium', 'high', 'very_high', 'max'].map((e) => stepLimit(10, e)), [10, 10, 10, 15, 20]);
});

test('a brilliant model gets more room, a weaker one smaller steps and a second look at hard work', () => {
  assert.deepEqual([1, 2, 3, 4, undefined].map((level) => stepLimit(10, 'medium', level)), [10, 10, 10, 15, 10]);
  assert.equal(stepLimit(10, 'max', 4), 20, 'the two do not add up');
  assert.deepEqual([1, 2, 3, 4, undefined].map((level) => checksItself('high', level)), [true, true, false, false, false]);
  assert.equal(checksItself('medium', 1), false);
  assert.equal(checksItself('max', 4), true);
  assert.match(workStyle(1), /one tool at a time/);
  assert.match(workStyle(4), /Plan the whole job/);
  assert.equal(workStyle(3) + workStyle(undefined), '');
});
