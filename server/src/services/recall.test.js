import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeEpisodes, pastEpisodes, rankEpisodes } from './recall.js';

const episodes = [
  {
    text: 'find 5 ieee papers on rice disease detection',
    kind: 'papers',
    tools: ['find_papers'],
    steps: ['find_papers (topic rice disease detection)'],
    wrong: null,
    own: false,
    conversationId: 'old',
  },
  {
    text: 'search blogs about crop disease',
    kind: '',
    tools: ['web_search'],
    steps: ['web_search (query crop disease blogs)'],
    wrong: { steps: ['web_search (query crop disease blogs)'], said: 'wrong, I asked for IEEE papers, not blogs' },
    wrongKind: 'web',
    own: false,
    conversationId: 'old',
  },
  {
    text: 'play kesariya on spotify',
    kind: 'play',
    tools: ['play_video'],
    steps: ['play_video (query kesariya)'],
    wrong: null,
    own: false,
    conversationId: 'old',
  },
  {
    text: 'find 5 ieee papers on wheat rust',
    kind: 'papers',
    tools: ['find_papers'],
    steps: ['find_papers (topic wheat rust)'],
    wrong: null,
    own: true,
    conversationId: 'old',
  },
  {
    text: 'find 5 ieee papers on rice blast',
    kind: 'papers',
    tools: ['find_papers'],
    steps: ['find_papers (topic rice blast)'],
    wrong: null,
    own: false,
    conversationId: 'current',
  },
];

test('ranks similar earlier episodes first and ignores unrelated ones', () => {
  const earlier = episodes.filter((e) => e.conversationId === 'old');
  const ranked = rankEpisodes('find research papers on rice disease', earlier, { limit: 3 });
  assert.ok(ranked.length >= 1);
  assert.match(ranked[0].text, /rice disease detection/);
  assert.ok(ranked.every((e) => e.kind === 'papers' || e.wrong), 'only relevant episodes are recalled');
  assert.ok(ranked[0].similarity >= 0.68);
  assert.ok(ranked[0].score >= ranked.at(-1).score);
  assert.deepEqual(rankEpisodes('', episodes), []);
  assert.deepEqual(rankEpisodes('find papers', []), []);
});

test('recall reads other chats, keeps own-only orders private unless allowed', async () => {
  const user = { _id: 'user', prefs: {} };
  const base = { query: 'find research papers on rice disease', conversationId: 'current', orders: episodes, minScore: 0 };
  const recalled = await pastEpisodes(user, base);
  assert.ok(recalled.length > 0);
  assert.ok(recalled.every((e) => !e.own), 'orders of the user\'s own AI stay private');
  assert.ok(recalled.every((e) => e.conversationId !== 'current'), 'the current chat is already in the history');
  assert.ok(recalled.some((e) => /rice disease detection/.test(e.text)));

  const withOwn = await pastEpisodes(user, { ...base, includeOwn: true });
  assert.ok(withOwn.some((e) => e.own));

  assert.deepEqual(await pastEpisodes({ _id: 'user', prefs: { memoryEnabled: false } }, base), []);
  assert.deepEqual(await pastEpisodes(user, { ...base, query: '' }), []);
});

test('describes good and bad earlier ways in a compact prompt block', () => {
  const wrongOnly = describeEpisodes([episodes[1]]);
  assert.match(wrongOnly, /was not done as the user wanted: web_search \(query crop disease blogs\)/);
  assert.match(wrongOnly, /wrong, I asked for IEEE papers, not blogs/);

  const withKind = { ...episodes[1], kind: 'web' };
  const text = describeEpisodes([episodes[0], withKind]);
  assert.match(text, /Similar orders from the user's earlier chats/);
  assert.match(text, /find_papers \(topic rice disease detection\)/);
  assert.match(text, /Not like this: web_search \(query crop disease blogs\)/);
  assert.match(text, /wrong, I asked for IEEE papers, not blogs/);
  assert.match(text, /current request always wins/);
  assert.equal(describeEpisodes([]), '');
  assert.equal(describeEpisodes(null), '');
});
