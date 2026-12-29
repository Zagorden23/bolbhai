import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import mongoose from 'mongoose';
import {
  consolidateWikiArticle,
  formatWikiMemoryPrompt,
  getWikiPool,
  getWikiPoolStats,
  invalidateUserWikiCache,
  learnWikipediaTopic,
  peekUserWikiEntries,
  recallWikiKnowledge,
} from './wikiMemory.js';
import { executeTool } from './tools.js';
import { buildSystemPrompt } from './agent.js';
import { pcPrompt } from './pcAgent.js';

mongoose.set('bufferCommands', false);

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
  invalidateUserWikiCache();
});

test('trained multi-domain Wikipedia knowledge pool has 13 domains, 1000+ verified articles, 365-day stability, and bi-hemispheric synapses', () => {
  const pool = getWikiPool();
  assert.ok(pool.articles.length >= 300, `expected >= 300 articles, got ${pool.articles.length}`);
  assert.equal(pool.domains.filter((d) => d.count > 0).length, 13);
  assert.ok(pool.articles.length > 1000);
  assert.equal(pool.stabilityDays, 365);
  assert.ok(pool.stats.totalSynapses >= 1000, 'synaptic connectome should be densely wired');
  assert.ok(pool.stats.callosalBridges >= 500, 'Corpus Callosum bridges should link hemispheres');
  assert.ok(pool.stats.leftCount > 0 && pool.stats.rightCount > 0 && pool.stats.bilateralCount > 0);

  for (const a of pool.articles) {
    assert.match(a.url, /^https:\/\/en\.wikipedia\.org\/wiki\//, `invalid URL for ${a.title}`);
    assert.ok(a.summary.length >= 40, `summary too short for ${a.title}`);
    assert.equal(a.embedding.length, 48, `48-dim UnderstandNet v3 embedding missing for ${a.title}`);
    assert.equal(a.stability, 365);
  }
});

test('multi-domain and multilingual (English, Bengali, Hindi) recall hits exact topics with high precision', () => {
  const cases = [
    ['Explain quantum mechanics and wave-particle duality', 'Quantum mechanics'],
    ['How does the Transformer architecture use self-attention?', 'Transformer (deep learning)'],
    ["State Bayes' theorem in probability", "Bayes' theorem"],
    ['How does CRISPR gene editing work?', 'CRISPR'],
    ['What is graphene made of?', 'Graphene'],
    ['রবীন্দ্রনাথ ঠাকুর সম্পর্কে বলো', 'Rabindranath Tagore'],
    ['সুন্দরবন কোথায় অবস্থিত?', 'Sundarbans'],
    ['Tell me about Satyendra Nath Bose', 'Satyendra Nath Bose'],
    ['What is North 24 Parganas district in West Bengal?', 'North 24 Parganas district'],
    ['भारत का संविधान क्या है?', 'Constitution of India'],
    ['What caused the Industrial Revolution?', 'Industrial Revolution'],
    ['How do plate tectonics cause earthquakes?', 'Plate tectonics'],
    ['How does GPS satellite positioning work?', 'Global Positioning System'],
    ['What is UPI Unified Payments Interface in India?', 'Unified Payments Interface'],
    ['What is Stoicism in philosophy?', 'Stoicism'],
    ['সালোকসংশ্লেষ কী?', 'Photosynthesis'],
    ['Explain the Scientific method', 'Scientific method'],
    ['What is Rabindra Sangeet?', 'Rabindra Sangeet'],
  ];

  for (const [query, expectedTitle] of cases) {
    const hits = recallWikiKnowledge(query, { limit: 3, spontaneous: true });
    assert.ok(hits.length > 0, `expected recall hit for "${query}"`);
    assert.equal(hits[0].title, expectedTitle, `expected "${expectedTitle}" at rank 1 for "${query}", got "${hits[0]?.title}"`);
    assert.ok(hits[0].url.startsWith('https://en.wikipedia.org/wiki/'));
  }
});

test('subsumed phrases and lowercase English stopwords do not trigger false acronym/generic hits', () => {
  const tfHits = recallWikiKnowledge('How does the Transformer architecture use self-attention?', { limit: 3 });
  assert.ok(!tfHits.some((h) => h.title === 'Architecture'), 'subsumed "architecture" should not pollute Transformer query');

  const whoLower = recallWikiKnowledge('who is going to win the match tonight', { limit: 3, spontaneous: true });
  assert.ok(!whoLower.some((h) => h.title === 'World Health Organization'), 'lowercase "who" must not trigger WHO');

  const whoUpper = recallWikiKnowledge('What does WHO do globally?', { limit: 3, spontaneous: true });
  assert.equal(whoUpper[0]?.title, 'World Health Organization');
});

test('a question finds its article by what the article says, an order brings up nothing', () => {
  const first = (q) => recallWikiKnowledge(q, { spontaneous: true })[0]?.title;
  assert.equal(first('who wrote gitanjali'), 'Rabindranath Tagore');
  assert.equal(first('ब्लैक होल क्या है'), 'Black hole');
  assert.equal(first('মহাত্মা গান্ধী কে ছিলেন'), 'Mahatma Gandhi');
  for (const order of ['i need a gold ring under 20000', 'book a train ticket to delhi', 'mera internet slow hai kya karu', 'what can you do for me']) assert.equal(first(order), undefined, order);
});

test('spontaneous recall stays silent on greetings, desktop controls, weather, and reminders', () => {
  const negatives = [
    'hello',
    'hi how are you',
    'increase the volume to full',
    'open youtube app from the taskbar',
    'what is the weather in Hasnabad right now',
    'remind me at 7pm to drink water',
    'thanks good job',
  ];
  for (const q of negatives) {
    const hits = recallWikiKnowledge(q, { limit: 3, spontaneous: true });
    assert.deepEqual(hits, [], `unexpected spontaneous wiki hit for "${q}": ${hits.map((h) => h.title).join(', ')}`);
  }
});

test('warm recall stays fast (< 5ms average per query across all 13 domains)', () => {
  getWikiPool();
  // Warm JIT
  recallWikiKnowledge('quantum mechanics', { limit: 3 });
  const queries = [
    'quantum mechanics',
    'transformer deep learning',
    'fourier transform',
    'crispr gene editing',
    'lithium-ion battery',
    'satyendra nath bose',
    'industrial revolution',
    'plate tectonics',
    'global positioning system',
    'unified payments interface',
    'rabindra sangeet',
    'voyager program',
  ];
  const t0 = performance.now();
  for (const q of queries) recallWikiKnowledge(q, { limit: 3, spontaneous: true });
  const avgMs = (performance.now() - t0) / queries.length;
  assert.ok(avgMs < 5, `expected warm recall < 5ms avg, measured ${avgMs.toFixed(2)}ms`);
});

test('learnWikipediaTopic fetches, encodes, wires synapses, and recalls newly learned topics in long-term memory', async () => {
  mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  globalThis.fetch = async (url) => {
    assert.match(String(url), /en\.wikipedia\.org\/w\/api\.php/);
    return Response.json({
      query: {
        pages: [
          {
            index: 1,
            pageid: 999123,
            title: 'Quantum entanglement',
            description: 'Phenomenon in quantum physics',
            extract:
              'Quantum entanglement is the phenomenon of a group of particles being generated or interacting in such a way that the quantum state of each particle cannot be described independently of the others.',
            fullurl: 'https://en.wikipedia.org/wiki/Quantum_entanglement',
            revisions: [{ timestamp: '2026-12-20T00:00:00Z' }],
          },
        ],
      },
    });
  };

  const userId = new mongoose.Types.ObjectId();
  const learned = await learnWikipediaTopic(userId, 'Quantum entanglement');
  assert.equal(learned.title, 'Quantum entanglement');
  assert.equal(learned.stability, 365);
  assert.ok(learned.synapseCount >= 1, 'should wire synapses to existing knowledge pool');
  assert.equal(peekUserWikiEntries(userId).length, 1);

  const recalled = recallWikiKnowledge('Explain quantum entanglement between particles', { userId, limit: 3, spontaneous: true });
  assert.equal(recalled[0]?.title, 'Quantum entanglement');
  assert.equal(recalled[0]?.source, 'learned');
  assert.equal(recalled[0]?.stability, 365);

  const stats = await getWikiPoolStats(userId);
  assert.equal(stats.learnedArticles, 1);
  assert.equal(stats.totalArticles, stats.trainedArticles + 1);
});

test('wiki_knowledge tool supports domains, recall, and learn actions', async () => {
  mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  globalThis.fetch = async () =>
    Response.json({
      query: {
        pages: [
          {
            index: 1,
            pageid: 888456,
            title: 'Fermi paradox',
            description: 'Contradiction between lack of evidence and high estimates for extraterrestrial life',
            extract:
              'The Fermi paradox is the discrepancy between the lack of conclusive evidence of advanced extraterrestrial life and the apparently high likelihood of its existence.',
            fullurl: 'https://en.wikipedia.org/wiki/Fermi_paradox',
            revisions: [{ timestamp: '2026-12-18T00:00:00Z' }],
          },
        ],
      },
    });

  const user = { _id: new mongoose.Types.ObjectId(), prefs: { memoryEnabled: true } };

  const domRes = await executeTool('wiki_knowledge', { action: 'domains' }, { mode: 'chat', user });
  assert.equal(domRes.isError, false);
  const domJson = JSON.parse(domRes.content);
  assert.equal(domJson.totalDomains, 13);
  assert.ok(domJson.trainedArticles >= 300);

  const recRes = await executeTool('wiki_knowledge', { action: 'recall', query: 'Satyendra Nath Bose' }, { mode: 'chat', user });
  assert.equal(recRes.isError, false);
  const recJson = JSON.parse(recRes.content);
  assert.equal(recJson.articles[0].title, 'Satyendra Nath Bose');

  const learnRes = await executeTool('wiki_knowledge', { action: 'learn', query: 'Fermi paradox' }, { mode: 'agent', user });
  assert.equal(learnRes.isError, false);
  const learnJson = JSON.parse(learnRes.content);
  assert.equal(learnJson.storedInLongTermMemory, true);
  assert.equal(learnJson.article.title, 'Fermi paradox');
  assert.equal(learnJson.article.stability, 365);
});

test('agent buildSystemPrompt and pcPrompt spontaneously inject Wikipedia knowledge only when relevant', async () => {
  const user = { _id: new mongoose.Types.ObjectId(), name: 'Riddhipan', prefs: { memoryEnabled: true } };
  const preloadedContext = {
    memoryPool: { docs: [], engrams: [], avgLen: 0 },
    wikiEntries: [],
    artifacts: [],
    routines: [],
    habits: null,
    mood: null,
  };

  const factualPrompt = await buildSystemPrompt({
    user,
    mode: 'chat',
    effort: 'medium',
    timezone: 'Asia/Kolkata',
    desktopAllowed: false,
    unattended: false,
    held: { kind: 'computer', os: '' },
    userText: 'Explain Rabindranath Tagore and Bengal Renaissance',
    devices: [],
    preloadedContext,
  });
  assert.match(factualPrompt, /## Long-Term Wikipedia Knowledge Pool/);
  assert.match(factualPrompt, /Rabindranath Tagore/);
  assert.match(factualPrompt, /https:\/\/en\.wikipedia\.org\/wiki\/Rabindranath_Tagore/);

  const casualPrompt = await buildSystemPrompt({
    user,
    mode: 'act',
    effort: 'low',
    timezone: 'Asia/Kolkata',
    desktopAllowed: true,
    unattended: false,
    held: { kind: 'computer', os: '' },
    userText: 'increase the volume to full',
    devices: [],
    preloadedContext,
  });
  assert.doesNotMatch(casualPrompt, /## Long-Term Wikipedia Knowledge Pool/);

  const hits = recallWikiKnowledge('What is Chandrayaan-3?', { limit: 2 });
  const wikiContext = formatWikiMemoryPrompt(hits);
  const pcText = pcPrompt({ mode: 'agent', userText: 'What is Chandrayaan-3?', wikiContext });
  assert.match(pcText, /Long-Term Wikipedia Knowledge Pool/);
  assert.match(pcText, /Chandrayaan-3/);
});

test('consolidateWikiArticle deduplicates cleanly in warm user cache', async () => {
  const userId = new mongoose.Types.ObjectId();
  const base = {
    title: 'Dark forest hypothesis',
    summary:
      'The dark forest hypothesis is the conjecture that many alien civilizations exist throughout the universe, but they are both silent and hostile, maintaining their undetectability for fear of being destroyed.',
    url: 'https://en.wikipedia.org/wiki/Dark_forest_hypothesis',
  };
  await consolidateWikiArticle(userId, base);
  await consolidateWikiArticle(userId, { ...base, description: 'Updated description' });
  const entries = peekUserWikiEntries(userId);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].description, 'Updated description');
});
