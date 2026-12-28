import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIAG_SIGNALS, isWeakKind, policyFor, reflectRun, reliabilityOf } from './adaptive.js';

const close = (actual, expected, eps = 1e-12) => assert.ok(Math.abs(actual - expected) < eps, `${actual} != ${expected}`);
const weakProfile = {
  lastKind: 'build',
  kindStats: { papers: { ok: 1, bad: 4 } },
  kindDiag: { papers: { tool_failure: 1, dead_link: 2 } },
  transitions: {},
};

test('reliabilityOf smooths outcomes with a neutral prior and penalizes weighted diagnostics', () => {
  close(reliabilityOf(), 0.5);
  close(reliabilityOf({ ok: 1, bad: 1 }), 0.5);
  close(reliabilityOf({ ok: 9, bad: 1 }), 10 / 12);
  close(reliabilityOf({ ok: 0, bad: 0 }, { dead_link: 2 }), 0.375);
  close(reliabilityOf({ ok: 8, bad: 0 }, { tool_failure: 2 }), 0.88);

  const clean = reliabilityOf({ ok: 4, bad: 0 });
  for (const signal of DIAG_SIGNALS) {
    assert.ok(reliabilityOf({ ok: 4, bad: 0 }, { [signal]: 1 }) < clean, `${signal} should lower reliability`);
  }

  close(reliabilityOf({ ok: -10, bad: -2 }, { tool_failure: -4, dead_link: 'nope' }), 0.5);
  const bounded = reliabilityOf({ ok: 100, bad: 0 }, { dead_link: 10, user_reject: 10, loop: 10 });
  assert.ok(bounded >= 0 && bounded <= 1, `reliability out of bounds: ${bounded}`);
});

test('isWeakKind requires enough evidence and treats diagnostics as evidence', () => {
  assert.equal(isWeakKind({ ok: 0, bad: 3 }), false, 'too little evidence');
  assert.equal(isWeakKind({ ok: 0, bad: 4 }), true);
  assert.equal(isWeakKind({ ok: 9, bad: 1 }), false);
  assert.equal(isWeakKind({ ok: 1, bad: 0 }, { dead_link: 3 }), true);
  assert.equal(isWeakKind({ ok: 2, bad: 0 }, { tool_failure: 2 }), false);
  assert.equal(isWeakKind({ ok: 0, bad: 3 }, { tool_failure: 1 }), true, 'diagnostic counts toward minimum evidence');
});

test('policyFor escalates automatic effort on weak kinds and forces verification only for auto', () => {
  const ladder = ['low', 'medium', 'high', 'very_high', 'max'];
  const expected = ['medium', 'high', 'very_high', 'max', 'max'];
  const escalated = [true, true, true, true, false];
  const profile = { kindStats: { papers: { ok: 0, bad: 4 } } };
  ladder.forEach((effort, i) => {
    const policy = policyFor({ kind: 'papers', cognition: profile, effort, askedEffort: 'auto', mode: 'chat' });
    assert.equal(policy.effort, expected[i], `${effort} -> ${expected[i]}`);
    assert.equal(policy.escalated, escalated[i], `escalated at ${effort}`);
    assert.equal(policy.forceCheck, true, `forceCheck at ${effort}`);
    assert.equal(policy.weak, true);
    assert.equal(policy.mode, 'chat');
    assert.equal(policy.hints.length, 1);
  });

  const clean = policyFor({
    kind: 'papers',
    cognition: { kindStats: { papers: { ok: 9, bad: 1 } } },
    effort: 'low',
    askedEffort: 'auto',
    mode: 'chat',
  });
  assert.deepEqual(clean, { effort: 'low', escalated: false, forceCheck: false, weak: false, hints: [], mode: 'chat' });
});

test('policyFor never overrides an explicit effort but keeps learned hints', () => {
  const explicit = policyFor({ kind: 'papers', cognition: weakProfile, effort: 'high', askedEffort: 'high', mode: 'agent' });
  assert.equal(explicit.effort, 'high');
  assert.equal(explicit.escalated, false);
  assert.equal(explicit.forceCheck, false);
  assert.equal(explicit.weak, true);
  assert.equal(explicit.hints.length, 3);
  assert.match(explicit.hints[0], /has been unreliable before/);
  assert.ok(explicit.hints.some((hint) => /Tool calls on this task kind failed before/.test(hint)));
  assert.ok(explicit.hints.some((hint) => /dead links/.test(hint)));

  const unknownKind = policyFor({ kind: 'not_a_kind', cognition: weakProfile, effort: 'low', askedEffort: 'auto' });
  assert.equal(unknownKind.weak, false);
  assert.equal(unknownKind.forceCheck, false);
  assert.equal(unknownKind.effort, 'low');
  assert.deepEqual(unknownKind.hints, []);
});

test('policyFor emits one concise hint per diagnostic and skips zero signals', () => {
  const diag = Object.fromEntries(DIAG_SIGNALS.map((signal) => [signal, 1]));
  const policy = policyFor({
    kind: 'papers',
    cognition: { kindStats: { papers: { ok: 10, bad: 0 } }, kindDiag: { papers: diag } },
    effort: 'low',
    askedEffort: 'auto',
  });
  assert.equal(policy.weak, false);
  assert.equal(policy.effort, 'low');
  assert.equal(policy.hints.length, DIAG_SIGNALS.length);
  assert.equal(new Set(policy.hints).size, policy.hints.length);
  assert.ok(policy.hints.every((hint) => hint.trim().length > 0));

  const onlyZero = policyFor({
    kind: 'papers',
    cognition: { kindStats: { papers: { ok: 10, bad: 0 } }, kindDiag: { papers: { loop: 0, user_reject: -2 } } },
    effort: 'low',
    askedEffort: 'auto',
  });
  assert.deepEqual(onlyZero.hints, []);
});

test('reflectRun turns run events into outcome and diagnostic signals', () => {
  assert.deepEqual(reflectRun(), { ok: true, diag: {} });
  assert.deepEqual(reflectRun({ status: 'error', toolErrors: 1 }), { ok: false, diag: { tool_failure: 1 } });
  assert.deepEqual(reflectRun({ status: 'stopped' }), { ok: false, diag: {} });
  assert.deepEqual(reflectRun({ status: 'done', dead: 2 }), { ok: false, diag: { dead_link: 1 } });
  assert.deepEqual(reflectRun({ status: 'done', deadSeen: true }), { ok: true, diag: { dead_link: 1 } });

  const all = reflectRun({
    status: 'done',
    deadSeen: true,
    toolErrors: 1,
    slips: 1,
    loops: 1,
    escalated: true,
    corrected: true,
    hitLimit: true,
    userReject: 1,
  });
  assert.equal(all.ok, true);
  assert.deepEqual(all.diag, Object.fromEntries(DIAG_SIGNALS.map((signal) => [signal, 1])));

  const quiet = reflectRun({
    status: 'done',
    dead: 0,
    toolErrors: 0,
    slips: 0,
    loops: 0,
    escalated: false,
    corrected: false,
    hitLimit: false,
    userReject: 0,
  });
  assert.deepEqual(quiet, { ok: true, diag: {} });
});
