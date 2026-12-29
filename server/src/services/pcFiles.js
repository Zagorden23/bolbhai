import { cleanString } from '../utils/validate.js';
import { assertPublicUrl } from '../utils/web.js';
import { deviceId } from './computers.js';
import { bridgeStatus, sendDesktopCommand } from './desktopBridge.js';
import { isVersionOlder } from './doctor.js';
import { checkFile } from './webFiles.js';

// Files on one of the user's own connected computers. The bridge there does the work and refuses protected places;
// here every change waits for the user's yes, with the exact path and how much is in it.
const LOOKS = ['find', 'list'];
const CHANGES = ['open', 'move', 'delete', 'clear_temp', 'download'];

const SLOW = { download: 200_000, temp: 60_000, clear_temp: 120_000 };

export const changesFiles = (args) => !LOOKS.includes(args?.action);

const sizeText = (bytes) => {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  for (; bytes >= 1000 && i < units.length - 1; i += 1) bytes /= 1024;
  return `${i ? bytes.toFixed(1) : bytes} ${units[i]}`;
};

const amountOf = ({ files, size }) => `${Number(files).toLocaleString('en')} file${files === 1 ? '' : 's'}, ${sizeText(size)}`;

/** The computer that is meant, or an error when it cannot do this. */
async function computerFor(user, args) {
  const device = await deviceId(user, args.device);
  const { online, info } = bridgeStatus(device);
  if (online && ['android', 'chromeos'].includes(info?.platform)) throw new Error('Files on a phone, tablet or Chromebook cannot be handled this way. Use the `desktop` tool on its screen.');
  if (online && (!info?.files || (args.action === 'download' && !info.live) || (args.action === 'clear_temp' && isVersionOlder(info.version, '2.7.6')))) {
    throw new Error(
      'The bridge running on the user\'s computer is an older version that cannot do this with files. Ask them to open Karjak Live → My Computer, disconnect it, press Connect again, and run the new command.',
    );
  }
  return { device, online, info };
}

async function send(user, args, command, signal) {
  const { device, info } = await computerFor(user, args);
  const label = `files: ${command.op} ${command.path || command.query || command.name || ''}`;
  const out = await sendDesktopCommand(device, { action: 'files', label, ...command }, { signal, ...(SLOW[command.op] && { timeoutMs: SLOW[command.op] }) });
  if (!out?.ok) throw new Error(cleanString(out?.error || 'The computer could not do that.', 400));
  const mac = info?.platform === 'darwin' || info?.platform === 'linux';
  return { ...out, bin: mac ? 'Trash' : 'Recycle Bin' };
}

/** What lies at a web address, looked at before anybody is asked about it. The bridge saves nothing but documents. */
async function webDocument(raw, signal) {
  const url = cleanString(raw, 2000);
  if (!URL.canParse(url)) throw new Error('Give the link of the document, from find_file.');
  await assertPublicUrl(new URL(url));
  const file = await checkFile(url, { signal, ms: 10_000 });
  if (file.dead) throw new Error('There is no document at that address.');
  return { url, name: file.name || new URL(url).pathname.split('/').pop() || 'document', size: file.size };
}

/** What the user is asked before a change. Throws when the thing is not there or protected, so nobody approves that. */
export async function fileQuestion(user, args, signal) {
  if (args.action === 'download') {
    if (!(await computerFor(user, args)).online) throw new Error('That computer is not connected right now.');
    const file = await webDocument(args.url, signal);
    return { title: `Save this in Downloads on ${cleanString(args.device, 40) || 'your computer'}?`, detail: `${file.name}${file.size ? ` · ${sizeText(file.size)}` : ''}\n${file.url}` };
  }
  const where = cleanString(args.device, 40) || 'your computer';
  if (args.action === 'clear_temp') {
    const old = await send(user, args, { op: 'temp' }, signal);
    if (!old.files) throw new Error('There are no old temporary files to clear on that computer. What is left there is newer than a day or in use.');
    return { title: `Clear the old temporary files on ${where}?`, detail: `${old.path}\n${amountOf(old)}. They go to the ${old.bin}. What is newer than a day or in use stays.` };
  }
  const facts = await send(
    user,
    args,
    { op: 'facts', path: cleanString(args.path, 1000), change: args.action !== 'open', ...(args.action === 'move' ? { to: cleanString(args.to, 1000) } : {}) },
    signal,
  );
  const amount =
    facts.kind === 'folder'
      ? `Folder with ${facts.complete ? '' : 'more than '}${amountOf(facts)}`
      : `File, ${sizeText(facts.size)}`;
  const titles = { open: `Open this on ${where}?`, move: `Move or rename this on ${where}?`, delete: `Move this to the ${facts.bin}?` };
  const on = args.device && args.action === 'delete' ? `On ${where}: ` : '';
  return { title: titles[args.action] || `Change this on ${where}?`, detail: `${on}${facts.path}${args.action === 'move' ? `\n→ ${facts.to || cleanString(args.to, 1000)}` : ''}\n${amount}` };
}

export async function implFiles(args, ctx) {
  if (ctx.unattended) throw new Error("The user's computer is off-limits in unattended Autopilot runs.");
  const { action } = args;
  if (![...LOOKS, ...CHANGES].includes(action)) throw new Error(`Invalid file action. Use one of: ${[...LOOKS, ...CHANGES].join(', ')}.`);
  const command = action === 'download' ? { op: action, ...(await webDocument(args.url, ctx.signal)) } : { op: action, path: cleanString(args.path, 1000), to: cleanString(args.to, 1000), query: cleanString(args.query, 200) };
  if (changesFiles(args)) {
    if (!ctx.userApproved) throw new Error('The user has not approved this.');
    ctx.userApproved = false;
  }
  const { id, ok, bin, ...out } = await send(ctx.user, args, command, ctx.signal);
  if (action === 'find' || action === 'list') {
    const items = (Array.isArray(out.items) ? out.items : []).map((i) => ({ ...i, size: Number.isFinite(i.size) ? sizeText(i.size) : undefined }));
    const note = out.complete ? '' : action === 'find' ? 'The search stopped early (time or number of results). Give a folder in `path` to look deeper.' : 'Only the first 200 entries are shown.';
    return { content: { items, note }, display: { files: `${items.length} found${out.complete ? '' : ' so far'}` } };
  }
  if (['delete', 'clear_temp'].includes(action) && !out.done) {
    return {
      content: { ok: false, note: `Not deleted yet. The computer is probably asking something on its screen, usually because it is too big for the ${bin} or in use. The user has to answer there. Do not try again by yourself.` },
      display: { files: 'Your computer is asking on its screen' },
    };
  }
  if (action === 'clear_temp') {
    const cleared = `${amountOf(out)}, moved to the ${bin}`;
    return { content: { ok: true, result: `${cleared}. What was newer than a day or in use stayed. The space is free only after the user empties the ${bin}.`, path: out.path }, display: { files: cleared } };
  }
  const done = { open: 'Opened', move: 'Moved', delete: `In the ${bin}`, download: 'Saved' }[action];
  return { content: { ok: true, result: done, path: out.path, to: out.to }, display: { files: `${done}: ${out.to || out.path}` } };
}
