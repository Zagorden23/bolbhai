import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
import {
  atomicCopyFile,
  atomicWriteFile,
  buildAndEvaluateSoup,
  deployCandidate,
  sha256File,
  verifyArtifact,
  verifyShippedProvenance,
  weightedSoupSpecs,
} from '../../training/evolve.mjs';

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

test('OOD-capped temperature calibration raises T when OOD maxSure exceeds maxOodSure', () => {
  const net = createNet({ seed: 19 });
  // Push one class logit high enough that raw T=1.0 is overconfident on OOD text.
  net.bias[0] = 3.2;
  const data = loadData({ perLine: 3 });
  const set = data.tests.slice(0, 24);
  const rawOod = evaluateOod({ ...net, temperature: 1 }).maxSure;
  assert.ok(rawOod > 0.45, `expected overconfident OOD before cap, got ${rawOod}`);

  const capped = calibrateTemperature(net, set, { maxOodSure: 0.45 });
  assert.ok(capped > 1.0, `expected raised temperature, got ${capped}`);
  assert.equal(net.temperature, capped);
  const afterOod = evaluateOod(net).maxSure;
  assert.ok(afterOod <= 0.45 || capped === 2.6, `expected OOD <= 0.45 or maxT hit, got ${afterOod} at T=${capped}`);
  assert.ok(afterOod < rawOod, `OOD confidence should drop (${afterOod} < ${rawOod})`);
});

test('weightedSoupSpecs builds equal, weighted 0.7/0.3, and parent-anchored recipes; buildAndEvaluateSoup records SHA-256 provenance', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-soup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const a = createNet({ seed: 31 });
  const b = createNet({ seed: 47 });
  const c = createNet({ seed: 53 });
  const fParent = path.join(dir, 'parent.bin');
  const fA = path.join(dir, 'candA.bin');
  const fB = path.join(dir, 'candB.bin');
  fs.writeFileSync(fParent, pack(a));
  fs.writeFileSync(fA, pack(b));
  fs.writeFileSync(fB, pack(c));

  const ranked = [
    { id: 'g0c0', ok: true, outFile: fA },
    { id: 'g0c1', ok: true, outFile: fB },
    { id: 'g0c2', ok: true, outFile: fParent },
  ];
  const specs = weightedSoupSpecs(0, ranked, fParent);
  assert.deepEqual(
    specs.map((s) => [s.id, s.weights.map((w) => Number(w.toFixed(2)))]),
    [
      ['g0soup2', [0.5, 0.5]],
      ['g0wsoup70_30', [0.7, 0.3]],
      ['g0soup3', [0.33, 0.33, 0.33]],
      ['g0anchor70_30', [0.7, 0.3]],
      ['g0anchor30_70', [0.3, 0.7]],
    ],
  );
  // No self-anchor when parent IS the top candidate.
  const noSelfAnchor = weightedSoupSpecs(0, [{ id: 'g0c0', ok: true, outFile: fParent }], fParent);
  assert.equal(noSelfAnchor.length, 0);

  const data = loadData({ perLine: 3 });
  const anchorSpec = specs.find((s) => s.id === 'g0anchor70_30');
  const outFile = path.join(dir, 'out_anchor.bin');
  const entry = buildAndEvaluateSoup(anchorSpec, { ...data, check: data.check.slice(0, 40) }, { outFile, maxOodSure: 0.52, gen: 0 });
  assert.equal(entry.ok, true);
  assert.deepEqual(entry.config.weights, [0.7, 0.3]);
  assert.equal(entry.config.oodCap, 0.52);
  assert.match(entry.config.recipe, /^soupNets\(\[parent\.bin, candA\.bin\], \[0\.7, 0\.3\]\)$/);
  const dig = sha256File(outFile);
  assert.equal(entry.sha256, dig.sha256);
  assert.equal(entry.bytes, dig.bytes);
  assert.equal(unpack(fs.readFileSync(outFile)).temperature, entry.temperature);
});

test('atomic artifact helpers and verifyArtifact reject missing, empty, mismatched and non-file inputs', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-artifacts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const nested = path.join(dir, 'deep', 'nested');
  const file = path.join(nested, 'champion.bin');
  atomicWriteFile(file, Buffer.from('model-bytes'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'model-bytes');
  const dig = sha256File(file);
  assert.deepEqual(verifyArtifact(file, { sha256: dig.sha256, bytes: dig.bytes }), { ok: true, ...dig });
  assert.deepEqual(verifyArtifact(file), { ok: true, ...dig });
  assert.equal(verifyArtifact(file, { sha256: dig.sha256.toLowerCase() }).ok, true);
  assert.match(verifyArtifact(file, { sha256: '0'.repeat(64) }).reason, /sha256 mismatch/);
  assert.match(verifyArtifact(file, { bytes: dig.bytes + 1 }).reason, /byte size mismatch/);

  const empty = path.join(dir, 'empty.bin');
  fs.writeFileSync(empty, Buffer.alloc(0));
  assert.match(verifyArtifact(empty).reason, /empty/);
  const folder = path.join(dir, 'folder');
  fs.mkdirSync(folder);
  assert.match(verifyArtifact(folder).reason, /not a regular file/);
  assert.match(verifyArtifact(path.join(dir, 'missing.bin')).reason, /cannot read/);
  assert.deepEqual(fs.readdirSync(nested), ['champion.bin'], 'no temp files are left behind');

  const src = path.join(dir, 'src.bin');
  fs.writeFileSync(src, Buffer.from('source-bytes'));
  const srcDigest = sha256File(src);
  const copy = path.join(dir, 'copy', 'champion.bin');
  atomicCopyFile(src, copy);
  assert.equal(verifyArtifact(copy, srcDigest).ok, true);
  assert.deepEqual(fs.readdirSync(path.dirname(copy)), ['champion.bin']);

  assert.throws(() => atomicCopyFile(path.join(dir, 'no-src.bin'), copy), /ENOENT|no such file/i);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'source-bytes', 'failed copy leaves existing destination untouched');
  assert.deepEqual(fs.readdirSync(path.dirname(copy)), ['champion.bin']);
});

test('verifyShippedProvenance checks shipped records against the archived artifact and live binary', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-provenance-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const artifactRel = 'server/training/lineage/champion_g1.bin';
  const artifact = path.join(root, artifactRel);
  const target = path.join(root, 'server', 'src', 'services', 'understand.bin');
  atomicWriteFile(artifact, Buffer.from('shipped-model'));
  atomicWriteFile(target, Buffer.from('shipped-model'));
  const dig = sha256File(artifact);
  const shipped = { sha256: dig.sha256, bytes: dig.bytes, artifact: artifactRel };

  assert.deepEqual(verifyShippedProvenance({ shipped }, { root, target }), {
    ok: true,
    checked: true,
    sha256: dig.sha256,
    bytes: dig.bytes,
    artifact,
  });
  assert.deepEqual(verifyShippedProvenance({}, { root, target }), { ok: true, checked: false });
  assert.match(verifyShippedProvenance({ shipped: { artifact: artifactRel } }, { root, target }).reason, /missing sha256/);
  assert.match(
    verifyShippedProvenance({ shipped: { ...shipped, artifact: '../outside.bin' } }, { root, target }).reason,
    /escapes repository/,
  );

  fs.writeFileSync(artifact, Buffer.from('tampered-model'));
  const badArchive = verifyShippedProvenance({ shipped }, { root, target });
  assert.equal(badArchive.ok, false);
  assert.match(badArchive.reason, /shipped artifact check failed/);

  fs.writeFileSync(artifact, Buffer.from('shipped-model'));
  fs.writeFileSync(target, Buffer.from('tampered-live'));
  const badLive = verifyShippedProvenance({ shipped }, { root, target });
  assert.equal(badLive.ok, false);
  assert.match(badLive.reason, /live understand\.bin check failed/);
});

test('deployCandidate deploys verified candidates and rolls back on boolean, object and thrown rejections', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-deploy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const before = Buffer.from('old-champion-bytes');
  const next = Buffer.from('new-champion-bytes');
  const candidateFile = path.join(dir, 'candidate.bin');
  atomicWriteFile(candidateFile, next);
  const expected = sha256File(candidateFile);

  const okDir = path.join(dir, 'accepted');
  const okTarget = path.join(okDir, 'understand.bin');
  const okBackup = path.join(okDir, 'backup.bin');
  atomicWriteFile(okTarget, before);
  let seen = null;
  const accepted = await deployCandidate({
    candidateFile,
    targetFile: okTarget,
    backupFile: okBackup,
    expected,
    verifyTarget: (ctx) => {
      seen = ctx;
      return { ok: true };
    },
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.targetTouched, true);
  assert.equal(accepted.rolledBack, false);
  assert.deepEqual(accepted.before, sha256File(okBackup));
  assert.deepEqual(accepted.backup, { file: okBackup, ...sha256File(okBackup) });
  assert.equal(accepted.sha256, expected.sha256);
  assert.equal(accepted.bytes, expected.bytes);
  assert.deepEqual(accepted.verification, { ok: true });
  assert.equal(seen.candidateFile, candidateFile);
  assert.equal(seen.targetFile, okTarget);
  assert.equal(seen.backupFile, okBackup);
  assert.equal(fs.readFileSync(okTarget, 'utf8'), 'new-champion-bytes');
  assert.equal(fs.readFileSync(okBackup, 'utf8'), 'old-champion-bytes');
  assert.deepEqual(fs.readdirSync(okDir).sort(), ['backup.bin', 'understand.bin']);

  let rejectedCount = 0;
  const rejectCase = async (verifyTarget) => {
    rejectedCount += 1;
    const caseDir = path.join(dir, `rejected-${rejectedCount}`);
    const target = path.join(caseDir, 'understand.bin');
    const backup = path.join(caseDir, 'backup.bin');
    atomicWriteFile(target, before);
    const result = await deployCandidate({ candidateFile, targetFile: target, backupFile: backup, expected, verifyTarget });
    assert.equal(result.ok, false);
    assert.equal(result.stage, 'rejected');
    assert.equal(result.targetTouched, true);
    assert.equal(result.rolledBack, true);
    assert.deepEqual(result.before, sha256File(backup));
    assert.equal(result.candidate.sha256, expected.sha256);
    assert.deepEqual(fs.readFileSync(target), before);
    assert.deepEqual(fs.readFileSync(backup), before);
    assert.deepEqual(fs.readdirSync(caseDir).sort(), ['backup.bin', 'understand.bin']);
    return result;
  };

  const booleanRejected = await rejectCase(() => false);
  assert.equal(booleanRejected.reason, 'candidate rejected by verification');
  assert.equal(booleanRejected.verification, false);

  const objectRejected = await rejectCase(() => ({ ok: false, reason: 'unit tests failed' }));
  assert.equal(objectRejected.reason, 'unit tests failed');

  const thrownRejected = await rejectCase(() => {
    throw new Error('runtime sanity exploded');
  });
  assert.equal(thrownRejected.reason, 'runtime sanity exploded');
  assert.match(thrownRejected.verification.error, /runtime sanity exploded/);

  const tamperedDir = path.join(dir, 'tampered-backup');
  const tamperedTarget = path.join(tamperedDir, 'understand.bin');
  const tamperedBackup = path.join(tamperedDir, 'backup.bin');
  atomicWriteFile(tamperedTarget, before);
  const tampered = await deployCandidate({
    candidateFile,
    targetFile: tamperedTarget,
    backupFile: tamperedBackup,
    expected,
    verifyTarget: () => {
      fs.writeFileSync(tamperedBackup, Buffer.from('corrupted-backup'));
      return false;
    },
  });
  assert.equal(tampered.ok, false);
  assert.equal(tampered.stage, 'rejected');
  assert.equal(tampered.targetTouched, true);
  assert.equal(tampered.rolledBack, false);
  assert.match(tampered.rollbackError, /restore verification failed/);
  assert.equal(fs.readFileSync(tamperedTarget, 'utf8'), 'corrupted-backup');

  const invalidDir = path.join(dir, 'invalid-candidate');
  const invalidTarget = path.join(invalidDir, 'understand.bin');
  const invalidBackup = path.join(invalidDir, 'backup.bin');
  atomicWriteFile(invalidTarget, before);
  const invalid = await deployCandidate({
    candidateFile,
    targetFile: invalidTarget,
    backupFile: invalidBackup,
    expected: { ...expected, sha256: '0'.repeat(64) },
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.stage, 'candidate');
  assert.equal(invalid.targetTouched, false);
  assert.equal(invalid.rolledBack, false);
  assert.match(invalid.reason, /sha256 mismatch/);
  assert.equal(fs.readFileSync(invalidTarget, 'utf8'), 'old-champion-bytes');
  assert.equal(fs.existsSync(invalidBackup), false, 'no backup is made for an invalid candidate');
});
