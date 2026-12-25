import { safeFetch } from '../utils/web.js';
import { videoId } from './videos.js';

/* An AI likes to write links from memory, and many of those lead nowhere. So BolBhai opens the ones that nobody gave it. */

/** Ends a link where the text goes on: at a bracket that was not opened in it, and before a full stop. */
function tidy(link) {
  let open = 0;
  let end = 0;
  for (const c of link) {
    if (c === '(') open += 1;
    if (c === ')' && (open -= 1) < 0) break;
    end += c.length;
  }
  return link.slice(0, end).replace(/[.,;:!?*~।]+$/, '');
}

const linksIn = (text) => [...new Set((text.match(/https?:\/\/[^\s<>"'`|\\^{}[\]]+/g) || []).map(tidy))];

/** The links in an answer that are in none of the messages before it: not from the user, a tool or a page. */
export function newLinks(answer, messages) {
  const links = linksIn(answer.replace(/```[\s\S]*?(```|$)|`[^`\n]*`/g, ' ')); // an address in a piece of code is not for clicking
  if (!links.length) return [];
  const given = new Set(messages.flatMap(({ content }) => (Array.isArray(content) ? content.map((part) => part.text || '') : [content || ''])).flatMap(linksIn));
  // "https://your-shop.com/api" only shows how an address looks.
  return links.filter((link) => !given.has(link) && !/^https?:\/\/([^/]*[.-])?(example|your)/i.test(link)).slice(0, 10);
}

/** Those that lead nowhere. A site that is slow, or keeps programs out, gets the benefit of the doubt. */
export async function deadLinks(links, signal) {
  const dead = await Promise.all(
    links.map(async (link) => {
      const id = videoId(link); // YouTube has a page for every address, also for videos that do not exist
      const page = id ? `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}` : link;
      try {
        const { res } = await safeFetch(page, { signal, timeoutMs: 6000 });
        res.body?.cancel().catch(() => {});
        return [404, 410].includes(res.status) || Boolean(id && res.status === 400);
      } catch (err) {
        return /^Could not resolve/.test(err.message);
      }
    }),
  );
  return links.filter((_, i) => dead[i]);
}
