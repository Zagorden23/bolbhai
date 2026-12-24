import { test } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import tls from 'node:tls';
import { safeFetch, workingUrl } from '../utils/web.js';
import { zip } from './chromeBridge.js';
import { isDocument, readDocument } from './docText.js';
import { pageLinks } from './pageText.js';
import { askedPublishers, cleanTopic, pickPapers } from './papers.js';
import { fuse } from './search.js';
import { rankVideos, videoId, viewsIn } from './videos.js';
import { checkFile, downloadPath, fileLinks, implFindFile, isDownload } from './webFiles.js';

test('search: a page that both services found comes first, and is listed once', () => {
  const list = fuse([
    [{ title: 'A', url: 'https://a.org/' }, { title: 'IRCTC', url: 'https://irctc.co.in/nget?utm_source=x', snippet: 'short' }],
    [{ title: 'Book train tickets', url: 'https://www.irctc.co.in/nget', snippet: 'a longer text', exact: true }, { title: 'broken', url: 'no address' }],
  ]);
  assert.deepEqual(list.map((p) => p.url), ['https://www.irctc.co.in/nget', 'https://a.org/']);
  assert.equal(list[0].snippet, 'a longer text');
});

test('a site that exists only with "www." is opened and read that way, and the name of an app stays as it is', async (t) => {
  t.mock.method(dns, 'lookup', async (host) => {
    if (!host.startsWith('www.')) throw new Error('ENOTFOUND');
    return [{ address: '93.184.216.34' }];
  });
  t.mock.method(tls, 'connect', () => {
    const socket = new EventEmitter();
    setImmediate(() => socket.emit('error', new Error('answers only in its own country')));
    return socket;
  });
  t.mock.method(globalThis, 'fetch', async () => new Response('Welcome'));
  assert.equal(await workingUrl('https://space.example/missions?year=2026'), 'https://www.space.example/missions?year=2026');
  assert.equal(await workingUrl('notepad'), 'notepad');
  assert.equal((await safeFetch('https://space.example/')).finalUrl.hostname, 'www.space.example');
});

test('papers: only the subject is searched, whatever stands around it', () => {
  for (const [said, topic] of [
    ['top 10 research papers on 17 SDGs (2024-2026)', 'sustainable development goals'],
    ['sustainable development goals from 2024 to 2026', 'sustainable development goals'],
    ['latest IoT in agriculture', 'IoT in agriculture'],
    ['crop disease detection', 'crop disease detection'],
  ]) assert.equal(cleanTopic(said), topic, said);
});

test('papers: every named site gets its own search, and login-only lists are explained', () => {
  const { groups, notes } = askedPublishers(['IEEE', 'Scopus', 'ResearchGate', 'sciencedirect']);
  assert.deepEqual(groups.slice(0, 2).map((g) => g.length), [1, 1]);
  assert.ok(groups[2].length > 5, 'the other big publishers stand in for Scopus');
  assert.equal(notes.length, 2);
  assert.equal(askedPublishers(undefined).groups.length, 1);
});

test('papers: the asked years and number are kept, the asked sites take turns, and the same paper comes once', () => {
  const paper = (site, n, more) => ({ doi: `10.1/${site}${n}`, title: `${site} report ${n} on solar energy`, year: 2025, cited: 10 * n, impact: 1, journal: `J${site}${n % 4}`, publisher: site, ...more });
  const ieee = [...Array(8)].map((_, n) => paper('IEEE', n));
  const elsevier = [paper('Elsevier', 1), paper('Elsevier', 2, { year: 2019, cited: 9000 }), paper('Elsevier', 3), paper('Elsevier', 4, { doi: '10.1/again', title: 'IEEE report 7 on solar energy' })];
  const picked = pickPapers([ieee, elsevier], { topic: 'solar energy', count: 6, from: 2024, to: 2026, now: 2026 });
  assert.equal(picked.length, 6);
  assert.ok(picked.every((p) => p.year === 2025), 'the most cited one is from 2019 and was not asked for');
  assert.equal(picked.filter((p) => p.publisher === 'Elsevier').length, 2);
  assert.equal(new Set(picked.map((p) => p.title)).size, 6);
});

test('files: links to documents are found on a page, and a file is known by its first bytes', async (t) => {
  assert.deepEqual(
    fileLinks(pageLinks('<a href="/a/book.pdf">Book</a><a href="notes.pptx">Slides</a><a href="/home">Home</a><a href="/pdf/99">Paper</a><a href="javascript:x">x</a>'), 'https://site.org/x/').map((l) => l.url),
    ['https://site.org/a/book.pdf', 'https://site.org/x/notes.pptx', 'https://site.org/pdf/99'],
  );
  assert.deepEqual(fileLinks(pageLinks('<ul><li>Chapter 2: Acids, Bases <a href="/2.pdf">Download PDF</a></li></ul>'), 'https://site.org/').map((l) => l.title), ['Chapter 2: Acids, Bases Download PDF']);
  const id = '1EAYk18WDjIG-zp_0vLm3CsfQh_i8eXc67Jo2O9C6Vuc';
  assert.deepEqual(
    fileLinks(pageLinks(`<a href="https://docs.google.com/presentation/d/${id}/edit?usp=sharing">Slides</a><a href="https://drive.google.com/file/d/${id}/view">Notes</a><a href="https://docs.google.com/forms/d/${id}/viewform">Form</a>`), 'https://site.org/').map((l) => l.url),
    [`https://docs.google.com/presentation/d/${id}/export?format=pptx`, `https://drive.google.com/uc?export=download&id=${id}`],
    'what a teacher shares on Google is taken as the file itself',
  );
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  const answers = {
    '/book.pdf': () => new Response('%PDF-1.7', { status: 206, headers: { 'content-range': 'bytes 0-7/5000000' } }),
    '/fake.pdf': () => new Response('<html>Please log in</html>', { headers: { 'content-type': 'text/html' } }),
    '/page': () => new Response('<html>', { headers: { 'content-type': 'text/html' } }),
    '/gone.pdf': () => new Response('', { status: 404 }),
    '/shut.pdf': () => new Response('', { status: 403 }),
  };
  t.mock.method(globalThis, 'fetch', async (url) => answers[new URL(url).pathname]());
  const look = (page) => checkFile(`https://site.org${page}`);
  const { kind, size, name } = await look('/book.pdf');
  assert.deepEqual([kind, size, name], ['pdf', 5_000_000, 'book.pdf']);
  assert.deepEqual([await look('/fake.pdf'), await look('/page'), await look('/gone.pdf'), await look('/shut.pdf')], [{ unchecked: true }, { dead: true }, { dead: true }, { unchecked: true }]);
});

test('files: the asked class and chapter decide, and a file gets a name that people can read', async (t) => {
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  const results = [
    { url: 'https://www.books.example/9.pdf', title: 'Science class 9 chapter 10', snippet: 'Chapter 10 of the science book for class 9' },
    { url: 'https://www.books.example/list.pdf', title: 'Science class 10', snippet: 'Chapter 1 Chemical Reactions 1 Chapter 2 Acids 17 Chapter 3 Metals 37' },
    { url: 'https://www.books.example/hindi.pdf', title: 'विज्ञान class 10 chapter 1', snippet: 'रासायनिक अभिक्रियाएँ एवं समीकरण' },
    { url: 'https://www.books.example/10.pdf', title: 'CHAP 1.pmd', snippet: 'Chemical Reactions and Equations\n1\nCHAPTER\nThink what happens when milk is left at room temperature during summers.' },
  ];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'api.keenable.ai') return Response.json({ results });
    if (hostname.endsWith('parallel.ai')) return new Response('', { status: 429 });
    return new Response('%PDF-1.7', { status: 206, headers: { 'content-range': `bytes 0-7/${pathname.length}000000` } });
  });
  const { files } = (await implFindFile({ query: 'science class 10 chapter 1', type: 'pdf' }, {})).content;
  assert.equal(files[0].link, 'https://www.books.example/10.pdf', 'neither class 9, nor the contents pages, nor the Hindi edition');
  assert.match(files.find((f) => f.link.endsWith('list.pdf')).about, /^Begins with a list of chapters/);
  assert.match(files[0].title, /^Chemical Reactions and Equations .*…$/);
});

test('files: without a kind of file, any kind is looked for', async (t) => {
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  const results = ['a', 'b'].map((name) => ({ url: `https://www.${name}.example/notes`, title: 'Photosynthesis notes', snippet: 'Notes for class 10' }));
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'api.keenable.ai') return Response.json({ results });
    if (hostname.endsWith('parallel.ai')) return new Response('', { status: 429 });
    if (pathname === '/notes') return new Response('<a href="/photosynthesis.pdf">Photosynthesis notes</a>', { headers: { 'content-type': 'text/html' } });
    return new Response('%PDF-1.7', { status: 206, headers: { 'content-range': 'bytes 0-7/5000' } });
  });
  for (const type of [undefined, 'any']) {
    const { files } = (await implFindFile({ query: 'photosynthesis notes', type }, {})).content;
    assert.match(files[0].link, /example\/photosynthesis\.pdf$/);
  }
});

test('files: our download link works only for the file it was made for', () => {
  const query = new URLSearchParams(downloadPath('https://site.org/a.pdf', 'a.pdf').split('?')[1]);
  const sign = query.get('sign');
  assert.equal(isDownload(query.get('url'), query.get('name'), sign), true);
  assert.equal(isDownload('https://evil.example/a.pdf', 'a.pdf', sign), false);
  assert.equal(isDownload('https://site.org/a.pdf', 'a.exe', sign), false);
  for (const wrong of ['', 'x', 'ä'.repeat(32)]) assert.equal(isDownload('https://site.org/a.pdf', 'a.pdf', wrong), false);
});

test('songs: the song itself comes before lyrics, covers and remixes, unless one of these was asked for', () => {
  const videos = [
    { title: 'Kesariya (Lyrics) - Brahmastra', channel: 'Lyric Land' },
    { title: 'Kesariya cover by Asha', channel: 'Asha' },
    { title: 'Arijit Singh | Kesariya | Brahmastra | Full Song', channel: 'Arijit Music- Sk' },
    { title: 'Kesariya - Brahmāstra | Arijit Singh', channel: 'Sony Music India' },
  ];
  assert.equal(rankVideos(videos, 'Kesariya Brahmastra')[0].channel, 'Sony Music India', 'the accent in the official title does not matter');
  assert.equal(rankVideos(videos, 'play kesariya song')[0].channel, 'Sony Music India');
  assert.equal(rankVideos(videos, 'kesariya lyrics')[0].channel, 'Lyric Land');
  const covers = [{ title: 'TUM HI HO || ASHA || OFFICIAL MUSIC VIDEO', channel: 'Asha', views: 360554 }, { title: 'Aashiqui 2: Tum Hi Ho Full Song', channel: 'T-Series', views: 23242427 }];
  assert.equal(rankVideos(covers, 'Tum Hi Ho')[0].channel, 'T-Series', 'a small singer calls a cover official too');
  assert.deepEqual(['4:59 · 23,242,427 views · 184,234 likes', 'Save 510M views 3 years ago', 'Likes 9.2B Views 2017', 'Views 9,216,772,548 Likes', 'no number'].map(viewsIn), [23242427, 510e6, 9.2e9, 9216772548, 0]);
  assert.deepEqual(['https://youtu.be/BddP6PYo2gs', 'https://m.youtube.com/watch?v=BddP6PYo2gs&t=3', 'https://www.youtube.com/results?search_query=x', 'https://evil.example/watch?v=BddP6PYo2gs'].map(videoId), ['BddP6PYo2gs', 'BddP6PYo2gs', '', '']);
});

test('documents: the text of Word, PowerPoint and Excel files is read, a broken one is explained', async () => {
  const word = zip({ '[Content_Types].xml': '<x/>', 'word/document.xml': '<w:p><w:t>Dear Asha &amp; Ravi,</w:t></w:p><w:p><w:t>the exam is on Monday.</w:t></w:p>' });
  assert.equal(isDocument(word), true);
  assert.equal(isDocument(zip({ 'photo.txt': 'x' })), false);
  assert.equal((await readDocument(word)).text, 'Dear Asha & Ravi,\nthe exam is on Monday.');

  const slides = await readDocument(zip({ 'ppt/slides/slide10.xml': '<a:p><a:t>End</a:t></a:p>', 'ppt/slides/slide2.xml': '<a:p><a:t>Start</a:t></a:p>' }));
  assert.deepEqual([slides.text, slides.pages, slides.unit], ['[Slide 1]\nStart\n\n[Slide 2]\nEnd', 2, 'slide']);

  const sheet = await readDocument(zip({ 'xl/sharedStrings.xml': '<si><t>Name</t></si><si><t>Asha</t></si>', 'xl/worksheets/sheet1.xml': '<row><c t="s"><v>0</v></c><c><v>7</v></c></row><row><c t="s"><v>1</v></c><c/></row>' }));
  assert.match(sheet.text, /Name\t? ?7\nAsha/);
  await assert.rejects(readDocument(Buffer.from('PK\x03\x04 broken')), /damaged/);
});

test('documents: no kind of file gives more text than was asked for', async () => {
  const long = 'word '.repeat(50_000);
  for (const parts of [{ 'word/document.xml': `<w:p>${long}</w:p>` }, { 'content.xml': `<text:p>${long}</text:p>` }, { 'xl/worksheets/sheet1.xml': `<row><c><v>${long}</v></c></row>` }]) {
    const { text } = await readDocument(zip(parts), { maxChars: 1000 });
    assert.ok(text.length < 1100, `${Object.keys(parts)[0]} gave ${text.length} letters`);
    assert.match(text, /truncated/, 'the AI knows that there is more');
  }
});
