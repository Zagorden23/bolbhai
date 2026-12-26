import { after, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import tls from 'node:tls';
import mongoose from 'mongoose';
import { Device } from '../models/Device.js';
import { deliverDesktopResult, forgetBridge, pollForCommand } from './desktopBridge.js';
import { resolveApproval } from './safetyGate.js';
import { executeTool } from './tools.js';
import { needsNoAccount } from './understand.js';

mongoose.set('bufferCommands', false);
mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
mock.method(tls, 'connect', () => {
  const socket = new EventEmitter();
  setImmediate(() => socket.emit('error', new Error('stubbed tls')));
  return socket;
});
globalThis.fetch = async () => new Response('ok');

const pc = new mongoose.Types.ObjectId();
const user = { _id: new mongoose.Types.ObjectId(), name: 'Asha', prefs: { computerMode: 'physical', deviceId: String(pc) } };
const chain = (rows) => new Proxy({}, { get: (_, key) => (key === 'then' ? (done) => done(rows) : () => chain(rows)) });
mock.method(Device, 'find', () => chain([{ _id: pc, name: 'My laptop', platform: 'win32' }]));
mock.method(Device, 'findOne', () => chain({ _id: pc, name: 'My laptop', platform: 'win32' }));

/** A connected computer that carries out everything and notes it down. */
function computer() {
  const did = [];
  const poll = () => {
    const res = { on() {}, once() {}, status: () => res, end() {}, headersSent: false, json: (cmd) => {
      did.push([cmd.action, cmd.target].filter(Boolean).join(' '));
      setImmediate(() => {
        poll();
        deliverDesktopResult(String(pc), { id: cmd.id, ok: true, image: 'data:image/png;base64,AAAA', width: 1920, height: 1080 });
      });
      return res;
    } };
    pollForCommand(String(pc), { platform: 'win32', screen: '1920x1080', version: '2.2.0' }, res);
  };
  poll();
  return did;
}

/** Runs the tool; `answer` is what the user presses on the card. */
async function ask(args, { answer = true, mode = 'agent', ...more } = {}) {
  let card;
  const emit = (ev) => {
    if (ev.type !== 'approval_required') return;
    card = ev;
    setImmediate(() => resolveApproval(ev.token, user._id, answer));
  };
  const ctx = { user, mode, runId: 'r1', emit, ...more };
  const out = await executeTool('ask_sign_in', args, ctx);
  return { card, ctx, out, said: JSON.parse(out.content) };
}

test('without a computer the user gets the link, and BolBhai does not claim to see the page', async () => {
  const { card, said, out } = await ask({ site: 'IEEE Xplore', url: 'ieeexplore.ieee.org' }, { mode: 'chat' });
  assert.equal(card.url, 'https://ieeexplore.ieee.org');
  assert.match(card.detail, /ieeexplore\.ieee\.org/, 'the real address is shown');
  assert.ok(card.expiresAt - Date.now() > 5 * 60_000, 'there is time to sign in');
  assert.equal(said.done, true);
  assert.match(said.note, /neither see nor use/);
  assert.equal(out.image, null);
});

test('only a real https address is ever shown to sign in on', async () => {
  for (const url of ['http://bank.example', 'javascript:alert(1)', 'notepad', '']) {
    const { card, out } = await ask({ site: 'Bank', url });
    assert.equal(out.isError, true, url);
    assert.equal(card, undefined, url);
  }
});

test('a sign-in for something BolBhai can make by itself is turned back once, and not when the site is open', async () => {
  for (const order of ['make a timetable for my class 12 board exam revision', 'meri coaching class ke liye poster banao', 'remind me to pay the electricity bill']) assert.equal(needsNoAccount(order), true, order);
  for (const order of ['check my gmail', 'make notes from my google classroom', 'write a post on my linkedin', 'go on']) assert.equal(needsNoAccount(order), false, order);
  const canva = { site: 'Canva', url: 'https://www.canva.com' };
  const { card, ctx, out } = await ask(canva, { mode: 'chat', noAccount: true });
  assert.equal(card, undefined);
  assert.match(out.content, /without a sign-in/);
  assert.ok((await ask(canva, { mode: 'chat', noAccount: ctx.noAccount })).card, 'asked again, it is meant');
  assert.ok((await ask(canva, { mode: 'chat', noAccount: true, openSite: 'canva.com' })).card, 'the site itself wants it');
});

test('on a connected computer it opens the page, takes no picture while the user signs in, and goes on by itself', async () => {
  const did = computer();
  const yes = await ask({ site: 'IRCTC', url: 'https://www.irctc.co.in/nget' });
  assert.deepEqual(did, ['open https://www.irctc.co.in/nget', 'open https://www.irctc.co.in/nget']);
  assert.equal(yes.card.url, '', 'it is open already');
  assert.ok(yes.out.image);
  assert.match(yes.said.done, /go on/);

  // The site is open already, and a code would be lost if the page was loaded again.
  did.length = 0;
  await ask({ site: 'IRCTC', url: 'https://www.irctc.co.in/nget', step: 'code' }, { openSite: 'irctc.co.in' });
  assert.deepEqual(did, ['screenshot']);

  did.length = 0;
  const no = await ask({ site: 'IRCTC', url: 'https://www.irctc.co.in/nget' }, { answer: false, openSite: 'irctc.co.in' });
  assert.deepEqual(did, []);
  assert.equal(no.said.done, false);
  assert.equal(no.out.image, null);
});

after(() => forgetBridge(String(pc)));
