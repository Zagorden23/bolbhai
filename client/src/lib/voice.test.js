import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { micProblem, silentMic, speechSpotter, trimSilence, wavOf } from './voice.js';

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

test('trimSilence drops pure silence and strips long leading/trailing room noise while keeping speech padding', () => {
  const frame = (amp) => {
    const arr = new Int16Array(640);
    for (let i = 0; i < arr.length; i += 1) arr[i] = Math.round(amp * 32767 * Math.sin(i * 0.2));
    return arr.buffer;
  };
  const pureSilence = Array.from({ length: 30 }, () => frame(0.0005));
  assert.deepEqual(trimSilence(pureSilence), [], 'pure silence must not be sent to ASR');

  const recording = [
    ...Array.from({ length: 20 }, () => frame(0.0004)),
    ...Array.from({ length: 5 }, () => frame(0.18)),
    ...Array.from({ length: 20 }, () => frame(0.0004)),
  ];
  const trimmed = trimSilence(recording, 3);
  // 3 leading pad + 5 speech + 3 trailing pad = 11 frames instead of 45
  assert.equal(trimmed.length, 11);
});

test('mic-worklet.js cleanly anti-alias resamples 44.1 kHz (iPhone) and 48 kHz audio to 16 kHz mono 640-sample frames', () => {
  const workletSrc = readFileSync(new URL('../../public/mic-worklet.js', import.meta.url), 'utf8');

  function runWorklet(inputRate, seconds, genSample) {
    let Registered = null;
    const frames = [];
    class MockAudioWorkletProcessor {
      constructor() {
        this.port = { postMessage: (buf) => frames.push(new Int16Array(buf)) };
      }
    }
    const ctx = vm.createContext({
      sampleRate: inputRate,
      AudioWorkletProcessor: MockAudioWorkletProcessor,
      registerProcessor: (_name, Cls) => {
        Registered = Cls;
      },
      Int16Array,
      Math,
    });
    vm.runInContext(workletSrc, ctx);
    assert.ok(Registered, 'mic processor registered');
    const proc = new Registered();
    const totalIn = Math.round(inputRate * seconds);
    const block = 128;
    for (let offset = 0; offset < totalIn; offset += block) {
      const len = Math.min(block, totalIn - offset);
      const ch = new Float32Array(len);
      for (let i = 0; i < len; i += 1) ch[i] = genSample((offset + i) / inputRate);
      proc.process([[ch]]);
    }
    return frames;
  }

  for (const rate of [44100, 48000]) {
    // 1 kHz speech-band sine wave for 1.0s -> expected ~25 frames of 640 samples at 16 kHz
    const speechFrames = runWorklet(rate, 1.0, (t) => 0.6 * Math.sin(2 * Math.PI * 1000 * t));
    assert.ok(speechFrames.length >= 24 && speechFrames.length <= 25, `${rate}Hz frame count: ${speechFrames.length}`);
    assert.ok(speechFrames.every((f) => f.length === 640));
    const speechRms = Math.sqrt(speechFrames[10].reduce((s, v) => s + (v / 32768) ** 2, 0) / 640);
    assert.ok(speechRms > 0.35, `speech RMS preserved at ${rate}Hz: ${speechRms}`);

    // Out-of-band 18 kHz high-frequency tone must be attenuated by the 3-tap anti-aliasing filter
    const hfFrames = runWorklet(rate, 0.5, (t) => 0.6 * Math.sin(2 * Math.PI * 18000 * t));
    const hfRms = Math.sqrt(hfFrames[5].reduce((s, v) => s + (v / 32768) ** 2, 0) / 640);
    assert.ok(hfRms < speechRms * 0.45, `18kHz alias attenuated (${hfRms.toFixed(3)} vs speech ${speechRms.toFixed(3)})`);
  }
});
