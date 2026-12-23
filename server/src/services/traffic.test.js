import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Traffic } from '../models/Traffic.js';
import { picturesAllowed, saveTraffic, startTraffic, stopTraffic } from './traffic.js';

test('counts what goes to browsers and to other services, keeps it when saving fails, and starts again each month', async (t) => {
  const months = {};
  let broken = false;
  t.mock.method(Traffic, 'findByIdAndUpdate', (id, { $inc }) => ({
    lean: async () => {
      if (broken) throw new Error('no database');
      months[id] = (months[id] || 0) + $inc.bytes;
      return { bytes: months[id] };
    },
  }));
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => res.end('x'.repeat(200_000)));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  await startTraffic(server);
  const month = new Date().toISOString().slice(0, 7);
  const url = `http://127.0.0.1:${server.address().port}`;

  await (await fetch(url, { method: 'POST', body: 'y'.repeat(300_000) })).text();
  await saveTraffic();
  const first = months[month];
  assert.ok(first > 500_000 && first < 502_000, `both directions, once: ${first}`);

  broken = true;
  await (await fetch(url)).text();
  await saveTraffic();
  assert.equal(months[month], first);
  assert.ok(!picturesAllowed(first + 200_000), 'what is not saved yet counts too');
  assert.ok(picturesAllowed(first + 210_000));

  broken = false;
  await stopTraffic();
  assert.ok(months[month] > first + 200_000 && months[month] < first + 202_000);

  await saveTraffic(new Date('2099-01-01T00:00:30Z'));
  assert.equal(months['2099-01'], 0);
  assert.ok(picturesAllowed(1));
});
