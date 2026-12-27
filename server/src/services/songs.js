import { SONG_DATASET } from '../data/songDataset.js';
import { cleanString } from '../utils/validate.js';
import { combineSignal } from '../utils/web.js';
import { plainLetters, searchPages } from './search.js';
import { findBestVideos, videoId } from './videos.js';

/**
 * Multi-engine song & lyric identification service.
 * Solves random/sung/hummed lyric identification across English, Hindi, Bengali, Punjabi, Tamil, Telugu, and global catalogs:
 *   1. Phonetic + transliteration normalizer (handles Bengali/Hindi Romanization drift & singing stretches)
 *   2. Instant local curated Spotify / YouTube Music / Bollywood / Bengali lyric dataset lookup
 *   3. Live multi-query web lyrics search (Genius, Musixmatch, LyricsMint, LyricsNary, TagoreWeb, Amazon/Apple/YouTube)
 *   4. Canonical catalog verification via iTunes Search API + Deezer Search API
 *   5. Verified playable YouTube resolution via `findBestVideos`
 */

const LYRIC_STOP = new Set(
  'the and for you your are was were that this with from have been just like dont cant wont song lyrics official video full audio hd music gaan gaana gana lyricsmint genius musixmatch songfacts youtube spotify jiosaavn gaana amazon apple'.split(' '),
);

/** Normalizes lyrics across scripts, diacritics, singing vowel stretches, and Indic Romanization variants. */
export function phoneticNormalize(text) {
  let s = plainLetters(String(text || ''))
    .replace(/['’`"“”.,!?;:()[\]{}|/\\~*_—–-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  // Only apply Roman phonetic folding to Latin segments so Bengali/Devanagari scripts stay intact.
  if (/[a-z]/.test(s)) {
    s = s
      .replace(/([a-z])\1{2,}/g, '$1$1') // singing stretches: "tuuuuum" -> "tuum"
      .replace(/\b([a-z]+)aa([a-z]*)\b/g, '$1a$2')
      .replace(/ee/g, 'i')
      .replace(/oo/g, 'u')
      .replace(/ph/g, 'f')
      .replace(/bh/g, 'b')
      .replace(/sh/g, 's')
      .replace(/chh/g, 'ch')
      .replace(/kh/g, 'k')
      .replace(/gh/g, 'g')
      .replace(/th/g, 't')
      .replace(/dh/g, 'd')
      .replace(/v/g, 'b')
      .replace(/w/g, 'v')
      .replace(/z/g, 'j')
      .replace(/q/g, 'k')
      .replace(/([a-z])\1+/g, '$1');
  }
  return s;
}

function tokensOf(text, { phonetic = false } = {}) {
  const norm = phonetic ? phoneticNormalize(text) : plainLetters(text);
  return (norm.match(/[\p{L}\p{M}\p{N}]+/gu) || []).filter((w) => w.length > 1);
}

function trigrams(text) {
  const s = ` ${text.replace(/\s+/g, ' ').trim()} `;
  const set = new Set();
  for (let i = 0; i + 3 <= s.length; i += 1) set.add(s.slice(i, i + 3));
  return set;
}

/** Measures how well a sung/quoted lyric snippet matches a full candidate lyric line/body (0..1). */
export function lyricSimilarity(snippet, candidateText) {
  const aRaw = plainLetters(snippet);
  const bRaw = plainLetters(candidateText);
  if (!aRaw || !bRaw) return 0;
  if (bRaw.includes(aRaw) && aRaw.length >= 10) return 0.98;

  const aPhon = phoneticNormalize(snippet);
  const bPhon = phoneticNormalize(candidateText);
  if (aPhon.length >= 10 && bPhon.includes(aPhon)) return 0.94;

  const aToks = tokensOf(snippet, { phonetic: true });
  const bToks = tokensOf(candidateText, { phonetic: true });
  if (!aToks.length || !bToks.length) return 0;
  const bSet = new Set(bToks);
  let exactHits = 0;
  for (const t of aToks) {
    if (bSet.has(t)) exactHits += 1;
    else if (t.length >= 4 && bToks.some((bt) => bt.startsWith(t) || t.startsWith(bt))) exactHits += 0.72;
  }
  const recall = exactHits / aToks.length;

  // Ordered bigram overlap rewards contiguous lyric phrasing over random shared words.
  let bigramHits = 0;
  if (aToks.length >= 2) {
    const bBigrams = new Set();
    for (let i = 0; i + 1 < bToks.length; i += 1) bBigrams.add(`${bToks[i]} ${bToks[i + 1]}`);
    for (let i = 0; i + 1 < aToks.length; i += 1) {
      if (bBigrams.has(`${aToks[i]} ${aToks[i + 1]}`)) bigramHits += 1;
    }
  }
  const bigramRecall = aToks.length >= 2 ? bigramHits / (aToks.length - 1) : recall;

  const aTri = trigrams(aPhon);
  const bTri = trigrams(bPhon);
  let triHits = 0;
  for (const t of aTri) if (bTri.has(t)) triHits += 1;
  const triRecall = aTri.size ? triHits / aTri.size : 0;

  return Math.min(1, recall * 0.48 + bigramRecall * 0.34 + triRecall * 0.18);
}

/** Instant zero-latency search over the curated local song/lyric dataset. */
export function matchLocalSongs(lyrics, { artistHint = '', languageHint = '' } = {}) {
  const clean = cleanString(lyrics, 300);
  if (!clean) return [];
  const artNorm = phoneticNormalize(artistHint);
  const scored = [];
  for (const song of SONG_DATASET) {
    let bestLineScore = 0;
    let bestLine = '';
    for (const line of song.lines) {
      const sc = lyricSimilarity(clean, line);
      if (sc > bestLineScore) {
        bestLineScore = sc;
        bestLine = line;
      }
    }
    const titleScore = lyricSimilarity(clean, `${song.title} ${song.artist} ${song.album}`) * 0.85;
    let score = Math.max(bestLineScore, titleScore);
    if (artNorm && phoneticNormalize(song.artist).includes(artNorm)) score = Math.min(1, score + 0.12);
    if (languageHint && song.language === languageHint.slice(0, 2).toLowerCase()) score = Math.min(1, score + 0.03);
    if (score >= 0.45) {
      scored.push({
        title: song.title,
        artist: song.artist,
        album: song.album,
        year: song.year,
        language: song.language,
        matchedLyrics: bestLine || song.lines[0],
        score,
        source: 'local-dataset',
      });
    }
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 4);
}

const LYRIC_HOST_BOOST = /genius\.com|musixmatch\.com|lyricsmint\.com|lyricsnary\.com|lyricsgoo\.com|songfacts\.com|azlyrics\.com|tagoreweb\.in|bhalobasa\.in|jiosaavn\.com|gaana\.com|music\.amazon\.|music\.apple\.|open\.spotify\.com|youtube\.com/i;

/** Extracts clean { title, artist } from a lyrics/music web result title. */
export function parseSongTitleFromResult(rawTitle, source = '') {
  let t = String(rawTitle || '')
    .replace(/\s*\((?:official|full|audio|video|lyric|lyrics|4k|hd|remaster[^)]*|from\s+"[^"]+")[^)]*\)/gi, '')
    .replace(/\s*\[(?:official|full|audio|video|lyric|lyrics|4k|hd)[^\]]*\]/gi, '')
    .replace(/\s*[-–|—·]\s*(?:YouTube|Genius|Musixmatch|Songfacts|Lyrics\.com|LyricsMint|Lyricsnary|Lyricsgoo|AZLyrics|MetroLyrics|SongLyrics|Spotify|Apple Music|Amazon Music|JioSaavn|Gaana|GDN8|Dork|bhalobasa\.in|[a-z0-9-]+\.(?:com|net|org|in|co))\b.*$/i, '')
    .replace(/\s*"[^"]{12,}"\s*$/g, '')
    .replace(/\s*\b(?:lyrics?\s+in\s+full.*|full\s+song\s+lyrics?|lyrics?\s+meaning|lyrics?\s+in\s+(?:english|hindi|bengali).*|lyrics?)\b\s*/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // "Lyrics for Bohemian Rhapsody by Queen"
  let m = /^for\s+(.+?)\s+by\s+(.+)$/i.exec(t);
  if (m) return { title: cleanString(m[1], 120), artist: cleanString(m[2], 100) };

  // "Kesariya song by Pritam, Arijit Singh"
  m = /^(.+?)\s+song\s+by\s+(.+?)(?:\s+from\s+.+)?$/i.exec(t);
  if (m) return { title: cleanString(m[1], 120), artist: cleanString(m[2], 100) };

  // Sites that canonically format page titles as "Artist – Title" (Genius, Musixmatch, Lyrics.com, AZLyrics, etc.)
  if (/(?:genius|musixmatch|lyrics|azlyrics|metrolyrics|songlyrics)\.com/i.test(source) && /\s+[–—-]\s+/.test(t)) {
    const [artist, ...rest] = t.split(/\s+[–—-]\s+/);
    const title = rest.join(' - ').trim();
    if (title && artist) return { title: cleanString(title, 120), artist: cleanString(artist, 100) };
  }

  // "Rabindranath Tagore - Songs - prem - tumi rabe nirabe"
  if (/tagoreweb\.in/i.test(source)) {
    const parts = t.split(/\s*[-–—]\s*/).filter(Boolean);
    if (parts.length >= 2) return { title: cleanString(parts.at(-1), 120), artist: 'Rabindranath Tagore' };
  }

  // "Title - Artist" or "Title | Film | Artist"
  const pipeParts = t.split(/\s*[|]\s*/).filter(Boolean);
  if (pipeParts.length >= 2) {
    const first = pipeParts[0].split(/\s*[-–—]\s*/).filter(Boolean);
    const title = cleanString(first[0], 120);
    const artist = cleanString(pipeParts.find((p, i) => i > 0 && !/^(4k|hd|official|svf|t-series|sony|zee|yrf)$/i.test(p)) || first[1] || '', 100);
    if (title) return { title, artist };
  }

  const dashParts = t.split(/\s+[-–—]\s+/).filter(Boolean);
  if (dashParts.length >= 2) {
    return { title: cleanString(dashParts[0], 120), artist: cleanString(dashParts[1], 100) };
  }
  return { title: cleanString(t.replace(/^["'“”]+|["'“”]+$/g, ''), 120), artist: '' };
}

/** Verifies canonical song title, artist, album, and year against iTunes + Deezer catalogs (keyless). */
export async function verifyWithMusicCatalog(query, { signal } = {}) {
  const clean = cleanString(query, 140);
  if (!clean) return [];
  const results = [];
  const [itunesRes, deezerRes] = await Promise.allSettled([
    fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(clean)}&media=music&entity=song&limit=5`, {
      headers: { Accept: 'application/json' },
      signal: combineSignal(signal, 4500),
    }).then((r) => (r.ok ? r.json() : null)),
    fetch(`https://api.deezer.com/search?q=${encodeURIComponent(clean)}&limit=5`, {
      headers: { Accept: 'application/json' },
      signal: combineSignal(signal, 4500),
    }).then((r) => (r.ok ? r.json() : null)),
  ]);

  if (itunesRes.status === 'fulfilled' && Array.isArray(itunesRes.value?.results)) {
    for (const r of itunesRes.value.results) {
      if (!r.trackName || !r.artistName) continue;
      if (/\b(karaoke|tribute|ringtone|8-bit|lullaby|covers?|piano cover|instrumental|originally performed)\b/i.test(`${r.trackName} ${r.artistName} ${r.collectionName || ''}`)) continue;
      results.push({
        title: cleanString(r.trackName, 120),
        artist: cleanString(r.artistName, 100),
        album: cleanString(r.collectionName || '', 120),
        year: typeof r.releaseDate === 'string' && /^\d{4}/.test(r.releaseDate) ? Number(r.releaseDate.slice(0, 4)) : null,
        source: 'itunes',
      });
    }
  }
  if (deezerRes.status === 'fulfilled' && Array.isArray(deezerRes.value?.data)) {
    for (const r of deezerRes.value.data) {
      if (!r.title || !r.artist?.name) continue;
      if (/\b(karaoke|tribute|ringtone|covers?|instrumental|originally performed)\b/i.test(`${r.title} ${r.artist.name} ${r.album?.title || ''}`)) continue;
      results.push({
        title: cleanString(r.title, 120),
        artist: cleanString(r.artist.name, 100),
        album: cleanString(r.album?.title || '', 120),
        year: null,
        rank: Number(r.rank) || 0,
        source: 'deezer',
      });
    }
  }
  return results;
}

/** Searches live web lyrics indexes + local dataset + music catalogs to identify a song from a lyric line. */
export async function identifySong({ lyrics, artistHint = '', languageHint = '', signal } = {}) {
  const clean = cleanString(lyrics, 320);
  if (!clean || clean.length < 3) throw new Error('Give at least a few words or a line from the song to identify it.');

  // 1. Instant local dataset check
  const localHits = matchLocalSongs(clean, { artistHint, languageHint });
  const strongLocal = localHits[0]?.score >= 0.72 ? localHits[0] : null;

  // 2. Live multi-query web lyrics search (skipped only when local dataset matched verbatim >= 0.90)
  const webCandidates = [];
  if (!strongLocal || strongLocal.score < 0.9) {
    const core = clean.replace(/^["'“”]+|["'“”]+$/g, '').trim();
    const withArtist = artistHint ? `${core} ${artistHint}` : core;
    const pages = await searchPages({
      query: `"${core}" lyrics song`,
      also: `${withArtist} lyrics original song name`,
      limit: 10,
      signal,
    }).catch(() => []);

    for (const page of pages) {
      const parsed = parseSongTitleFromResult(page.title, page.source || page.url);
      if (!parsed.title || parsed.title.length < 2) continue;
      const bodySim = lyricSimilarity(core, `${page.title} ${page.snippet || ''}`);
      const hostBoost = LYRIC_HOST_BOOST.test(page.url || page.source || '') ? 0.14 : 0;
      const artBoost = artistHint && phoneticNormalize(`${parsed.artist} ${page.title} ${page.snippet}`).includes(phoneticNormalize(artistHint)) ? 0.1 : 0;
      const score = Math.min(1, bodySim + hostBoost + artBoost);
      if (score >= 0.34) {
        webCandidates.push({
          title: parsed.title,
          artist: parsed.artist,
          album: '',
          year: null,
          matchedLyrics: cleanString(page.snippet || '', 220),
          score,
          source: page.source || 'web',
          youtubeId: videoId(page.url || ''),
          url: page.url,
        });
      }
    }
  }

  // 3. Fuse & deduplicate candidates by normalized title
  const merged = new Map();
  const addCandidate = (c) => {
    const key = phoneticNormalize(c.title).replace(/\s+/g, '');
    if (!key) return;
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, { ...c, votes: 1 });
    } else {
      merged.set(key, {
        ...prev,
        title: prev.source === 'local-dataset' ? prev.title : prev.title.length <= c.title.length ? prev.title : c.title,
        artist: prev.artist || c.artist,
        album: prev.album || c.album,
        year: prev.year || c.year,
        matchedLyrics: prev.matchedLyrics?.length >= (c.matchedLyrics?.length || 0) ? prev.matchedLyrics : c.matchedLyrics,
        score: Math.min(1, Math.max(prev.score, c.score) + 0.08),
        votes: prev.votes + 1,
      });
    }
  };
  for (const c of localHits) addCandidate(c);
  for (const c of webCandidates) addCandidate(c);

  const ranked = [...merged.values()].sort((a, b) => b.score - a.score || b.votes - a.votes).slice(0, 4);

  // 4. Verify top candidate against iTunes / Deezer catalog and resolve official YouTube video
  let top = ranked[0] || null;
  if (top) {
    const lookupQuery = `${top.title}${top.artist ? ` ${top.artist.split(/[,&]/)[0].trim()}` : ''}`;
    const [catalog, videos] = await Promise.all([
      top.source === 'local-dataset' ? Promise.resolve([]) : verifyWithMusicCatalog(lookupQuery, { signal }).catch(() => []),
      findBestVideos(lookupQuery, { signal, limit: 4 }).catch(() => []),
    ]);
    if (catalog.length) {
      const topT = phoneticNormalize(top.title);
      const topA = phoneticNormalize(top.artist);
      const matchesTitle = (a, b) => Boolean(a && b && (a === b || (Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a))) || lyricSimilarity(a, b) >= 0.72));
      const cat =
        (topA ? catalog.find((c) => matchesTitle(phoneticNormalize(c.title), topT) && matchesTitle(phoneticNormalize(c.artist), topA)) : null) ||
        (topA
          ? catalog.find(
              (c) => matchesTitle(phoneticNormalize(c.title), topA) && matchesTitle(phoneticNormalize(c.artist), topT),
            )
          : null) ||
        (!topA ? catalog.find((c) => matchesTitle(phoneticNormalize(c.title), topT)) : null);
      if (cat) {
        top = {
          ...top,
          title: cat.title || top.title,
          artist: cat.artist || top.artist,
          album: cat.album || top.album,
          year: cat.year || top.year,
          verifiedCatalog: cat.source,
          score: Math.min(1, top.score + 0.06),
        };
        ranked[0] = top;
      }
    }
    const confidence = top.score >= 0.72 ? 'high' : top.score >= 0.5 ? 'medium' : 'low';
    return {
      found: true,
      confidence,
      song: {
        title: top.title,
        artist: top.artist,
        album: top.album || '',
        year: top.year || null,
        matchedLyrics: top.matchedLyrics || '',
        youtubeUrl: videos[0]?.link || '',
        youtubeTitle: videos[0]?.title || '',
        youtubeChannel: videos[0]?.channel || '',
      },
      candidates: ranked.slice(1).map(({ title, artist, album, year, score }) => ({ title, artist, album, year, score: Number(score.toFixed(2)) })),
      videos,
    };
  }

  // Last resort: try iTunes/Deezer directly with the lyric words (in case the line IS the song title)
  const directCatalog = await verifyWithMusicCatalog(clean, { signal }).catch(() => []);
  if (directCatalog.length) {
    const first = directCatalog[0];
    const videos = await findBestVideos(`${first.title} ${first.artist}`, { signal, limit: 4 }).catch(() => []);
    return {
      found: true,
      confidence: 'medium',
      song: {
        title: first.title,
        artist: first.artist,
        album: first.album || '',
        year: first.year || null,
        matchedLyrics: clean,
        youtubeUrl: videos[0]?.link || '',
        youtubeTitle: videos[0]?.title || '',
        youtubeChannel: videos[0]?.channel || '',
      },
      candidates: directCatalog.slice(1, 4).map(({ title, artist, album, year }) => ({ title, artist, album, year })),
      videos,
    };
  }

  return {
    found: false,
    confidence: 'none',
    song: null,
    candidates: [],
    videos: [],
  };
}

export async function implIdentifySong(args, ctx) {
  const lyrics = cleanString(args.lyrics || args.query || '', 320);
  if (!lyrics) throw new Error('Provide the song lyrics or line you want to identify.');
  const artistHint = cleanString(args.artist_hint || args.singer || '', 80);
  const languageHint = cleanString(args.language || '', 24);
  const res = await identifySong({ lyrics, artistHint, languageHint, signal: ctx.signal });
  if (!res.found || !res.song) {
    return {
      content: {
        found: false,
        confidence: 'none',
        note: 'No verified lyric match was found. Do NOT guess a random song name! Tell the user plainly that you could not verify the song from that line and ask for one more line, the singer, or the movie/language.',
      },
      display: { error: 'Could not verify the song from those lyrics yet.' },
    };
  }
  const { song, confidence, candidates, videos } = res;
  const note =
    confidence === 'high'
      ? `Verified song: "${song.title}" by ${song.artist || 'unknown artist'}${song.album ? ` (${song.album})` : ''}. The playable YouTube card is now shown to the user. If they asked to open it on their connected Windows/Mac/Linux computer or in the YouTube Windows app, call \`desktop\` (or \`computer\`) with action \`open\` and target "${song.youtubeUrl}".`
      : `Possible match (${confidence} confidence): "${song.title}" by ${song.artist || 'unknown artist'}. Mention the top candidate(s) clearly and ask the user to confirm before claiming certainty. Never invent a song title.`;
  return {
    content: {
      found: true,
      confidence,
      song,
      candidates,
      note,
    },
    display: {
      song,
      count: videos.length,
      videos: videos.map(({ views, ...v }) => v),
    },
  };
}
