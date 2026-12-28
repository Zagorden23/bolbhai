import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDoctor, deviceDoctor } from './doctor.js';

const INFO = { platform: 'win32', screen: '1920x1200', version: '2.2.0', agents: true, files: true, steady: true, live: true, marks: true, stillguard: true, monitors: 2 };

test('deviceDoctor reads one computer: version, abilities and the place-check', () => {
  const d = deviceDoctor({ id: 'a', name: 'Laptop', online: true, info: INFO, bridgeVersion: '2.2.0', lastSeen: '2026-12-24T00:00:00.000Z' });
  assert.deepEqual([d.online, d.outdated, d.staleGuard, d.capabilities.live, d.capabilities.stillguard, d.capabilities.monitors], [true, false, 'place-check', true, true, 2]);
  const old = deviceDoctor({ id: 'b', name: 'PC', online: true, info: { ...INFO, version: '2.1.0', stillguard: false }, bridgeVersion: '2.2.0' });
  assert.deepEqual([old.outdated, old.staleGuard], [true, 'none']);
  const semver = deviceDoctor({ id: 's', name: 'Newer', online: true, info: { ...INFO, version: '2.10.0' }, bridgeVersion: '2.5.0' });
  assert.equal(semver.outdated, false, '2.10.0 is newer than 2.5.0');
  const off = deviceDoctor({ id: 'c', name: 'Off', online: false, info: null, platform: 'linux', bridgeVersion: '2.2.0' });
  assert.deepEqual([off.online, off.outdated, off.platform, off.capabilities, off.staleGuard], [false, false, 'linux', null, 'none']);
});

test('buildDoctor names what is missing, and never a key value', () => {
  const now = new Date('2026-12-24T00:00:00Z');
  const sick = buildDoctor({
    now,
    version: '2.2.0',
    database: 'down',
    keys: { gemini: false, openrouter: true, kilo: false, mail: false },
    devices: [{ id: 'a', name: 'Laptop', online: false, info: null, bridgeVersion: '2.2.0' }],
    engines: [{ id: 'opencode', name: 'OpenCode', models: [{}, {}] }],
  });
  assert.equal(sick.generatedAt, '2026-12-24T00:00:00.000Z');
  assert.deepEqual(sick.keys, { gemini: false, openrouter: true, kilo: false, mail: false });
  assert.deepEqual(sick.engines, [{ id: 'opencode', name: 'OpenCode', models: 2 }]);
  assert.match(sick.checks.join(' '), /database is not connected/);
  assert.match(sick.checks.join(' '), /GEMINI_API_KEY is not set/);
  assert.match(sick.checks.join(' '), /No computer is connected/);
  assert.equal(JSON.stringify(sick).includes('bb_'), false, 'no pairing token anywhere');

  const well = buildDoctor({
    now,
    version: '2.2.0',
    database: 'connected',
    keys: { gemini: true },
    devices: [{ id: 'a', name: 'Laptop', online: true, info: INFO, bridgeVersion: '2.2.0' }],
    engines: null,
  });
  assert.deepEqual(well.checks, []);
  assert.equal(well.engines, null, 'engines not known yet stays null, not an empty list');
});
