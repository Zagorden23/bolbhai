import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newCaptcha, requireCaptcha } from './captcha.js';
import { solveCaptcha } from '../../../client/src/lib/captcha.js';

const refused = (captcha) => {
  let err;
  requireCaptcha({ body: { captcha } }, {}, (e) => (err = e));
  return err?.code === 'captcha';
};

test('the browser finds the answer, and it works once', async () => {
  const answer = await solveCaptcha(await newCaptcha());
  assert.equal(refused({ ...answer, salt: [answer.salt] }), false);
  assert.equal(refused(answer), true, 'the same answer in another shape must not count again');
});

test('a missing, wrong, changed or old answer is refused', async (t) => {
  const answer = await solveCaptcha(await newCaptcha());
  assert.equal(refused(undefined), true);
  assert.equal(refused({}), true);
  assert.equal(refused({ ...answer, n: answer.n + 1 }), true);
  assert.equal(refused({ ...answer, expires: answer.expires + 60_000 }), true);
  t.mock.timers.enable({ apis: ['Date'], now: answer.expires + 1 });
  assert.equal(refused(answer), true);
});
