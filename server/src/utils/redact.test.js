import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact, REDACT_MARK } from './redact.js';

test('redact scrubs configured env secrets longest-first so prefixes never leak tails', () => {
  const env = {
    OPENAI_API_KEY: 'secret-token-prefix',
    GEMINI_API_KEY: 'secret-token-prefix-and-tail-1234',
    MONGODB_URI: 'mongodb+srv://user:SuperSecretPass99@cluster0.example.net/bolbhai',
    PUBLIC_NAME: 'BolBhai',
  };
  const out = redact(
    'Failed with secret-token-prefix-and-tail-1234 and mongodb+srv://user:SuperSecretPass99@cluster0.example.net/bolbhai on BolBhai',
    { env },
  );
  assert.ok(!out.includes('secret-token-prefix'));
  assert.ok(!out.includes('tail-1234'));
  assert.ok(!out.includes('SuperSecretPass99'));
  assert.ok(out.includes('BolBhai'));
  assert.ok(out.includes(REDACT_MARK));
});

test('redact scrubs auth headers, URL query params, provider keys, JWTs, PEM blocks, and card numbers', () => {
  const samples = [
    ['Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456.sig123456', 'eyJhbGciOiJIUzI1NiJ9'],
    ['Authorization: Basic dXNlcjpwYXNzMTIzNA==', 'dXNlcjpwYXNzMTIzNA'],
    ['Authorization: Bridge bb_AbCdEfGhIjKlMnOpQrSt', 'bb_AbCdEfGhIjKlMnOpQrSt'],
    ['Authorization: CustomScheme rawsecretvalue999', 'rawsecretvalue999'],
    ['https://generativelanguage.googleapis.com/v1?key=AIzaSyA1234567890abcdefghijk&alt=json', 'AIzaSyA1234567890'],
    ['x-goog-api-key: sk-live-1234567890abcdef', 'sk-live-1234567890'],
    ['token=mysecretvalue12345&ok=1', 'mysecretvalue12345'],
    ['-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----', 'MIIEpAIBAAKCAQEA'],
    ['Card 4111 2222 3333 4444 charged', '4111 2222 3333 4444'],
  ];
  for (const [input, secret] of samples) {
    const out = redact(input, { env: {} });
    assert.ok(!out.includes(secret), `expected ${secret} to be redacted from: ${out}`);
    assert.ok(out.includes(REDACT_MARK));
  }
});

test('redact handles objects, circular refs, BigInt, and null cleanly without mangling benign text', () => {
  assert.equal(redact(null, { env: {} }), '');
  assert.equal(redact('Hello world, 42 items saved.', { env: {} }), 'Hello world, 42 items saved.');
  const objOut = redact({ err: 'bad key', token: 'bb_0123456789abcdef0123' }, { env: {} });
  assert.ok(!objOut.includes('bb_0123456789abcdef0123'));
  const circular = { secret: 'sk-live-9876543210abcdef', big: 42n };
  circular.self = circular;
  const circOut = redact(circular, { env: {} });
  assert.ok(!circOut.includes('sk-live-9876543210abcdef'));
  assert.ok(circOut.includes('[Circular]'));
  assert.ok(circOut.includes('42'));
});
