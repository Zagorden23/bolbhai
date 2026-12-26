import { api } from './api.js';
import { localTimezone } from './utils.js';

const FRESH_MS = 15 * 60 * 1000;
let cached = null;
let cachedAt = 0;

/** Returns the most recent browser GPS fix while fresh, or null. */
export function cachedLocation() {
  return cached && Date.now() - cachedAt < FRESH_MS ? cached : null;
}

export function clearCachedLocation() {
  cached = null;
  cachedAt = 0;
}

/**
 * Reads browser GPS via Geolocation API.
 * When `prompt` is false, silently checks permission state first so background calls never pop an unexpected prompt.
 */
export async function requestBrowserLocation({ prompt = false, timeoutMs = 6000 } = {}) {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return prompt ? { error: 'This browser does not support GPS location.' } : null;
  }
  const fresh = cachedLocation();
  if (fresh && !prompt) return fresh;
  if (!prompt) {
    if (!navigator.permissions?.query) return null;
    try {
      const perm = await navigator.permissions.query({ name: 'geolocation' });
      if (perm.state !== 'granted') return null;
    } catch {
      return null;
    }
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const timer = setTimeout(() => done(prompt ? { error: 'Location lookup timed out. Check your browser or OS location settings.' } : null), timeoutMs + 500);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        clearTimeout(timer);
        const loc = {
          lat: Math.round(pos.coords.latitude * 1e5) / 1e5,
          lon: Math.round(pos.coords.longitude * 1e5) / 1e5,
          accuracy: Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null,
          timezone: localTimezone(),
          source: 'gps',
          updatedAt: new Date().toISOString(),
        };
        cached = loc;
        cachedAt = Date.now();
        done(loc);
      },
      (err) => {
        clearTimeout(timer);
        if (!prompt) return done(null);
        const msg =
          err?.code === 1
            ? 'Location permission was blocked. Allow location access in the browser address bar and try again.'
            : err?.code === 3
              ? 'Location lookup timed out. Try again or enable Location Services on your device.'
              : 'Could not read your GPS location right now.';
        done({ error: msg });
      },
      { enableHighAccuracy: false, maximumAge: 5 * 60_000, timeout: timeoutMs },
    );
  });
}

/** Reads browser GPS and saves it to the user's account preferences (which also syncs to any running cloud computer). */
export async function syncBrowserLocation({ prompt = false } = {}) {
  const res = await requestBrowserLocation({ prompt });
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
