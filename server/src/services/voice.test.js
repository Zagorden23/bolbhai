import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.GEMINI_API_KEY = 'test-key';
process.env.OPENAI_API_KEY = '';
const { transcribe } = await import('./voice.js');

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(80)]).toString('base64');
const answer = (content) => Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });

test('a recording is sent as sound and comes back as text', async () => {
  let sent;
  globalThis.fetch = async (url, init) => {
    sent = JSON.parse(init.body);
    return answer('  Hello, what is up?\n');
  };
  assert.equal(await transcribe(WAV), 'Hello, what is up?');
  assert.match(sent.model, /flash-lite/, 'the few strong answers a day are not spent on this');
  assert.deepEqual(sent.messages[0].content[1], { type: 'input_audio', input_audio: { data: WAV, format: 'wav' } });
});

test('a recording without words gives no text', async () => {
  globalThis.fetch = async () => answer('[nothing]');
  assert.equal(await transcribe(WAV), '');
});

test('anything that is not a WAV recording is refused before it reaches Google', async () => {
  globalThis.fetch = async () => assert.fail('asked Google');
  for (const bad of [undefined, {}, '', 'hello', Buffer.from('%PDF-1.7').toString('base64'), `${WAV}<script>`]) {
    await assert.rejects(transcribe(bad), { status: 400 });
  }
});
