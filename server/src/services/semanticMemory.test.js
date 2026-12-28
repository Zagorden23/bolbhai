import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { bm25Scores, fuseMarkovPrior, markovPrior, rankMemories, recordCognitionOutcome, summarizeCognition } from './semanticMemory.js';
import { UserCognition } from '../models/UserCognition.js';
import { _setRecords, banditLeaders, standing } from './modelRecords.js';
import { KINDS } from './understand.js';

afterEach(() => {
  _setRecords(new Map());
});

test('bm25Scores ranks lexically matching memories ahead of unrelated text', () => {
  const scores = bm25Scores('IEEE papers on solar efficiency', [
    'Always cite IEEE papers with DOI links for solar projects',
    'User prefers dark chocolate color theme in UI',
    'Solar panel tilt angle in Kolkata is around 22 degrees',
  ]);
  assert.equal(scores.length, 3);
  assert.ok(scores[0] > scores[2] && scores[2] > scores[1], `unexpected BM25 order: ${scores.join(', ')}`);
});

test('rankMemories fuses semantic similarity, BM25, recency, salience and deduplicates near-duplicates', () => {
  const now = Date.parse('2026-12-27T00:00:00Z');
  const memories = [
    { _id: '1', content: 'My favorite dog is named Bruno.', category: 'fact', updatedAt: new Date(now - 40 * 86_400_000) },
    { _id: '2', content: 'Always deliver IEEE and Springer papers from 2024 to 2026 with direct links.', category: 'instruction', updatedAt: new Date(now - 2 * 86_400_000), salience: 1.5, helpful: 4 },
    { _id: '3', content: 'Always deliver IEEE and Springer papers from 2024 to 2026 with direct links', category: 'instruction', updatedAt: new Date(now - 3 * 86_400_000) },
    { _id: '4', content: 'I study computer science in Kolkata and work on deep learning research.', category: 'context', updatedAt: new Date(now - 1 * 86_400_000) },
  ];
  const ranked = rankMemories('Find 5 IEEE papers on deep learning from 2025', memories, { now, limit: 10 });
  assert.equal(ranked[0]._id, '2', 'most relevant high-salience rule ranks first');
  assert.ok(!ranked.some((m) => m._id === '3'), 'near-duplicate instruction is collapsed');
  assert.equal(ranked.at(-1)._id, '1', 'old unrelated fact ranks last');
});

test('markovPrior and fuseMarkovPrior sharpen ambiguous intents without overruling confident predictions', () => {
  const transitions = { papers: { build: 12, talk: 2, web: 1 } };
  const prior = markovPrior(transitions, 'papers');
  assert.ok(Array.isArray(prior) && prior.length === KINDS.length);
  const buildIdx = KINDS.indexOf('build');
  const calcIdx = KINDS.indexOf('calc');
  assert.ok(prior[buildIdx] > prior[calcIdx] * 5);
  assert.equal(markovPrior({ papers: { build: 2 } }, 'papers'), null, 'requires >= 3 transitions before activating');

  // Ambiguous tie between calc (0.38) and build (0.35) after papers -> Markov breaks tie toward build
  const chances = KINDS.map(() => 0.02);
  chances[calcIdx] = 0.38;
  chances[buildIdx] = 0.35;
  const total = chances.reduce((a, b) => a + b, 0);
  const norm = chances.map((p) => p / total);
  const fused = fuseMarkovPrior({ kind: 'calc', sure: norm[calcIdx], entropy: 0.72, chances: norm }, transitions, 'papers');
  assert.equal(fused.kind, 'build');
  assert.equal(fused.markovBoosted, true);

  // Confident prediction (>= 0.78) is untouched
  const sureGuess = { kind: 'calc', sure: 0.91, entropy: 0.12, chances: norm };
  assert.equal(fuseMarkovPrior(sureGuess, transitions, 'papers'), sureGuess);
});

test('contextual Beta-Bernoulli bandit standing differentiates models per domain and stays 1.0 when unobserved', () => {
  assert.equal(standing('lab/unseen:free', 'build'), 1);

  const nowMonth = new Date().toISOString().slice(0, 7);
  _setRecords({
    'model-a': {
      _id: 'model-a',
      counts: { [nowMonth]: { asked: 20, failed: 1, runs: 20, bad: 1, calls: 30, slips: 0 } },
      byKind: {
        build: { [nowMonth]: { asked: 16, failed: 0, runs: 16, bad: 0, calls: 24, slips: 0 } },
        screen: { [nowMonth]: { asked: 12, failed: 6, runs: 12, bad: 6, calls: 15, slips: 5 } },
      },
    },
    'model-b': {
      _id: 'model-b',
      counts: { [nowMonth]: { asked: 20, failed: 1, runs: 20, bad: 1, calls: 30, slips: 0 } },
      byKind: {
        build: { [nowMonth]: { asked: 16, failed: 6, runs: 16, bad: 5, calls: 20, slips: 4 } },
        screen: { [nowMonth]: { asked: 12, failed: 0, runs: 12, bad: 0, calls: 18, slips: 0 } },
      },
    },
  });

  assert.ok(standing('lab/model-a:free', 'build') > standing('lab/model-b:free', 'build'), 'model-a wins on build');
  assert.ok(standing('lab/model-b:free', 'screen') > standing('lab/model-a:free', 'screen'), 'model-b wins on screen');

  const leaders = banditLeaders([
    { id: 'lab/model-a:free', name: 'Model A' },
    { id: 'lab/model-b:free', name: 'Model B' },
  ]);
  const byKind = Object.fromEntries(leaders.map((l) => [l.kind, l.leader]));
  assert.equal(byKind.build, 'Model A');
  assert.equal(byKind.screen, 'Model B');
});

test('summarizeCognition extracts top intents and recurring transitions cleanly', () => {
  const s = summarizeCognition({
    adaptations: 24,
    lastKind: 'build',
    kindStats: { papers: { ok: 10, bad: 1 }, build: { ok: 8, bad: 0 }, talk: { ok: 5, bad: 0 } },
    transitions: { papers: { build: 5, remind: 1 }, web: { talk: 3 } },
  });
  assert.equal(s.adaptations, 24);
  assert.equal(s.topIntents[0].kind, 'papers');
  assert.deepEqual(s.topTransitions, [
    { from: 'papers', to: 'build', count: 5 },
    { from: 'web', to: 'talk', count: 3 },
  ]);
  assert.deepEqual(s.weakIntents, []);
  assert.deepEqual(summarizeCognition(null), { adaptations: 0, topTransitions: [], topIntents: [], weakIntents: [] });
});

test('summarizeCognition reports unreliable intents with their diagnostic signals', () => {
  const s = summarizeCognition({
    kindStats: {
      papers: { ok: 1, bad: 5 },
      build: { ok: 10, bad: 1 },
      screen: { ok: 0, bad: 4 },
      talk: { ok: 2, bad: 8 },
    },
    kindDiag: {
      papers: { dead_link: 2, tool_failure: 1, loop: 0 },
      build: { slipped: 1 },
      talk: { user_reject: 3 },
      weather: { user_reject: 4 },
    },
    transitions: {},
  });
  assert.deepEqual(s.weakIntents, [
    { kind: 'screen', reliability: 0.167, ok: 0, bad: 4, diag: {} },
    { kind: 'talk', reliability: 0.18, ok: 2, bad: 8, diag: { user_reject: 3 } },
    { kind: 'papers', reliability: 0.194, ok: 1, bad: 5, diag: { tool_failure: 1, dead_link: 2 } },
    { kind: 'weather', reliability: 0.267, ok: 0, bad: 0, diag: { user_reject: 4 } },
  ]);
  assert.ok(!s.weakIntents.some((w) => w.kind === 'build'), 'strong kind is not listed');
});

test('recordCognitionOutcome persists outcomes, transitions and capped whitelisted diagnostics once', async (t) => {
  const previousReady = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  t.after(() => {
    mongoose.connection.readyState = previousReady;
  });
  const calls = [];
  t.mock.method(UserCognition, 'updateOne', async (where, update, options) => {
    calls.push({ where, update, options });
    return {};
  });

  await recordCognitionOutcome('user-1', {
    kind: 'papers',
    prevKind: 'build',
    ok: true,
    diag: { tool_failure: 2, dead_link: 9, loop: 0, user_reject: -2, arbitrary: 4 },
  });
  assert.deepEqual(calls[0], {
    where: { userId: 'user-1' },
    update: {
      $inc: {
        adaptations: 1,
        'kindStats.papers.ok': 1,
        'transitions.build.papers': 1,
        'kindDiag.papers.tool_failure': 2,
        'kindDiag.papers.dead_link': 5,
      },
      $set: { lastKind: 'papers' },
    },
    options: { upsert: true },
  });

  await recordCognitionOutcome('user-1', { kind: 'papers', prevKind: 'build', diag: { slipped: 1 } });
  assert.deepEqual(calls[1], {
    where: { userId: 'user-1' },
    update: { $inc: { adaptations: 1, 'kindDiag.papers.slipped': 1 } },
    options: { upsert: true },
  });
  assert.equal('$set' in calls[1].update, false, 'diag-only feedback must not change lastKind');
  assert.equal('kindStats.papers.ok' in calls[1].update.$inc, false, 'diag-only feedback must not double-count outcomes');

  await recordCognitionOutcome('user-2', { kind: 'build', ok: false, diag: {} });
  assert.deepEqual(calls[2], {
    where: { userId: 'user-2' },
    update: { $inc: { adaptations: 1, 'kindStats.build.bad': 1 }, $set: { lastKind: 'build' } },
    options: { upsert: true },
  });
  assert.equal(calls.length, 3);
});

test('recordCognitionOutcome ignores invalid or empty feedback and does nothing without a database', async (t) => {
  const previousReady = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  t.after(() => {
    mongoose.connection.readyState = previousReady;
  });
  let calls = 0;
  t.mock.method(UserCognition, 'updateOne', async () => {
    calls += 1;
    return {};
  });

  await recordCognitionOutcome('', { kind: 'papers', ok: true });
  await recordCognitionOutcome('user-1', { kind: 'not_a_kind', ok: true });
  await recordCognitionOutcome('user-1', { kind: 'papers' });
  await recordCognitionOutcome('user-1', { kind: 'papers', diag: { unknown_signal: 5, loop: 0 } });
  await recordCognitionOutcome('user-1', { kind: 'papers', ok: 'yes' });
  assert.equal(calls, 0);

  mongoose.connection.readyState = 0;
  await recordCognitionOutcome('user-1', { kind: 'papers', ok: true, diag: { dead_link: 1 } });
  assert.equal(calls, 0);
});
