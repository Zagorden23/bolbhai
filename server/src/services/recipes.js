import { Message } from '../models/Message.js';
import { alike, keyWords } from './habits.js';
import { soundsLikeCorrection } from './lessons.js';

/* What worked before is the best guide to doing it again. Nothing extra is stored: the steps are read from the user's
   own chats, so they are gone when the chat is deleted. */

const words = (text, most) => String(text || '').replace(/[^\p{L}\p{M}\p{N}.:+-]+/gu, ' ').trim().slice(0, most);

/** One step in words, or '' for one that teaches nothing. What was typed stays out: it can be private. */
function inWords({ name, args = {}, status }) {
  if (name !== 'desktop' || status !== 'done') return '';
  if (args.action === 'open') return `open ${/^https?:/i.test(args.target || '') ? args.target.split(/[?#\s]/)[0].slice(0, 120) : words(args.target, 40)}`;
  if (args.action === 'key') return `press ${words(args.keys, 20)}`;
  if (args.action === 'type') return `type into ${words(args.target_label, 40) || 'the field'}`;
  return /click|drag/.test(args.action) && args.target_label ? `${args.action.replace('_', ' ')} "${words(args.target_label, 40)}"` : '';
}

/** A line for the AI with the steps that did a similar order on this user's computer the last time, or ''. */
export async function doneBefore(user, order) {
  if (user.prefs?.memoryEnabled === false || !order || order.length > 400) return '';
  const mine = { userId: user._id };
  const runs = await Message.find({ ...mine, role: 'assistant', status: 'done', 'blocks.name': 'desktop' })
    .sort({ createdAt: -1 })
    .limit(60)
    .select('conversationId createdAt blocks.name blocks.args blocks.status')
    .lean();
  if (!runs.length) return '';
  const said = await Message.find({ ...mine, role: 'user', conversationId: { $in: runs.map((r) => r.conversationId) } })
    .sort({ createdAt: -1 })
    .limit(2000)
    .select('conversationId createdAt content')
    .lean();
  const wanted = keyWords(order);
  for (const run of runs) {
    const here = said.filter((m) => String(m.conversationId) === String(run.conversationId));
    const asked = here.find((m) => m.createdAt < run.createdAt);
    const next = here.findLast((m) => m.createdAt > run.createdAt);
    if (!asked || !alike(keyWords(asked.content), wanted, 0.5) || (next && soundsLikeCorrection(next.content))) continue;
    const steps = run.blocks.map(inWords).filter((step, i, all) => step && step !== all[i - 1]);
    if (steps.length < 2) continue;
    return `[A similar order went well before with these steps, for information: ${steps.slice(0, 12).join(' → ')}. Go the same way where it fits this order, and look at the screen as always.]`;
  }
  return '';
}
