import { cleanString } from '../utils/validate.js';
import { combineSignal } from '../utils/web.js';
import { plainLetters, searchPages } from './search.js';

/* One song or video on YouTube, ready to play, instead of a page of search results. */

// Not "music" alone: "Arijit Music" and "Royal Music" are fans.
const OWNER = /official|vevo|\b(t-series|saregama|tips|yrf|svf|zee music|sony ?music|warner|universal music|times music|aditya music|lahari|think music|speed records|eros now|coke studio|windows production|eskay movies|surinder films|anupam roy)\b/i;
// Versions that are not the song itself. One of them counts only when the user asked for it.
const OTHER_VERSION = /\b(lyrics?|lyrical|karaoke|cover|remix|slowed|reverb|lo-?fi|8d|reaction|instrumental|tutorial|lesson|teaser|trailer|status|shorts?|live|unplugged|mashup|jukebox|nonstop|loop|1 hour|parody|dance|piano|guitar|ringtone)\b/gi;
const ASKED_WORDS = /\b(please|play|open|start|put on|a|the|me|song|songs|music|video|videos|gaana|gana|gaan|on|in|from|by|of|youtube|yt|app|official|full|hd)\b/gi;

export function videoId(url) {
  const u = URL.canParse(url) ? new URL(url) : null;
  if (!u || !/(^|\.)(youtube\.com|youtu\.be)$/.test(u.hostname)) return '';
  const id = u.hostname.endsWith('youtu.be') ? u.pathname.slice(1) : u.searchParams.get('v') || /^\/(?:shorts|embed|live)\/([\w-]+)/.exec(u.pathname)?.[1] || '';
  return /^[\w-]{11}$/.test(id) ? id : '';
}

const wordsOf = (text) => [...new Set(plainLetters(text).match(/[\p{L}\p{M}\p{N}]+/gu) || [])];

/** How often a video was watched, when the search says it: "510M views", "Views 9,216,772,548". */
export function viewsIn(text) {
  const [, before, unit, after] = /([\d.,]*\d)\s?([KMB])?\s*views\b|\bviews\s+([\d,]{4,})/i.exec(text) || [];
  return Number((before || after || '').replace(/,/g, '')) * ({ K: 1e3, M: 1e6, B: 1e9 }[unit?.toUpperCase()] || 1) || 0;
}

/** Puts the song itself before lyrics, covers and remixes of it. `videos` come in the order of the search. */
export function rankVideos(videos, query) {
  const wanted = wordsOf(query.replace(ASKED_WORDS, ' '));
  const points = (v, place) => {
    const text = wordsOf(`${v.title} ${v.channel}`);
    const fits = wanted.length ? wanted.filter((w) => text.some((t) => t.startsWith(w) || w.startsWith(t))).length / wanted.length : 1;
    const others = (v.title.match(OTHER_VERSION) || []).filter((w) => !query.toLowerCase().includes(w.toLowerCase())).length;
    // The label, or the artist's own channel: "Ed Sheeran" for "Ed Sheeran - Shape of You". Small singers do that with covers too.
    const own = OWNER.test(v.channel) ? 0.8 : / - topic$/i.test(v.channel) ? 0.25 : v.channel && v.title.toLowerCase().includes(v.channel.toLowerCase()) ? 0.3 : 0;
    return fits * 2 + own + (/official/i.test(v.title) ? 0.2 : 0) + Math.log10(v.views || 1e5) * 0.12 - Math.min(2, others) * 0.6 - place * 0.03;
  };
  return videos.map((v, i) => ({ v, points: points(v, i) })).sort((a, b) => b.points - a.points).map(({ v }) => v);
}

/** YouTube itself says whether a video is there, and its real name. */
async function lookUp(id, signal) {
  const link = `https://www.youtube.com/watch?v=${id}`;
  const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(link)}`, { signal: combineSignal(signal, 6000) });
  if (res.status === 401 || res.status === 403) return { id, link, embed: false };
  if (!res.ok) return null;
  const { title, author_name: channel } = await res.json();
  return { id, link, embed: true, title: cleanString(title, 160), channel: cleanString(channel, 80) };
}

/** Direct YouTube search HTML fallback when search indexers miss regional songs or hit rate limits. */
export async function youtubeDirectSearch(query, limit = 8, signal) {
  try {
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: combineSignal(signal, 7000),
    });
    if (!res.ok) return [];
    const html = await res.text();
    const out = [];
    const seen = new Set();
    const re = /"videoRenderer":\{"videoId":"([\w-]{11})"[\s\S]{0,1800}?"title":\{"runs":\[\{"text":"((?:\\.|[^"\\]){1,180})"/g;
    for (const m of html.matchAll(re)) {
      const id = m[1];
      if (seen.has(id)) continue;
      seen.add(id);
      let title = m[2];
      try {
        title = JSON.parse(`"${m[2]}"`);
      } catch {
        /* keep raw */
      }
      const chunk = html.slice(m.index, m.index + 2400);
      const viewsMatch = /"viewCountText":\{"simpleText":"([^"]{1,60})"\}/.exec(chunk);
      const ownerMatch = /"ownerText":\{"runs":\[\{"text":"((?:\\.|[^"\\]){1,100})"/i.exec(chunk);
      let channel = ownerMatch?.[1] || '';
      if (channel) {
        try {
          channel = JSON.parse(`"${channel}"`);
        } catch {
          /* keep raw */
        }
      }
      out.push({ id, title: cleanString(title, 160), channel: cleanString(channel, 80), views: viewsIn(viewsMatch?.[1] || '') });
      if (out.length >= limit) break;
    }
    if (!out.length) {
      for (const m of html.matchAll(/"videoId":"([\w-]{11})"/g)) {
        const id = m[1];
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({ id, title: '', channel: '', views: 0 });
        if (out.length >= limit) break;
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Finds and ranks verified YouTube videos for `query` (returns up to `limit` items). */
export async function findBestVideos(query, { signal, limit = 4 } = {}) {
  const found = new Map();
  const pages = await searchPages({ query, also: `${query} official video`, site: 'youtube.com', limit: 16, signal }).catch(() => []);
  for (const page of pages) {
    const id = videoId(page.url);
    if (id && !found.has(id)) found.set(id, { title: cleanString(page.title.replace(/\s*-\s*YouTube$/i, ''), 160), channel: '', views: viewsIn(page.snippet || '') });
  }
  if (found.size < 3) {
    const direct = await youtubeDirectSearch(query, 8, signal);
    for (const item of direct) {
      if (item.id && !found.has(item.id)) found.set(item.id, { title: item.title, channel: item.channel, views: item.views });
    }
  }
  const looked = await Promise.all(
    [...found].slice(0, 14).map(async ([id, { title, channel, views }]) => {
      const video = await lookUp(id, signal).catch(() => ({ id, link: `https://www.youtube.com/watch?v=${id}`, embed: true }));
      return video && { title, channel, views, ...video };
    }),
  );
  signal?.throwIfAborted();
  return rankVideos(looked.filter(Boolean), query).slice(0, limit);
}

export async function implPlayVideo(args, ctx) {
  const query = cleanString(args.query, 200);
  if (!query) throw new Error('Say which song or video to play.');
  const { signal } = ctx;
  const videos = await findBestVideos(query, { signal, limit: 4 });
  if (!videos.length) throw new Error('No video for this was found on YouTube. Try once more with the name of the singer or film.');
  const [best, ...others] = videos;
  return {
    content: {
      video: { title: best.title, channel: best.channel, link: best.link },
      others: others.map(({ title, channel, link }) => ({ title, channel, link })),
      note: "The user now sees this video with a play button, and a button that opens it in the YouTube app of a phone. Say in one short sentence that it is ready and to tap it: a website may not start an app or sound without a tap. If they want it opened on their connected Windows/Mac/Linux computer (or YouTube app there), open the exact `video.link` with the `desktop` (or `computer`) tool using action `open`.",
    },
    display: { count: videos.length, videos: videos.map(({ views, ...v }) => v) },
  };
}
