import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'bolbhai-bridge-test-deterministic-secret-0123456789abcdef';
process.env.GEMINI_API_KEY = 'for-tests-only';
const { createApp } = await import('../app.js');
const { User } = await import('../models/User.js');
const { Conversation } = await import('../models/Conversation.js');
const { addDevice } = await import('../services/computers.js');
const { requestApproval } = await import('../services/safetyGate.js');
const { createTalk } = await import('../../../bridge/bolbhai-bridge.mjs');

const hasDb = await mongoose.connect('mongodb://127.0.0.1:27017/bolbhai_bridge_test', { serverSelectionTimeoutMS: 1500 }).then(() => true, () => false);
if (hasDb) await mongoose.connection.dropDatabase();
const skip = !hasDb && 'needs a local MongoDB';
const server = createApp().listen(0, '127.0.0.1');
await once(server, 'listening');
const here = `http://127.0.0.1:${server.address().port}`;

const asked = []; // what the AI was sent
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith(here)) return realFetch(url, init);
  if (String(url).endsWith('/interactions')) return Response.json({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'আমার নোট কোথায়' }] }] });
  if (!String(url).endsWith('/chat/completions')) return new Response('{}', { status: 404 });
  asked.push(JSON.parse(init.body));
  return new Response('data: {"choices":[{"delta":{"content":"Your notes are in Documents."}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
after(async () => {
  globalThis.fetch = realFetch;
  server.close();
  server.closeAllConnections();
  if (hasDb) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const post = (route, token, body) => fetch(`${here}/api/bridge/${route}`, { method: 'POST', headers: { Authorization: `Bridge ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const person = async (n) => {
  const user = await User.create({ name: 'Asha', email: `round${n}@example.test`, passwordHash: 'x', emailVerified: true });
  return { user, ...(await addDevice(user, `PC ${n}`)) };
};

test('an order from the round window is answered like one in the chat, for the owner of that computer only', { skip }, async () => {
  const [asha, other] = [await person(1), await person(2)];
  assert.equal((await post('ask', 'not-a-token', { message: 'hi' })).status, 401);
  assert.equal((await post('ask', asha.token, { message: '  ' })).status, 400);
  assert.equal((await post('ask', asha.token, { message: 'x'.repeat(4001) })).status, 400);

  const res = await post('ask', asha.token, { message: 'Where are my notes?', guardMode: false, mode: 'chat' });
  assert.equal(res.status, 200);
  const events = (await res.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
  assert.match(events.filter((e) => e.type === 'delta').map((e) => e.text).join(''), /notes are in Documents/);
  assert.equal(events.at(-1).type, 'done');
  const [chat] = await Conversation.find().lean();
  assert.equal(String(chat.userId), String(asha.user._id), 'it stands in the chats of the owner');
  assert.equal(events[0].mode, 'agent');
  const { prefs } = await User.findById(asha.user._id).lean();
  assert.deepEqual([prefs.computerMode, prefs.deviceId], ['physical', asha.id], 'Karjak works on the computer where it was asked');

  const again = await post('ask', other.token, { message: 'And mine?', conversationId: String(chat._id) });
  assert.equal(again.status, 404, 'nobody else can go on in that chat');
});

test('only the owner of the computer can say yes to a risky step', { skip }, async () => {
  const [asha, other] = [await person(3), await person(4)];
  const gate = requestApproval({ userId: asha.user._id, tool: 'files', title: 'Delete old.txt', detail: '', args: {} });
  assert.equal((await post('confirm', other.token, { token: gate.token, approved: true })).status, 403);
  assert.equal((await post('confirm', asha.token, { token: gate.token, approved: 'false' })).status, 200);
  assert.equal((await gate.promise).approved, false, 'only a real yes is a yes');
  assert.equal((await post('confirm', asha.token, { token: gate.token, approved: true })).status, 404);
});

test('the program on the PC and the server understand each other', { skip }, async () => {
  const { token } = await person(5);
  const shown = [];
  const talk = createTalk({ server: here, auth: { Authorization: `Bridge ${token}` }, show: (...what) => shown.push(what) });
  await talk.ask('Where are my notes?');
  assert.deepEqual(shown.at(-1), ['say', 'Your notes are in Documents.']);
  const page = talk.page();
  assert.match(page, /\/app\/c\/[0-9a-f]{24}$/);
  await talk.ask('Thank you');
  assert.equal(talk.page(), page, 'in the same chat');
});

test('what is said into the microphone of the round window is written down for a connected computer only', { skip }, async () => {
  const { token } = await person(6);
  assert.equal((await post('transcribe', 'not-a-token', { audio: 'UklGRgAA' })).status, 401);
  assert.equal((await post('transcribe', token, { audio: 'no recording' })).status, 400);
  const res = await post('transcribe', token, { audio: 'UklGRgAA' });
  assert.deepEqual([res.status, await res.json()], [200, { text: 'আমার নোট কোথায়' }]);
});
