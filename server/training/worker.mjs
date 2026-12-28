// Worker thread: trains one UnderstandNet v3 candidate, calibrates it, quantizes it,
// writes its artifact and returns holdout/test metrics to the evolution coordinator.
import fs from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import {
  calibrateTemperature,
  evaluateNet,
  evaluateOod,
  evaluateRuntime,
  loadData,
  pack,
  prepareNet,
  quantized,
  trainNet,
} from './engine.mjs';

const cfg = workerData;

function summarize(res) {
  if (!res) return null;
  return {
    total: res.total,
    correct: res.correct,
    accuracy: res.accuracy,
    nll: res.nll,
    ece: res.ece,
    thresholds: res.thresholds,
    errors: res.errors.slice(0, 12).map((e) => ({ right: e.right, kind: e.kind, sure: Number(e.sure.toFixed(3)), text: e.text })),
  };
}

try {
  const data = loadData({
    ordersPath: cfg.ordersPath,
    testPath: cfg.testPath,
    massiveFolder: cfg.massiveFolder || null,
    perLine: cfg.perLine,
    all: false,
    seed: cfg.dataSeed,
  });
  const net = prepareNet({
    parentFile: cfg.parentFile || null,
    seed: cfg.seed,
    noise: cfg.noise || 0,
    mutate: Boolean(cfg.parentFile) && (cfg.noise || 0) > 0,
  });
  const warm = Boolean(cfg.parentFile);
  const ewc = cfg.ewc ?? (warm ? 0.04 : 0);
  const { net: trained, history, elapsedMs } = trainNet(net, data.learn, {
    rounds: cfg.rounds,
    batch: cfg.batch || 32,
    gamma: cfg.gamma ?? 1.5,
    smooth: cfg.smooth ?? 0.05,
    weightDecay: cfg.weightDecay ?? 2e-4,
    lr: cfg.lr ?? 0.0025,
    lrMin: cfg.lrMin ?? 0.0002,
    embLrMult: cfg.embLrMult ?? 2,
    dropEarly: cfg.dropEarly ?? 0.45,
    dropLate: cfg.dropLate ?? 0.18,
    protoMargin: cfg.protoMargin ?? 0.08,
    maxGradNorm: cfg.maxGradNorm ?? 5.0,
    emaDecay: cfg.emaDecay ?? 0.992,
    seed: cfg.seed,
    hardMine: cfg.hardMine ?? 0.08,
    ewcAnchor: ewc > 0 && warm ? prepareNet({ parentFile: cfg.parentFile, seed: cfg.seed, noise: 0 }) : null,
    ewc,
  });
  const calibrationSet = data.check.length ? data.check : data.tests;
  const qnet = quantized(trained);
  const oodCap = cfg.oodCap ?? null;
  const temperature = calibrateTemperature(qnet, calibrationSet, { maxOodSure: oodCap });
  const artifact = pack(qnet);
  fs.mkdirSync(path.dirname(cfg.outFile), { recursive: true });
  const tmpOut = `${cfg.outFile}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmpOut, artifact);
    fs.renameSync(tmpOut, cfg.outFile);
  } catch (err) {
    try {
      fs.rmSync(tmpOut, { force: true });
    } catch {
      /* best-effort cleanup */
    }
    throw err;
  }

  const check = summarize(data.check.length ? evaluateNet(qnet, data.check) : null);
  const theirs = summarize(data.theirs.length ? evaluateNet(qnet, data.theirs) : null);
  const tests = summarize(evaluateNet(qnet, data.tests));
  const ood = evaluateOod(qnet);
  const runtime = {
    check: summarize(data.check.length ? evaluateRuntime(qnet, data.check) : null),
    theirs: summarize(data.theirs.length ? evaluateRuntime(qnet, data.theirs) : null),
    tests: summarize(evaluateRuntime(qnet, data.tests)),
  };

  parentPort.postMessage({
    id: cfg.id,
    gen: cfg.gen,
    ok: true,
    outFile: cfg.outFile,
    artifactBytes: artifact.length,
    temperature,
    elapsedMs,
    dataCounts: { learn: data.learn.length, check: data.check.length, tests: data.tests.length, theirs: data.theirs.length },
    history: history.map((h) => ({ round: h.round, loss: Number(h.loss.toFixed(4)), hard: h.hard })),
    metrics: { check, tests, theirs, runtime, ood },
    config: {
      seed: cfg.seed,
      rounds: cfg.rounds,
      lr: cfg.lr,
      lrMin: cfg.lrMin ?? 0.0002,
      embLrMult: cfg.embLrMult ?? 2,
      dropEarly: cfg.dropEarly ?? 0.45,
      dropLate: cfg.dropLate ?? 0.18,
      protoMargin: cfg.protoMargin ?? 0.08,
      emaDecay: cfg.emaDecay ?? 0.992,
      noise: cfg.noise,
      hardMine: cfg.hardMine ?? 0.08,
      smooth: cfg.smooth ?? 0.05,
      ewc,
      oodCap,
      warm,
      parentFile: cfg.parentFile || null,
    },
  });
} catch (err) {
  parentPort.postMessage({ id: cfg.id, gen: cfg.gen, ok: false, error: String(err?.stack || err) });
}
