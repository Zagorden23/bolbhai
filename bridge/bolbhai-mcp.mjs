#!/usr/bin/env node
// BolBhai computer controls for other AI agents, over MCP (stdio).
//   BOLBHAI_SERVER=https://your-bolbhai-host BOLBHAI_BRIDGE_TOKEN=<pairing token> node bolbhai-mcp.mjs
//
// Read-only on purpose for now: status and readiness only, with the same pairing token the bridge
// uses. Anything that would move a mouse or type stays out until it goes through the same approval
// gate as Karjak Live (server/src/services/safetyGate.js); an agent must never get a silent path
// around the user's yes. Zero dependencies, Node 18 or newer.
import readline from 'node:readline';

const SERVER = String(process.env.BOLBHAI_SERVER || '').replace(/\/+$/, '');
const TOKEN = String(process.env.BOLBHAI_BRIDGE_TOKEN || process.env.BOLBHAI_TOKEN || '');
const PROTOCOL = '2024-11-05';
const TIMEOUT_MS = 15_000;

const TOOLS = [
  {
    name: 'bolbhai_doctor',
    description:
      'Readiness of the paired BolBhai computer: online or not, bridge version and whether it is outdated, what it can do (live steps, drawing marks, place-check, files, local AI programs), and the last time it was seen. No secrets, no screen content.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'bolbhai_health',
    description: 'The BolBhai server health answer: database state, version and time.',
    inputSchema: { type: 'object', properties: {} },
  },
];

async function getJson(path, withToken) {
  if (!SERVER) throw new Error('BOLBHAI_SERVER is not set. Point it at the BolBhai host, for example https://bolbhai-app.onrender.com.');
  const headers = withToken ? { Authorization: `Bridge ${TOKEN}` } : {};
  if (withToken && !TOKEN) throw new Error('BOLBHAI_BRIDGE_TOKEN is not set. Use the pairing token from Karjak Live → My Computer → Connect a device.');
  const res = await fetch(`${SERVER}${path}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  if (!res.ok) throw new Error(`BolBhai answered ${res.status} for ${path}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
  return JSON.parse(text);
}

const asText = (value) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
const asError = (err) => ({ content: [{ type: 'text', text: String(err?.message || err) }], isError: true });

async function callTool(name) {
  try {
    if (name === 'bolbhai_doctor') return asText(await getJson('/api/bridge/device-doctor', true));
    if (name === 'bolbhai_health') return asText(await getJson('/api/health', false));
    return asError(new Error(`Unknown tool "${name}". Available: ${TOOLS.map((t) => t.name).join(', ')}.`));
  } catch (err) {
    return asError(err);
  }
}

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function fail(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })}\n`);
}

async function handle(message) {
  if (!message || typeof message !== 'object' || typeof message.method !== 'string') {
    if (message && typeof message === 'object' && message.id !== undefined && message.id !== null) {
      fail(message.id, -32600, 'Invalid Request: expected JSON-RPC object with method.');
    }
    return;
  }
  const { id, method, params } = message;
  const notify = id === undefined || id === null;
  try {
    switch (method) {
      case 'initialize':
        if (!notify) reply(id, { protocolVersion: params?.protocolVersion || PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'bolbhai-bridge', version: '1.0.0' } });
        return;
      case 'ping':
        if (!notify) reply(id, {});
        return;
      case 'tools/list':
        if (!notify) reply(id, { tools: TOOLS });
        return;
      case 'tools/call': {
        const out = await callTool(String(params?.name || ''));
        if (!notify) reply(id, out);
        return;
      }
      case 'resources/list':
        if (!notify) reply(id, { resources: [] });
        return;
      case 'prompts/list':
        if (!notify) reply(id, { prompts: [] });
        return;
      default:
        if (!notify) fail(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (!notify) fail(id, -32603, String(err?.message || err));
  }
}

const lines = readline.createInterface({ input: process.stdin, terminal: false });
let queue = Promise.resolve(); // one request at a time, so answers come back in the order asked
lines.on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    fail(null, -32700, 'Parse error: expected one JSON-RPC object per line.');
    return;
  }
  queue = queue.then(() => handle(message)).catch((err) => console.error(`bolbhai-mcp: ${err?.message || err}`));
});
