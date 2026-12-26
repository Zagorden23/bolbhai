// Episodic recall: finds similar orders from the user's earlier chats and turns how they were
// handled (right way or wrong way) into a short experience note for the system prompt.
// Embeddings are the same dense UnderstandNet vectors used for intent understanding.
import { pastOrders } from './recipes.js';
import { cosineSim, embed, understand } from './understand.js';

const oneLine = (text, most) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, most);

/**
 * Ranks earlier episodes by semantic similarity to `query`, preferring the same likely kind.
 * Episodes are the plain order records from recipes.js: { text, kind, tools, steps, wrong, own, ... }.
 */
export function rankEpisodes(query, episodes, { limit = 3, minScore = 0.68, kind = null } = {}) {
  const text = String(query || '').trim();
  if (!text || !Array.isArray(episodes) || !episodes.length) return [];
  const qVec = embed(text);
  const wantedKind = kind || understand(text)?.kind || null;
  const seen = new Set();
  const scored = [];
  for (const episode of episodes) {
    if (!episode?.text) continue;
    if (!episode.kind && !episode.wrong) continue;
    const key = episode.text.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const similarity = cosineSim(qVec, embed(episode.text));
    const sameKind = Boolean(wantedKind && episode.kind && episode.kind === wantedKind);
    const score = similarity + (sameKind ? 0.06 : 0) - (episode.kind ? 0 : 0.03);
    if (score < minScore) continue;
    scored.push({ ...episode, similarity, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

/**
 * Best-effort episodic recall from the user's other chats. Never throws: when memory is off or
 * the database is unavailable it simply returns [].
 */
export async function pastEpisodes(
  user,
  { query = '', conversationId = null, includeOwn = false, limit = 3, minScore = 0.68, kind = null, orders = null } = {},
) {
  if (!query?.trim() || user?.prefs?.memoryEnabled === false) return [];
  try {
    const past = Array.isArray(orders) ? orders : await pastOrders(user, { limit: 600 });
    const otherChats =
      conversationId == null ? past : past.filter((o) => o.conversationId == null || String(o.conversationId) !== String(conversationId));
    const quotable = otherChats.filter((o) => includeOwn || !o.own);
    return rankEpisodes(query, quotable, { limit, minScore, kind });
  } catch {
    return [];
  }
}

/** A short system-prompt block with earlier similar orders and how they were handled, or ''. */
export function describeEpisodes(episodes) {
  if (!Array.isArray(episodes) || !episodes.length) return '';
  const lines = [];
  for (const o of episodes.slice(0, 4)) {
    const quote = oneLine(o.text, 120);
    if (!quote) continue;
    const wrong = o.wrong
      ? `${(o.wrong.steps || []).join(' → ') || 'an answer without any tool'}${o.wrong.said ? ` (the user said: "${oneLine(o.wrong.said, 110)}")` : ''}`
      : '';
    if (!o.kind) {
      if (!wrong) continue;
      lines.push(`- Earlier order "${quote}" was not done as the user wanted: ${wrong}. Find a better way for this one.`);
      continue;
    }
    const way = (o.steps || []).join(' → ') || 'an answer in words, without any tool';
    lines.push(`- Earlier order "${quote}" (${o.kind}) went well with: ${way}.${wrong ? ` Not like this: ${wrong}.` : ''}`);
  }
  if (!lines.length) return '';
  return [
    "## Similar orders from the user's earlier chats (experience only; the current request always wins)",
    ...lines,
    'Reuse the lesson where it fits the request now. Do not repeat old deliverables or mention old chats unless relevant.',
  ].join('\n');
}
