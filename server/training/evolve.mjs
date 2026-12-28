// Recursive, concurrent self-improvement loop for UnderstandNet v3.
// Each generation runs several mutated/fresh candidates in parallel worker threads,
// calibrates them, mines hard examples, then validates the best challenger against the
// current champion on holdout + test.tsv + unit tests before atomically replacing
// understand.bin. Rejected challengers are discarded and the champion is restored from backup.
//   node server/training/evolve.mjs [optional MASSIVE folder]
// Env: GENERATIONS=2 CANDIDATES=4 ROUNDS=5 PER_LINE=120 OOD_CAP=0.52 INIT=<parent.bin> RESUME=1 VERBOSE=1
import crypto from 'node:crypto';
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
const repoRoot = filePath('../../');
const repoTarget = filePath('../src/services/understand.bin');
const lineageDir = filePath('./lineage');
const lineageFile = path.join(lineageDir, 'lineage.json');

const GENERATIONS = Number(process.env.GENERATIONS || 2);
const CANDIDATES = Number(process.env.CANDIDATES || 4);
const ROUNDS = Number(process.env.ROUNDS || 5);
const PER_LINE = Number(process.env.PER_LINE || 120);
const OOD_CAP = process.env.OOD_CAP === '0' ? null : Number(process.env.OOD_CAP || 0.52);
const DATA_SEED = Number(process.env.DATA_SEED || 7);
const BASE_SEED = Number(process.env.SEED || 11);
const hugeFolder = process.argv[2] || process.env.MASSIVE || null;

export function sha256File(file) {
  const buf = fs.readFileSync(file);
  return {
    sha256: crypto.createHash('sha256').update(buf).digest('hex').toUpperCase(),
    bytes: buf.length,
  };
}

function tempSibling(file) {
  return `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

/** Writes a complete file through a same-directory temporary path and atomic rename. */
export function atomicWriteFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = tempSibling(file);
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* best-effort cleanup */
    }
    throw err;
  }
}

/** Copies a file through a temporary path, verifies the copy, then atomically replaces the destination. */
export function atomicCopyFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = tempSibling(dest);
  try {
    fs.copyFileSync(src, tmp);
    const from = sha256File(src);
    const copied = sha256File(tmp);
    if (from.sha256 !== copied.sha256 || from.bytes !== copied.bytes) {
      throw new Error(`Atomic copy verification failed for ${path.basename(src)}`);
    }
    fs.renameSync(tmp, dest);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* best-effort cleanup */
    }
    throw err;
  }
}

/** Verifies an artifact exists, is non-empty, and matches any expected SHA-256 / byte size. */
export function verifyArtifact(file, expected = {}) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { ok: false, reason: `${file} is not a regular file` };
    if (stat.size <= 0) return { ok: false, reason: `${file} is empty` };
    const digest = sha256File(file);
    if (expected.sha256 && String(expected.sha256).toUpperCase() !== digest.sha256) {
      return { ok: false, reason: `sha256 mismatch for ${path.basename(file)}`, ...digest };
    }
    if (expected.bytes !== undefined && expected.bytes !== null && Number(expected.bytes) !== digest.bytes) {
      return { ok: false, reason: `byte size mismatch for ${path.basename(file)}`, ...digest };
    }
    return { ok: true, ...digest };
  } catch (err) {
    return { ok: false, reason: `cannot read ${path.basename(String(file))}: ${err?.message || err}` };
  }
}

/**
 * Checks that recorded shipped provenance still matches both the archived artifact and the
 * live understand.bin in the repo. Returns ok with checked:false when no shipped record exists yet.
 */
export function verifyShippedProvenance(lineage, { root = repoRoot, target = repoTarget } = {}) {
  const shipped = lineage?.shipped;
  if (!shipped) return { ok: true, checked: false };
  if (!shipped.sha256 || !shipped.artifact || typeof shipped.artifact !== 'string') {
    return { ok: false, checked: true, reason: 'shipped provenance is missing sha256 or artifact' };
  }
  const rootAbs = path.resolve(root);
  const artifactPath = path.resolve(rootAbs, shipped.artifact);
  const rel = path.relative(rootAbs, artifactPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, checked: true, reason: `shipped artifact escapes repository: ${shipped.artifact}` };
  }
  const artifact = verifyArtifact(artifactPath, { sha256: shipped.sha256, bytes: shipped.bytes });
  if (!artifact.ok) return { ok: false, checked: true, reason: `shipped artifact check failed: ${artifact.reason}` };
  const live = verifyArtifact(target, { sha256: shipped.sha256, bytes: shipped.bytes });
  if (!live.ok) return { ok: false, checked: true, reason: `live ${path.basename(target)} check failed: ${live.reason}` };
  return { ok: true, checked: true, sha256: artifact.sha256, bytes: artifact.bytes, artifact: artifactPath };
}

/**
 * Atomically backs up the current target, deploys a verified candidate, runs an optional
 * verifier callback, and performs a verified rollback if the candidate is rejected.
 */
export async function deployCandidate({
  candidateFile,
  targetFile = repoTarget,
  backupFile,
  expected = {},
  verifyTarget = null,
} = {}) {
  if (!candidateFile || !targetFile || !backupFile) {
    throw new Error('deployCandidate requires candidateFile, targetFile and backupFile');
  }
  const candidate = verifyArtifact(candidateFile, expected || {});
  if (!candidate.ok) return { ok: false, stage: 'candidate', reason: candidate.reason, targetTouched: false, rolledBack: false };

  const current = verifyArtifact(targetFile);
  if (!current.ok) return { ok: false, stage: 'target', reason: current.reason, targetTouched: false, rolledBack: false };

  try {
    atomicCopyFile(targetFile, backupFile);
  } catch (err) {
    return {
      ok: false,
      stage: 'backup',
      reason: `backup failed: ${err?.message || err}`,
      targetTouched: false,
      rolledBack: false,
      before: { sha256: current.sha256, bytes: current.bytes },
    };
  }
  const backup = verifyArtifact(backupFile, { sha256: current.sha256, bytes: current.bytes });
  if (!backup.ok) {
    return {
      ok: false,
      stage: 'backup',
      reason: `backup verification failed: ${backup.reason}`,
      targetTouched: false,
      rolledBack: false,
      before: { sha256: current.sha256, bytes: current.bytes },
    };
  }

  const restore = () => {
    try {
      atomicCopyFile(backupFile, targetFile);
    } catch (err) {
      return { ok: false, reason: `restore copy failed: ${err?.message || err}` };
    }
    const restored = verifyArtifact(targetFile, { sha256: current.sha256, bytes: current.bytes });
    return restored.ok ? { ok: true } : { ok: false, reason: `restore verification failed: ${restored.reason}` };
  };
  const failure = (stage, reason, extra = {}) => {
    const rollback = restore();
    return {
      ok: false,
      stage,
      reason,
      targetTouched: true,
      rolledBack: rollback.ok,
      ...(rollback.ok ? {} : { rollbackError: rollback.reason }),
      before: { sha256: current.sha256, bytes: current.bytes },
      candidate: { sha256: candidate.sha256, bytes: candidate.bytes },
      ...extra,
    };
  };

  try {
    atomicCopyFile(candidateFile, targetFile);
  } catch (err) {
    return failure('deploy', `deploy copy failed: ${err?.message || err}`);
  }
  const deployed = verifyArtifact(targetFile, { sha256: candidate.sha256, bytes: candidate.bytes });
  if (!deployed.ok) return failure('verify', `deployed artifact verification failed: ${deployed.reason}`);

  let verification = null;
  if (typeof verifyTarget === 'function') {
    let ok;
    try {
      verification = await verifyTarget({ candidateFile, targetFile, backupFile, candidate, before: current });
      ok = verification && typeof verification === 'object' && 'ok' in verification ? Boolean(verification.ok) : Boolean(verification);
    } catch (err) {
      verification = { ok: false, error: String(err?.message || err) };
      ok = false;
    }
    if (!ok) {
      const reason = verification?.reason || verification?.error || 'candidate rejected by verification';
      return failure('rejected', reason, { verification });
    }
  }

  return {
    ok: true,
    sha256: candidate.sha256,
    bytes: candidate.bytes,
    targetTouched: true,
    rolledBack: false,
    before: { sha256: current.sha256, bytes: current.bytes },
    backup: { file: backupFile, sha256: current.sha256, bytes: current.bytes },
    verification,
  };
}

// Warm-start search pools: mix ultra-gentle polish (for NLL/ECE calibration gains) with gentle mutation + EWC exploration.
const noisePool = [0, 0.002, 0.004, 0, 0.001, 0.006];
const lrPool = [0.0006, 0.0012, 0.0020, 0.0009, 0.0016, 0.0026];
const embPool = [1.4, 1.8, 2.2, 1.2, 1.6, 2.0];
const hardPool = [0.06, 0.10, 0.14, 0.04, 0.08, 0.12];
const dropPool = [0.36, 0.42, 0.46, 0.34, 0.40, 0.44];
const ewcPool = [0.06, 0.04, 0.03, 0.08, 0.05, 0.025];
const marginPool = [0.06, 0.08, 0.10, 0.05, 0.08, 0.12];
const emaPool = [0.994, 0.992, 0.990, 0.996, 0.994, 0.992];
const smoothPool = [0.03, 0.04, 0.05, 0.02, 0.04, 0.05];

export function scoreOf(m) {
  if (!m?.tests) return -Infinity;
  const rt = m.runtime || {};
  const pureCheck = m.check?.accuracy ?? m.tests.accuracy;
  const pureTest = m.tests.accuracy;
  const rtCheck = rt.check?.accuracy ?? pureCheck;
  const rtTest = rt.tests?.accuracy ?? pureTest;
  const theirs = m.theirs?.accuracy ?? pureCheck;
  const rtTheirs = rt.theirs?.accuracy ?? theirs;
  const accuracy =
    pureCheck * 0.18 + pureTest * 0.2 + rtCheck * 0.18 + rtTest * 0.2 + theirs * 0.12 + rtTheirs * 0.12;
  const nll =
    (m.check?.nll ?? m.tests.nll) * 0.25 +
    m.tests.nll * 0.25 +
    (rt.check?.nll ?? m.check?.nll ?? m.tests.nll) * 0.2 +
    (rt.tests?.nll ?? m.tests.nll) * 0.15 +
    (rt.theirs?.nll ?? m.theirs?.nll ?? m.check?.nll ?? m.tests.nll) * 0.15;
  const ece =
    (m.check?.ece ?? m.tests.ece) * 0.25 +
    m.tests.ece * 0.25 +
    (rt.check?.ece ?? m.check?.ece ?? m.tests.ece) * 0.2 +
    (rt.tests?.ece ?? m.tests.ece) * 0.15 +
    (rt.theirs?.ece ?? m.theirs?.ece ?? m.check?.ece ?? m.tests.ece) * 0.15;
  // Penalize overconfidence on unseen OOD languages so the network stays calibrated and humble.
  const oodExcess = Math.max(0, (m.ood?.maxSure ?? 0) - 0.52);
  return Number((accuracy - nll * 0.08 - ece * 0.05 - oodExcess * 0.25).toFixed(6));
}

export function metricsOfNet(net, data) {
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

/** Builds the equal-weight, weighted top-2, and parent-anchored (WiSE-FT) soup recipes for a generation. */
export function weightedSoupSpecs(gen, rankedResults, parentFile = null) {
  const specs = [];
  const ok = (rankedResults || []).filter((r) => r?.ok && r.outFile);
  if (ok.length >= 2) {
    specs.push({
      id: `g${gen}soup2`,
      tag: 'soup2',
      names: ok.slice(0, 2).map((r) => r.id),
      files: ok.slice(0, 2).map((r) => r.outFile),
      weights: [0.5, 0.5],
    });
    specs.push({
      id: `g${gen}wsoup70_30`,
      tag: 'wsoup70_30',
      names: ok.slice(0, 2).map((r) => r.id),
      files: ok.slice(0, 2).map((r) => r.outFile),
      weights: [0.7, 0.3],
    });
  }
  if (ok.length >= 3) {
    specs.push({
      id: `g${gen}soup3`,
      tag: 'soup3',
      names: ok.slice(0, 3).map((r) => r.id),
      files: ok.slice(0, 3).map((r) => r.outFile),
      weights: [1 / 3, 1 / 3, 1 / 3],
    });
  }
  if (parentFile && ok.length >= 1 && path.resolve(parentFile) !== path.resolve(ok[0].outFile)) {
    const parentName = path.basename(parentFile);
    const top = ok[0];
    for (const [tag, weights] of [
      ['anchor70_30', [0.7, 0.3]],
      ['anchor30_70', [0.3, 0.7]],
    ]) {
      specs.push({
        id: `g${gen}${tag}`,
        tag,
        names: [parentName, top.id],
        files: [parentFile, top.outFile],
        weights,
      });
    }
  }
  return specs;
}

/** Merges candidate artifacts with explicit weights, calibrates with an optional OOD ceiling, writes the quantized binary, and evaluates it. */
export function buildAndEvaluateSoup(spec, data, { outFile, maxOodSure = 0.52, gen = 0 } = {}) {
  const nets = spec.files.map((f) => unpack(fs.readFileSync(f)));
  const soup = soupNets(nets, spec.weights);
  const qSoup = quantized(soup);
  const calSet = data.check?.length ? data.check : data.tests;
  const temperature = calibrateTemperature(qSoup, calSet, { maxOodSure });
  const packed = pack(qSoup);
  atomicWriteFile(outFile, packed);
  const qEval = unpack(packed);
  const metrics = metricsOfNet(qEval, data);
  const score = scoreOf(metrics);
  const sha256 = crypto.createHash('sha256').update(packed).digest('hex').toUpperCase();
  const recipe = `soupNets([${spec.files.map((f) => path.basename(f)).join(', ')}], [${spec.weights.map((w) => Number(w.toFixed(4))).join(', ')}])`;
  return {
    id: spec.id,
    gen,
    ok: true,
    outFile,
    temperature,
    elapsedMs: 0,
    sha256,
    bytes: packed.length,
    metrics,
    score,
    config: { soupOf: spec.names, weights: spec.weights, oodCap: maxOodSure, recipe },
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
      'server/src/services/recipesLearning.test.js',
      'server/src/services/intentRules.test.js',
      'server/src/services/cognition.test.js',
      'server/src/services/training.test.js',
      'server/src/services/brainMemory.test.js',
      'server/src/services/taskbarGrounding.test.js',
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

async function runEvolution() {
  fs.mkdirSync(lineageDir, { recursive: true });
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
    atomicCopyFile(repoTarget, originalBackup);
  }

  const requestedResume = Boolean(process.env.RESUME) && fs.existsSync(lineageFile);
  let existingShipped = null;
  if (fs.existsSync(lineageFile)) {
    try {
      existingShipped = JSON.parse(fs.readFileSync(lineageFile, 'utf8')).shipped || null;
    } catch {
      /* ignore corrupt lineage */
    }
  }
  if (existingShipped) {
    const provenance = verifyShippedProvenance({ shipped: existingShipped }, { root: repoRoot, target: repoTarget });
    if (provenance.checked && !provenance.ok) {
      throw new Error(`Refusing to evolve: shipped provenance check failed (${provenance.reason}). Inspect ${lineageFile} and ${repoTarget} before retrying.`);
    }
  }
  let lineage = {
    createdAt: new Date().toISOString(),
    config: { GENERATIONS, CANDIDATES, ROUNDS, PER_LINE, OOD_CAP, DATA_SEED, BASE_SEED, massiveFolder: hugeFolder },
    generations: [],
    champion: null,
    ...(existingShipped ? { shipped: existingShipped } : {}),
  };
  let championFile = process.env.INIT || null;
  if (requestedResume) {
    try {
      const old = JSON.parse(fs.readFileSync(lineageFile, 'utf8'));
      lineage.generations = old.generations || [];
      lineage.champion = old.champion || null;
      lineage.createdAt = old.createdAt || lineage.createdAt;
      if (!championFile && lineage.champion?.artifact) {
        const candidatePath = path.resolve(filePath('../../'), lineage.champion.artifact);
        if (fs.existsSync(candidatePath)) championFile = candidatePath;
      }
    } catch {
      /* start a fresh lineage log */
    }
  }
  championFile ||= repoTarget;

  const championNet = unpack(fs.readFileSync(championFile));
  const championMetrics = metricsOfNet(championNet, data);
  const championDigest = sha256File(championFile);
  let champion = {
    score: scoreOf(championMetrics),
    metrics: championMetrics,
    artifact: path.relative(filePath('../../'), championFile).replace(/\\/g, '/'),
    generation: lineage.champion?.generation ?? -1,
    temperature: championNet.temperature || 1,
    sha256: championDigest.sha256,
    bytes: championDigest.bytes,
  };
  console.log(
    `champion ${champion.artifact}: score=${champion.score.toFixed(4)} pureCheck=${(championMetrics.check?.accuracy ?? 0).toFixed(4)} pureTest=${championMetrics.tests.accuracy.toFixed(4)} runtimeCheck=${(championMetrics.runtime?.check?.accuracy ?? 0).toFixed(4)} runtimeTest=${(championMetrics.runtime?.tests?.accuracy ?? 0).toFixed(4)} ood=${(championMetrics.ood?.maxSure ?? 0).toFixed(2)} T=${champion.temperature.toFixed(2)}`,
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
        oodCap: OOD_CAP,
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
        smooth: smoothPool[i % smoothPool.length],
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
      const dig = sha256File(res.outFile);
      res.sha256 = dig.sha256;
      res.bytes = dig.bytes;
      res.score = scoreOf(res.metrics);
      const rt = res.metrics.runtime || {};
      console.log(
        `  ${res.id}: score=${res.score.toFixed(4)} pureC=${(res.metrics.check?.accuracy ?? 0).toFixed(4)} pureT=${res.metrics.tests.accuracy.toFixed(4)} rtC=${(rt.check?.accuracy ?? 0).toFixed(4)} rtT=${(rt.tests?.accuracy ?? 0).toFixed(4)} nll=${(res.metrics.check?.nll ?? res.metrics.tests.nll).toFixed(3)} ece=${(res.metrics.check?.ece ?? res.metrics.tests.ece).toFixed(3)} ood=${(res.metrics.ood?.maxSure ?? 0).toFixed(2)} T=${res.temperature.toFixed(2)} ${res.elapsedMs}ms`,
      );
    }
    const okResults = results.filter((r) => r.ok).sort((a, b) => b.score - a.score);

    // Basin-aligned Model Soups: equal top-2/top-3, weighted 0.7/0.3 top-2, and parent-anchored WiSE-FT blends,
    // each OOD-cap calibrated after quantization so runtime OOD confidence stays bounded.
    const soupSpecs = weightedSoupSpecs(gen, okResults, parentFile);
    for (const spec of soupSpecs) {
      try {
        const entry = buildAndEvaluateSoup(spec, data, {
          outFile: path.join(lineageDir, `gen${gen}_${spec.tag}.bin`),
          maxOodSure: OOD_CAP,
          gen,
        });
        results.push(entry);
        okResults.push(entry);
        const rt = entry.metrics.runtime || {};
        console.log(
          `  ${entry.id}: score=${entry.score.toFixed(4)} pureC=${(entry.metrics.check?.accuracy ?? 0).toFixed(4)} pureT=${entry.metrics.tests.accuracy.toFixed(4)} rtC=${(rt.check?.accuracy ?? 0).toFixed(4)} rtT=${(rt.tests?.accuracy ?? 0).toFixed(4)} nll=${(entry.metrics.check?.nll ?? entry.metrics.tests.nll).toFixed(3)} ece=${(entry.metrics.check?.ece ?? entry.metrics.tests.ece).toFixed(3)} ood=${(entry.metrics.ood?.maxSure ?? 0).toFixed(2)} T=${entry.temperature.toFixed(2)} [${spec.weights.map((w) => Number(w.toFixed(2))).join('/')}]`,
        );
      } catch (err) {
        console.log(`  ${spec.id}: FAILED — ${err?.message || err}`);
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
      if (br.theirs && cr.theirs && br.theirs.accuracy < cr.theirs.accuracy - 0.005) {
        return `runtime MASSIVE regressed (${br.theirs.accuracy.toFixed(4)} < ${cr.theirs.accuracy.toFixed(4)} - 0.005)`;
      }
      return '';
    };

    if (!ranked.length) {
      reason = 'no candidate completed';
    } else {
      const backup = path.join(lineageDir, `understand_before_gen${gen}.bin`);
      const rejections = [];
      for (const cand of ranked.slice(0, 3)) {
        const gateErr = checkNumericGate(cand);
        if (gateErr) {
          rejections.push(`${cand.id}: ${gateErr}`);
          continue;
        }
        const safeId = String(cand.id || 'cand').replace(/[^a-zA-Z0-9_-]/g, '_');
        // Unique archive name so a rejected attempt or a later run never overwrites a shipped artifact.
        const candidateCopy = path.join(lineageDir, `champion_g${gen}_${safeId}.bin`);
        let candidateDigest;
        try {
          const sourceDigest = sha256File(cand.outFile);
          atomicCopyFile(cand.outFile, candidateCopy);
          const copyDigest = verifyArtifact(candidateCopy, sourceDigest);
          if (!copyDigest.ok) throw new Error(copyDigest.reason);
          candidateDigest = sourceDigest;
        } catch (err) {
          rejections.push(`${cand.id}: could not archive candidate (${err?.message || err})`);
          continue;
        }
        const deployed = await deployCandidate({
          candidateFile: candidateCopy,
          targetFile: repoTarget,
          backupFile: backup,
          expected: { sha256: candidateDigest.sha256, bytes: candidateDigest.bytes },
          verifyTarget: () => {
            const sanity = runtimeSanity();
            const tests = sanity.ok ? runUnitTests() : { ok: false, status: -1, tail: `runtime sanity failed: ${JSON.stringify(sanity)}` };
            if (sanity.ok && tests.ok) return { ok: true, reason: 'runtime sanity + unit tests passed' };
            return {
              ok: false,
              reason: sanity.ok
                ? `unit tests failed: ${tests.tail.split('\n').slice(-4).join(' ')}`
                : `runtime sanity failed: ${JSON.stringify(sanity)}`,
              sanity,
              tests,
            };
          },
        });
        if (deployed.ok) {
          accepted = true;
          winner = cand;
          reason = `${cand.id} gate passed (holdout + test.tsv + OOD + runtime sanity + unit tests)`;
          const dig = sha256File(candidateCopy);
          champion = {
            score: cand.score,
            metrics: cand.metrics,
            artifact: path.relative(repoRoot, candidateCopy).replace(/\\/g, '/'),
            generation: gen,
            temperature: cand.temperature,
            sha256: dig.sha256,
            bytes: dig.bytes,
            ...(cand.config?.recipe ? { recipe: cand.config.recipe } : {}),
          };
          championFile = candidateCopy;
          Object.assign(championMetrics, cand.metrics);
          lineage.shipped = {
            sha256: dig.sha256,
            bytes: dig.bytes,
            artifact: champion.artifact,
            recipe: cand.config?.recipe || cand.id,
            temperature: cand.temperature,
            env: { PER_LINE, CANDIDATES, ROUNDS, OOD_CAP },
            metrics: {
              massiveTestPure: cand.metrics.theirs?.accuracy ?? null,
              massiveTestRuntime: cand.metrics.runtime?.theirs?.accuracy ?? null,
              bolbhaiTestPure: cand.metrics.tests.accuracy,
              bolbhaiTestRuntime: cand.metrics.runtime?.tests?.accuracy ?? null,
              holdoutPure: cand.metrics.check?.accuracy ?? null,
              holdoutRuntime: cand.metrics.runtime?.check?.accuracy ?? null,
              oodMaxSure: cand.metrics.ood?.maxSure ?? null,
            },
            recordedAt: new Date().toISOString(),
          };
          break;
        }
        if (deployed.targetTouched && !deployed.rolledBack) {
          throw new Error(`Rollback after ${cand.id} failed: ${deployed.rollbackError || deployed.reason}`);
        }
        resetNetCache();
        rejections.push(`${cand.id} rejected: ${deployed.reason}`);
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
            sha256: best.sha256,
            bytes: best.bytes,
            config: best.config,
            metrics: {
              check: best.metrics.check,
              tests: best.metrics.tests,
              theirs: best.metrics.theirs,
              ood: best.metrics.ood,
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
        sha256: r.sha256,
        bytes: r.bytes,
        config: r.config,
        metrics: r.ok
          ? {
              check: r.metrics.check ? { accuracy: r.metrics.check.accuracy, nll: r.metrics.check.nll, ece: r.metrics.check.ece } : null,
              tests: { accuracy: r.metrics.tests.accuracy, nll: r.metrics.tests.nll, ece: r.metrics.tests.ece },
              ood: r.metrics.ood ? { maxSure: r.metrics.ood.maxSure, meanSure: r.metrics.ood.meanSure } : null,
              theirs: r.metrics.theirs ? { accuracy: r.metrics.theirs.accuracy, nll: r.metrics.theirs.nll, ece: r.metrics.theirs.ece } : null,
              runtime: {
                check: r.metrics.runtime?.check
                  ? { accuracy: r.metrics.runtime.check.accuracy, nll: r.metrics.runtime.check.nll, ece: r.metrics.runtime.check.ece }
                  : null,
                tests: { accuracy: r.metrics.runtime.tests.accuracy, nll: r.metrics.runtime.tests.nll, ece: r.metrics.runtime.tests.ece },
                theirs: r.metrics.runtime?.theirs
                  ? { accuracy: r.metrics.runtime.theirs.accuracy, nll: r.metrics.runtime.theirs.nll, ece: r.metrics.runtime.theirs.ece }
                  : null,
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
    atomicWriteFile(lineageFile, JSON.stringify(lineage, null, 2));
    console.log(`  -> ${accepted ? 'ACCEPTED' : 'REJECTED'}: ${reason}`);
    if (best?.metrics.tests.errors?.length) {
      console.log('     test.tsv remaining errors (top 5):');
      for (const e of best.metrics.tests.errors.slice(0, 5)) console.log(`       ${e.right} -> ${e.kind} ${e.sure.toFixed(2)}  ${e.text}`);
    }
  }

  console.log(
    `\nChampion: ${champion.artifact} score=${champion.score.toFixed(4)} pureCheck=${(championMetrics.check?.accuracy ?? 0).toFixed(4)} pureTest=${championMetrics.tests.accuracy.toFixed(4)} runtimeCheck=${(championMetrics.runtime?.check?.accuracy ?? 0).toFixed(4)} runtimeTest=${(championMetrics.runtime?.tests?.accuracy ?? 0).toFixed(4)} ood=${(championMetrics.ood?.maxSure ?? 0).toFixed(2)} temperature=${champion.temperature.toFixed(2)} sha256=${champion.sha256.slice(0, 12)}`,
  );
  if (acceptedAny(lineage)) {
    // Final end-to-end runtime report using the same pipeline the server uses.
    resetNetCache();
    console.log('runtime sanity:', runtimeSanity().ok ? 'ok' : 'failed');
  }
}

function acceptedAny(log) {
  return (log.generations || []).some((g) => g.accepted);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runEvolution().catch((err) => {
    console.error(err?.stack || err);
    process.exit(1);
  });
}
