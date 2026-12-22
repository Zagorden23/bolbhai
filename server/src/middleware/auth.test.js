import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { requireAuth } from './auth.js';
import { JWT_SECRET, SESSION_COOKIE } from '../config.js';
import { isIdle, signSession, verifySession } from '../utils/crypto.js';

const user = { _id: '64b000000000000000000001', email: 'a@example.test' };
const MINUTE = 60 * 1000;

test('a session ends after 30 minutes without activity, not before', () => {
  const session = verifySession(signSession(user));
  const start = session.iat * 1000;
  assert.equal(isIdle(session, start + 30 * MINUTE), false);
  assert.equal(isIdle(session, start + 33 * MINUTE), true);
});

test('an idle session is refused before the database is asked', async () => {
  const iat = Math.floor(Date.now() / 1000) - 40 * 60;
  const token = jwt.sign({ sub: user._id, iat, exp: iat + 24 * 60 * 60 }, JWT_SECRET, { issuer: 'bolbhai' });
  const res = {
    status(code) {
      this.code = code;
      return this;
    },
    json(body) {
      this.body = body;
    },
  };
  await requireAuth({ headers: {}, cookies: { [SESSION_COOKIE]: token } }, res, () => assert.fail('it was let in'));
  assert.equal(res.code, 401);
  assert.equal(res.body.code, 'idle');
});

test('staying active never moves the final end date of a session', () => {
  const first = verifySession(signSession(user));
  assert.equal(verifySession(signSession(user, first.exp)).exp, first.exp);
});
