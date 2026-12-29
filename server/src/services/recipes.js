import { isDbReady } from '../db.js';
import { Message } from '../models/Message.js';
import { alike, keyWords } from './habits.js';
import { soundsUnhappy } from './lessons.js';
import { cosineSim, embed, understand } from './understand.js';

const ORDERS_CACHE_TTL_MS = 2 * 60_000;
const ORDERS_CACHE_MAX = 200;
const ordersCache = new Map(); // "userId|except|limit" -> { at, orders }

export function invalidateUserOrders(userId = null) {
  if (userId == null) {
    ordersCache.clear();
    return;
  }
  const prefix = `${userId}|`;
  for (const k of ordersCache.keys()) if (k.startsWith(prefix)) ordersCache.delete(k);
}

/* BolBhai learns from every order: what the user meant with it, which way worked and which one did not. Nothing extra is
   stored: all of it is read from the user's own chats, so it is gone when the chat is deleted. */

const LOOK_BACK = 240; // messages, about 120 orders
const LONGEST = 400; // characters: a longer message is a text or a task of its own, not one plain order

// The tools that tell what an order was about. When several were used, the first one here decides.
const TELLS = {
  find_papers: 'papers',
  find_file: 'file',
  ask_sign_in: 'account',
  identify_song: 'song_id',
  play_video: 'play',
  get_weather: 'weather',
  create_schedule: 'remind',
  create_artifact: 'build',
  device_control: 'device',
  desktop: 'screen',
  files: 'myfiles',
  web_search: 'web',
  read_url: 'web',
  run_javascript: 'calc',
  save_memory: 'remember',
};

const words = (text, most) => String(text ?? '').replace(/[^\p{L}\p{M}\p{N}.:+-]+/gu, ' ').trim().slice(0, most);
const oneLine = (text, most) => text.replace(/\s+/g, ' ').slice(0, most);
const address = (url) => url.split(/[?#\s]/)[0].slice(0, 120);
const isUrl = (text) => /^https?:/i.test(text || '');

// What is told about a step, apart from the desktop's. What the user or the AI wrote out stays out: it can be private.
const TOLD = ['action', 'setting', 'value', 'change', 'query', 'lyrics', 'topic', 'type', 'kind', 'site', 'sites', 'from_year', 'to_year', 'schedule_type', 'time', 'place', 'days'];

/** One step in words, or '' for one that teaches nothing. */
function inWords({ name, args }) {
  const a = args || {};
  if (name !== 'desktop') {
    const told = TOLD.map((key) => [key, words([a[key] ?? []].flat().join(' '), 60)]).filter(([, value]) => value);
    if (isUrl(a.url)) told.push(['url', address(a.url)]);
    return `${name}${told.length ? ` (${told.map((pair) => pair.join(' ')).join(', ')})` : ''}`;
  }
  if (a.action === 'open') return `open ${isUrl(a.target) ? address(a.target) : words(a.target, 40)}`;
  if (a.action === 'setting') return `setting ${words(a.setting, 24)}${a.value !== undefined ? `=${words(a.value, 24)}` : a.change ? ` ${a.change > 0 ? '+' : ''}${a.change}%` : ''}`;
  if (a.action === 'key') return `press ${words(a.keys, 20)}`;
  if (a.action === 'type') return `type into ${words(a.target_label, 40) || 'the field'}`;
  return /click|drag/.test(a.action) && a.target_label ? `${a.action.replace('_', ' ')} "${words(a.target_label, 40)}"` : '';
}

/** How an answer was made: what kind of order that is, the tools and the steps. null when it says nothing about that. */
function wayOf(run) {
  const tried = (run.blocks || []).filter((b) => TELLS[b.name] && !/^lesson_/.test(b.id)); // that one BolBhai adds itself
  const worked = tried.filter((b) => b.status === 'done');
  if (tried.length && !worked.length) return null;
  const tools = [...new Set(worked.map((b) => b.name))];
  const usedSetting = worked.some((b) => b.name === 'device_control' || (b.name === 'desktop' && b.args?.action === 'setting'));
  return {
    kind: usedSetting ? 'device' : TELLS[Object.keys(TELLS).find((name) => tools.includes(name))] || 'talk',
    tools,
    steps: worked.map(inWords).filter((step, i, all) => step && step !== all[i - 1]).slice(0, 12),
  };
}

/** The message after an answer is about what was wrong with it. After a "Bad" it is, unless it clearly orders something else. */
function complains(order, text) {
  if (order.answer.rating === 1) return false;
  const next = order.answer.rating === -1 && understand(text);
  return soundsUnhappy(text) || Boolean(next && (next.sure < 0.6 || next.kind === 'other' || next.kind === understand(order.text)?.kind));
}

/**
 * The plain orders in these messages, newest first: { text, kind, tools, steps, wrong, own }.
 *   kind   what it was about, told by the way that was right. '' when that is not known.
 *   wrong  { steps, said }: the way that was not, and what the user said to it.
 *   own    it was given to the user's own AI.
 * An answer counts as right when the user goes on without a complaint, and for sure when they mark it as good.
 */
export function ordersIn(newestFirst) {
  const orders = [];
  const open = new Map(); // chat -> the last order there
  for (const m of [...newestFirst].reverse()) {
    const chat = String(m.conversationId);
    const order = open.get(chat);
    const text = (m.content || '').trim();
    if (m.role === 'assistant') {
      if (order) order.answer = m;
    } else if (order?.answer && complains(order, text)) {
      // The next answer is the right one for the order this is about.
      const wrongWay = wayOf(order.answer);
      Object.assign(order, {
        wrong: { steps: wrongWay?.steps || [], said: oneLine(text, 160) },
        wrongKind: wrongWay?.kind || '',
        answer: null,
      });
    } else {
      open.set(chat, {
        text,
        own: /^(own|agy|opencode):/.test(m.model),
        conversationId: m.conversationId,
        plain: !m.runId && !m.attachments?.length && text && text.length <= LONGEST,
      });
      orders.push(open.get(chat));
    }
  }
  return orders
    .reverse()
    .filter((o) => o.plain)
    .map(({ text, own, conversationId, answer, wrong = null, wrongKind = '' }) => {
      const isOwn = own || /^(own|agy|opencode):/.test(answer?.model || '');
      const rating = answer?.rating || 0;
      const way = answer?.status === 'done' ? wayOf(answer) : null;
      if (rating === -1) {
        return {
          text,
          own: isOwn,
          rating,
          conversationId,
          kind: '',
          tools: [],
          steps: [],
          wrong: { steps: way?.steps || [], said: '' },
          wrongKind: way?.kind || wrongKind || '',
        };
      }
      const guess = understand(text);
      const known =
        way &&
        // "Yes" or "the second one" means something else in every chat.
        !(guess.kind === 'other' && guess.sure >= 0.5) &&
        // No complaint is weak proof, unless the user watched it on a screen: where the network is sure of something
        // else, the AI took the wrong tool.
        (wrong || rating === 1 || way.tools.includes('desktop') || guess.sure < 0.6 || guess.kind === way.kind);
      return { text, own: isOwn, rating, conversationId, wrong, wrongKind, ...(known ? way : { kind: '', tools: [], steps: [] }) };
    })
    .filter((o) => o.kind || o.wrong);
}

/** The orders of this user, newest first. None when they have switched memory off. Cached per user for 2 min. */
export async function pastOrders(user, { exceptConversation = null, limit = LOOK_BACK } = {}) {
  if (user.prefs?.memoryEnabled === false) return [];
  const key = `${user._id}|${exceptConversation || ''}|${limit}`;
  if (isDbReady()) {
    const hit = ordersCache.get(key);
    if (hit && Date.now() - hit.at < ORDERS_CACHE_TTL_MS) return hit.orders;
  }
  // Only what is needed: a page that was built can be large, and so can an answer.
  const args = ['target', 'target_label', 'keys', 'url', ...TOLD].map((key) => `blocks.args.${key}`);
  const fields = ['conversationId', 'role', 'model', 'status', 'rating', 'runId', 'attachments.kind', 'blocks.id', 'blocks.name', 'blocks.status', ...args];
  const filter = { userId: user._id };
  if (exceptConversation) filter.conversationId = { $ne: exceptConversation };
  const orders = ordersIn(
    await Message.find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .select({ ...Object.fromEntries(fields.map((f) => [f, 1])), content: { $substrCP: ['$content', 0, LONGEST + 1] } })
      .lean(),
  );
  if (isDbReady()) {
    ordersCache.delete(key);
    ordersCache.set(key, { at: Date.now(), orders });
    while (ordersCache.size > ORDERS_CACHE_MAX) ordersCache.delete(ordersCache.keys().next().value);
  }
  return orders;
}

/**
 * A line for the AI about how a similar order was done before, right or wrong, or ''. `can` says whether a tool would
 * work right now, `kind` what kind of order this one seems to be.
 */
export function doneBefore(orders, order, can, kind) {
  if (!order || order.length > LONGEST) return '';
  const wanted = keyWords(order);
  const usable = (past) => (past.wrong || past.steps.length) && past.tools.every(can);
  const like = (least) => (past) => usable(past) && alike(keyWords(past.text), wanted, least);
  // Fewer words in common are enough when both are of the same kind.
  let o = orders.find(like(0.5)) || orders.filter((past) => past.kind && past.kind === kind).find(like(0.3));
  if (!o && kind) {
    // Same kind of order and the same meaning in different words or another language.
    let best = null;
    let bestSim = 0;
    try {
      const wantedVec = embed(order);
      for (const past of orders) {
        if (!past.kind || past.kind !== kind || !usable(past)) continue;
        const sim = cosineSim(wantedVec, embed(past.text));
        if (sim > bestSim) {
          best = past;
          bestSim = sim;
        }
      }
    } catch {
      /* semantic recall is best-effort */
    }
    if (best && bestSim >= 0.68) o = best;
  }
  if (!o) return '';
  const earlier = `An earlier order, "${oneLine(o.text, 120)}",`;
  const wrong = o.wrong && `${o.wrong.steps.join(' → ') || 'an answer without any tool'}. ${o.wrong.said ? `The user said to that: "${o.wrong.said}"` : 'The user marked that answer as bad.'}`;
  if (!o.kind) return `[${earlier} was not done as the user wanted: ${wrong} Find a better way for this one.]`;
  const way = o.steps.join(' → ') || 'an answer in words, without any tool';
  return `[${earlier} went well with these steps: ${way}.${wrong ? ` Not like this: ${wrong}` : ''} Go the same way where it fits${o.tools.includes('desktop') ? ', and look at the screen as always' : ''}, but for what the user wants now: "${oneLine(order, LONGEST)}"]`;
}
