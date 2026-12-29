import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { pipeline, Readable } from 'node:stream';
import tls from 'node:tls';
import zlib from 'node:zlib';

const NATIVE_FETCH = globalThis.fetch;

// Reads public web pages and files, and nothing on this server or its network.

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF protocol / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function parseIPv6Groups(addr) {
  let s = addr;
  const lastColon = s.lastIndexOf(':');
  const tail = lastColon >= 0 ? s.slice(lastColon + 1) : '';
  if (tail.includes('.')) {
    if (!net.isIPv4(tail)) return null;
    const [a, b, c, d] = tail.split('.').map(Number);
    s = `${s.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const raw = halves.length === 1 ? left : [...left, ...Array(missing).fill('0'), ...right];
  if (raw.length !== 8) return null;
  const groups = raw.map((g) => Number.parseInt(g, 16));
  if (groups.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return groups;
}

function groupsToIPv4(hi, lo) {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateIp(ip) {
  const addr = String(ip || '').toLowerCase().split('%')[0];
  if (net.isIPv4(addr)) return isPrivateIPv4(addr);
  if (net.isIPv6(addr)) {
    const g = parseIPv6Groups(addr);
    if (!g) return true;
    const allZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
    // :: and ::1 (unspecified / loopback)
    if (allZeroPrefix && g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;
    // IPv4-compatible ::w.x.y.z (deprecated) & IPv4-mapped ::ffff:w.x.y.z
    if (allZeroPrefix && (g[5] === 0 || g[5] === 0xffff)) return isPrivateIPv4(groupsToIPv4(g[6], g[7]));
    // IPv4-translated ::ffff:0:w.x.y.z
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) return isPrivateIPv4(groupsToIPv4(g[6], g[7]));
    // NAT64 well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48
    if (g[0] === 0x0064 && g[1] === 0xff9b && ((g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) || g[2] === 1)) {
      return isPrivateIPv4(groupsToIPv4(g[6], g[7]));
    }
    // 6to4 2002::/16 (embeds IPv4 in g[1], g[2])
    if (g[0] === 0x2002) return isPrivateIPv4(groupsToIPv4(g[1], g[2]));
    // Discard-only 100::/64
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    // Teredo 2001:0000::/32, benchmarking 2001:0002::/48, documentation 2001:db8::/32
    if (g[0] === 0x2001 && (g[1] === 0x0000 || (g[1] === 0x0002 && g[2] === 0x0000) || g[1] === 0x0db8)) return true;
    // Unique local fc00::/7, link-local fe80::/10, deprecated site-local fec0::/10, multicast ff00::/8
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;
    if ((g[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

const finalError = (msg) => Object.assign(new Error(msg), { final: true });

export async function assertPublicUrl(urlObj) {
  if (!['http:', 'https:'].includes(urlObj.protocol)) throw finalError('Only http and https URLs are supported.');
  if (urlObj.username || urlObj.password) throw finalError('URLs with embedded credentials are not allowed.');
  const host = urlObj.hostname.toLowerCase().replace(/\.$/, '');
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (!bare || bare === 'localhost' || bare.endsWith('.localhost') || bare.endsWith('.local') || bare.endsWith('.internal')) {
    throw finalError('Local and private network addresses are blocked.');
  }
  const literalFamily = net.isIP(bare);
  if (literalFamily) {
    if (isPrivateIp(bare)) throw finalError('Local and private network addresses are blocked.');
    return { address: bare, family: literalFamily };
  }
  let records;
  try {
    records = await dns.lookup(bare, { all: true, verbatim: true });
  } catch {
    throw new Error(`Could not resolve host: ${bare}`);
  }
  if (!records.length) throw new Error(`Could not resolve host: ${bare}`);
  for (const rec of records) {
    if (isPrivateIp(rec.address)) throw finalError('Local and private network addresses are blocked.');
  }
  return { address: records[0].address, family: records[0].family || net.isIP(records[0].address) || 4 };
}

/**
 * Performs an HTTP(S) request pinned to a previously validated IP (preventing DNS-rebinding TOCTOU SSRF)
 * while preserving the original Host header and TLS SNI. When unit tests stub `globalThis.fetch`, delegates
 * to the stub so mocked tests keep working without real sockets.
 */
export async function fetchPinned(urlObj, pinned, init = {}) {
  if (globalThis.fetch !== NATIVE_FETCH) return globalThis.fetch(urlObj, init);
  const u = urlObj instanceof URL ? urlObj : new URL(String(urlObj));
  const isHttps = u.protocol === 'https:';
  const mod = isHttps ? https : http;
  const hostHeader = u.port ? `${u.hostname}:${u.port}` : u.hostname;
  const headers = {};
  if (init.headers) {
    if (init.headers instanceof Headers) init.headers.forEach((v, k) => { headers[k] = v; });
    else Object.assign(headers, init.headers);
  }
  const given = Object.keys(headers).map((k) => k.toLowerCase());
  if (!given.includes('host')) headers.Host = hostHeader;
  if (!given.includes('accept-encoding')) headers['Accept-Encoding'] = 'gzip, deflate, br';
  const body = init.body;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (isHttps ? 443 : 80),
        path: `${u.pathname}${u.search}`,
        method: init.method || 'GET',
        headers,
        servername: isHttps ? u.hostname.replace(/^\[|\]$/g, '') : undefined,
        lookup: (_h, opts, cb) => {
          if (typeof opts === 'function') return opts(null, pinned.address, pinned.family);
          if (opts?.all) return cb(null, [{ address: pinned.address, family: pinned.family }]);
          return cb(null, pinned.address, pinned.family);
        },
        signal: init.signal,
      },
      (res) => {
        const status = res.statusCode || 500;
        const respHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) for (const item of v) respHeaders.append(k, item);
          else if (v !== undefined) respHeaders.set(k, String(v));
        }
        const nullBody = [101, 204, 205, 304].includes(status);
        // Unlike fetch, this does not unpack by itself what a site sends compressed.
        const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
        const unpack = /gzip|deflate/.test(encoding) ? zlib.createUnzip() : encoding === 'br' ? zlib.createBrotliDecompress() : null;
        if (nullBody) res.resume();
        resolve(new Response(nullBody ? null : Readable.toWeb(unpack ? pipeline(res, unpack, () => {}) : res), { status, statusText: res.statusMessage || '', headers: respHeaders }));
      },
    );
    req.on('error', reject);
    if (body != null) {
      if (typeof body === 'string' || Buffer.isBuffer(body) || body instanceof Uint8Array) req.end(body);
      else if (typeof body.getReader === 'function') {
        (async () => {
          try {
            const reader = body.getReader();
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              req.write(Buffer.from(value));
            }
            req.end();
          } catch (err) {
            req.destroy(err);
          }
        })();
      } else req.end(String(body));
    } else {
      req.end();
    }
  });
}

export function combineSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout]);
  return timeout;
}

export async function readBytes(res, maxBytes) {
  const len = Number(res.headers.get('content-length') || 0);
  if (len && len > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Page is too large (${Math.round(len / 1024)} KB).`);
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('Page is too large to read.');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export const readLimited = async (res, maxBytes) => (await readBytes(res, maxBytes)).toString('utf8');

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 BolBhai/1.0';

const reached = new Map(); // name of a site -> the name under which it answers

async function siteAnswers(host) {
  const pinned = await assertPublicUrl(new URL(`https://${host}`));
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: pinned.address, servername: host, port: 443, timeout: 2500, rejectUnauthorized: false }, () => {
      const wrongName = tls.checkServerIdentity(host, socket.getPeerCertificate());
      socket.destroy();
      if (wrongName) reject(wrongName);
      else resolve(host);
    });
    socket.on('timeout', () => socket.destroy(new Error('timeout')));
    socket.on('error', reject);
  });
}

const exists = (host) => dns.lookup(host).then(() => true, () => false);

/**
 * People and searches leave out "www.", but isro.gov.in, irctc.co.in and many other sites answer only with it, and a few,
 * such as nta.gov.in, only without it. So this tries both and keeps what opens. Anything else comes back as it is.
 */
export async function workingUrl(url) {
  if (!/^https:\/\/(?!www\.)/i.test(url)) return url; // the name of an app, or an address with "www."
  let u;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const host = u.hostname;
  let name = reached.get(host);
  if (!name) {
    const plain = siteAnswers(host).catch(() => '');
    const www = siteAnswers(`www.${host}`).catch(() => '');
    name = (await Promise.race([plain, new Promise((r) => setTimeout(r, 900, ''))])) || (await www) || (await plain);
    // Some sites answer only inside their own country. Then the name that exists at all is the right one.
    if (!name && !(await exists(host)) && (await exists(`www.${host}`))) name = `www.${host}`;
    if (!name) return url;
    if (reached.size > 1000) reached.clear();
    reached.set(host, name);
  }
  if (name === host) return url;
  u.hostname = name;
  return u.toString();
}

/** Reads a public address, and when nothing is there, the same one with "www.". */
export async function safeFetch(url, options) {
  try {
    return await fetchPublic(url, options);
  } catch (err) {
    const other = /^Could not (resolve|reach)/.test(err.message) ? await workingUrl(url) : url;
    if (other === url) throw err;
    return fetchPublic(other, options);
  }
}

async function fetchPublic(url, { signal, timeoutMs = 16000, headers = {}, maxRedirects = 3 } = {}) {
  let current;
  try {
    current = new URL(url);
  } catch {
    throw finalError('That does not look like a valid URL.');
  }
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const pinned = await assertPublicUrl(current);
    let res;
    try {
      res = await fetchPinned(current, pinned, {
        method: 'GET',
        redirect: 'manual',
        signal: combineSignal(signal, timeoutMs),
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,application/json,text/plain,application/xml;q=0.9,*/*;q=0.5',
          'Accept-Language': 'en-US,en;q=0.9',
          ...headers,
        },
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw new Error('The website took too long to respond.');
      throw new Error('Could not reach that website.');
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) return { res, finalUrl: current };
      await res.body?.cancel().catch(() => {});
      if (hop === maxRedirects) throw new Error('Too many redirects.');
      current = new URL(loc, current);
      continue;
    }
    return { res, finalUrl: current };
  }
  throw new Error('Too many redirects.');
}

export function cleanUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|mc_|ref_|ref$|:~:)/i.test(key)) u.searchParams.delete(key);
    }
    return u.toString();
  } catch {
    return String(raw || '').trim();
  }
}

export function domainOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
