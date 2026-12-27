import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  identifySong,
  implIdentifySong,
  lyricSimilarity,
  matchLocalSongs,
  parseSongTitleFromResult,
  phoneticNormalize,
} from './songs.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('phoneticNormalize handles singing stretches and Indic transliteration variants', () => {
  assert.equal(phoneticNormalize('Kajaaal kiiii siyahiii'), phoneticNormalize('Kajal ki siyahi'));
  assert.equal(phoneticNormalize('Bhalobashi tomake'), phoneticNormalize('Valobasi tomake'));
  assert.equal(phoneticNormalize('তুমি রবে নীরবে'), 'তুমি রবে নীরবে');
});

test('matchLocalSongs identifies Hindi, Bengali, Banglish, and English songs from random middle lines', () => {
  const hi = matchLocalSongs('kajal ki siyahi se likhi hai tune jaane kitno ki love storiyan');
  assert.equal(hi[0]?.title, 'Kesariya');
  assert.ok(hi[0]?.score >= 0.85);

  const bnScript = matchLocalSongs('তুমি রবে নীরবে হৃদয়ে মম');
  assert.equal(bnScript[0]?.title, 'Tumi Robe Nirobe');
  assert.ok(bnScript[0]?.score >= 0.85);

  const banglish = matchLocalSongs('amake amar moto thakte dao ami nijeke nijer moto guche niyechi');
  assert.equal(banglish[0]?.title, 'Amake Amar Moto Thakte Dao');
  assert.ok(banglish[0]?.score >= 0.85);

  const en = matchLocalSongs('mama just killed a man put a gun against his head');
  assert.equal(en[0]?.title, 'Bohemian Rhapsody');
  assert.ok(en[0]?.score >= 0.85);

  assert.ok(lyricSimilarity('random totally unrelated nonsense words xyz', 'kajal ki siyahi se likhi') < 0.2);
});

test('parseSongTitleFromResult extracts canonical title and artist from Genius, TagoreWeb, YouTube, and lyrics sites', () => {
  assert.deepEqual(parseSongTitleFromResult('Queen – Bohemian Rhapsody Lyrics | Genius Lyrics', 'genius.com'), {
    title: 'Bohemian Rhapsody',
    artist: 'Queen',
  });
  assert.deepEqual(parseSongTitleFromResult('Rabindranath Tagore - Songs - prem - tumi rabe nirabe', 'tagoreweb.in'), {
    title: 'tumi rabe nirabe',
    artist: 'Rabindranath Tagore',
  });
  assert.deepEqual(parseSongTitleFromResult('Kesariya song by Pritam, Arijit Singh from Brahmastra', 'lyricsmint.com'), {
    title: 'Kesariya',
    artist: 'Pritam, Arijit Singh',
  });
  assert.deepEqual(parseSongTitleFromResult('Lyrics for Blinding Lights by The Weeknd', 'musixmatch.com'), {
    title: 'Blinding Lights',
    artist: 'The Weeknd',
  });
  assert.deepEqual(parseSongTitleFromResult('Adele - Hello Lyrics | Lyrics.com', 'lyrics.com'), {
    title: 'Hello',
    artist: 'Adele',
  });
  assert.deepEqual(parseSongTitleFromResult('Adele - Hello Lyrics | Musixmatch', 'musixmatch.com'), {
    title: 'Hello',
    artist: 'Adele',
  });
});

test('implIdentifySong identifies a known lyric line, resolves YouTube link, and never fabricates when unknown', async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('youtube.com/results')) {
      const html = `<html><script>var ytInitialData = {"contents":{"twoColumnSearchResultsRenderer":{"primaryContents":{"sectionListRenderer":{"contents":[{"itemSectionRenderer":{"contents":[{"videoRenderer":{"videoId":"BddP6PYo2gs","title":{"runs":[{"text":"Kesariya - Brahmāstra | Arijit Singh"}]},"ownerText":{"runs":[{"text":"Sony Music India"}]},"lengthText":{"simpleText":"4:28"}}}]}}]}}}}};</script></html>`;
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (u.includes('itunes.apple.com')) {
      return Response.json({ results: [] });
    }
    if (u.includes('api.deezer.com')) {
      return Response.json({ data: [] });
    }
    return Response.json({ results: [] });
  };

  const hit = await implIdentifySong({ lyrics: 'kajal ki siyahi se likhi hai tune jaane kitno ki love storiyan' }, {});
  assert.equal(hit.content.found, true);
  assert.equal(hit.content.confidence, 'high');
  assert.equal(hit.content.song.title, 'Kesariya');
  assert.match(hit.content.song.youtubeUrl, /youtube\.com\/watch\?v=BddP6PYo2gs/);
  assert.equal(hit.display.song.title, 'Kesariya');
  assert.equal(hit.display.videos.length, 1);

  // Unknown gibberish must return found=false and instruct the model NOT to guess randomly
  const miss = await identifySong({ lyrics: 'qxzwv plmnbv zzzqqq random gibberish 9988' });
  assert.equal(miss.found, false);
  const missTool = await implIdentifySong({ lyrics: 'qxzwv plmnbv zzzqqq random gibberish 9988' }, {});
  assert.equal(missTool.content.found, false);
  assert.match(missTool.content.note, /Do NOT guess/i);
});

test('identifySong catalog verification flips Artist - Title web results and never overwrites with an unrelated catalog[0] track', async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('itunes.apple.com')) {
      // Unrelated top hit first, actual matching track second
      return Response.json({
        results: [
          { trackName: 'Send My Love (To Your New Lover)', artistName: 'Adele', collectionName: '25', releaseDate: '2015-11-20T08:00:00Z' },
          { trackName: 'Hello', artistName: 'Adele', collectionName: '25', releaseDate: '2015-10-23T08:00:00Z' },
        ],
      });
    }
    if (u.includes('api.deezer.com')) return Response.json({ data: [] });
    if (u.includes('youtube.com/results')) {
      const html = `<html><script>var ytInitialData = {"contents":{"twoColumnSearchResultsRenderer":{"primaryContents":{"sectionListRenderer":{"contents":[{"itemSectionRenderer":{"contents":[{"videoRenderer":{"videoId":"YQHsXMglC9A","title":{"runs":[{"text":"Adele - Hello (Official Music Video)"}]},"ownerText":{"runs":[{"text":"Adele"}]},"lengthText":{"simpleText":"6:07"}}}]}}]}}}}};</script></html>`;
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    // Simulated search result with YouTube "Artist - Title" format for a song not in local dataset
    return Response.json({
      results: [
        {
          title: 'Adele - Hello (Official Music Video) - YouTube',
          url: 'https://www.youtube.com/watch?v=YQHsXMglC9A',
          snippet: 'Hello from the other side I must have called a thousand times to tell you Im sorry',
        },
      ],
    });
  };
  const res = await identifySong({ lyrics: 'hello from the other side i must have called a thousand times' });
  assert.equal(res.found, true);
  assert.equal(res.song.title, 'Hello');
  assert.equal(res.song.artist, 'Adele');
});
