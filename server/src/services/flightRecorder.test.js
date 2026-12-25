import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditJsonl } from './flightRecorder.js';

test('auditJsonl writes one replayable line per record, oldest first as given', () => {
  const text = auditJsonl([
    { createdAt: '2026-12-24T00:00:01Z', kind: 'cursor', mode: 'act', status: 'ok', runId: 'r1', durationMs: 120, title: 'Click Save', detail: 'On Laptop', meta: { steps: 3, tokens: 40, other: 'kept out' } },
    { createdAt: '2026-12-24T00:00:05Z', kind: 'approval', mode: 'act', status: 'rejected', runId: 'r1', title: 'Send message' },
  ]);
  const lines = text.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.deepEqual([lines[0].t, lines[0].kind, lines[0].durationMs, lines[0].meta], ['2026-12-24T00:00:01.000Z', 'cursor', 120, { steps: 3, tokens: 40 }]);
  assert.equal(lines[1].status, 'rejected');
  assert.equal(text.endsWith('\n'), true);
});

test('auditJsonl is empty for no records and tolerates missing fields', () => {
  assert.equal(auditJsonl([]), '');
  assert.equal(auditJsonl(), '');
  const [line] = auditJsonl([{}]).trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual([line.t, line.kind, line.conversationId, line.meta], [null, '', null, {}]);
});
