import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import tls from 'node:tls';
import { describeHits, describeMeasuredSettings, executeTool, settingCommand, TOOL_SPECS } from './tools.js';
import { Schedule } from '../models/Schedule.js';
import { assertPublicUrl, isPrivateIp } from '../utils/web.js';
import { computeNextRun } from '../utils/scheduleUtils.js';
import { TOOL_COUNT } from '../../../client/src/lib/utils.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
});

const runJs = async (code) => {
  const out = await executeTool('run_javascript', { code }, { mode: 'agent' });
  return { isError: out.isError, ...JSON.parse(out.content) };
};

/** Both search services are at their limit, and the sources behind them answer from here. `bing` gets the wording and returns the titles of the pages. */
function stubSearch(bing, { wiki = [], news = [] } = {}) {
  mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  mock.method(tls, 'connect', () => {
    const socket = new EventEmitter();
    setImmediate(() => socket.emit('error', new Error('stubbed tls')));
    return socket;
  });
  const asked = [];
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    asked.push(u);
    if (/keenable|parallel/.test(u.hostname)) return new Response('', { status: 429 });
    if (u.hostname.endsWith('wikipedia.org')) return Response.json({ query: { pages: wiki } });
    const titles = u.hostname === 'www.bing.com' ? bing(u.searchParams.get('q')) : news;
    const items = titles.map((t, i) => `<item><title>${t}</title><link>https://${u.hostname}/${i}</link><description>-</description></item>`);
    return new Response(`<rss><channel>${items.join('')}</channel></rss>`, { headers: { 'content-type': 'application/xml' } });
  };
  return asked;
}
const search = async (query) => executeTool('web_search', { query, max_results: 3 }, { mode: 'agent' });

test('the public pages name the real number of tools', () => {
  assert.equal(TOOL_COUNT, Object.keys(TOOL_SPECS).length);
});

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

test('a question about today gets fresh sources, not pages that share one word with it', async () => {
  const junk = ['Electric current - Wikipedia', 'CHIEF Definition - Merriam-Webster', 'Current | Future of Banking', 'Minister - definition', 'West elm'];
  const asked = stubSearch(() => junk, {
    wiki: [
      { index: 2, title: 'Asha Sen', extract: 'Asha Sen served as chief minister of West Bengal from 2011 to 2026.' },
      {
        index: 1,
        title: 'Chief Minister of West Bengal',
        extract: 'The chief minister heads the government.',
        revisions: [{ timestamp: '2026-12-20T13:13:32Z', slots: { main: { content: '{{Infobox\n| incumbent = [[Ravi Roy (politician)|Ravi Roy]]<ref>x</ref>\n| incumbentsince = 9 May 2026\n}}' } } }],
      },
    ],
    news: ['Bengal CM Ravi Roy opens a bridge'],
  });
  const out = await executeTool('web_search', { query: 'current Chief Minister of West Bengal' }, { mode: 'agent', timezone: 'Asia/Kolkata' });
  const { results } = JSON.parse(out.content);
  assert.deepEqual(results.map((r) => r.title), ['Chief Minister of West Bengal', 'Asha Sen', 'Bengal CM Ravi Roy opens a bridge']);
  assert.equal(results[0].snippet, 'Current holder: Ravi Roy, since 9 May 2026 (page updated 2026-12-20). The chief minister heads the government.');
  assert.match(results[1].snippet, /2011 to 2026/);
  assert.equal(asked.find((u) => u.hostname === 'en.wikipedia.org').searchParams.get('gsrsearch'), 'chief minister west bengal');
  const news = asked.find((u) => u.hostname === 'news.google.com').searchParams;
  assert.equal(news.get('gl'), 'IN');
  assert.match(news.get('q'), /when:30d/);
});

test('good web pages do not push Wikipedia and the news out', async () => {
  const pages = [1, 2, 3, 4, 5, 6].map((n) => `Chief minister of West Bengal ${n}`);
  stubSearch(() => pages, { wiki: [{ index: 1, title: 'Chief minister (encyclopedia)', extract: 'x' }], news: ['News page'] });
  const { results } = JSON.parse((await search('current Chief Minister of West Bengal')).content);
  const titles = results.map((r) => r.title);
  assert.ok(titles.includes(pages[0]) && titles.includes('Chief minister (encyclopedia)') && titles.includes('News page'), titles.join());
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

test('a program that never ends does not hold up the server, and Stop ends it at once', async () => {
  const stop = new AbortController();
  const startedAt = Date.now();
  const run = executeTool('run_javascript', { code: 'while (true) {}' }, { mode: 'agent', signal: stop.signal });
  setTimeout(() => stop.abort(), 1000); // only fires in time if the server is not blocked
  await assert.rejects(run, { name: 'AbortError' });
  assert.ok(Date.now() - startedAt < 3000, `took ${Date.now() - startedAt} ms`);
});

test('a web page made to be slow does not hold up the server, and the next page is read as usual', async () => {
  mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  const pages = { '/slow': '<div>'.repeat(40_000), '/fine': '<title>Rain</title><body><h1>Rain</h1><p>It rains in July.</p><a href="/more">More</a></body>' };
  globalThis.fetch = async (url) => new Response(pages[new URL(url).pathname], { headers: { 'content-type': 'text/html' } });
  for (const tool of ['read_url', 'web_inspect_dom']) {
    const stop = new AbortController();
    const startedAt = Date.now();
    const slow = executeTool(tool, { url: 'https://site.example/slow' }, { mode: 'agent', signal: stop.signal });
    setTimeout(() => stop.abort(), 500); // only fires in time if the server is not blocked
    await assert.rejects(slow, { name: 'AbortError' });
    assert.ok(Date.now() - startedAt < 3000, `${tool} took ${Date.now() - startedAt} ms`);
  }
  const read = JSON.parse((await executeTool('read_url', { url: 'https://site.example/fine' }, { mode: 'agent' })).content);
  assert.deepEqual([read.title, read.text], ['Rain', 'Rain\nIt rains in July.\nMore']);
  const looked = JSON.parse((await executeTool('web_inspect_dom', { url: 'https://site.example/fine' }, { mode: 'agent' })).content);
  assert.deepEqual([looked.title, looked.headings, looked.links], ['Rain', [{ tag: 'h1', text: 'Rain' }], [{ text: 'More', href: 'https://site.example/more' }]]);
});

test('programs started together each get their own result', async () => {
  const outs = await Promise.all([1, 2, 3].map((n) => runJs(`globalThis.x = (globalThis.x || 0) + ${n}; x`)));
  assert.deepEqual(outs.map((o) => o.result), ['1', '2', '3']);
});

test('create_schedule: "08:30 PM" is rejected as not-24h, and run_at without an offset uses the schedule timezone', async () => {
  const bad = await executeTool('create_schedule', { title: 't', prompt: 'p', schedule_type: 'daily', time: '08:30 PM', timezone: 'Asia/Kolkata' }, { mode: 'agent', user: { _id: 'u1' } });
  assert.equal(bad.isError, true);
  assert.match(bad.display.error || JSON.parse(bad.content).error, /24-hour/);
  let saved = null;
  mock.method(Schedule, 'countDocuments', async () => 0);
  mock.method(Schedule, 'create', async (doc) => {
    saved = doc;
    return { _id: 's1', ...doc, toPublic: () => ({ id: 's1', ...doc }) };
  });
  const year = new Date().getUTCFullYear() + 1;
  const once = await executeTool('create_schedule', { title: 't', prompt: 'p', schedule_type: 'once', run_at: `${year}-01-05T09:00:00`, timezone: 'Asia/Kolkata' }, { mode: 'agent', user: { _id: 'u1' } });
  assert.equal(once.isError, false, String(once.content));
  assert.equal(saved.runAt.toISOString(), `${year}-01-05T03:30:00.000Z`);
});

test('SSRF guards block IPv6 bypass encodings while keeping public IPv4/IPv6 ranges allowed', async () => {
  for (const blocked of [
    '::1',
    '::127.0.0.1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:0:127.0.0.1',
    '64:ff9b::169.254.169.254',
    '64:ff9b:1::10.0.0.1',
    '2001:0000::1',
    '2002:7f00:0001::',
    'fec0::1',
    '100::1',
    '169.254.169.254',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
  ]) {
    assert.equal(isPrivateIp(blocked), true, `expected private: ${blocked}`);
  }
  for (const allowed of ['93.184.216.34', '192.0.1.1', '198.51.99.1', '203.0.114.1', '2606:4700:4700::1111']) {
    assert.equal(isPrivateIp(allowed), false, `expected public: ${allowed}`);
  }
  await assert.rejects(assertPublicUrl(new URL('http://[::127.0.0.1]/')), (err) => /blocked/i.test(err.message) && err.final === true);
  await assert.rejects(assertPublicUrl(new URL('https://user:secret@example.com/')), (err) => /credentials/i.test(err.message) && err.final === true);
  await assert.rejects(assertPublicUrl(new URL('http://[64:ff9b::169.254.169.254]/latest/meta-data/')), /blocked/i);
});

test('computeNextRun preserves wall-clock time across DST spring-forward transitions', () => {
  // 2026-03-08 02:00 is US spring-forward in America/New_York (02:00 -> 03:00).
  // Daily 02:30 scheduled on 2026-03-08 should NOT permanently drift to 03:30 on 2026-03-09.
  const next = computeNextRun({ type: 'daily', time: '02:30', timezone: 'America/New_York' }, new Date('2026-03-08T08:00:00Z'));
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(next);
  const by = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  assert.deepEqual([by.year, by.month, by.day, by.hour, by.minute], ['2026', '03', '09', '02', '30']);
});

test('unattended Autopilot blocks ask_sign_in and karjak_cursor_action directly', async () => {
  const signIn = await executeTool('ask_sign_in', { url: 'https://example.com', site: 'Example' }, { mode: 'agent', unattended: true, user: { _id: 'u1' } });
  assert.equal(signIn.isError, true);
  assert.match(signIn.content, /unattended/i);
  const cursor = await executeTool('karjak_cursor_action', { action: 'click', x: 500, y: 500 }, { mode: 'act', unattended: true, user: { _id: 'u1' } });
  assert.equal(cursor.isError, true);
  assert.match(cursor.content, /unattended/i);
});

test('settingCommand normalizes aliases/bounds and describeMeasuredSettings/describeHits surface unverified state', () => {
  assert.deepEqual(settingCommand({ setting: 'sound', value: 'full' }), { setting: 'volume', value: 100 });
  assert.deepEqual(settingCommand({ setting: 'volume', change: '+15%' }), { setting: 'volume', change: 15 });
  assert.deepEqual(settingCommand({ setting: 'unmute' }), { setting: 'mute', value: 'off' });
  assert.deepEqual(settingCommand({ setting: 'dark_mode', value: 'toggle' }), { setting: 'dark_mode', value: 'toggle' });
  assert.deepEqual(settingCommand({ setting: 'media', value: 'skip' }), { setting: 'media', value: 'next' });
  assert.throws(() => settingCommand({ setting: 'volume', value: 150 }), /0 to 100/);
  assert.throws(() => settingCommand({ setting: 'battery', value: 50 }), /only be read/);
  assert.throws(() => settingCommand({ setting: 'page', value: 'evil;cmd' }), /plain settings page/);

  assert.match(describeMeasuredSettings([{ setting: 'volume', before: 20, now: 100, wanted: 100, reached: true }]), /20% -> 100% \(verified\)/);
  assert.match(describeMeasuredSettings([{ setting: 'volume', before: 20, now: 20, wanted: 100, reached: false }]), /NOT REACHED/);
  assert.match(describeHits([{ step: 1, role: 'Slider', name: 'Volume', before: '45%', now: '45%' }]), /UNCHANGED at 45%/);
  assert.match(describeHits([{ step: 1, role: 'CheckBox', name: 'Wi-Fi', before: 'off', now: 'on' }]), /off -> on/);
});
