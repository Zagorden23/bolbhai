import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { fetchPinned } from './web.js';

test('pages are readable also when a site sends them compressed, and may be left before their end', async (t) => {
  const page = '<p>hello from a compressed page</p>'.repeat(200);
  const packed = { '/gzip': ['gzip', gzipSync(page)], '/br': ['br', brotliCompressSync(page)], '/plain': ['', page] };
  const server = http.createServer((req, res) => {
    const [how, body] = packed[req.url] || ['gzip', 'this is not gzip'];
    if (how) res.setHeader('content-encoding', how);
    res.end(body);
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const get = (path) => fetchPinned(new URL(`http://site.example:${server.address().port}${path}`), { address: '127.0.0.1', family: 4 });
  for (const path of Object.keys(packed)) assert.equal(await (await get(path)).text(), page, path);
  await (await get('/gzip')).body.cancel();
  await assert.rejects(async () => (await get('/broken')).text());
});
