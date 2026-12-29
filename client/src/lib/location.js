import { api } from './api.js';
import { localTimezone } from './utils.js';

const FRESH_MS = 10 * 60 * 1000;
const MAX_GPS_ACCURACY_M = 15_000;
const GRANTED_KEY = 'bb:geo_granted';
let cached = null;
let cachedAt = 0;

function readGrantedFlag() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(GRANTED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeGrantedFlag(on) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (on) localStorage.setItem(GRANTED_KEY, '1');
    else localStorage.removeItem(GRANTED_KEY);
  } catch {
    /* ignore private-mode storage errors */
  }
}

/** Returns the most recent browser GPS fix while fresh, or null. */
export function cachedLocation() {
  return cached && Date.now() - cachedAt < FRESH_MS ? cached : null;
}

export function clearCachedLocation() {
  cached = null;
  cachedAt = 0;
  writeGrantedFlag(false);
}

function getPosOnce(opts, hardTimeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const timer = setTimeout(() => done({ err: { code: 3 } }), hardTimeoutMs + 400);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        clearTimeout(timer);
        done({ pos });
      },
      (err) => {
        clearTimeout(timer);
        done({ err });
      },
      opts,
    );
  });
}

function toLoc(pos) {
  return {
    lat: Math.round(pos.coords.latitude * 1e5) / 1e5,
    lon: Math.round(pos.coords.longitude * 1e5) / 1e5,
    accuracy: Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null,
    timezone: localTimezone(),
    source: 'gps',
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Reads accurate browser/iPhone GPS via Geolocation API.
 * - Fixes iOS Safari / WKWebView where `navigator.permissions.query({ name: 'geolocation' })` is unsupported or reports
 *   `'prompt'` even after the user already granted location access (uses `bb:geo_granted` + `allowPromptOnGesture`).
 * - Uses 2-stage GPS acquisition: tries `enableHighAccuracy: true` first so iPhones return true GPS (~10-50m) instead
 *   of coarse cell-tower drift, falling back cleanly to standard accuracy on timeout.
 */
export async function requestBrowserLocation({ prompt = false, forceRefresh = false, timeoutMs = 6000 } = {}) {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return prompt ? { error: 'This browser does not support GPS location.' } : null;
  }
  const fresh = cachedLocation();
  if (fresh && !prompt && !forceRefresh) return fresh;

  if (!prompt) {
    const ua = navigator.userAgent || '';
    const isIOS = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1);
    const previouslyGranted = readGrantedFlag();
    let state = '';
    if (navigator.permissions?.query) {
      try {
        const perm = await navigator.permissions.query({ name: 'geolocation' });
        state = perm?.state || '';
      } catch {
        state = '';
      }
    }
    if (state === 'denied') {
      writeGrantedFlag(false);
      return null;
    }
    // Never pop an unasked prompt on desktop unless granted; on iOS/iPadOS or browsers without Permissions API, honor prior grant.
    if (state !== 'granted' && !((isIOS || state === '') && previouslyGranted)) return null;
  }

  // Stage 1: high-accuracy GPS (prevents iPhone/mobile cell-tower city errors).
  const hiTimeout = Math.min(timeoutMs, 4500);
  let res = await getPosOnce({ enableHighAccuracy: true, maximumAge: forceRefresh ? 15_000 : 60_000, timeout: hiTimeout }, hiTimeout);

  // Stage 2: fallback to standard accuracy only on timeout / unavailable (never after explicit denial).
  if (!res.pos && res.err?.code !== 1) {
    const loTimeout = Math.min(timeoutMs, 3500);
    res = await getPosOnce({ enableHighAccuracy: false, maximumAge: 3 * 60_000, timeout: loTimeout }, loTimeout);
  }

  if (res.pos) {
    const loc = toLoc(res.pos);
    writeGrantedFlag(true);
    // Do not replace a fresh accurate fix with a wildly coarse cell/IP fallback (> 15 km).
    if (fresh && fresh.accuracy != null && fresh.accuracy <= 2000 && loc.accuracy != null && loc.accuracy > MAX_GPS_ACCURACY_M) {
      return fresh;
    }
    // Desktop/laptop browsers without GPS often fall back to ISP IP geolocation (±25-100 km off, often another district).
    if (loc.accuracy != null && loc.accuracy > MAX_GPS_ACCURACY_M) {
      if (!prompt) return fresh || null;
      const km = Math.round(loc.accuracy / 1000);
      return {
        rough: true,
        error: `This device could only guess where it is (±${km} km), so BolBhai does not use that. On a computer, turn on Wi-Fi (no need to connect) and try again. On a phone, allow the precise location. Or pin your town in Settings.`,
      };
    }
    cached = loc;
    cachedAt = Date.now();
    return loc;
  }

  if (res.err?.code === 1) writeGrantedFlag(false);
  if (!prompt) return fresh || null;
  const msg =
    res.err?.code === 1
      ? 'Location permission was blocked. Allow location access in your browser/iPhone Settings and try again.'
      : res.err?.code === 3
        ? 'Location lookup timed out. Make sure Location Services are enabled on your device and try again.'
        : 'Could not read your GPS location right now.';
  return { error: msg };
}

/**
 * Reads browser GPS and saves it to the user's account preferences (which also syncs to any running cloud computer).
 * saved: the location of the account. A rough guess never replaces it, and is no error then (kept).
 */
export async function syncBrowserLocation({ prompt = false, forceRefresh = false, saved: before = null } = {}) {
  const res = await requestBrowserLocation({ prompt, forceRefresh });
  if (res?.rough && before?.label) return { ...res, kept: true, error: `Your location stays ${before.label}. This device could only make a rough guess.` };
  if (!res || res.error) return res || null;
  try {
    const saved = await api.patch('/account/prefs', { locationAccess: true, location: res });
    const loc = saved?.user?.prefs?.location || res;
    cached = loc;
    cachedAt = Date.now();
    return { location: loc, user: saved?.user };
  } catch (err) {
    return prompt ? { error: err?.message || 'Could not save location.' } : { location: res };
  }
}

/** Pins a manual town/city (e.g. "Hasnabad, North 24 Parganas") on the user's account and syncs it to the Cloud Computer. */
export async function setManualLocation(place) {
  const query = String(place || '').trim();
  if (query.length < 2) return { error: 'Enter a town or city name (for example: Hasnabad, North 24 Parganas).' };
  try {
    const saved = await api.patch('/account/prefs', {
      locationAccess: true,
      locationQuery: query,
      timezone: localTimezone(),
    });
    const loc = saved?.user?.prefs?.location || null;
    if (loc) {
      cached = loc;
      cachedAt = Date.now();
    }
    return { location: loc, user: saved?.user };
  } catch (err) {
    return { error: err?.message || 'Could not find that town or city.' };
  }
}
