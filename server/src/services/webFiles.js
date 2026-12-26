import crypto from 'node:crypto';
import { JWT_SECRET } from '../config.js';
import { cleanString } from '../utils/validate.js';
import { cleanUrl, domainOf, readLimited, safeFetch } from '../utils/web.js';
import { readHtml } from './pageText.js';
import { plainLetters, searchPages, searchWords, siteName } from './search.js';

/* Files from the web: finds the document itself instead of a page about it, looks whether it really is one, and gives a
   link that saves it. */

const KINDS = {
  pdf: { label: 'PDF', ending: /\.pdf$/i, mime: /pdf/i, words: 'pdf' },
  ppt: { label: 'PowerPoint', ending: /\.(pptx?|ppsx?|odp)$/i, mime: /presentation|powerpoint/i, words: 'ppt pptx slides' },
  word: { label: 'Word', ending: /\.(docx?|odt|rtf)$/i, mime: /wordprocessing|msword|opendocument\.text|rtf/i, words: 'doc docx' },
  excel: { label: 'Excel', ending: /\.(xlsx?|ods|csv)$/i, mime: /spreadsheet|excel|csv/i, words: 'excel xlsx' },
};
// Words that say which kind of file it should be, not what it is about.
const KIND_WORDS = /\b(pdfs?|ppts?|pptx|power ?points?|presentations?|slides?|slide ?decks?|docx?|word files?|xlsx?|excel|files?|documents?|downloads?|download links?)\b/gi;

/** The kind of file that an address promises. */
function kindOfUrl(url) {
  const { pathname, searchParams, hostname } = new URL(url);
  const name = searchParams.has('format') ? `.${searchParams.get('format')}` : pathname;
  return Object.keys(KINDS).find((k) => KINDS[k].ending.test(name)) || (hostname === 'arxiv.org' && pathname.startsWith('/pdf/') ? 'pdf' : '');
}

/** What somebody shares on Google opens in an editor. This is the address of the file itself. */
function googleFile(url) {
  const [, app, id] = /^https:\/\/docs\.google\.com\/(presentation|document|spreadsheets)\/(?:u\/\d\/)?d\/([\w-]{20,})/.exec(url) || [];
  if (app) return `https://docs.google.com/${app}/d/${id}/export?format=${{ presentation: 'pptx', document: 'docx', spreadsheets: 'xlsx' }[app]}`;
  const [, file] = /^https:\/\/drive\.google\.com\/(?:file\/(?:u\/\d\/)?d\/|open\?id=|uc\?.*?\bid=)([\w-]{20,})/.exec(url) || [];
  return file ? `https://drive.google.com/uc?export=download&id=${file}` : '';
}

// Copies that were put online without the right to do so, and sites that only show a file after a login or payment.
const STOLEN = /(^|\.)(libgen|z-?lib(rary)?|sci-?hub|pdfdrive|annas-archive|oceanofpdf|vdoc|dokumen|epdf|ebin|pdfcoffee|vdocuments?|dokumenpub)\b/i;
const LOCKED = /(^|\.)(scribd|slideshare|studocu|coursehero|academia|researchgate|docsity|issuu|chegg)\./i;
const OFFICIAL = /\.(gov|edu|nic|ac|mil|int)(\.[a-z]{2})?$|\.org$/i;

async function firstBytes(res, wanted) {
  const reader = res.body?.getReader();
  const chunks = [];
  let size = 0;
  while (reader && size < wanted) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    size += value.byteLength;
  }
  await reader?.cancel().catch(() => {});
  return Buffer.concat(chunks);
}

/** What a file is by its first bytes. A web page that only calls itself "book.pdf" is none. */
function kindOf(head, name, mime) {
  const start = head.toString('latin1', 0, 4096);
  if (start.slice(0, 1024).includes('%PDF-')) return 'pdf';
  if (/^\s*(<|\{)/.test(start) || !start) return '';
  const office = start.startsWith('PK\x03\x04') || start.startsWith('\xd0\xcf\x11\xe0') || start.startsWith('{\\rtf') || /csv/i.test(mime);
  if (!office) return '';
  return Object.keys(KINDS).find((k) => KINDS[k].ending.test(name) || KINDS[k].mime.test(mime)) || ({ 'ppt/': 'ppt', 'word/': 'word', 'xl/': 'excel' })[/ppt\/|word\/|xl\//.exec(start)?.[0]] || '';
}

const lastPart = (url) => {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop());
  } catch {
    return '';
  }
};

/** Looks at the start of a file: { kind, size, name, url }, { dead } when it is not there, { unchecked } when this server may not look. */
export async function checkFile(url, { signal, ms = 6000 } = {}) {
  try {
    const { res, finalUrl } = await safeFetch(url, { signal, timeoutMs: ms, maxRedirects: 5, headers: { Range: 'bytes=0-4095', Accept: '*/*' } });
    if (!res.ok) {
      await res.body?.cancel();
      return res.status === 404 || res.status === 410 ? { dead: true } : { unchecked: true };
    }
    const given = /filename\*=(?:UTF-8'')?([^;]+)|filename="?([^";]+)"?/i.exec(res.headers.get('content-disposition') || '');
    const name = given ? lastPart(`http://x/${given[1] || given[2]}`) : lastPart(finalUrl) || lastPart(url);
    const size = Number(/\/(\d+)$/.exec(res.headers.get('content-range') || '')?.[1] || (res.status === 200 && res.headers.get('content-length')) || 0);
    const kind = kindOf(await firstBytes(res, 4096), name, res.headers.get('content-type') || '');
    // Some websites answer a program with a page that asks whether it is a person, but give a person the file.
    if (!kind) return kindOfUrl(url) ? { unchecked: true } : { dead: true };
    return { kind, size, name, url: finalUrl.toString() };
  } catch (e) {
    if (signal?.aborted) throw e;
    return { unchecked: true };
  }
}

const saysNothing = (text) => text.replace(KIND_WORDS, '').replace(/\b(click|here|open|view|get|free|as|the|full|text|link|save|now|in|new|tab)\b/gi, '').replace(/[^\p{L}]/gu, '').length < 3;

/** Which of a web page's links (pageLinks in pageText.js) lead to files: [{ url, title }]. */
export function fileLinks(links, base) {
  const found = new Map();
  for (const { href, words, line } of links) {
    if (!URL.canParse(href, base)) continue;
    const link = new URL(href, base);
    if (!/^https?:$/.test(link.protocol)) continue;
    const url = googleFile(link.href) || cleanUrl(link);
    // "Download" alone does not say what. The line of the list or table around it does.
    const title = (saysNothing(words) && line) || words;
    const says = /\/(pdf|bitstreams?)\//i.test(link.pathname) || /^(view |download |get |full[- ]text )*(as )?pdf\b/i.test(words);
    if (says || kindOfUrl(url) || url.startsWith('https://drive.google.com/uc')) found.set(url, { url, title });
  }
  return [...found.values()];
}

/** PowerPoint files that universities share in the free library Zenodo. Search services hardly list this kind of file. */
async function sharedSlides(words, signal) {
  const { res } = await safeFetch(`https://zenodo.org/api/records?${new URLSearchParams({ q: `title:(${words.join(' ')})`, type: 'presentation', file_type: 'pptx', size: '8' })}`, { signal, timeoutMs: 6000 });
  const { hits } = res.ok ? await res.json() : {};
  return (hits?.hits || []).flatMap((h) =>
    (h.files || [])
      .filter((f) => KINDS.ppt.ending.test(f.key))
      .slice(0, 1)
      .map((f) => ({ url: `https://zenodo.org/records/${h.id}/files/${encodeURIComponent(f.key)}?download=1`, title: cleanString(h.metadata?.title, 160), snippet: '' })),
  );
}

const signature = (url, name) => crypto.createHmac('sha256', JWT_SECRET).update(`file\n${name}\n${url}`).digest('base64url').slice(0, 32);
/** A link of our own that saves the file instead of only showing it. Signed, so that nobody can fetch other things through this server. */
export const downloadPath = (url, name) => `/api/files?${new URLSearchParams({ url, name, sign: signature(url, name) })}`;
export const isDownload = (url, name, sign) => {
  const [given, right] = [Buffer.from(sign), Buffer.from(signature(url, name))];
  return given.length === right.length && crypto.timingSafeEqual(given, right);
};

// Many documents are only called "CHAP 1.pmd" or "Microsoft Word - final" inside. Their first words say more.
const NO_TITLE = /^\S+\.\S+\/|\.(pmd|p65|indd|qxd|cdr|fm|tex|dvi|e?ps|pdf|rtf|odt|docx?|pptx?|xlsx?)$|^(microsoft (word|powerpoint)|powerpoint presentation|untitled|slide 1$)/i;
function readableTitle(title, snippet) {
  const start = cleanString(String(snippet || '').replace(/\s+/g, ' '), 400);
  if (!NO_TITLE.test(title) || start.length < 12) return title;
  return start.length > 90 ? `${start.slice(0, 90).replace(/\s\S*$/, '')}…` : start;
}

/** True for the front pages of a book: they name every chapter, but are none of them. */
const listsChapters = (text) => new Set((text.match(/\b(chapter|unit|lesson|module)\W{0,3}\d+/gi) || []).map((m) => m.toLowerCase())).size > 2;
const inLatin = (text) => (text.match(/\p{Script=Latin}/gu) || []).length * 2 >= (text.match(/\p{L}/gu) || []).length;
const NAMES_LANGUAGE = /\b(hindi|bengali|bangla|urdu|marathi|tamil|telugu|gujarati|punjabi|kannada|malayalam|odia|assamese|nepali|sanskrit|arabic|chinese|japanese|russian)\b/i;

const sizeText = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

export async function implFindFile(args, ctx) {
  const { signal } = ctx;
  const kind = KINDS[args.type] ? args.type : '';
  const given = /^https?:\/\//i.test(args.url || '') ? googleFile(args.url) || cleanUrl(args.url) : '';
  const query = cleanString(args.query, 200);
  if (!query && !given) throw new Error('Say which file to look for.');
  const site = siteName(args.site);
  const subject = query.replace(KIND_WORDS, ' ').replace(/\s+/g, ' ').trim() || query;
  // "Class 10, chapter 1" is another file than class 9, chapter 10, so a number has to stand there as it was said.
  const wanted = [...new Set([...searchWords(subject), ...(subject.match(/\d+/g) || [])])].map((w) => (/^\d+$/.test(w) ? new RegExp(`(?<!\\d)${w}(?!\\d)`) : w));
  const fits = (text) => (wanted.length ? wanted.filter((w) => plainLetters(text).search(w) >= 0).length / wanted.length : 1);

  let pages = [{ url: given, title: query }];
  if (!given) {
    const words = kind ? KINDS[kind].words : 'pdf';
    const [found, slides] = await Promise.allSettled([
      searchPages({ query: `${subject} ${words}`, also: `${subject} ${kind === 'ppt' ? 'powerpoint ' : ''}download`, site, limit: 14, signal }),
      kind === 'ppt' && !site ? sharedSlides(searchWords(subject), signal) : [],
    ]);
    signal?.throwIfAborted();
    if (found.reason) throw new Error(`The search does not answer now (${found.reason.message}).`);
    // "arxiv.org/abs/1706.03762" is the page of the paper "arxiv.org/pdf/1706.03762".
    pages = [...found.value, ...(slides.value || []).filter((s) => fits(s.title) > 0.6)].map((p) => ({ ...p, url: p.url.replace(/^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|html|pdf)\/([\w./-]+?)(?:v\d+)?(?:\.pdf)?$/, 'https://arxiv.org/pdf/$1') })).filter((p) => !STOLEN.test(domainOf(p.url)));
  }

  // "Class 9" on a file says that it is not the one for class 10, however well the rest fits.
  const numbered = [...subject.matchAll(/(\p{L}{3,})\s+(\d+)/gu)].map(([, word, n]) => ({ n, said: new RegExp(`${word}\\W{0,3}(\\d+)`, 'gi') }));
  const forAnother = (text) => numbered.filter(({ n, said }) => ((all) => all.length && !all.includes(n))([...text.matchAll(said)].map((m) => m[1]))).length;

  // A result can be the file itself, or a page that links to it.
  // "NCERT" is asked for and the file is on ncert.nic.in: that is the original, not somebody's copy.
  const names = new Set([...wanted, ...(subject.match(/\b[A-Z]{2,}\b/g) || []).map((w) => w.toLowerCase())]);
  const original = (url) => domainOf(url).split('.').slice(0, -1).some((part) => names.has(part));
  const direct = (url) => given === url || !!kindOfUrl(url);
  const checks = new Map();
  const check = (url, ms) => checks.get(url) || checks.set(url, checkFile(url, { signal, ms })).get(url);
  const says = (text) => (kind ? [KINDS[kind]] : Object.values(KINDS)).some((k) => k.words.split(' ').some((w) => text.toLowerCase().includes(w)));
  const candidates = new Map();
  const add = (url, title, page, bonus) => {
    const text = `${title} ${page.title} ${page.snippet || ''} ${url}`;
    const itself = page.url === url;
    const wrong = Math.max(forAnother(text), forAnother(`${title} ${url}`)) + (itself && numbered.length && listsChapters(text)) + (inLatin(query) && !NAMES_LANGUAGE.test(query) && (NAMES_LANGUAGE.test(`${title} ${url}`.replace(/[^a-z]+/gi, ' ')) || !inLatin(`${title} ${itself ? page.snippet : ''}`)));
    const points = fits(text) - 1.2 * wrong + 0.5 * fits(`${title} ${lastPart(url)}`) + (OFFICIAL.test(domainOf(url)) ? 0.3 : 0) + (original(url) ? 0.8 : 0) + (kind && kindOfUrl(url) === kind ? 1 : 0) + (kind && says(`${title} ${lastPart(url)}`) ? 0.4 : 0) + bonus;
    if (!STOLEN.test(domainOf(url)) && points > (candidates.get(url)?.points || 0)) candidates.set(url, { url, title, page, points });
  };
  pages.forEach((p, place) => direct(p.url) && add(p.url, p.title, p, 0.3 - place * 0.06));
  const firstOnes = [...candidates.values()].sort((a, b) => b.points - a.points).slice(0, 6);
  firstOnes.forEach((c) => check(c.url, 7000).catch(() => {})); // while the pages below are opened

  if (given || firstOnes.filter((c) => !kind || kindOfUrl(c.url) === kind).length < 3) {
    const toOpen = pages.filter((p) => !LOCKED.test(domainOf(p.url)) && (given || !direct(p.url))).sort((a, b) => says(b.title) - says(a.title)).slice(0, 5);
    await Promise.all(
      toOpen.map(async (page) => {
        try {
          const { res, finalUrl } = await safeFetch(page.url, { signal, timeoutMs: 8000, maxRedirects: 5 });
          if (!res.ok || !/html/i.test(res.headers.get('content-type') || '')) return void (await res.body?.cancel());
          const links = fileLinks(await readHtml('links', await readLimited(res, 2_000_000), { user: ctx.user?._id, signal }), finalUrl);
          const own = (l) => fits(`${l.title} ${lastPart(l.url)}`);
          const most = Math.max(...links.map(own));
          const worth = (l) => own(l) + (kind && kindOfUrl(l.url) === kind ? 1 : 0);
          links.sort((a, b) => worth(b) - worth(a));
          for (const link of links.filter((l) => given || own(l) > most / 2 || !most).slice(0, given ? 8 : 3)) add(link.url, link.title, page, 0.2 - pages.indexOf(page) * 0.06);
        } catch (e) {
          if (signal?.aborted) throw e; // a page that does not open is skipped
        }
      }),
    );
  }

  /** What a link on a page is called: "SQP" or "Download" alone says too little. */
  const linkTitle = (title, url, page) => {
    if (title.length > 11 && !saysNothing(title)) return title;
    const name = lastPart(url).replace(/\.\w+$/, '').replace(/[-_+\s]+/g, ' ').trim();
    const says = /\p{L}{3}/u.test(name) && !/\d{6}|[\da-f]{8} [\da-f]{4}/i.test(name) && (name.includes(' ') || fits(name) > 0);
    return [saysNothing(title) ? '' : title, says ? name : page.title].filter(Boolean).join(' · ');
  };

  const best = [...candidates.values()].sort((a, b) => b.points - a.points).slice(0, 8);
  const there = (await Promise.all(best.map(async (c) => ({ ...c, file: await check(c.url, 5000) })))).filter(({ file }) => !file.dead).sort((a, b) => b.points - !!b.file.unchecked / 2 - (a.points - !!a.file.unchecked / 2));
  const right = there.filter(({ file, url }) => !kind || (file.kind || kindOfUrl(url)) === kind);
  const checked = right.length ? right : there; // slides as a PDF are better than no slides
  const same = new Set();
  const files = checked
    .filter(({ file, url }) => {
      const key = file.unchecked ? url : `${file.kind} ${file.size || url}`;
      return !same.has(key) && same.add(key);
    })
    .slice(0, 5)
    .map(({ url, title, page, file }) => ({
      title: (page.url === url ? readableTitle(title, page.snippet) : linkTitle(title, url, page)) || file.name || lastPart(url),
      type: KINDS[file.kind || kindOfUrl(url)]?.label || 'File',
      ...(file.size && { size: sizeText(file.size) }),
      source: domainOf(url),
      link: url,
      name: file.name || lastPart(url) || 'file',
      ...(file.unchecked && { not_checked: true }),
      about: page.url === url ? (listsChapters(page.snippet || '') ? 'Begins with a list of chapters, so it is the front pages or a whole book: ' : '') + cleanString(page.snippet, 200) : cleanString(`Found on: ${page.title}`, 200),
    }));

  if (!files.length) {
    const others = pages.filter((p) => p.url && !given).slice(0, 4).map((p) => ({ title: p.title, url: p.url }));
    throw new Error(`No ${kind ? KINDS[kind].label : ''} file for this was found${given ? ' at that address' : ''}. Try once more with other words${others.length ? `, or give the user these pages about it: ${JSON.stringify(others)}` : ''}.`);
  }
  return {
    content: {
      note: `${right.length ? '' : `There is no ${KINDS[kind].label} file for this, only these: say so first. `}The user sees these files on a card, with a button that saves them. Say which one fits best ("about" shows what is in it: look at class, year and language). ${files.some((f) => f.not_checked) ? '"not_checked" means that this website does not let programs look, so say that this link could not be tested. ' : ''}If none is what they asked for, say so.`,
      files: files.map(({ name, ...f }) => f),
    },
    display: { count: files.length, files: files.map(({ name, about, ...f }) => ({ ...f, ...(!f.not_checked && { save: downloadPath(f.link, name) }) })) },
  };
}
