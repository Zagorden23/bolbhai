// One readiness snapshot for Karjak: is the database there, are the keys set (names only, never
// values), which computers are connected on which bridge version, and what each one can do.
// Everything here is assembled from status the server already keeps; nothing is probed by running
// anything on a user's computer, and no secret, token or screen content is included.

/** True when semver `current` is strictly older than `expected` (missing version counts as older). */
export function isVersionOlder(current, expected) {
  if (!expected) return false;
  if (!current) return true;
  const parse = (v) => String(v).split('.').map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(current);
  const b = parse(expected);
  for (let i = 0; i < Math.max(a.length, b.length, 3); i += 1) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff !== 0) return diff < 0;
  }
  return false;
}

/** One computer as the doctor sees it, from its device row and its live bridge status. */
export function deviceDoctor({ id = '', name = '', online = false, info = null, bridgeVersion = null, lastSeen = null, platform = '', screen = '' } = {}) {
  return {
    id: String(id),
    name: String(name || ''),
    online: Boolean(online),
    platform: info?.platform || platform || '',
    screen: info?.screen || screen || '',
    version: info?.version || '',
    outdated: Boolean(online && info && bridgeVersion && isVersionOlder(info.version, bridgeVersion)),
    lastSeen: lastSeen || null,
    capabilities: info
      ? {
          agents: Boolean(info.agents),
          files: Boolean(info.files),
          steady: Boolean(info.steady),
          live: Boolean(info.live),
          marks: Boolean(info.marks),
          stillguard: Boolean(info.stillguard),
          settings: Array.isArray(info.settings) ? info.settings : [],
          monitors: Math.max(1, Number(info.monitors) || 1),
        }
      : null,
    // staleGuard: 'place-check' = a first click at a changed place is held back on the device itself.
    staleGuard: info?.stillguard ? 'place-check' : 'none',
  };
}

function engineSummary(engines) {
  if (!Array.isArray(engines)) return null; // not known yet
  return engines.map((e) => ({
    id: String(e?.id || ''),
    name: String(e?.name || ''),
    models: Array.isArray(e?.models) ? e.models.length : 0,
    ...(e?.error ? { error: String(e.error).slice(0, 200) } : {}),
  }));
}

/** The whole snapshot. Inputs are plain values, so the route only gathers them. */
export function buildDoctor({
  now = new Date(),
  version = '',
  database = 'unknown',
  keys = {},
  mode = 'physical',
  cloudAvailable = false,
  devices = [],
  activeDeviceId = '',
  engines = null,
} = {}) {
  const list = (Array.isArray(devices) ? devices : []).map((d) => deviceDoctor({ ...d, bridgeVersion: d?.bridgeVersion ?? version }));
  const checks = [];
  if (database !== 'connected') checks.push('The database is not connected, so chats, approvals and device tokens cannot be kept.');
  if (!keys.gemini) checks.push('GEMINI_API_KEY is not set on the server, so the live voice and the main models have no key of their own. Users can still add their own key in Settings.');
  if (list.length && !list.some((d) => d.online)) checks.push('No computer is connected right now. Open Karjak Live → My Computer and press Connect again next to it.');
  for (const d of list) {
    if (d.outdated) checks.push(`"${d.name || 'A computer'}" runs bridge ${d.version || 'an older version'}; the newest is ${version || 'unknown'}. Run the connect command there again to update it.`);
    if (d.online && d.staleGuard === 'none') checks.push(`"${d.name || 'A computer'}" (${d.platform || 'unknown system'}) has no place-check, so a first click at a changed place is not held back on the device. Windows, Linux and Android bridges have it.`);
  }
  return {
    generatedAt: now instanceof Date ? now.toISOString() : String(now),
    server: { version: String(version || ''), database: String(database), time: now instanceof Date ? now.toISOString() : String(now) },
    keys: { gemini: Boolean(keys.gemini), openrouter: Boolean(keys.openrouter), kilo: Boolean(keys.kilo), mail: Boolean(keys.mail) },
    mode: String(mode || 'physical'),
    cloud: { available: Boolean(cloudAvailable) },
    devices: list,
    activeDeviceId: String(activeDeviceId || ''),
    engines: engineSummary(engines),
    checks,
  };
}
