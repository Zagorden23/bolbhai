import { test } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import { deliverDesktopResult, pollForCommand } from './desktopBridge.js';
import { fileQuestion } from './pcFiles.js';
import { needsApproval } from './safetyGate.js';
import { executeTool } from './tools.js';

const user = { _id: 'u1', prefs: { deviceId: 'filepc' } };

/** Plays the bridge on the user's computer: `answer(cmd)` returns the result. */
function fakeBridge(t, answer, info = { files: true, boot: 'f1' }) {
  const seen = [];
  let last;
  let open = true;
  const poll = () => {
    if (!open) return;
    last = Object.assign(new EventEmitter(), { headersSent: false, end: () => setImmediate(poll) }); // after an empty answer it asks again
    last.status = (code) => {
      if (code === 409) open = false; // a newer bridge took its place
      return last;
    };
    last.json = (cmd) => {
      if (!open) return;
      seen.push(cmd);
      setImmediate(() => {
        poll();
        deliverDesktopResult('filepc', { id: cmd.id, ...answer(cmd) });
      });
    };
    pollForCommand('filepc', info, last);
  };
  poll();
  t.after(() => {
    open = false;
    last.emit('close');
  });
  return seen;
}

test('opening, moving and deleting always need a yes, even with Guard off; looking never does', () => {
  for (const action of ['open', 'move', 'delete', 'clear_temp', 'download', 'Delete', undefined]) assert.equal(needsApproval('files', { action }, false), true, String(action));
  for (const action of ['find', 'list']) assert.equal(needsApproval('files', { action }, true), false);
});

test('the question shows the exact path and how much is in it, and nothing runs without a yes', async (t) => {
  const seen = fakeBridge(t, (cmd) =>
    cmd.op === 'facts' ? { ok: true, path: 'D:\\Games\\Old Game', kind: 'folder', files: 1200, size: 3 * 1024 ** 3, complete: true } : { ok: true, path: cmd.path, done: true },
  );
  const args = { action: 'delete', path: 'd:/games/old game' };
  assert.deepEqual(await fileQuestion(user, args), { title: 'Move this to the Recycle Bin?', detail: 'D:\\Games\\Old Game\nFolder with 1,200 files, 3.0 GB' });

  const ctx = { mode: 'agent', user };
  assert.equal((await executeTool('files', args, ctx)).isError, true);
  assert.deepEqual(seen.map((c) => c.op), ['facts'], 'the computer was not asked to delete');

  ctx.userApproved = true;
  assert.match((await executeTool('files', args, ctx)).content, /Recycle Bin/);
  assert.equal((await executeTool('files', args, ctx)).isError, true, 'one yes is for one change');
  assert.deepEqual(seen.map((c) => c.op), ['facts', 'delete']);
  assert.equal((await executeTool('files', { action: 'find', query: 'x' }, { ...ctx, unattended: true })).isError, true);
});

test('clearing temporary files is one question with how much it is, and one yes', async (t) => {
  let found = { files: 1234, size: 2 * 1024 ** 3 };
  const seen = fakeBridge(t, (cmd) => ({ ok: true, path: 'C:\\Users\\Asha\\AppData\\Local\\Temp', ...found, ...(cmd.op === 'clear_temp' && { done: true }) }), { files: true, version: '99.0.0', boot: 'f6' });
  const args = { action: 'clear_temp' };
  const { title, detail } = await fileQuestion(user, args);
  assert.equal(title, 'Clear the old temporary files on your computer?');
  assert.match(detail, /^C:\\Users\\Asha\\AppData\\Local\\Temp\n1,234 files, 2\.0 GB.*Recycle Bin/s);
  const ctx = { mode: 'agent', user };
  assert.equal((await executeTool('files', args, ctx)).isError, true);
  assert.deepEqual(seen.map((c) => c.op), ['temp'], 'nothing is cleared without a yes');
  ctx.userApproved = true;
  assert.match((await executeTool('files', args, ctx)).content, /1,234 files, 2\.0 GB.*Recycle Bin/s);
  assert.deepEqual(seen.map((c) => c.op), ['temp', 'clear_temp']);

  found = { files: 0, size: 0 };
  await assert.rejects(fileQuestion(user, args), /no old temporary files/i, 'nobody is asked about nothing');
  fakeBridge(t, assert.fail, { files: true, version: '2.7.5', boot: 'f7' });
  await assert.rejects(fileQuestion(user, args), /older version/);
});

test('a refusal from the computer and an older bridge are both explained', async (t) => {
  fakeBridge(t, () => ({ ok: false, error: 'C:\\Windows is protected' }), { files: true, boot: 'f2' });
  await assert.rejects(fileQuestion(user, { action: 'delete', path: 'C:\\Windows' }), /protected/);
  fakeBridge(t, assert.fail, { agents: false, boot: 'f3' });
  assert.match((await executeTool('files', { action: 'find', query: 'x' }, { mode: 'agent', user })).content, /older version/);
});

test('a document from the web is shown with name, size and address before it is saved, and private addresses are refused', async (t) => {
  const seen = fakeBridge(t, (cmd) => ({ ok: true, path: `C:\\Users\\Asha\\Downloads\\${cmd.name}`, size: 2048 }), { files: true, live: true, boot: 'f4' });
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url).endsWith('.pdf') ? new Response('%PDF-1.7 x', { status: 206, headers: { 'content-type': 'application/pdf', 'content-range': 'bytes 0-9/2048' } }) : new Response('<html>', { status: 404 }),
  );
  const args = { action: 'download', url: 'https://ncert.nic.in/book/jesc101.pdf' };
  assert.deepEqual(await fileQuestion(user, args), { title: 'Save this in Downloads on your computer?', detail: 'jesc101.pdf · 2.0 KB\nhttps://ncert.nic.in/book/jesc101.pdf' });
  assert.equal(seen.length, 0, 'nothing is saved while the user is asked');
  assert.match((await executeTool('files', args, { mode: 'agent', user, userApproved: true })).content, /Saved.*jesc101\.pdf/);
  assert.deepEqual([seen[0].op, seen[0].url, seen[0].name], ['download', args.url, 'jesc101.pdf']);

  await assert.rejects(fileQuestion(user, { ...args, url: 'https://ncert.nic.in/gone' }), /no document/);
  await assert.rejects(fileQuestion(user, { ...args, url: 'http://localhost/a.pdf' }), /private/);
  fakeBridge(t, assert.fail, { files: true, boot: 'f5' });
  await assert.rejects(fileQuestion(user, args), /older version/);
});

test('needsApproval: a sensitive target label needs a yes even without risk_level', () => {
  for (const label of ['Pay now', 'Delete account', 'Send money', 'Open terminal', 'Run command']) {
    assert.equal(needsApproval('desktop', { action: 'click', target_label: label, risk_level: 'safe' }, true), true, label);
  }
  for (const label of ['Play video', 'Personal information', 'Paytm', 'Sender list', 'Payment history']) {
    assert.equal(needsApproval('desktop', { action: 'click', target_label: label, risk_level: 'safe' }, true), false, label);
  }
  assert.equal(needsApproval('desktop', { action: 'click', target_label: 'Pay now', risk_level: 'safe' }, false), false, 'guard off');
});
