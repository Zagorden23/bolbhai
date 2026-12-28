// Recursive, concurrent self-improvement loop for UnderstandNet v3.
// Each generation runs several mutated/fresh candidates in parallel worker threads,
// calibrates them, mines hard examples, then validates the best challenger against the
// current champion on holdout + test.tsv + unit tests before atomically replacing
// understand.bin. Rejected challengers are discarded and the champion is restored from backup.
//   node server/training/evolve.mjs [optional MASSIVE folder]
// Env: GENERATIONS=2 CANDIDATES=4 ROUNDS=14 PER_LINE=110 INIT=<parent.bin> RESUME=1 VERBOSE=1
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { resetNetCache, understand } from '../src/services/understand.js';
import {
  calibrateTemperature,
  evaluateNet,
  evaluateOod,
  evaluateRuntime,
  loadData,
  pack,
  quantized,
  soupNets,
  unpack,
} from './engine.mjs';

const here = (name) => new URL(name, import.meta.url);
const filePath = (name) => fileURLToPath(here(name));
const repoTarget = filePath('../src/services/understand.bin');
const lineageDir = filePath('./lineage');
const lineageFile = path.join(lineageDir, 'lineage.json');
fs.mkdirSync(lineageDir, { recursive: true });

const GENERATIONS = Number(process.env.GENERATIONS || 2);
const CANDIDATES = Number(process.env.CANDIDATES || 4);
const ROUNDS = Number(process.env.ROUNDS || 5);
const PER_LINE = Number(process.env.PER_LINE || 110);
const DATA_SEED = Number(process.env.DATA_SEED || 7);
const BASE_SEED = Number(process.env.SEED || 11);
const hugeFolder = process.argv[2] || process.env.MASSIVE || null;

// Warm-start search pools: gentle mutation + low LR + CosFace margin + EMA + EWC keeps champion knowledge while improving it.
const noisePool = [0, 0.004, 0.008, 0.012, 0.002, 0.006];
const lrPool = [0.0028, 0.0022, 0.0034, 0.0018, 0.0025, 0.0030];
const embPool = [2.2, 1.8, 2.5, 1.6, 2.0, 2.4];
const hardPool = [0.10, 0.14, 0.06, 0.16, 0.08, 0.12];
const dropPool = [0.42, 0.48, 0.38, 0.46, 0.44, 0.40];
const ewcPool = [0.035, 0.025, 0.045, 0.020, 0.030, 0.040];
const marginPool = [0.08, 0.12, 0.06, 0.10, 0.14, 0.08];
const emaPool = [0.992, 0.994, 0.990, 0.995, 0.992, 0.988];

function scoreOf(m) {
  if (!m?.tests) return -Infinity;
  const rt = m.runtime || {};
  const pureCheck = m.check?.accuracy ?? m.tests.accuracy;
  const pureTest = m.tests.accuracy;
  const rtCheck = rt.check?.accuracy ?? pureCheck;
  const rtTest = rt.tests?.accuracy ?? pureTest;
  const theirs = m.theirs?.accuracy ?? pureCheck;
  const accuracy =
    pureCheck * 0.22 + pureTest * 0.24 + rtCheck * 0.2 + rtTest * 0.24 + theirs * 0.1;
  const nll =
    (m.check?.nll ?? m.tests.nll) * 0.3 +
    m.tests.nll * 0.3 +
    (rt.check?.nll ?? m.check?.nll ?? m.tests.nll) * 0.2 +
    (rt.tests?.nll ?? m.tests.nll) * 0.2;
  const ece =
    (m.check?.ece ?? m.tests.ece) * 0.3 +
    m.tests.ece * 0.3 +
    (rt.check?.ece ?? m.check?.ece ?? m.tests.ece) * 0.2 +
    (rt.tests?.ece ?? m.tests.ece) * 0.2;
  // Penalize overconfidence on unseen OOD languages so the network stays calibrated and humble.
  const oodExcess = Math.max(0, (m.ood?.maxSure ?? 0) - 0.52);
  return Number((accuracy - nll * 0.08 - ece * 0.05 - oodExcess * 0.25).toFixed(6));
}

function metricsOfNet(net, data) {
  const slim = (res) =>
    res
      ? {
          total: res.total,
          correct: res.correct,
          accuracy: res.accuracy,
          nll: res.nll,
          ece: res.ece,
          thresholds: res.thresholds,
          errors: res.errors?.slice(0, 12).map((e) => ({ right: e.right, kind: e.kind, sure: Number(e.sure.toFixed(3)), text: e.text })),
        }
      : null;
  const check = data.check.length ? evaluateNet(net, data.check) : null;
  const theirs = data.theirs.length ? evaluateNet(net, data.theirs) : null;
  const tests = evaluateNet(net, data.tests);
  const ood = evaluateOod(net);
  const runtime = {
    check: data.check.length ? evaluateRuntime(net, data.check) : null,
    theirs: data.theirs.length ? evaluateRuntime(net, data.theirs) : null,
    tests: evaluateRuntime(net, data.tests),
  };
  return {
    check: slim(check),
    tests: slim(tests),
    theirs: slim(theirs),
    ood,
    runtime: { check: slim(runtime.check), tests: slim(runtime.tests), theirs: slim(runtime.theirs) },
  };
}

function runWorker(cfg) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const worker = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: cfg });
    worker.on('message', (msg) => finish(msg));
    worker.on('error', (err) => finish({ id: cfg.id, gen: cfg.gen, ok: false, error: String(err?.stack || err) }));
    worker.on('exit', (code) => {
      if (code !== 0) finish({ id: cfg.id, gen: cfg.gen, ok: false, error: `worker exited with code ${code}` });
    });
  });
}

function runUnitTests() {
  const res = spawnSync(
    process.execPath,
    [
      '--test',
      'server/src/services/understand.test.js',
      'server/src/services/recipes.test.js',
      'server/src/services/intentRules.test.js',
      'server/src/services/cognition.test.js',
      'server/src/services/training.test.js',
      'server/src/services/brainMemory.test.js',
    ],
    { cwd: filePath('../../'), encoding: 'utf8', timeout: 180000 },
  );
  return { ok: res.status === 0, status: res.status, tail: `${res.stdout || ''}\n${res.stderr || ''}`.trim().slice(-1200) };
}

function runtimeSanity() {
  resetNetCache();
  const checks = [
    ['give me 8 links of research papers on climate change', 'papers'],
    ['kesariya gaana chalao', 'play'],
    ['open notepad and type hello', 'screen'],
    ['increse thr sevice sound fully', 'device'],
    ['volume 50 kar do mere pc ka', 'device'],
    ['সাউন্ড ফুল করে দাও', 'device'],
    ['open youtube app from the taskbar', 'screen'],
    ['what apps are pinned on my taskbar', 'screen'],
    ['which icon is next to youtube on the taskbar', 'screen'],
    ['টাস্কবার থেকে ইউটিউব অ্যাপটা খোলো', 'screen'],
    ['you opened chrome browser instead of youtube windows app', 'other'],
    ['remind me tomorrow at 7 to call mom', 'remind'],
    ['একটা গান চালাও', 'play'],
  ];
  for (const [text, kind] of checks) {
    const got = understand(text);
    if (!got || got.kind !== kind) return { ok: false, text, expected: kind, got: got?.kind };
  }
  return { ok: true };
}

const data = loadData({
  ordersPath: filePath('./orders.txt'),
  testPath: filePath('./test.tsv'),
  massiveFolder: hugeFolder,
  perLine: PER_LINE,
  all: false,
  seed: DATA_SEED,
});
console.log(`data: ${data.learn.length} learn, ${data.check.length} holdout-check, ${data.tests.length} test.tsv${data.theirs.length ? `, ${data.theirs.length} MASSIVE test` : ''}`);

// Preserve the original binary once so an interrupted experiment never destroys it.
const originalBackup = path.join(lineageDir, 'original_understand.bin');
if (fs.existsSync(repoTarget) && !fs.existsSync(originalBackup)) {
  fs.copyFileSync(repoTarget, originalBackup);
}

const requestedResume = Boolean(process.env.RESUME) && fs.existsSync(lineageFile);
let lineage = {
  createdAt: new Date().toISOString(),
  config: { GENERATIONS, CANDIDATES, ROUNDS, PER_LINE, DATA_SEED, BASE_SEED, massiveFolder: hugeFolder },
  generations: [],
  champion: null,
};
let championFile = process.env.INIT || null;
if (requestedResume) {
  try {
    const old = JSON.parse(fs.readFileSync(lineageFile, 'utf8'));
    lineage.generations = old.generations || [];
    lineage.champion = old.champion || null;
    lineage.createdAt = old.createdAt || lineage.createdAt;
    if (!championFile && lineage.champion?.artifact && fs.existsSync(filePath(lineage.champion.artifact))) {
      championFile = filePath(lineage.champion.artifact);
    }
  } catch {
    /* start a fresh lineage log */
  }
}
championFile ||= repoTarget;

const championNet = unpack(fs.readFileSync(championFile));
const championMetrics = metricsOfNet(championNet, data);
let champion = {
  score: scoreOf(championMetrics),
  metrics: championMetrics,
  artifact: path.relative(filePath('../../'), championFile).replace(/\\/g, '/'),
  generation: lineage.champion?.generation ?? -1,
  temperature: championNet.temperature || 1,
};
if (lineage.champion?.score != null && championFile === repoTarget && champion.score < lineage.champion.score) {
  // Resumed champion in understand.bin may already be the recorded one; prefer fresh measurement.
}
console.log(
  `champion ${champion.artifact}: score=${champion.score.toFixed(4)} pureCheck=${(championMetrics.check?.accuracy ?? 0).toFixed(4)} pureTest=${championMetrics.tests.accuracy.toFixed(4)} runtimeCheck=${(championMetrics.runtime?.check?.accuracy ?? 0).toFixed(4)} runtimeTest=${(championMetrics.runtime?.tests?.accuracy ?? 0).toFixed(4)}`,
);

for (let gen = 0; gen < GENERATIONS; gen += 1) {
  const parentFile = championFile;
  const jobs = [];
  for (let i = 0; i < CANDIDATES; i += 1) {
    const seed = BASE_SEED + gen * 100 + i * 7;
    jobs.push({
      id: `g${gen}c${i}`,
      gen,
      seed,
      rounds: ROUNDS,
      perLine: PER_LINE,
      dataSeed: DATA_SEED,
      massiveFolder: hugeFolder,
      ordersPath: filePath('./orders.txt'),
      testPath: filePath('./test.tsv'),
      // Always warm-start recursively from the current champion with gentle mutation + EWC.
      parentFile,
      noise: noisePool[i % noisePool.length],
      lr: lrPool[i % lrPool.length],
      lrMin: 0.0002,
      embLrMult: embPool[i % embPool.length],
      hardMine: hardPool[i % hardPool.length],
      dropEarly: dropPool[i % dropPool.length],
      dropLate: 0.18,
      ewc: ewcPool[i % ewcPool.length],
      protoMargin: marginPool[i % marginPool.length],
      emaDecay: emaPool[i % emaPool.length],
      maxGradNorm: 5.0,
      outFile: path.join(lineageDir, `gen${gen}_cand${i}.bin`),
      batch: 32,
      gamma: 1.5,
      smooth: 0.05,
      weightDecay: 2e-4,
    });
  }
  console.log(`\n=== Generation ${gen + 1}/${GENERATIONS}: ${jobs.length} concurrent candidates (rounds=${ROUNDS}, warm-start from ${path.basename(parentFile)}) ===`);
  const t0 = performance.now();
  const results = await Promise.all(jobs.map((job) => runWorker(job)));
  for (const res of results) {
    if (!res.ok) {
      console.log(`  ${res.id}: FAILED — ${res.error?.split('\n')[0]}`);
      continue;
    }
    res.score = scoreOf(res.metrics);
    const rt = res.metrics.runtime || {};
    console.log(
      `  ${res.id}: score=${res.score.toFixed(4)} pureC=${(res.metrics.check?.accuracy ?? 0).toFixed(4)} pureT=${res.metrics.tests.accuracy.toFixed(4)} rtC=${(rt.check?.accuracy ?? 0).toFixed(4)} rtT=${(rt.tests?.accuracy ?? 0).toFixed(4)} nll=${(res.metrics.check?.nll ?? res.metrics.tests.nll).toFixed(3)} ece=${(res.metrics.check?.ece ?? res.metrics.tests.ece).toFixed(3)} ood=${(res.metrics.ood?.maxSure ?? 0).toFixed(2)} T=${res.temperature.toFixed(2)} ${res.elapsedMs}ms`,
    );
  }
  const okResults = results.filter((r) => r.ok).sort((a, b) => b.score - a.score);

  // Basin-aligned Model Soup: average top 2 and top 3 candidates from this generation and re-calibrate.
  for (const k of [2, 3]) {
    if (okResults.length < k) continue;
    try {
      const topK = okResults.slice(0, k);
      const nets = topK.map((r) => unpack(fs.readFileSync(r.outFile)));
      const soup = soupNets(nets);
      const temperature = calibrateTemperature(soup, data.check.length ? data.check : data.tests);
      const qSoup = quantized(soup);
      const soupFile = path.join(lineageDir, `gen${gen}_soup${k}.bin`);
      fs.writeFileSync(soupFile, pack(qSoup));
      const metrics = metricsOfNet(qSoup, data);
      const score = scoreOf(metrics);
      const rt = metrics.runtime || {};
      const entry = {
        id: `g${gen}soup${k}`,
        gen,
        ok: true,
        outFile: soupFile,
        temperature,
        elapsedMs: 0,
        metrics,
        score,
        config: { soupOf: topK.map((r) => r.id) },
      };
      results.push(entry);
      okResults.push(entry);
      console.log(
        `  ${entry.id}: score=${score.toFixed(4)} pureC=${(metrics.check?.accuracy ?? 0).toFixed(4)} pureT=${metrics.tests.accuracy.toFixed(4)} rtC=${(rt.check?.accuracy ?? 0).toFixed(4)} rtT=${(rt.tests?.accuracy ?? 0).toFixed(4)} nll=${(metrics.check?.nll ?? metrics.tests.nll).toFixed(3)} ece=${(metrics.check?.ece ?? metrics.tests.ece).toFixed(3)} ood=${(metrics.ood?.maxSure ?? 0).toFixed(2)} T=${temperature.toFixed(2)} [Model Soup]`,
      );
    } catch (err) {
      console.log(`  g${gen}soup${k}: FAILED — ${err?.message || err}`);
    }
  }

  const ranked = okResults.sort((a, b) => b.score - a.score);
  const best = ranked[0] || null;
  const cr = championMetrics.runtime || {};

  let accepted = false;
  let winner = best;
  let reason = '';
  const checkNumericGate = (cand) => {
    if (!cand) return 'no candidate completed';
    if (!(cand.score > champion.score)) return `score ${cand.score.toFixed(4)} did not beat champion ${champion.score.toFixed(4)}`;
    if (cand.metrics.check && championMetrics.check && cand.metrics.check.accuracy < championMetrics.check.accuracy - 0.01) {
      return `holdout regressed (${cand.metrics.check.accuracy.toFixed(4)} < ${championMetrics.check.accuracy.toFixed(4)} - 0.01)`;
    }
    if (cand.metrics.tests.accuracy < championMetrics.tests.accuracy - 0.02) {
      return `test.tsv regressed (${cand.metrics.tests.accuracy.toFixed(4)} < ${championMetrics.tests.accuracy.toFixed(4)} - 0.02)`;
    }
    const br = cand.metrics.runtime || {};
    if (br.check && cr.check && br.check.accuracy < cr.check.accuracy - 0.01) {
      return `runtime holdout regressed (${br.check.accuracy.toFixed(4)} < ${cr.check.accuracy.toFixed(4)} - 0.01)`;
    }
    if (br.tests && cr.tests && br.tests.accuracy < cr.tests.accuracy - 0.02) {
      return `runtime test.tsv regressed (${br.tests.accuracy.toFixed(4)} < ${cr.tests.accuracy.toFixed(4)} - 0.02)`;
    }
    return '';
  };

  if (!ranked.length) {
    reason = 'no candidate completed';
  } else {
    const backup = path.join(lineageDir, `understand_before_gen${gen}.bin`);
    fs.copyFileSync(repoTarget, backup);
    const rejections = [];
    for (const cand of ranked.slice(0, 3)) {
      const gateErr = checkNumericGate(cand);
      if (gateErr) {
        rejections.push(`${cand.id}: ${gateErr}`);
        continue;
      }
      const candidateCopy = path.join(lineageDir, `champion_gen${gen}.bin`);
      fs.copyFileSync(cand.outFile, candidateCopy);
      fs.copyFileSync(cand.outFile, repoTarget);
      const sanity = runtimeSanity();
      const tests = sanity.ok ? runUnitTests() : { ok: false, status: -1, tail: `runtime sanity failed: ${JSON.stringify(sanity)}` };
      if (sanity.ok && tests.ok) {
        accepted = true;
        winner = cand;
        reason = `${cand.id} gate passed (holdout + test.tsv + OOD + runtime sanity + unit tests)`;
        champion = {
          score: cand.score,
          metrics: cand.metrics,
          artifact: path.relative(filePath('../../'), candidateCopy).replace(/\\/g, '/'),
          generation: gen,
          temperature: cand.temperature,
        };
        championFile = candidateCopy;
        Object.assign(championMetrics, cand.metrics);
        break;
      }
      fs.copyFileSync(backup, repoTarget);
      resetNetCache();
      rejections.push(`${cand.id} rejected by unit tests: ${tests.tail.split('\n').slice(-4).join(' ')}`);
    }
    if (!accepted) reason = rejections.join(' | ') || 'no challenger passed gates';
  }

  const record = {
    gen,
    parent: champion.artifact,
    best: best
      ? {
          id: best.id,
          score: best.score,
          temperature: best.temperature,
          elapsedMs: best.elapsedMs,
          artifact: path.relative(filePath('../../'), best.outFile).replace(/\\/g, '/'),
          config: best.config,
          metrics: {
            check: best.metrics.check,
            tests: best.metrics.tests,
            theirs: best.metrics.theirs,
            runtime: best.metrics.runtime,
          },
          history: best.history,
        }
      : null,
    candidates: results.map((r) => ({
      id: r.id,
      ok: r.ok,
      error: r.error?.split('\n')[0],
      score: r.score,
      elapsedMs: r.elapsedMs,
      temperature: r.temperature,
      config: r.config,
      metrics: r.ok
        ? {
            check: r.metrics.check ? { accuracy: r.metrics.check.accuracy, nll: r.metrics.check.nll, ece: r.metrics.check.ece } : null,
            tests: { accuracy: r.metrics.tests.accuracy, nll: r.metrics.tests.nll, ece: r.metrics.tests.ece },
            runtime: {
              check: r.metrics.runtime?.check
                ? { accuracy: r.metrics.runtime.check.accuracy, nll: r.metrics.runtime.check.nll, ece: r.metrics.runtime.check.ece }
                : null,
              tests: { accuracy: r.metrics.runtime.tests.accuracy, nll: r.metrics.runtime.tests.nll, ece: r.metrics.runtime.tests.ece },
            },
          }
        : null,
    })),
    accepted,
    reason,
    champion: accepted ? champion : { ...champion },
    wallMs: Math.round(performance.now() - t0),
  };
  lineage.generations.push(record);
  lineage.champion = champion;
  lineage.updatedAt = new Date().toISOString();
  fs.writeFileSync(lineageFile, JSON.stringify(lineage, null, 2));
  console.log(`  -> ${accepted ? 'ACCEPTED' : 'REJECTED'}: ${reason}`);
  if (best?.metrics.tests.errors?.length) {
    console.log('     test.tsv remaining errors (top 5):');
    for (const e of best.metrics.tests.errors.slice(0, 5)) console.log(`       ${e.right} -> ${e.kind} ${e.sure.toFixed(2)}  ${e.text}`);
  }
}

console.log(
  `\nChampion: ${champion.artifact} score=${champion.score.toFixed(4)} pureCheck=${(championMetrics.check?.accuracy ?? 0).toFixed(4)} pureTest=${championMetrics.tests.accuracy.toFixed(4)} runtimeCheck=${(championMetrics.runtime?.check?.accuracy ?? 0).toFixed(4)} runtimeTest=${(championMetrics.runtime?.tests?.accuracy ?? 0).toFixed(4)} temperature=${champion.temperature.toFixed(2)}`,
);
if (acceptedAny(lineage)) {
  // Final end-to-end runtime report using the same pipeline the server uses.
  resetNetCache();
  console.log('runtime sanity:', runtimeSanity().ok ? 'ok' : 'failed');
}
function acceptedAny(log) {
  return (log.generations || []).some((g) => g.accepted);
}
