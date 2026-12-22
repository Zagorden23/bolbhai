import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { executeTool } from './tools.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
});

const runJs = async (code) => {
  const out = await executeTool('run_javascript', { code }, { mode: 'agent' });
  return { isError: out.isError, ...JSON.parse(out.content) };
};

/** Answers the search services from here; `bing` gets the wording and returns the titles of the pages. */
function stubSearch(bing) {
  mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  const asked = [];
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    asked.push(u);
    if (u.hostname.endsWith('wikipedia.org')) return Response.json({ query: { search: [] } });
    const titles = u.hostname === 'www.bing.com' ? bing(u.searchParams.get('q')) : [];
    const items = titles.map((t, i) => `<item><title>${t}</title><link>https://site${i}.example/</link><description>-</description></item>`);
    return new Response(`<rss><channel>${items.join('')}</channel></rss>`, { headers: { 'content-type': 'application/xml' } });
  };
  return asked;
}
const search = async (query) => executeTool('web_search', { query, max_results: 3 }, { mode: 'agent' });

test('web search throws away unrelated pages and asks again with the key words', async () => {
  const good = ['Monsoon in India', 'India monsoon forecast', 'Monsoon rain map'];
  stubSearch((q) => (q === 'monsoon reach india' ? good : ['Google Maps', 'Windows help', 'Maps app']));
  const { results } = JSON.parse((await search('when does the monsoon reach India')).content);
  assert.deepEqual(results.map((r) => r.title), good);
});

test('web search says it found nothing rather than returning unrelated pages', async () => {
  stubSearch(() => ['Google Maps', 'Windows help', 'Maps app']);
  const out = await search('photosynthesis in desert plants');
  assert.equal(out.isError, true);
  assert.match(out.content, /no results/);
});

test('a Hindi question is looked up in the Hindi Wikipedia and Indian news', async () => {
  const asked = stubSearch(() => []);
  await search('भारत की राजधानी');
  assert.ok(asked.some((u) => u.hostname === 'hi.wikipedia.org'));
  assert.ok(asked.some((u) => u.hostname === 'news.google.com' && u.searchParams.get('hl') === 'hi'));
});

test('the sandbox runs plain and async code', async () => {
  assert.equal((await runJs('6 * 7')).result, '42');
  assert.equal((await runJs('(async () => { const n = await Promise.resolve(20); return n + 1; })()')).result, '21');
  assert.deepEqual((await runJs('const n = await Promise.resolve(7); console.log(n);')).logs, ['[log] 7']);
});

test('the sandbox reports async errors and promises that never finish', async () => {
  assert.match((await runJs('(async () => { throw new Error("boom"); })()')).error, /boom/);
  assert.match((await runJs('new Promise(() => {})')).error, /never finishes/);
});

test('an endless chain of promises is cut off like an endless loop', async () => {
  const out = await runJs('const again = () => Promise.resolve().then(again); again()');
  assert.match(out.error, /timed out/);
});
