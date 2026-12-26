import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import mongoose from 'mongoose';

// No real mail and no real database: the mail service is a stand-in, the database a local one that is thrown away.
process.env.JWT_SECRET = 'bolbhai-auth-test-deterministic-secret-0123456789abcdef';
process.env.BREVO_API_KEY = 'stand-in';
process.env.BREVO_SENDER_EMAIL = 'bolbhai@example.test';
// Deterministic clock and 6-digit OTPs so recorded MongoDB mocks replay identically regardless of when replay runs.
mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 26, 0, 0, 0) });
const realRandomInt = crypto.randomInt;
let otpSeq = 100001;
crypto.randomInt = (min, max) => {
  if (min === 100000 && max === 1000000) {
    const next = otpSeq;
    otpSeq = 100000 + ((otpSeq - 100000 + 137) % 900000);
    return next;
  }
  return realRandomInt(min, max);
};
const { createApp } = await import('../app.js');
const { User } = await import('../models/User.js');
const { newPass, puzzles } = await import('../services/captcha.js');

const hasDb = await mongoose
  .connect('mongodb://127.0.0.1:27017/bolbhai_auth_test', { serverSelectionTimeoutMS: 1500 })
  .then(() => true, () => false);
if (hasDb) await mongoose.connection.dropDatabase();
const skip = !hasDb && 'needs a local MongoDB';
const server = createApp().listen(0, '127.0.0.1');
await once(server, 'listening');

let mails = [];
let mailWorks = true;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith('https://api.brevo.com/')) return realFetch(url, init);
  if (!mailWorks) return new Response('{"message":"stand-in is down"}', { status: 500 });
  mails.push(JSON.parse(init.body));
  return new Response('{"messageId":"1"}', { status: 201 });
};

beforeEach(() => {
  mails = [];
  mailWorks = true;
});
after(async () => {
  crypto.randomInt = realRandomInt;
  mock.timers.reset();
  globalThis.fetch = realFetch;
  server.close();
  if (hasDb) await mongoose.connection.dropDatabase();
  // Drain pooled sessions before close so the driver skips its fire-and-forget noResponse endSessions op.
  const sessions = mongoose.connection.getClient?.()?.s?.sessionPool?.sessions;
  while (sessions?.length > 0) sessions.shift();
  await mongoose.disconnect();
});

async function call(path, body, cookie = '') {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/auth${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', cookie },
    body: body && JSON.stringify(body),
  });
  return { ...(await res.json()), status: res.status, cookie: res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
}
const mailedCode = () => /\d{6}/.exec(mails.at(-1).subject)[0];
const wrongCode = () => (mailedCode() === '123456' ? '654321' : '123456');
const password = 'Testpass123';
const signIn = async (email) => call('/login', { email, password, captcha: newPass() });
const waited = (email, slot) => User.updateOne({ email }, { [`${slot}.lastSentAt`]: new Date(0) });

let people = 0;
/** Signs up and in. */
async function newPerson() {
  const email = `person${(people += 1)}@example.test`;
  const { ticket } = await call('/register', { name: 'Asha', email, password, captcha: newPass() });
  const { cookie } = await call('/code', { ticket, code: mailedCode() });
  return { email, cookie };
}

test('a new account is signed in only after the code from its email', { skip }, async () => {
  const account = { name: 'Asha', email: 'new@example.test', password };
  assert.equal((await call('/register', account)).code, 'captcha');
  const { id, image } = await call('/captcha');
  assert.match(image, /^data:image\/png;base64,/);
  assert.equal((await call('/captcha', { id: 'made-up', answer: '0' })).code, 'puzzle');
  const { pass } = await call('/captcha', { id, answer: puzzles.get(id).answer });
  const made = await call('/register', { ...account, captcha: pass });
  assert.equal(made.status, 201);
  assert.equal(made.cookie, '');
  assert.equal(mails.at(-1).to[0].email, account.email);
  assert.equal((await call('/code', { ticket: made.ticket, code: wrongCode() })).status, 400);
  const inside = await call('/code', { ticket: made.ticket, code: mailedCode() });
  assert.equal(inside.user.email, account.email);
  assert.equal((await call('/me', undefined, inside.cookie)).status, 200);
});

test('there are only a few captcha questions in words, because a program can answer them', async () => {
  for (let i = 0; i < 10; i += 1) assert.ok((await call('/captcha?kind=words')).question);
  assert.equal((await call('/captcha?kind=words')).status, 429);
  assert.equal((await call('/captcha')).status, 200);
});

test('every sign-in needs the captcha, the password and a code of its own', { skip }, async () => {
  const { email, cookie } = await newPerson();
  const firstCode = mailedCode();
  assert.equal((await call('/login', { email, password })).code, 'captcha');
  assert.equal((await call('/login', { email, password: 'Wrongpass1', captcha: newPass() })).status, 401);
  assert.equal(mails.length, 1, 'a wrong password sends no mail');

  const step = await signIn(email);
  assert.equal(step.cookie, '');
  assert.equal(step.user, undefined);
  assert.equal(mails.length, 2);
  assert.equal((await call('/me', undefined, `bb_session=${step.ticket}`)).status, 401, 'a ticket is not a session');
  assert.equal((await call('/code', { ticket: cookie.split('=')[1], code: mailedCode() })).code, 'ticket', 'a session is not a ticket');
  if (firstCode !== mailedCode()) assert.equal((await call('/code', { ticket: step.ticket, code: firstCode })).status, 400);
  assert.equal((await call('/code', { ticket: step.ticket, code: mailedCode() })).user.email, email);
  assert.equal((await call('/code', { ticket: step.ticket, code: mailedCode() })).status, 400, 'a code works once');
});

test('a code allows five tries, also when they come at the same moment', { skip }, async () => {
  const { email } = await newPerson();
  let { ticket } = await signIn(email);
  for (let i = 0; i < 5; i += 1) assert.equal((await call('/code', { ticket, code: wrongCode() })).status, 400);
  assert.equal((await call('/code', { ticket, code: mailedCode() })).status, 400, 'the right code comes too late');

  assert.equal((await call('/code/resend', { ticket })).status, 429, 'not again at once');
  await waited(email, 'signinOtp');
  ({ ticket } = await call('/code/resend', { ticket }));
  await User.updateOne({ email }, { 'signinOtp.attempts': 4 });
  const last = await Promise.all(Array.from({ length: 6 }, () => call('/code', { ticket, code: mailedCode() })));
  assert.equal(last.filter((r) => r.cookie).length, 1, 'one try was left');
});

test('a code that was just mailed still works after signing in again, and a mail that failed is sent again', { skip }, async () => {
  const { email } = await newPerson();
  mailWorks = false;
  const failed = await signIn(email);
  assert.equal(failed.sent, false);
  assert.ok(failed.warning && failed.ticket);
  mailWorks = true;
  assert.equal((await signIn(email)).sent, true);
  assert.equal(mails.length, 2);
  const { ticket, sent } = await signIn(email);
  assert.equal(sent, true);
  assert.equal(mails.length, 2, 'the code in the inbox is still good');
  assert.equal((await call('/code', { ticket, code: mailedCode() })).user.email, email);
});

test('a new password needs its own code and ends the sign-in that is waiting', { skip }, async () => {
  const { email } = await newPerson();
  const { ticket } = await signIn(email);
  const signinCode = mailedCode();
  assert.equal((await call('/otp/request', { email })).code, 'captcha');
  assert.equal((await call('/otp/request', { email, captcha: newPass() })).sent, true);
  const resetCode = mailedCode();
  if (signinCode !== resetCode) {
    assert.equal((await call('/code', { ticket, code: resetCode })).status, 400);
    assert.equal((await call('/reset-password', { email, code: signinCode, password: 'Newpass456' })).status, 400);
  }
  assert.equal((await User.findOne({ email })).signinOtp.attempts, signinCode === resetCode ? 0 : 1, 'the sign-in code is still there');
  const changed = await call('/reset-password', { email, code: resetCode, password: 'Newpass456' });
  assert.equal((await call('/me', undefined, changed.cookie)).status, 200);
  assert.equal((await call('/code', { ticket, code: signinCode })).code, 'ticket');
});

test('an account gets ten codes an hour, however the address of the request is written', { skip }, async () => {
  const email = 'nobody@example.test';
  const ask = async (path) => (await call(path, { email, captcha: newPass() })).status;
  assert.deepEqual(await Promise.all(Array.from({ length: 10 }, () => ask('/otp/request'))), Array(10).fill(200));
  assert.equal(await ask('/OTP/Request/'), 429);
});
