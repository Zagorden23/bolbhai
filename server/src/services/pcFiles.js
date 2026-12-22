import { cleanString } from '../utils/validate.js';
import { activeDevice } from './computers.js';
import { bridgeStatus, sendDesktopCommand } from './desktopBridge.js';

// Files on the user's own connected computer. The bridge there does the work and refuses protected places;
// here every change waits for the user's yes, with the exact path and how much is in it.
const LOOKS = ['find', 'list'];
const CHANGES = ['open', 'move', 'delete'];

export const changesFiles = (args) => !LOOKS.includes(args?.action);

const sizeText = (bytes) => {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  for (; bytes >= 1000 && i < units.length - 1; i += 1) bytes /= 1024;
  return `${i ? bytes.toFixed(1) : bytes} ${units[i]}`;
};

function send(user, command, signal) {
  const device = activeDevice(user);
  const { online, info } = bridgeStatus(device);
  if (online && !info?.files) {
    throw new Error(
      "The bridge running on the user's computer is an older version that cannot work with files. Ask them to go to the PowerShell window where it runs, press Ctrl+C, then the up arrow and Enter. That starts the new version with the same command.",
    );
  }
  return sendDesktopCommand(device, { action: 'files', label: `files: ${command.op} ${command.path || command.query || ''}`, ...command }, { signal }).then((out) => {
    if (!out?.ok) throw new Error(cleanString(out?.error || 'The computer could not do that.', 400));
    return out;
  });
}

/** What the user is asked before a change. Throws when the thing is not there or protected, so nobody approves that. */
export async function fileQuestion(user, args, signal) {
  const facts = await send(user, { op: 'facts', path: cleanString(args.path, 1000), change: args.action !== 'open' }, signal);
  const amount =
    facts.kind === 'folder'
      ? `Folder with ${facts.complete ? '' : 'more than '}${Number(facts.files).toLocaleString('en')} file${facts.files === 1 ? '' : 's'}, ${sizeText(facts.size)}`
      : `File, ${sizeText(facts.size)}`;
  const titles = { open: 'Open this on your computer?', move: 'Move or rename this on your computer?', delete: 'Move this to the Recycle Bin?' };
  return { title: titles[args.action] || 'Change this on your computer?', detail: `${facts.path}${args.action === 'move' ? `\n→ ${cleanString(args.to, 1000)}` : ''}\n${amount}` };
}

export async function implFiles(args, ctx) {
  if (ctx.unattended) throw new Error("The user's computer is off-limits in unattended Autopilot runs.");
  const { action } = args;
  if (![...LOOKS, ...CHANGES].includes(action)) throw new Error(`Invalid file action. Use one of: ${[...LOOKS, ...CHANGES].join(', ')}.`);
  const command = { op: action, path: cleanString(args.path, 1000), to: cleanString(args.to, 1000), query: cleanString(args.query, 200) };
  if (changesFiles(args)) {
    if (!ctx.userApproved) throw new Error('The user has not approved this.');
    ctx.userApproved = false;
  }
  const { id, ok, ...out } = await send(ctx.user, command, ctx.signal);
  if (action === 'find' || action === 'list') {
    const items = (Array.isArray(out.items) ? out.items : []).map((i) => ({ ...i, size: Number.isFinite(i.size) ? sizeText(i.size) : undefined }));
    const note = out.complete ? '' : action === 'find' ? 'The search stopped early (time or number of results). Give a folder in `path` to look deeper.' : 'Only the first 200 entries are shown.';
    return { content: { items, note }, display: { files: `${items.length} found${out.complete ? '' : ' so far'}` } };
  }
  if (action === 'delete' && !out.done) {
    return {
      content: { ok: false, note: 'Not deleted yet. Windows is probably asking something on that computer\'s screen, usually because it is too big for the Recycle Bin or in use. The user has to answer there. Do not try again by yourself.' },
      display: { files: 'Windows is asking on your computer' },
    };
  }
  const done = { open: 'Opened', move: 'Moved', delete: 'In the Recycle Bin' }[action];
  return { content: { ok: true, result: done, path: out.path, to: out.to }, display: { files: `${done}: ${out.to || out.path}` } };
}
