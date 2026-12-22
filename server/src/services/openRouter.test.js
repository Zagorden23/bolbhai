import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.OPENROUTER_API_KEY = 'shared-key';
process.env.APP_URL = 'https://app.test';
const { connectionStatus, finishConnect, openRouterKey, startConnect } = await import('./openRouter.js');
const { User } = await import('../models/User.js');

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("connecting: the secret never leaves in the link, and the key is stored encrypted for this user only", async () => {
  const { url, secret } = startConnect();
  const link = new URL(url);
  const [state, verifier] = secret.split('.');
  assert.equal(link.origin + link.pathname, 'https://openrouter.ai/auth');
  assert.equal(link.searchParams.get('callback_url'), 'https://app.test/api/openrouter/callback');
  assert.equal(link.searchParams.get('code_challenge'), crypto.createHash('sha256').update(verifier).digest('base64url'));
  assert.ok(!url.includes(verifier));

  const user = new User({ name: 'A', email: 'a@b.c', passwordHash: 'x' });
  user.save = async () => user;
  const sent = [];
  globalThis.fetch = async (to, init) => {
    sent.push([String(to), JSON.parse(init.body)]);
    return Response.json({ key: 'sk-or-own' });
  };
  await assert.rejects(finishConnect(user, { code: 'c', state: 'someone-else', secret }), { status: 400 });
  await assert.rejects(finishConnect(user, { code: 'c', state: undefined, secret: undefined }), { status: 400 });
  assert.equal(sent.length, 0, 'a link somebody else made is not used');
  assert.equal(openRouterKey(user), 'shared-key');

  await finishConnect(user, { code: 'c', state, secret });
  assert.deepEqual(sent, [['https://openrouter.ai/api/v1/auth/keys', { code: 'c', code_verifier: verifier, code_challenge_method: 'S256' }]]);
  assert.equal(openRouterKey(user), 'sk-or-own');
  assert.ok(!user.openRouterKey.includes('sk-or-own'));
  assert.equal(user.toPublic().openRouter, true);
  assert.ok(!JSON.stringify(user.toPublic()).includes(user.openRouterKey));

  user.openRouterKey = 'made with another JWT_SECRET';
  assert.equal(openRouterKey(user), 'shared-key', 'an unreadable key counts as not connected');
});

test('connectionStatus tells how many free requests are left, or that the key is refused', async () => {
  const user = new User({ name: 'A', email: 'a@b.c', passwordHash: 'x' });
  assert.deepEqual(await connectionStatus(user), { connected: false, shared: true });
  user.save = async () => user;
  const { secret } = startConnect();
  globalThis.fetch = async () => Response.json({ key: 'k' });
  await finishConnect(user, { code: 'c', state: secret.split('.')[0], secret });
  globalThis.fetch = async () => Response.json({ data: { free_model_daily_requests: { used: 13, limit: 50, remaining: 37 } } });
  assert.deepEqual(await connectionStatus(user), { connected: true, left: 37, limit: 50 });
  globalThis.fetch = async () => new Response('{}', { status: 401 });
  assert.match((await connectionStatus(user)).problem, /connect it again/);
});
