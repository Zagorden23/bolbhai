import { test } from 'node:test';
import assert from 'node:assert/strict';
import { micProblem, mustRecord, wavOf } from './voice.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const CHROME_IPHONE = `${IPHONE} CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1`;
const SAFARI_IPHONE = `${IPHONE} Version/26.1 Mobile/15E148 Safari/604.1`;
const CHROME_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

test('Chrome on an iPhone records by itself, because Apple gives its speech service only to Safari', () => {
  assert.equal(mustRecord({ hasSpeech: true, agent: CHROME_IPHONE }), true);
  assert.equal(mustRecord({ hasSpeech: true, agent: SAFARI_IPHONE }), false);
  assert.equal(mustRecord({ hasSpeech: true, agent: CHROME_PC }), false);
  assert.equal(mustRecord({ hasSpeech: false, agent: CHROME_PC }), true, 'a browser without any speech service, like Firefox');
});

test('a blocked microphone is explained for the device in use', () => {
  const blocked = { name: 'NotAllowedError' };
  assert.match(micProblem(blocked, CHROME_IPHONE), /Settings → Apps → Chrome/);
  assert.match(micProblem(blocked, SAFARI_IPHONE), /Settings → Apps → Safari/);
  assert.doesNotMatch(micProblem(blocked, CHROME_PC), /iPhone/);
  assert.match(micProblem(blocked, SAFARI_IPHONE, 'camera'), /^The camera is blocked\. .*Settings → Apps → Safari and turn on Camera\./);
  assert.match(micProblem(blocked, CHROME_PC, 'camera'), /^The camera is blocked\. Allow it/);
  assert.equal(micProblem(new Error('Something else')), 'Something else');
});

test('the recording is a WAV file with the right header', () => {
  const wav = new DataView(wavOf([Int16Array.of(1, 2).buffer, Int16Array.of(-3).buffer]));
  const word = (at) => String.fromCharCode(...[0, 1, 2, 3].map((i) => wav.getUint8(at + i)));
  assert.deepEqual([word(0), word(8), word(12), word(36)], ['RIFF', 'WAVE', 'fmt ', 'data']);
  assert.deepEqual([wav.getUint32(4, true), wav.getUint32(24, true), wav.getUint32(28, true), wav.getUint16(34, true), wav.getUint32(40, true)], [42, 16000, 32000, 16, 6]);
  assert.deepEqual([44, 46, 48].map((at) => wav.getInt16(at, true)), [1, 2, -3]);
});
