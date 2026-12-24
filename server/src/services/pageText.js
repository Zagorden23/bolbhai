import * as cheerio from 'cheerio';
import { runInThread } from '../utils/thread.js';
import { cleanString } from '../utils/validate.js';

/** The title and the text of a web page, without its menus and forms. */
function readable(html) {
  const $ = cheerio.load(html);
  $('script, style, noscript, svg, iframe, canvas, template, form, button, input, select, textarea, nav, footer, aside, [aria-hidden="true"]').remove();
  const title =
    cleanString($('meta[property="og:title"]').attr('content') || '', 200) ||
    cleanString($('title').first().text(), 200) ||
    cleanString($('h1').first().text(), 200);
  const description =
    cleanString($('meta[name="description"]').attr('content') || $('meta[property="og:description"]').attr('content') || '', 400);
  const siteName = cleanString($('meta[property="og:site_name"]').attr('content') || '', 100);

  let root = $('article').first();
  if (!root.length || root.text().trim().length < 200) {
    const main = $('main').first();
    root = main.length && main.text().trim().length > 200 ? main : $('body');
  }
  root.find('h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,tr,section,div,br').each((_, el) => {
    $(el).append('\n');
  });
  const raw = root.text().replace(/\r/g, '');
  const lines = raw
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean);
  // Deduplicate consecutive identical lines.
  const deduped = [];
  for (const l of lines) {
    if (deduped[deduped.length - 1] !== l) deduped.push(l);
  }
  return { title, description, siteName, text: deduped.join('\n') };
}

/** What a web page is made of: headings, buttons, fields and links. */
function outline(html, base) {
  const $ = cheerio.load(html);
  const title = cleanString($('title').first().text(), 180);
  const headings = [];
  $('h1, h2, h3').slice(0, 16).each((_, el) => {
    const t = cleanString($(el).text(), 120);
    if (t) headings.push({ tag: el.tagName.toLowerCase(), text: t });
  });
  const buttons = [];
  $('button, [role="button"], input[type="submit"]').slice(0, 20).each((_, el) => {
    const text = cleanString($(el).text() || $(el).attr('aria-label') || $(el).attr('value') || '', 80);
    if (text) buttons.push({ text, id: $(el).attr('id') || '', type: $(el).attr('type') || '' });
  });
  const inputs = [];
  $('input:not([type="hidden"]), textarea, select').slice(0, 18).each((_, el) => {
    inputs.push({
      tag: el.tagName.toLowerCase(),
      type: $(el).attr('type') || '',
      name: $(el).attr('name') || '',
      placeholder: cleanString($(el).attr('placeholder') || $(el).attr('aria-label') || '', 80),
    });
  });
  const links = [];
  $('a[href]').slice(0, 20).each((_, el) => {
    const text = cleanString($(el).text(), 80);
    const href = $(el).attr('href') || '';
    if (text && href && !href.startsWith('javascript:')) {
      try {
        links.push({ text, href: new URL(href, base).toString() });
      } catch {
        /* skip malformed href */
      }
    }
  });
  return { title, headings, buttons, inputs, links };
}

/** The links of a web page: [{ href, words, line }], where `line` is the short list or table line around it. */
export function pageLinks(html) {
  const $ = cheerio.load(html);
  const lines = new Map();
  return $('a[href]')
    .slice(0, 5000)
    .get()
    .map((a) => {
      const inside = $(a).contents().map((_, part) => $(part).text()).get().join(' ').replace(/\s+/g, ' ');
      const around = $(a).closest('li, tr, p, h2, h3, h4')[0];
      if (around && !lines.has(around)) lines.set(around, $(around).text().replace(/\s+/g, ' ').trim());
      const line = lines.get(around) || '';
      return { href: $(a).attr('href'), words: cleanString(inside || $(a).attr('title'), 160), line: line.length < 200 ? line : '' };
    });
}

export const READERS = { readable, outline, links: pageLinks };

const WORKER = new URL('./pageWorker.js', import.meta.url);

/** Runs one of the READERS beside the server, because a page can be built so that taking it apart takes minutes. */
export async function readHtml(what, html, { base = '', user, signal }) {
  const out = await runInThread(WORKER, { what, html, base }, { user, signal, keep: true, ms: 15_000, memoryMb: 128, tooLong: { error: 'This page is too complicated to read.' } });
  if (out.error) throw new Error(out.error);
  return out.found;
}
