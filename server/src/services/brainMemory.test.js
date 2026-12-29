import { test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { Memory } from '../models/Memory.js';
import {
  buildBrainConnectome,
  buildSynapses,
  classifyHemisphere,
  computePlasticityUpdates,
  formatBrainMemoryPrompt,
  getCachedMemories,
  hydrateEngrams,
  invalidateUserMemoryCache,
  isContradictory,
  removeCachedMemory,
  sensoryDrive,
  stimulateMemoryNetwork,
  upsertCachedMemory,
} from './brainMemory.js';

test('classifyHemisphere routes analytical rules Left, holistic taste Right, and hybrid engrams Bilateral', () => {
  const leftRule = classifyHemisphere('Never return broken URLs; always cite IEEE DOI links from 2024.', 'instruction', { fromCorrection: true });
  assert.equal(leftRule.hemisphere, 'left');
  assert.equal(leftRule.cortex, 'procedural');
  assert.equal(leftRule.valence, -1);
  assert.ok(leftRule.arousal >= 1.5);

  const rightPref = classifyHemisphere('Prefers a warm friendly tone and loves creative visual storytelling.', 'preference');
  assert.equal(rightPref.hemisphere, 'right');
  assert.equal(rightPref.cortex, 'affective');
  assert.equal(rightPref.valence, 1);

  const bilateral = classifyHemisphere('Always design my React SQL dashboard in a warm dark cocoa aesthetic.', 'fact');
  assert.equal(bilateral.hemisphere, 'bilateral');

  const override = classifyHemisphere('Plain note', 'fact', { explicitHemisphere: 'right' });
  assert.equal(override.hemisphere, 'right');
});

test('sensoryDrive shifts thalamic balance between Left analytical and Right holistic channels', () => {
  const analytical = sensoryDrive('Find 5 IEEE papers from 2025 on SQL query optimization algorithms', {
    mode: 'research',
    interpretation: { kind: 'papers', count: 5, years: { from: 2025, to: 2025 }, sites: ['ieee'] },
  });
  const holistic = sensoryDrive('Design a warm visual aesthetic theme that feels friendly and creative', {
    mode: 'create',
    screenContext: { source: 'stage' },
    mood: { tone: 'excited' },
    interpretation: { kind: 'build', intents: ['build', 'talk'], reference: { type: 'correction' } },
  });
  assert.ok(analytical.leftDrive > analytical.rightDrive, `expected left > right, got ${JSON.stringify(analytical)}`);
  assert.ok(holistic.rightDrive > holistic.leftDrive, `expected right > left, got ${JSON.stringify(holistic)}`);
  assert.ok(holistic.callosalGain > analytical.callosalGain, 'multi-intent + correction raises Corpus Callosum gain');
  assert.ok(holistic.affectiveGain > analytical.affectiveGain, 'correction + mood raises amygdala gain');
});

test('Corpus Callosum spreading activation wakes a linked Right preference from a Left analytical query', () => {
  const now = Date.parse('2026-12-27T00:00:00Z');
  const memories = [
    {
      _id: 'left_ieee',
      content: 'Always cite IEEE and Springer papers with exact DOI links from 2024 to 2026.',
      category: 'instruction',
      hemisphere: 'left',
      updatedAt: new Date(now - 86_400_000),
      synapses: [{ targetId: 'right_style', weight: 0.88, kind: 'callosal', hemisphere: 'right', coFires: 4 }],
    },
    {
      _id: 'right_style',
      content: 'Prefers warm editorial summaries with short executive takeaways first.',
      category: 'preference',
      hemisphere: 'right',
      updatedAt: new Date(now - 5 * 86_400_000),
      synapses: [{ targetId: 'left_ieee', weight: 0.88, kind: 'callosal', hemisphere: 'left', coFires: 4 }],
    },
    {
      _id: 'right_unrelated',
      content: 'Enjoys weekend hiking trips in Darjeeling during autumn.',
      category: 'context',
      hemisphere: 'right',
      updatedAt: new Date(now - 5 * 86_400_000),
      synapses: [],
    },
  ];

  const net = stimulateMemoryNetwork('Find 5 IEEE papers with DOI links from 2025', memories, { now, mode: 'research' });
  const styleNode = net.nodes.find((n) => n.id === 'right_style');
  const unrelatedNode = net.nodes.find((n) => n.id === 'right_unrelated');

  assert.ok(styleNode.spreadBoost > 0.05, `expected Corpus Callosum spreadBoost on linked Right memory, got ${styleNode.spreadBoost}`);
  assert.ok(styleNode.activation > unrelatedNode.activation, 'linked Right memory outranks unrelated Right memory');
  assert.ok(net.callosalBridges.length >= 1, 'Corpus Callosum firing event is recorded');
  assert.equal(net.callosalBridges[0].fromHemisphere, 'left');
  assert.equal(net.callosalBridges[0].toHemisphere, 'right');

  const prompt = formatBrainMemoryPrompt(net);
  assert.match(prompt, /## Left Hemisphere — Rules/);
  assert.match(prompt, /## Right Hemisphere — Preferences/);
  assert.match(prompt, /## Corpus Callosum — Active cross-hemispheric links/);
});

test('inhibitory synapses wire newer contradicting rules to suppress stale rules without deleting them', () => {
  const now = Date.parse('2026-12-27T00:00:00Z');
  assert.equal(isContradictory('Always answer in Bengali.', 'Always answer in English.', 0.7, 0.5), true);

  const memories = [
    {
      _id: 'old_rule',
      content: 'Always answer in English with long verbose paragraphs.',
      category: 'instruction',
      hemisphere: 'left',
      updatedAt: new Date(now - 20 * 86_400_000),
    },
    {
      _id: 'new_rule',
      content: 'Always answer in Bengali with concise bullet points.',
      category: 'instruction',
      hemisphere: 'left',
      updatedAt: new Date(now - 1 * 86_400_000),
    },
  ];

  const engrams = hydrateEngrams(memories);
  const newSynapses = buildSynapses(engrams[1], engrams);
  assert.ok(newSynapses.some((s) => s.targetId === 'old_rule' && s.kind === 'inhibitory'), 'newer rule creates inhibitory synapse');

  const net = stimulateMemoryNetwork('Explain photosynthesis to me', memories, { now });
  const newNode = net.nodes.find((n) => n.id === 'new_rule');
  const oldNode = net.nodes.find((n) => n.id === 'old_rule');
  assert.equal(oldNode.inhibited, true);
  assert.ok(newNode.activation > oldNode.activation, 'newer rule dominates inhibited older rule');
});

test('Ebbinghaus stability and amygdala arousal preserve consolidated high-salience engrams over time', () => {
  const now = Date.parse('2026-12-27T00:00:00Z');
  const thirtyDaysAgo = new Date(now - 30 * 86_400_000);
  const memories = [
    {
      _id: 'fragile',
      content: 'User works on solar grid forecasting models.',
      category: 'context',
      hemisphere: 'right',
      stability: 6,
      arousal: 1.0,
      salience: 0.9,
      lastStimulatedAt: thirtyDaysAgo,
      updatedAt: thirtyDaysAgo,
    },
    {
      _id: 'consolidated',
      content: 'User builds deep learning solar grid forecasting systems.',
      category: 'context',
      hemisphere: 'right',
      stability: 120,
      arousal: 1.55,
      salience: 1.6,
      helpful: 4,
      lastStimulatedAt: thirtyDaysAgo,
      updatedAt: thirtyDaysAgo,
    },
  ];

  const net = stimulateMemoryNetwork('solar grid forecasting', memories, { now });
  const cNode = net.nodes.find((n) => n.id === 'consolidated');
  const fNode = net.nodes.find((n) => n.id === 'fragile');
  assert.ok(cNode.activation > fNode.activation, `expected consolidated (${cNode.activation}) > fragile (${fNode.activation})`);
});

test('computePlasticityUpdates executes Dopamine LTP with Hebbian callosal co-wiring and bounded LTD', () => {
  const memories = [
    { _id: 'm_left', content: 'Always format tables in Markdown with units.', category: 'instruction', hemisphere: 'left', stability: 21, salience: 1.0, fires: 2, synapses: [] },
    { _id: 'm_right', content: 'Prefers concise executive summaries before details.', category: 'preference', hemisphere: 'right', stability: 21, salience: 1.0, fires: 1, synapses: [] },
  ];

  const ltp = computePlasticityUpdates(memories, ['m_left', 'm_right'], { outcome: 'positive', explicitRating: true });
  assert.equal(ltp.length, 2);
  const leftUpd = ltp.find((u) => u.id === 'm_left');
  const rightUpd = ltp.find((u) => u.id === 'm_right');
  assert.ok(leftUpd.stability > 21, 'LTP extends Ebbinghaus stability');
  assert.ok(leftUpd.salience > 1.0, 'LTP boosts salience');
  assert.equal(leftUpd.fires, 3);
  assert.equal(leftUpd.helpful, 1);
  assert.ok(leftUpd.synapses.some((s) => s.targetId === 'm_right' && s.kind === 'callosal' && s.coFires === 1), 'Hebbian co-firing wires Left -> Right Corpus Callosum synapse');
  assert.ok(rightUpd.synapses.some((s) => s.targetId === 'm_left' && s.kind === 'callosal' && s.coFires === 1), 'Hebbian co-firing wires Right -> Left Corpus Callosum synapse');

  // LTD dampens safely without deleting or dropping below floors
  const ltd = computePlasticityUpdates(
    [{ ...memories[0], salience: 0.26, stability: 3.1 }],
    ['m_left'],
    { outcome: 'negative', explicitRating: true },
  );
  assert.ok(ltd[0].salience >= 0.25 && ltd[0].salience < 0.26);
  assert.ok(ltd[0].stability >= 3);
});

test('buildBrainConnectome hydrates legacy memories and computes accurate bi-hemispheric graph telemetry', () => {
  const legacyMemories = [
    { _id: 'a1', content: 'Always verify Python code with unit tests before answering.', category: 'instruction' },
    { _id: 'a2', content: 'Working on a Python deep learning thesis in Kolkata.', category: 'context' },
    { _id: 'a3', content: 'Prefers clean minimal dashboards with warm tones.', category: 'preference' },
  ];
  const graph = buildBrainConnectome(legacyMemories, {
    neural: { totalStimulations: 9, callosalTransfers: 5, ltpEvents: 8, ltdEvents: 1, lastLeftDrive: 0.56, lastRightDrive: 0.44 },
  });
  assert.equal(graph.stats.totalMemories, 3);
  assert.ok(graph.stats.leftCount >= 1 && graph.stats.rightCount >= 1);
  assert.ok(graph.edges.some((e) => e.kind === 'callosal'), 'shared Python domain auto-wires a Corpus Callosum bridge');
  assert.equal(graph.stats.totalStimulations, 9);
  assert.equal(graph.stats.ltpEvents, 8);
});

test('sensoryDrive responds to both mood.tone and mood.mood', async () => {
  const { sensoryDrive } = await import('./brainMemory.js');
  const neutral = sensoryDrive('summarize this', { mood: { mood: 'neutral' } });
  const stressed = sensoryDrive('summarize this', { mood: { mood: 'frustrated' } });
  assert.ok(stressed.affectiveGain > neutral.affectiveGain, 'mood.mood raises affectiveGain');
  assert.ok(stressed.rightDrive > neutral.rightDrive, 'mood.mood activates right/limbic drive');
});

test('spontaneous entity resonance spikes exact project/folder memories into Spontaneous Recall immediately', () => {
  const now = Date.parse('2026-12-29T00:00:00Z');
  const memories = [
    {
      _id: 'ctx_folder',
      content: 'My SolarGrid thesis folder is stored at D:\\Projects\\SolarGrid on my laptop.',
      category: 'context',
      hemisphere: 'right',
      updatedAt: new Date(now - 10 * 86_400_000),
    },
    {
      _id: 'ctx_other',
      content: 'Enjoys drinking Darjeeling tea every Sunday afternoon.',
      category: 'context',
      hemisphere: 'right',
      updatedAt: new Date(now - 1 * 86_400_000),
    },
  ];
  const net = stimulateMemoryNetwork('open my SolarGrid thesis folder', memories, { now, mode: 'act' });
  assert.equal(net.ranked[0]._id, 'ctx_folder');
  const folderNode = net.nodes.find((n) => n.id === 'ctx_folder');
  const otherNode = net.nodes.find((n) => n.id === 'ctx_other');
  assert.ok(folderNode.activation > otherNode.activation + 0.25, 'entity-matched memory surges decisively');
  const prompt = formatBrainMemoryPrompt(net);
  assert.match(prompt, /## Spontaneous Recall — Directly relevant memories/);
  assert.match(prompt, /SolarGrid/);
});

test('warm pre-hydrated memory cache avoids repeat DB scans and reflects instant write-through upserts/deletes', async (t) => {
  const prevReady = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  invalidateUserMemoryCache();
  t.after(() => {
    mongoose.connection.readyState = prevReady;
    invalidateUserMemoryCache();
  });

  const userId = new mongoose.Types.ObjectId();
  let findCalls = 0;
  const rows = [
    { _id: new mongoose.Types.ObjectId(), content: 'Lives in Barasat, West Bengal.', category: 'context', hemisphere: 'right', updatedAt: new Date() },
  ];
  const chain = (out) => ({ sort: () => ({ limit: () => ({ lean: async () => out }) }) });
  t.mock.method(Memory, 'find', () => {
    findCalls += 1;
    return chain(rows);
  });

  const first = await getCachedMemories(userId);
  const second = await getCachedMemories(userId);
  assert.equal(findCalls, 1, 'second read hits warm RAM cache with zero DB queries');
  assert.equal(first, second);

  const addedId = new mongoose.Types.ObjectId();
  upsertCachedMemory(userId, { _id: addedId, content: 'Always reply concisely in Bengali.', category: 'instruction', updatedAt: new Date() });
  const afterUpsert = await getCachedMemories(userId);
  assert.equal(findCalls, 1, 'write-through upsert keeps cache hot without DB reload');
  assert.equal(afterUpsert.docs.length, 2);
  assert.ok(afterUpsert.engrams.some((e) => e.id === String(addedId)));

  removeCachedMemory(userId, addedId);
  const afterDelete = await getCachedMemories(userId);
  assert.equal(afterDelete.docs.length, 1);
  assert.equal(findCalls, 1);
});
