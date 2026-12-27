import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUCKETS, KINDS, SIZE, pieces, understandWith, weigh } from './understand.js';
import {
  calibrateTemperature,
  createNet,
  evaluateNet,
  evaluateOod,
  evaluateRuntime,
  injectTypoNoise,
  loadData,
  pack,
  rng,
  soupNets,
  unpack,
  upgradeToV3,
} from '../../training/engine.mjs';

function tinyLegacyV1() {
  const v1 = {
    version: 1,
    size: 24,
    w1: null,
    b1: null,
    w2: null,
    b2: null,
    about: new Float32Array(BUCKETS * 24),
    out: new Float32Array(24 * KINDS.length),
    bias: new Float32Array(KINDS.length),
    proto: null,
    temperature: 1,
  };
  for (let b = 0; b < 256; b += 1) {
    for (let k = 0; k < 24; k += 1) v1.about[b * 24 + k] = Math.sin(b * 0.01 + k) * 0.05;
  }
  for (let i = 0; i < v1.out.length; i += 1) v1.out[i] = Math.cos(i * 0.13) * 0.2;
  for (let i = 0; i < KINDS.length; i += 1) v1.bias[i] = Math.sin(i) * 0.1;
  return v1;
}

test('upgrading a legacy v1 net to v3 preserves its exact logits and starts from zero prototypes', () => {
  const v1 = tinyLegacyV1();
  const v3 = upgradeToV3(v1);
  assert.deepEqual([v3.version, v3.size], [3, SIZE]);
  assert.equal(v3.w1.length, SIZE * SIZE);
  assert.equal(v3.w2.length, SIZE * SIZE);
  assert.equal(v3.proto.length, KINDS.length * SIZE);
  assert.ok(v3.w2.every((v) => v === 0));
  assert.ok(v3.proto.every((v) => v === 0), 'zero prototypes leave the old linear head unchanged until training');

  const found = pieces('give me 8 links of research papers on climate change');
  const before = weigh(v1, found).logits;
  const after = weigh(v3, found).logits;
  for (let i = 0; i < KINDS.length; i += 1) assert.ok(Math.abs(before[i] - after[i]) < 1e-5, `logit ${i}`);
});

test('v3 pack/unpack round-trips the architecture, dimensions and temperature', () => {
  const net = createNet({ seed: 3 });
  net.temperature = 1.25;
  const buf = pack(net);
  assert.ok(buf.length > 16);
  const back = unpack(buf);
  assert.deepEqual([back.version, back.size, back.about.length], [3, SIZE, BUCKETS * SIZE]);
  assert.equal(back.w1.length, SIZE * SIZE);
  assert.equal(back.w2.length, SIZE * SIZE);
  assert.ok(Math.abs(back.temperature - 1.25) < 1e-5);
  assert.equal(back.out.length, SIZE * KINDS.length);
});

test('temperature calibration minimizes NLL on the calibration set', () => {
  const net = createNet({ seed: 5 });
  const data = loadData({ perLine: 3 });
  const set = data.tests.slice(0, 24);
  const before = evaluateNet(net, set);
  const temp = calibrateTemperature(net, set);
  const after = evaluateNet(net, set);
  assert.ok(temp >= 0.4 && temp <= 2.6);
  assert.equal(net.temperature, temp);
  assert.ok(after.nll <= before.nll + 1e-9, `calibrated NLL ${after.nll} should not be worse than ${before.nll}`);
});

test('runtime evaluation blends multilingual rules over the raw neural network', () => {
  const blank = upgradeToV3(tinyLegacyV1());
  const set = [
    { kind: 'play', text: 'kesariya gaana chalao' },
    { kind: 'papers', text: '8 links of research papers on climate change from 2024 to 2026' },
  ];
  const pure = evaluateNet(blank, set);
  const runtime = evaluateRuntime(blank, set);
  assert.equal(pure.correct, 0, 'the blank neural net alone has no idea');
  assert.equal(runtime.correct, 2);
  assert.equal(runtime.total, 2);
  assert.equal(understandWith(set[0].text, blank).kind, 'play');
  assert.equal(understandWith(set[1].text, blank).kind, 'papers');
  assert.ok(understandWith(set[0].text, blank).rules.cues.includes('play-verb'));
});

test('the data loader keeps held-out tests out of training and guards against leakage', () => {
  const data = loadData({ perLine: 3 });
  assert.ok(data.tests.length >= 100);
  assert.ok(data.learn.length > 0);
  assert.equal(data.givesAway(data.tests[0].text), true);
  assert.ok(data.learn.every((item) => !data.givesAway(item.text)));
  assert.ok(data.check.every((item) => !data.givesAway(item.text)));
});

test('soupNets averages weights cleanly and evaluateOod reports bounded confidence', () => {
  const a = createNet({ seed: 13 });
  const b = createNet({ seed: 29 });
  const s = soupNets([a, b]);
  assert.equal(s.version, 3);
  assert.equal(s.w1.length, a.w1.length);
  assert.ok(Math.abs(s.w1[0] - (a.w1[0] + b.w1[0]) / 2) < 1e-6);
  assert.ok(Math.abs(s.proto[0] - (a.proto[0] + b.proto[0]) / 2) < 1e-6);
  const ood = evaluateOod(s);
  assert.ok(ood.maxSure >= 0 && ood.maxSure <= 1);
  assert.ok(ood.details.length >= 4);
  const noisy = injectTypoNoise('increase the device sound fully', rng(42));
  assert.ok(noisy && noisy !== 'increase the device sound fully');
});
