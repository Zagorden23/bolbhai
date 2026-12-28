// Trains BolBhai's deep residual neural intent & embedding network (UnderstandNet v3) and writes understand.bin.
// Optimizer: Mini-batch AdamW + Cosine Annealing LR with linear warmup + Focal Label-Smoothed Cross-Entropy
//            + Feature Dropout + Hard-Example Curriculum Replay + Temperature Calibration.
//   node server/training/train.mjs [folder with en-US.jsonl, hi-IN.jsonl and bn-BD.jsonl of Amazon MASSIVE]
// Env: DRY=1 (do not write), PER_LINE, ROUNDS, SEED, INIT=<parent.bin>, NOISE, ALL=1
import fs from 'node:fs';
import { KINDS, SIZE, pack, resetNetCache, understand } from '../src/services/understand.js';
import {
  calibrateTemperature,
  loadData,
  prepareNet,
  quantized,
  reportRuntimeSet,
  reportSet,
  trainNet,
  unpack,
} from './engine.mjs';

const here = (name) => new URL(name, import.meta.url);
const PER_LINE = Number(process.env.PER_LINE || 120);
const OOD_CAP = process.env.OOD_CAP === '0' ? null : Number(process.env.OOD_CAP || 0.52);
const WARM = Boolean(process.env.INIT);
const ROUNDS = Number(process.env.ROUNDS || (WARM ? 5 : 14));
const SEED = Number(process.env.SEED || 11);

const data = loadData({
  ordersPath: here('orders.txt'),
  testPath: here('test.tsv'),
  massiveFolder: process.argv[2] || null,
  perLine: PER_LINE,
  all: Boolean(process.env.ALL),
});
const { learn, check, tests, theirs, counts } = data;
console.log(`${learn.length} orders to learn from (UnderstandNet v3, dim=${SIZE}, 2 residual SiLU blocks + prototype head):`, counts);

const noise = Number(process.env.NOISE || 0);
const net = prepareNet({
  parentFile: process.env.INIT || null,
  seed: SEED,
  noise,
  mutate: WARM && noise > 0,
});
// Warm-start keeps the parent's knowledge with gentle LR + EWC; fresh training explores faster.
const cfg = WARM
  ? {
      lr: Number(process.env.LR || 0.0025),
      lrMin: 0.0002,
      embLrMult: Number(process.env.EMB_LR || 2),
      dropEarly: Number(process.env.DROP || 0.45),
      dropLate: 0.18,
      hardMine: Number(process.env.HARD || 0.08),
      weightDecay: 2e-4,
      ewc: Number(process.env.EWC || 0.04),
    }
  : {
      lr: Number(process.env.LR || 0.004),
      lrMin: 0.0003,
      embLrMult: Number(process.env.EMB_LR || 4),
      dropEarly: Number(process.env.DROP || 0.4),
      dropLate: 0.15,
      hardMine: Number(process.env.HARD || 0.15),
      weightDecay: 2e-4,
      ewc: 0,
    };
const anchor = WARM && cfg.ewc > 0 ? prepareNet({ parentFile: process.env.INIT, seed: SEED, noise: 0 }) : null;
const { net: trained } = trainNet(net, learn, {
  rounds: ROUNDS,
  seed: SEED,
  ...cfg,
  ewcAnchor: anchor,
  onEpoch: process.env.VERBOSE ? (e) => console.log(`  epoch ${e.round}/${ROUNDS}: loss ${e.loss.toFixed(3)}, hard ${e.hard}, ${e.elapsedMs}ms`) : null,
});

const packedNet = quantized(trained);
const calib = calibrateTemperature(packedNet, check.length ? check : tests, { maxOodSure: OOD_CAP });
if (packedNet.proto) console.log(`calibrated temperature: ${calib.toFixed(2)}`);
if (check.length) {
  reportSet(packedNet, check, 'Lines it never saw (pure neural)');
  reportRuntimeSet(packedNet, check, 'Lines it never saw (runtime + rules)');
}
if (theirs.length) {
  reportSet(packedNet, theirs, "MASSIVE's test orders (pure neural)");
  reportRuntimeSet(packedNet, theirs, "MASSIVE's test orders (runtime + rules)");
}
reportSet(packedNet, tests, 'test.tsv (pure neural)', true);
const testRes = reportRuntimeSet(packedNet, tests, 'test.tsv (runtime + rules)', true);

const artifact = pack(packedNet);
if (!process.env.DRY) {
  fs.writeFileSync(here('../src/services/understand.bin'), artifact);
  resetNetCache();
  const t = performance.now();
  for (const { text } of tests) understand(text);
  const reloaded = unpack(artifact);
  console.log(`written: ${Math.round(artifact.length / 1024)} KB, ${((performance.now() - t) / tests.length).toFixed(2)} ms an order, version=${reloaded.version}`);
} else if (testRes) {
  console.log(`dry run: ${Math.round(artifact.length / 1024)} KB artifact not written`);
}
console.log('kinds:', KINDS.join(', '));
