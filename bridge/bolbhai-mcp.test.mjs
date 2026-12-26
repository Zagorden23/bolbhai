import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const MCP = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bolbhai-mcp.mjs');

/** A tiny BolBhai stand-in plus the real MCP server over stdio, asked by JSON-RPC lines. */
async function ask(requests) {
  const seen = [];
  const server = createServer((req, res) => {
    const auth = req.headers.authorization || '';
    seen.push({ url: req.url, auth });
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/bridge/device-doctor') {
      if (auth !== 'Bridge bb_testtoken') {
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: 'unauthorized' }));
      }
      return res.end(JSON.stringify({ doctor: { online: true, version: '2.2.0' } }));
    }
    if (req.url === '/api/health') return res.end(JSON.stringify({ ok: true, database: 'connected' }));
    res.statusCode = 404;
    return res.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const child = spawn(process.execPath, [MCP], {
    env: { ...process.env, BOLBHAI_SERVER: `http://127.0.0.1:${port}`, BOLBHAI_BRIDGE_TOKEN: 'bb_testtoken' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  try {
    const lines = [];
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const parts = buffer.split('\n');
      buffer = parts.pop();
      for (const part of parts) if (part.trim()) lines.push(JSON.parse(part));
    });
    for (const request of requests) child.stdin.write(`${JSON.stringify(request)}\n`);
    const until = Date.now() + 10_000;
    while (lines.length < requests.filter((r) => r.id !== undefined).length && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return { lines, seen };
  } finally {
    child.kill();
    server.close();
  }
}

test('MCP answers initialize, lists read-only tools, and calls them with the bridge token', async () => {
  const { lines, seen } = await ask([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'bolbhai_doctor', arguments: {} } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'bolbhai_health', arguments: {} } },
    { jsonrpc: '2.0', id: 5, method: 'ping' },
  ]);
  assert.equal(lines.length, 5);
  const byId = Object.fromEntries(lines.map((l) => [l.id, l]));
  assert.equal(byId[1].result.serverInfo.name, 'bolbhai-bridge');
  assert.deepEqual(byId[2].result.tools.map((t) => t.name), ['bolbhai_doctor', 'bolbhai_health']);
  assert.match(byId[3].result.content[0].text, /"online": true/);
  assert.match(byId[4].result.content[0].text, /"database": "connected"/);
  assert.deepEqual(byId[5].result, {});
  if (seen.length) {
    assert.deepEqual(seen.map((s) => s.url), ['/api/bridge/device-doctor', '/api/health']);
    assert.equal(seen[0].auth, 'Bridge bb_testtoken');
  }
});

test('MCP reports an unknown tool as a tool error, not a crash', async () => {
  const { lines } = await ask([{ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'bolbhai_click', arguments: {} } }]);
  assert.equal(lines[0].result.isError, true);
  assert.match(lines[0].result.content[0].text, /Unknown tool "bolbhai_click"/);
});

test('MCP emits no response for JSON-RPC notifications across list methods', async () => {
  const { lines } = await ask([
    { jsonrpc: '2.0', method: 'tools/list' },
    { jsonrpc: '2.0', method: 'resources/list' },
    { jsonrpc: '2.0', method: 'prompts/list' },
    { jsonrpc: '2.0', id: 10, method: 'ping' },
  ]);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].id, 10);
});
