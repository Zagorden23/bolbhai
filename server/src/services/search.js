import * as cheerio from 'cheerio';
import { XMLParser } from 'fast-xml-parser';
import { KEENABLE_API_KEY } from '../config.js';
import { clampInt, cleanString } from '../utils/validate.js';
import { cleanUrl, combineSignal, domainOf, readLimited, safeFetch, workingUrl } from '../utils/web.js';
import { consolidateWikiFromSearch } from './wikiMemory.js';

/* ------------------------------------------------------------------ */
/* Two search services that work without an account                     */
/* ------------------------------------------------------------------ */

/** Up to 1,000 searches an hour for each internet address. With a key of its own, which is free too, it has no such limit. */
async function askKeenable({ query, site, since, limit, signal }) {
  const res = await fetch(`https://api.keenable.ai/v1/search${KEENABLE_API_KEY ? '' : '/public'}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(KEENABLE_API_KEY ? { 'X-API-Key': KEENABLE_API_KEY } : { 'X-Keenable-Title': 'Web assistant' }) },
    body: JSON.stringify({ query, max_results: limit, snippet_max_length: 500, ...(site && { site }), ...(since && { published_after: since }) }),
    signal: combineSignal(signal, 7000),
  });
  if (!res.ok) throw new Error(`answered ${res.status}`);
  const { results } = await res.json();
  return asArray(results).map((r) => ({ title: r.title, url: r.url, snippet: r.snippet, published: r.published_at }));
}

async function callParallel(tool, args, signal, ms) {
  const res = await fetch(`https://mcp.parallel.ai/mcp?tools=${tool}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
    signal: combineSignal(signal, ms),
  });
  if (!res.ok) throw new Error(`answered ${res.status}`);
  const body = await res.text();
  const { result, error } = JSON.parse(body.split('\n').find((line) => line.startsWith('data:'))?.slice(5) || body);
  if (error || result?.isError) throw new Error('is at its limit');
  return asArray(JSON.parse(result.content[0].text).results);
}

async function askParallel({ query, also, site, since, signal }) {
  const objective = since ? `${query}. Only pages published after ${since}.` : query;
  const queries = [query, also].filter(Boolean).map((q) => (site ? `site:${site} ${q}` : q));
  const results = await callParallel('web_search', { objective, search_queries: queries }, signal, 7000);
  return results.map((r) => ({ title: r.title, url: r.url, snippet: plainPart(asArray(r.excerpts).join('\n'), query), published: r.publish_date, exact: true }));
}

/** The text of a page that does not let this server in. Not for addresses that hold a secret. */
export async function readElsewhere(url, signal) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error('is a private address');
  }
  if (u.username || u.password || /[?&#][^=]*(token|key|sig|auth|pass|secret|code)[^=]*=/i.test(url)) throw new Error('is a private address');
  const [page] = await callParallel('web_fetch', { urls: [url], full_content: true, objective: 'The full text of this page.' }, signal, 25_000);
  const text = page?.full_content || asArray(page?.excerpts).join('\n\n');
  if (!text) throw new Error('has no text');
  return { title: cleanString(page.title, 200), text };
}

/** The part of a page's text that is about the question, without the menus in front of it. */
function plainPart(markdown, query) {
  const text = markdown.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[#*|\\]+/g, ' ');
  const words = searchWords(query);
  const lines = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length > 2);
  const from = lines.findIndex((l) => l.length > 40 && words.some((w) => plainLetters(l).includes(w)));
  return lines.slice(Math.max(0, from)).join(' ').slice(0, 500);
}

/** One address for a page, however it is written. */
function pageKey(url) {
  const u = new URL(url);
  return `${u.hostname.replace(/^(www|m)\./, '')}${u.pathname.replace(/\/$/, '')}${u.search}`.toLowerCase();
}

/** Makes one list out of several. A page that two searches found comes first, the others take turns. */
export function fuse(lists) {
  const pages = new Map();
  for (const list of lists) {
    list.forEach((page, place) => {
      if (!URL.canParse(page.url || '')) return;
      const found = { ...page, url: cleanUrl(page.url) };
      const key = pageKey(found.url);
      const known = pages.get(key);
      const points = (known?.points || 0) + 1 / (10 + place);
      const snippet = [known?.snippet, found.snippet].sort((a, b) => (b?.length || 0) - (a?.length || 0))[0] || '';
      pages.set(key, { ...known, ...(known && !found.exact ? {} : found), snippet, published: known?.published || found.published, points });
    });
  }
  return [...pages.values()].sort((a, b) => b.points - a.points);
}

/**
 * Web pages for a question, best first: { title, url, snippet, published, source }. Throws when no search answers.
 * `also` is the same question in other words.
 */
export async function searchPages({ query, also = '', site = '', since = '', limit = 8, signal }) {
  const ask = { site, since, limit, signal };
  const asked = await Promise.allSettled([askKeenable({ query, ...ask }), askParallel({ query, also, ...ask }), ...(also ? [askKeenable({ query: also, ...ask })] : [])]);
  signal?.throwIfAborted();
  const lists = asked.filter((a) => a.status === 'fulfilled').map((a) => a.value);
  if (!lists.length) throw new Error(asked.map((a) => a.reason.message).join('; '));
  return Promise.all(
    fuse(lists)
      .slice(0, limit)
      .map(async ({ title, url, snippet, published, exact }) => {
        const right = exact ? url : await Promise.race([workingUrl(url), new Promise((r) => setTimeout(r, 2500, url))]);
        return { title: cleanString(title, 200) || domainOf(right), url: right, snippet, source: domainOf(right), ...(published && { published: String(published).slice(0, 10) }) };
      }),
  );
}

/* ------------------------------------------------------------------ */
/* What is left when both are at their limit, and the encyclopedia     */
/* ------------------------------------------------------------------ */

const xmlParser = new XMLParser({ ignoreAttributes: false, processEntities: true, trimValues: true });

function decodeEntities(str) {
  const s = String(str || '');
  if (!s) return '';
  try {
    return cheerio.load(`<div>${s}</div>`)('div').text().replace(/\s+/g, ' ').trim();
  } catch {
    return s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  }
}

function asArray(v) {
  if (!v) return [];
  return Array.isArray(v) ? v : [v];
}

const SEARCH_FILLER = new Set(
  'the and for how who what when where why which are was were can does did best way new with from into about between this that you your current currently now today latest'.split(' '),
);

/** Small letters without accents: an official video is called "Brahmāstra", people write "Brahmastra". */
export const plainLetters = (text) => String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function searchWords(text) {
  const all = plainLetters(text).match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  const key = all.filter((w) => w.length > 2 && !SEARCH_FILLER.has(w));
  return key.length ? key : all;
}

/** Keeps the pages that share enough words with the question. One word is not enough: "current" also finds electricity. */
function onTopic(results, words) {
  const need = Math.max(1, Math.round(words.length / 2.5));
  return results.filter((r) => {
    const text = plainLetters(`${r.title} ${r.snippet} ${r.url}`);
    const tokens = new Set(text.match(/[\p{L}\p{M}\p{N}]+/gu));
    return words.filter((w) => (w.length > 3 ? text.includes(w) : tokens.has(w))).length >= need;
  });
}

/** 'hi' or 'bn' when the text is written in that script, else 'en'. */
function searchLanguage(text) {
  if (/\p{Script=Devanagari}/u.test(text)) return 'hi';
  if (/\p{Script=Bengali}/u.test(text)) return 'bn';
  return 'en';
}

async function searchBing(query, limit, signal) {
  const url = `https://www.bing.com/search?format=rss&count=${Math.min(10, limit + 2)}&q=${encodeURIComponent(query)}`;
  const { res } = await safeFetch(url, { signal, timeoutMs: 12000 });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Bing returned ${res.status}`);
  }
  const xml = await readLimited(res, 1_200_000);
  const parsed = xmlParser.parse(xml);
  const items = asArray(parsed?.rss?.channel?.item);
  return items.slice(0, limit).map((it) => ({
    title: decodeEntities(it.title),
    url: cleanUrl(it.link),
    snippet: decodeEntities(it.description),
    source: domainOf(it.link),
    published: it.pubDate ? String(it.pubDate) : undefined,
  }));
}

async function searchGoogleNews(query, limit, signal, timezone) {
  const lang = searchLanguage(query);
  const india = lang !== 'en' || /^Asia\/(Kolkata|Calcutta)$/.test(timezone || '');
  const edition = india ? `hl=${lang === 'en' ? 'en-IN' : lang}&gl=IN&ceid=IN:${lang}` : 'hl=en-US&gl=US&ceid=US:en';
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&${edition}`;
  const { res } = await safeFetch(url, { signal, timeoutMs: 12000 });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Google News returned ${res.status}`);
  }
  const xml = await readLimited(res, 1_500_000);
  const parsed = xmlParser.parse(xml);
  const items = asArray(parsed?.rss?.channel?.item);
  return items.slice(0, limit).map((it) => {
    const title = decodeEntities(it.title);
    return {
      title,
      url: cleanUrl(it.link),
      snippet: decodeEntities(it.description).slice(0, 300),
      source: it.source ? decodeEntities(typeof it.source === 'string' ? it.source : it.source['#text'] || '') || domainOf(it.link) : domainOf(it.link),
      published: it.pubDate ? String(it.pubDate) : undefined,
    };
  });
}

/** Who holds an office now, from the fact box of its article. Empty when the page is not about an office. */
function currentHolder(page) {
  const { timestamp = '', slots } = page.revisions?.[0] || {};
  const field = (name) => {
    const raw = new RegExp(`^\\s*\\|\\s*${name}\\s*=[ \\t]*([^|\\s].*)$`, 'm').exec(slots?.main?.content || '')?.[1] || '';
    const text = raw.replace(/<ref.*?(<\/ref>|\/>)/g, '').replace(/\{\{.*?\}\}/g, '').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1');
    return decodeEntities(text).slice(0, 160);
  };
  const who = field('incumbent');
  const since = field('incumbent_?since');
  return who ? `Current holder: ${who}${since ? `, since ${since}` : ''} (page updated ${timestamp.slice(0, 10)}). ` : '';
}

async function searchWikipedia(query, limit, signal) {
  const host = `${searchLanguage(query)}.wikipedia.org`;
  // The introduction of each article says who, what and until when; the plain search only returns scraps of text.
  const url = `https://${host}/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(searchWords(query).join(' '))}&gsrlimit=${limit}&prop=extracts%7Crevisions&rvprop=content%7Ctimestamp&rvslots=main&rvsection=0&exintro=1&explaintext=1&exchars=600&exlimit=max&format=json&formatversion=2`;
  const { res } = await safeFetch(url, { signal, timeoutMs: 6000, headers: { Accept: 'application/json', 'User-Agent': 'AssistantWebSearch/2.0 (server-side; low volume)' } });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Wikipedia returned ${res.status}`);
  }
  const j = await res.json();
  return asArray(j?.query?.pages)
    .sort((a, b) => a.index - b.index)
    .map((it) => ({
      title: it.title,
      url: `https://${host}/wiki/${encodeURIComponent(String(it.title).replace(/ /g, '_'))}`,
      snippet: currentHolder(it) + cleanString(it.extract, 600).replace(/\s+/g, ' '),
      source: host,
    }));
}

/** Bing's free feed answers some wordings with random pages. The key words alone, or in reverse, usually work. */
async function searchWebPages(query, limit, signal) {
  const words = searchWords(query);
  const pages = [];
  const look = async (wording) => pages.push(...onTopic(await searchBing(wording, limit, signal), words));
  await look(query);
  if (pages.length < Math.min(3, limit)) await Promise.all([words.join(' '), [...words].reverse().join(' ')].map(look));
  return pages;
}

/** "https://www.ieee.org/x" and "ieee.org" both name the site ieee.org. */
export function siteName(raw) {
  const text = cleanString(raw, 200).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#\s,]/)[0];
  return /^([\w-]+\.)+[a-z]{2,}$/.test(text) ? text : '';
}

const FRESH = /news|latest|today|this week|breaking|202[5-9]|update|launch|released|market|stock|price|score|election|weather|current|right now|who is|who's|who won|result/i;

export async function implWebSearch(args, ctx) {
  const asked = cleanString(args.query, 300);
  const site = siteName(args.site || /\bsite:(\S+)/i.exec(asked)?.[1]);
  const query = asked.replace(/\bsite:\S+/gi, '').replace(/\b(filetype|ext):/gi, '').replace(/\s+/g, ' ').trim() || site;
  if (!query) throw new Error('A search query is required.');
  const since = /^20\d\d-\d\d-\d\d$/.test(args.since) ? args.since : '';
  const limit = clampInt(args.max_results, 1, 10, 6);
  const { signal } = ctx;
  const errors = [];
  const ask = (name, job) =>
    job.catch((e) => {
      if (signal?.aborted) throw e;
      errors.push(`${name}: ${e.message}`);
      return [];
    });
  let [web, wiki] = await Promise.all([
    ask('web search', searchPages({ query, site, since, limit, signal })),
    site ? [] : ask('encyclopedia', searchWikipedia(query, 2, signal)),
  ]);
  wiki = onTopic(wiki, searchWords(query));
  if (wiki.length && ctx.user?._id && ctx.user?.prefs?.memoryEnabled !== false) {
    consolidateWikiFromSearch(ctx.user._id, wiki);
  }
  let news = [];
  if (!web.length) {
    [web, news] = await Promise.all([
      ask('web index', searchWebPages(site ? `${query} ${site}` : query, limit, signal)),
      ask('news index', searchGoogleNews(FRESH.test(query) ? `${query} when:30d` : query, FRESH.test(query) ? 4 : 1, signal, ctx.timezone)),
    ]);
  }

  // Each source gets a place before the last pages fill up the list.
  const first = Math.max(1, limit - 2);
  const results = [...new Map([...web.slice(0, first), ...wiki, ...news, ...web.slice(first)].map((r) => [r.url, r])).values()].slice(0, limit + (news.length ? 2 : 0));
  if (!results.length) {
    throw new Error(`Web search returned no results${errors.length ? ` (${errors.join('; ')})` : ''}.`);
  }
  return {
    content: {
      query,
      note: `Today is ${new Date().toISOString().slice(0, 10)}. Where these results disagree with what you remember, the results are right.`,
      results,
    },
    display: {
      query,
      count: results.length,
      sources: results.slice(0, 6).map((r) => ({ title: r.title, url: r.url, source: r.source })),
    },
  };
}
