import { test } from 'node:test';
import assert from 'node:assert/strict';
import { micProblem, silentMic, speechSpotter, wavOf } from './voice.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const CHROME_IPHONE = `${IPHONE} CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1`;
const SAFARI_IPHONE = `${IPHONE} Version/26.1 Mobile/15E148 Safari/604.1`;
const CHROME_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

test('speech is heard on loud and on quiet microphones, and the noise of a room is not speech', () => {
  const heard = (levels) => {
    const isSpeech = speechSpotter();
    return levels.map((level) => isSpeech(level));
  };
  const lasting = (level, pieces) => Array(pieces).fill(level);
  assert.ok(heard(lasting(0.0008, 250)).every((s) => !s), 'a silent room');
  assert.equal(heard([...lasting(0.001, 25), 0.008]).at(-1), true, 'a soft voice on a quiet microphone');
  assert.equal(heard([...lasting(0.002, 25), 0.1]).at(-1), true, 'a normal voice');
  assert.ok(heard(lasting(0.02, 250)).slice(-100).every((s) => !s), 'a loud fan is the room after a few seconds');
  assert.equal(heard([...lasting(0.02, 250), 0.12]).at(-1), true, 'and a voice is still heard over it');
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

test('a microphone without any sound is named, with how to unmute it on every system', () => {
  assert.match(silentMic('Realtek', true, 'windows'), /^Your microphone "Realtek" is muted\. Press the microphone key/);
  assert.match(silentMic('', false, 'android'), /^Your microphone gives no sound at all\. If you are speaking now, it is muted\. .*Mic access/);
  for (const os of ['windows', 'mac', 'linux', 'chromeos', 'android', 'ios']) assert.doesNotMatch(silentMic('X', true, os), /undefined/);
});

test('the recording is a WAV file with the right header', () => {
  const wav = new DataView(wavOf([Int16Array.of(1, 2).buffer, Int16Array.of(-3).buffer]));
  const word = (at) => String.fromCharCode(...[0, 1, 2, 3].map((i) => wav.getUint8(at + i)));
  assert.deepEqual([word(0), word(8), word(12), word(36)], ['RIFF', 'WAVE', 'fmt ', 'data']);
  assert.deepEqual([wav.getUint32(4, true), wav.getUint32(24, true), wav.getUint32(28, true), wav.getUint16(34, true), wav.getUint32(40, true)], [42, 16000, 32000, 16, 6]);
  assert.deepEqual([44, 46, 48].map((at) => wav.getInt16(at, true)), [1, 2, -3]);
});
