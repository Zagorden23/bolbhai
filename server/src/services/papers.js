import { setTimeout as sleep } from 'node:timers/promises';
import { OPENALEX_API_KEY } from '../config.js';
import { clampInt, cleanString } from '../utils/validate.js';
import { combineSignal, domainOf } from '../utils/web.js';
import { plainLetters } from './search.js';
import { checkFile } from './webFiles.js';

/* Research papers. The search is in a free index of all papers (OpenAlex, else Crossref), not on the web: only there can
   it hold the asked years and publishers, and put the papers first that other researchers use. */

// id: in OpenAlex, member: in Crossref. The ones marked asked are used only when the user names them.
const PUBLISHERS = [
  { site: 'IEEE Xplore', names: /ieee/, id: 'P4310319808', member: 263 },
  { site: 'ScienceDirect', names: /science ?direct|elsevier|cell press/, id: 'P4310320990', member: 78 },
  { site: 'Springer Nature', names: /springer|nature|\bbmc\b/, id: 'P4310319965', member: 297 },
  { site: 'Wiley', names: /wiley/, id: 'P4310320595', member: 311 },
  { site: 'Taylor & Francis', names: /taylor|tandf/, id: 'P4310320547', member: 301 },
  { site: 'SAGE', names: /\bsage/, id: 'P4310320017', member: 179 },
  { site: 'ACM', names: /\bacm\b/, id: 'P4310319798', member: 320 },
  { site: 'Oxford Academic', names: /oxford|\boup\b/, id: 'P4310311648', member: 286 },
  { site: 'Cambridge', names: /cambridge/, id: 'P4310311721', member: 56 },
  { site: 'Science', names: /aaas|science\.org|^science$/, id: 'P4310315823', member: 221 },
  { site: 'PNAS', names: /pnas/, id: 'P4310320052', member: 341 },
  { site: 'ACS', names: /\bacs\b|american chemical/, id: 'P4310320006', member: 316 },
  { site: 'RSC', names: /\brsc\b|society of chemistry/, id: 'P4310320556', member: 292 },
  { site: 'IOP', names: /\biop\b/, id: 'P4310320083', member: 266 },
  { site: 'Emerald', names: /emerald/, id: 'P4310319811', member: 140 },
  { site: 'BMJ', names: /\bbmj\b/, id: 'P4310319945', member: 239 },
  { site: 'JAMA', names: /jama|\bama\b/, id: 'P4310320259', member: 10 },
  { site: 'PLOS', names: /plos/, id: 'P4310315706', member: 340 },
  { site: 'MDPI', names: /mdpi/, id: 'P4310310987', member: 1968, asked: true },
  { site: 'Frontiers', names: /frontiers/, id: 'P4310320527', member: 1965, asked: true },
];
const TOP = PUBLISHERS.filter((p) => !p.asked);

const NOT_A_PAPER = /^\W*(correction|erratum|corrigendum|retract|editorial|(front|back) ?matter|table of contents|index|preface|book review|call for papers)/i;
const SMALL_WORDS = new Set('a an and are as at by for from in into is its of on or the to toward towards via with'.split(' '));

const plain = (text) => String(text || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
// Cut to five letters, "goal" and "goals" or "detect" and "detection" are the same word.
const stems = (text) => [...new Set((plainLetters(plain(text)).match(/[\p{L}\p{N}]+/gu) || []).filter((w) => !SMALL_WORDS.has(w)).map((w) => w.slice(0, 5)))];

/** The subject alone: "top 10 research papers on the 17 SDGs (2024-2026)" is about "sustainable development goals". */
export function cleanTopic(raw) {
  return cleanString(raw, 300)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(?:from|between|since|after|in)?\s*(?:19|20)\d\d\b(?:\s*(?:-|–|to|and)\s*(?:19|20)\d\d\b)?/gi, ' ')
    .replace(/\b(?:(?:top|best|latest|recent|newest|relevant|important|most[- ]cited|good|\d+)\s+)*(?:research |journal |scientific |review )?(?:papers?|articles?|publications?|journals?)\b(?:\s+(?:on|about|of|for|in|related to))?/gi, ' ')
    .replace(/\b(?:all\s+)?(?:the\s+)?(?:17\s+)?(?:un\s+)?sdgs\b/gi, ' sustainable development goals ')
    .replace(/\bsdg\b/gi, ' sustainable development goal ')
    .replace(/\b(?:all\s+)?(?:the\s+)?17\s+(?=sustainable development goals)/gi, ' ')
    .replace(/[^\p{L}\p{M}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^(?:top|best|latest|recent|the|on|about)\s+/i, '')
    .trim();
}

/** Which publishers to ask. Every named one gets a search of its own, so that a big one does not push out the others. */
export function askedPublishers(sites) {
  const names = (Array.isArray(sites) ? sites : String(sites || '').split(',')).map((s) => cleanString(s, 60).toLowerCase()).filter(Boolean);
  const named = PUBLISHERS.filter((p) => names.some((n) => p.names.test(n))).slice(0, 4);
  const others = names.filter((n) => !PUBLISHERS.some((p) => p.names.test(n)));
  const groups = named.map((p) => [p]);
  if (others.length || !named.length) groups.push(TOP.filter((p) => !named.includes(p)));
  const notes = [];
  if (/scopus|web of science/.test(others)) notes.push('Scopus and Web of Science are lists behind a login, not places where papers are; these papers come from the big publishers that they cover, with links to the publisher itself. Whether one of them is in Scopus was not checked, so do not claim it.');
  if (/researchgate|academia/.test(others)) notes.push('ResearchGate only holds copies that authors upload, so the links go to the original at the publisher.');
  if (/scholar/.test(others)) notes.push('Google Scholar is a search page; the links go to the papers themselves.');
  return { groups, notes };
}

async function getJson(url, signal, ms = 12_000) {
  for (let again = 3; ; again -= 1) {
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: combineSignal(signal, ms) });
    if (res.ok) return res.json();
    await res.body?.cancel();
    const usedUp = Number(res.headers.get('x-ratelimit-remaining') ?? 99) < 10; // for today, so waiting does not help
    if (res.status !== 429 || usedUp || !again) throw new Error(`The index of papers answered ${res.status}`);
    await sleep(700 + Math.random() * 900, null, { signal }); // too many at once
  }
}

function abstractOf(index) {
  const words = [];
  for (const [word, places] of Object.entries(index || {})) for (const at of places) words[at] = word;
  return plain(words.join(' ')).replace(/^abstract\W*/i, '');
}

const FIELDS = 'doi,title,publication_year,cited_by_count,fwci,authorships,primary_location,best_oa_location,abstract_inverted_index';
const withKey = (query) => new URLSearchParams({ ...query, select: FIELDS, ...(OPENALEX_API_KEY && { api_key: OPENALEX_API_KEY }) });
const fromOpenAlex = (w) => ({
  title: plain(w.title),
  year: w.publication_year,
  cited: w.cited_by_count || 0,
  impact: w.fwci || 0,
  authors: (w.authorships || []).map((a) => a.author?.display_name).filter(Boolean),
  journal: plain(w.primary_location?.source?.display_name),
  publisher: PUBLISHERS.find((p) => w.primary_location?.source?.host_organization_lineage?.some((id) => id.endsWith(p.id)))?.site,
  doi: String(w.doi || '').replace(/^https?:\/\/doi\.org\//i, ''),
  pdf: w.best_oa_location?.pdf_url || '',
  about: abstractOf(w.abstract_inverted_index),
});

async function openAlex(topic, publishers, { from, to, free, everywhere }, signal) {
  const filter = [
    `publication_year:${from}-${to}`,
    'type:article|review|conference-paper',
    'is_retracted:false',
    `primary_location.source.host_organization_lineage:${publishers.map((p) => p.id).join('|')}`,
    ...(free ? ['open_access.is_oa:true'] : []),
    ...(everywhere ? [] : [`title.search:${topic}`]),
  ].join(',');
  const { results = [] } = await getJson(`https://api.openalex.org/works?${withKey({ filter, per_page: '50', ...(everywhere ? { search: topic } : { sort: 'fwci:desc' }) })}`, signal);
  return results.map(fromOpenAlex);
}

let crossrefLine = Promise.resolve(); // it answers one question at a time

/** When the first index has no room left for today. It knows no free PDFs and few summaries, those are looked up one by one. */
async function crossref(topic, publishers, { from, to }, signal) {
  const query = new URLSearchParams({
    'query.title': topic,
    filter: [`from-pub-date:${from}`, `until-pub-date:${to}`, 'type:journal-article', 'type:proceedings-article', ...publishers.map((p) => `member:${p.member}`)].join(','),
    rows: '100',
    select: 'DOI,title,author,container-title,issued,is-referenced-by-count,member',
  });
  const job = crossrefLine.then(() => getJson(`https://api.crossref.org/works?${query}`, signal, 20_000));
  crossrefLine = job.catch(() => {});
  const { message } = await job;
  return (message?.items || []).map((w) => ({
    title: plain(w.title?.[0]),
    year: w.issued?.['date-parts']?.[0]?.[0],
    cited: w['is-referenced-by-count'] || 0,
    impact: 0,
    authors: (w.author || []).map((a) => [a.given, a.family].filter(Boolean).join(' ') || a.name).filter(Boolean),
    journal: plain(w['container-title']?.[0]),
    publisher: PUBLISHERS.find((p) => String(p.member) === String(w.member))?.site,
    doi: w.DOI || '',
    bare: true,
  }));
}

async function lookUp(paper, signal) {
  if (!paper.bare) return paper;
  const w = await getJson(`https://api.openalex.org/works/doi:${encodeURIComponent(paper.doi)}?${withKey({})}`, signal, 5000).catch(() => null);
  signal?.throwIfAborted();
  return w ? { ...paper, ...fromOpenAlex(w), title: paper.title, year: paper.year, publisher: paper.publisher } : paper;
}

/** How well a paper fits: is its title about the subject, and do other researchers use it, for its age? */
function points(paper, topic, now) {
  const asked = stems(topic);
  const title = stems(paper.title);
  const hits = asked.filter((w) => title.includes(w)).length;
  const focus = asked.length ? (hits / asked.length) * (0.5 + 0.5 * Math.min(1, (hits * 2) / Math.max(1, title.length))) : 0;
  const perYear = paper.cited / Math.max(0.5, now - paper.year + 0.5);
  const overview = /\b(review|survey|overview|progress|road ?map|state[- ]of[- ]the[- ]art)\b/i.test(paper.title) ? 0.05 : 0;
  return 0.55 * focus + 0.35 * Math.min(1, Math.log10(1 + perYear) / 2.5) + 0.1 * Math.min(1, Math.log10(1 + paper.impact) / 2) + overview;
}

/** Takes turns between the asked publishers, and lets no single year or journal fill the list. */
export function pickPapers(groups, { topic, count, from, to, now = new Date().getFullYear() }) {
  const seen = new Set();
  const lists = groups.map((papers) =>
    papers
      .filter((p) => p.doi && p.title && p.year >= from && p.year <= to && !NOT_A_PAPER.test(p.title))
      .map((p) => ({ ...p, points: points(p, topic, now) }))
      .sort((a, b) => b.points - a.points)
      .filter((p) => {
        const key = p.title.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
        return !seen.has(key) && seen.add(key);
      }),
  );
  const most = { year: from === to ? count : Math.ceil(count * 0.5), journal: Math.max(2, Math.ceil(count / 5)), publisher: lists.length > 1 ? count : Math.ceil(count * 0.4) };
  const used = {};
  const taken = [];
  for (const strict of [true, false]) {
    let found = true;
    while (found && taken.length < count) {
      found = false;
      for (const list of lists) {
        if (taken.length >= count) break;
        const at = list.findIndex((p) => !strict || Object.keys(most).every((k) => (used[`${k} ${p[k]}`] || 0) < most[k]));
        if (at < 0) continue;
        const [paper] = list.splice(at, 1);
        for (const k of Object.keys(most)) used[`${k} ${paper[k]}`] = (used[`${k} ${paper[k]}`] || 0) + 1;
        taken.push(paper);
        found = true;
      }
    }
  }
  return taken;
}

const SITES = {
  'sciencedirect.com': 'ScienceDirect',
  'ieeexplore.ieee.org': 'IEEE Xplore',
  'link.springer.com': 'SpringerLink',
  'nature.com': 'Nature',
  'cell.com': 'Cell Press',
  'thelancet.com': 'The Lancet',
};

/** Asks the register of all papers whether this one is real, and where its page is. Gives null for one that is not. */
async function publisherPage(paper, signal) {
  const doi = `https://doi.org/${paper.doi}`;
  const res = await fetch(`https://doi.org/api/handles/${encodeURIComponent(paper.doi).replace(/%2F/gi, '/')}?type=URL`, { signal: combineSignal(signal, 6000) }).catch(() => null);
  signal?.throwIfAborted();
  if (res?.status === 404) return null;
  const page = res?.ok ? (await res.json().catch(() => null))?.values?.find((v) => v.type === 'URL')?.data?.value : '';
  if (!page || !URL.canParse(page)) return { ...paper, link: doi, checked: !!page };
  const link = page.replace(/^http:/, 'https:').replace(/^https:\/\/linkinghub\.elsevier\.com\/retrieve\/pii\/(\w+).*$/, 'https://www.sciencedirect.com/science/article/pii/$1');
  return { ...paper, link, checked: true };
}

const kept = new Map(); // shortcut: lives in this process only, move it to the database when several servers run

export async function implFindPapers(args, ctx) {
  const topic = cleanTopic(args.topic);
  if (!topic) throw new Error('Say what the papers should be about.');
  const now = new Date().getFullYear();
  const to = clampInt(args.to_year, 1900, now + 1, now);
  const from = Math.min(to, clampInt(args.from_year, 1900, now + 1, to - 3));
  const count = clampInt(args.count, 1, 20, 10);
  const free = args.free_pdf === true;
  const { groups, notes } = askedPublishers(args.sites);
  const { signal } = ctx;

  const key = JSON.stringify([!!ctx.unattended, topic.toLowerCase(), from, to, count, free, groups.map((g) => g.map((p) => p.id).join('+')), notes]);
  const known = kept.get(key);
  if (known && Date.now() - known.at < 6 * 3600_000) return known.result;

  const ask = { from, to, free };
  const wanted = count + 4; // a few more than asked, for the ones whose link is dead
  const lists = await Promise.all(
    groups.map(async (publishers) => {
      try {
        const exact = await openAlex(topic, publishers, ask, signal);
        if (exact.length >= wanted) return exact;
        return [...exact, ...(await openAlex(topic, publishers, { ...ask, everywhere: true }, signal))];
      } catch (e) {
        if (signal?.aborted) throw e;
        return crossref(topic, publishers, ask, signal);
      }
    }),
  );

  const picked = await Promise.all(pickPapers(lists, { topic, count: wanted, from, to, now }).map(async (p) => publisherPage(await lookUp(p, signal), signal)));
  const papers = await Promise.all(
    picked
      .filter(Boolean)
      .slice(0, count)
      .sort((a, b) => b.cited - a.cited)
      .map(async (p) => {
        const pdf = p.pdf && (await checkFile(p.pdf, { signal, ms: 4000 }));
        const host = domainOf(p.link);
        return {
          title: p.title,
          authors: p.authors.length > 3 ? `${p.authors[0]} et al.` : p.authors.join(', '),
          year: p.year,
          journal: p.journal,
          site: SITES[host] || p.publisher || host,
          cited: p.cited,
          link: p.link,
          doi: p.doi,
          ...(pdf && !pdf.dead && { pdf: p.pdf }),
          ...(!p.checked && { link_note: 'This link could not be checked.' }),
          about: cleanString(p.about, 320),
        };
      }),
  );
  if (!papers.length) throw new Error(`No papers about "${topic}" from ${from} to ${to} were found there. Try fewer or simpler words, more years, or no sites.`);
  if (papers.length < count) notes.push(`Only ${papers.length} fit. Say so, and offer more years or a wider subject.`);

  const result = {
    content: {
      topic,
      years: `${from}-${to}`,
      note: [`Every link was checked with the register of all papers. ${ctx.unattended ? 'Give the user all of them, as links, with year, journal and site.' : 'The user sees this list on a card, with every link.'}`, ...notes].join(' '),
      papers,
    },
    display: { topic, years: `${from}-${to}`, count: papers.length, papers: papers.map(({ about, doi, ...p }) => p) },
  };
  if (kept.size > 200) kept.clear();
  kept.set(key, { at: Date.now(), result });
  return result;
}
