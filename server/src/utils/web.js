import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';

// Reads public web pages and files, and nothing on this server or its network.

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  if ((a === 198 && b === 51) || (a === 203 && b === 0)) return true;
  return false;
}

function isPrivateIp(ip) {
  const addr = String(ip || '').toLowerCase().split('%')[0];
  if (net.isIPv4(addr)) return isPrivateIPv4(addr);
  if (net.isIPv6(addr)) {
    if (addr === '::' || addr === '::1') return true;
    if (addr.startsWith('fc') || addr.startsWith('fd') || addr.startsWith('fe8') || addr.startsWith('fe9') || addr.startsWith('fea') || addr.startsWith('feb')) return true;
    if (addr.startsWith('ff')) return true;
    const mapped = addr.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIPv4(mapped[1]);
    return false;
  }
  return true;
}

export async function assertPublicUrl(urlObj) {
  if (!['http:', 'https:'].includes(urlObj.protocol)) throw new Error('Only http and https URLs are supported.');
  if (urlObj.username || urlObj.password) throw new Error('URLs with embedded credentials are not allowed.');
  const host = urlObj.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local and private network addresses are blocked.');
  }
  let records;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`Could not resolve host: ${host}`);
  }
  if (!records.length) throw new Error(`Could not resolve host: ${host}`);
  for (const rec of records) {
    if (isPrivateIp(rec.address)) throw new Error('Local and private network addresses are blocked.');
  }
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
  await assertPublicUrl(new URL(`https://${host}`));
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, servername: host, port: 443, timeout: 2500, rejectUnauthorized: false }, () => {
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
  const u = new URL(url);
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
    throw new Error('That does not look like a valid URL.');
  }
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    await assertPublicUrl(current);
    let res;
    try {
      res = await fetch(current, {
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
