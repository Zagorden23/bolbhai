import { DateTime } from 'luxon';
import { User } from '../models/User.js';
import { normalizeTimezone } from '../utils/scheduleUtils.js';
import { cleanString } from '../utils/validate.js';

const GEO_CACHE_MS = 6 * 60 * 60 * 1000;
const WEATHER_CACHE_MS = 10 * 60 * 1000;
const geoCache = new Map();
const weatherCache = new Map();

const WMO_CODES = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  56: 'Light freezing drizzle',
  57: 'Dense freezing drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  66: 'Light freezing rain',
  67: 'Heavy freezing rain',
  71: 'Slight snow',
  73: 'Moderate snow',
  75: 'Heavy snow',
  77: 'Snow grains',
  80: 'Slight rain showers',
  81: 'Moderate rain showers',
  82: 'Violent rain showers',
  85: 'Slight snow showers',
  86: 'Heavy snow showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with slight hail',
  99: 'Thunderstorm with heavy hail',
};

export const wmoDescription = (code) => WMO_CODES[Number(code)] || 'Mixed conditions';

const strictNum = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN);

/** Validates and sanitizes a GPS/device/manual location object; returns null if invalid. */
export function normalizeLocation(raw, fallbackTz = '') {
  if (!raw || typeof raw !== 'object') return null;
  const lat = strictNum(raw.lat ?? raw.latitude);
  const lon = strictNum(raw.lon ?? raw.lng ?? raw.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const accuracyRaw = strictNum(raw.accuracy);
  const accuracy = Number.isFinite(accuracyRaw) && accuracyRaw >= 0 ? Math.min(500_000, Math.round(accuracyRaw)) : null;
  const source = ['gps', 'device', 'manual'].includes(raw.source) ? raw.source : 'gps';
  const label = cleanString(raw.label || '', 120);
  const timezone = raw.timezone ? normalizeTimezone(raw.timezone) : fallbackTz ? normalizeTimezone(fallbackTz) : '';
  const updatedAt = raw.updatedAt ? new Date(raw.updatedAt) : new Date();
  return {
    lat: Math.round(lat * 1e5) / 1e5,
    lon: Math.round(lon * 1e5) / 1e5,
    accuracy,
    label,
    timezone,
    source,
    updatedAt: Number.isNaN(updatedAt.getTime()) ? new Date().toISOString() : updatedAt.toISOString(),
  };
}

function readCache(map, key, ttlMs) {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ttlMs) {
    map.delete(key);
    return null;
  }
  return hit.value;
}

function writeCache(map, key, value, maxSize = 200) {
  if (map.size >= maxSize) map.delete(map.keys().next().value);
  map.set(key, { at: Date.now(), value });
}

/** Keyless reverse-geocoding of GPS coordinates into "City, Region, Country" (cached 6h). */
export async function reverseGeocode(lat, lon, { signal } = {}) {
  const key = `${Number(lat).toFixed(2)},${Number(lon).toFixed(2)}`;
  const cached = readCache(geoCache, key, GEO_CACHE_MS);
  if (cached !== null) return cached;
  try {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&localityLanguage=en`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000),
    });
    if (!res.ok) return '';
    const data = await res.json();
    const parts = [data.city || data.locality, data.principalSubdivision, data.countryName]
      .map((p) => cleanString(p || '', 40))
      .filter((p, i, arr) => p && arr.indexOf(p) === i);
    const label = parts.join(', ').slice(0, 120);
    writeCache(geoCache, key, label);
    return label;
  } catch {
    return '';
  }
}

/** Keyless city/place lookup via Open-Meteo Geocoding API. */
export async function geocodePlace(place, { signal } = {}) {
  const query = cleanString(place || '', 100);
  if (!query) return null;
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=1&language=en&format=json`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Geocoding failed (HTTP ${res.status}).`);
  const data = await res.json();
  const top = data?.results?.[0];
  if (!top || !Number.isFinite(top.latitude) || !Number.isFinite(top.longitude)) return null;
  const parts = [top.name, top.admin1, top.country].filter((p, i, arr) => p && arr.indexOf(p) === i);
  return {
    lat: Math.round(top.latitude * 1e5) / 1e5,
    lon: Math.round(top.longitude * 1e5) / 1e5,
    label: parts.join(', ').slice(0, 120),
    timezone: top.timezone ? normalizeTimezone(top.timezone) : '',
  };
}

/** Keyless current conditions + multi-day forecast via Open-Meteo (cached 10m). */
export async function fetchWeather({ lat, lon, label = '', timezone = '', days = 3, signal } = {}) {
  const nDays = Math.max(1, Math.min(7, Math.round(Number(days) || 3)));
  const tzKey = timezone || 'auto';
  const cacheKey = `${Number(lat).toFixed(2)},${Number(lon).toFixed(2)}:${nDays}:${tzKey}`;
  const cached = readCache(weatherCache, cacheKey, WEATHER_CACHE_MS);
  const resolvedLabel = label || (await reverseGeocode(lat, lon, { signal }));
  if (cached) {
    const zone = normalizeTimezone(cached.timezone || timezone || 'UTC');
    const now = DateTime.now().setZone(zone);
    return {
      ...cached,
      location: resolvedLabel || cached.location,
      localTime: now.toFormat('cccc, d LLLL yyyy, h:mm a'),
      timezone: zone,
    };
  }

  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,is_day',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
    timezone: timezone || 'auto',
    forecast_days: String(nDays),
  });
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, {
    headers: { Accept: 'application/json' },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(9000)]) : AbortSignal.timeout(9000),
  });
  if (!res.ok) throw new Error(`Weather service returned HTTP ${res.status}.`);
  const data = await res.json();
  const zone = normalizeTimezone(data.timezone || timezone || 'UTC');
  const now = DateTime.now().setZone(zone);
  const cur = data.current || {};
  const daily = data.daily || {};
  const dates = Array.isArray(daily.time) ? daily.time : [];
  const forecast = dates.slice(0, nDays).map((date, i) => ({
    date,
    day: DateTime.fromISO(date, { zone }).toFormat('ccc, d LLL'),
    condition: wmoDescription(daily.weather_code?.[i]),
    minC: daily.temperature_2m_min?.[i] ?? null,
    maxC: daily.temperature_2m_max?.[i] ?? null,
    rainChancePct: daily.precipitation_probability_max?.[i] ?? null,
    sunrise: typeof daily.sunrise?.[i] === 'string' ? daily.sunrise[i].slice(11, 16) : '',
    sunset: typeof daily.sunset?.[i] === 'string' ? daily.sunset[i].slice(11, 16) : '',
  }));

  const out = {
    location: resolvedLabel || `${Number(lat).toFixed(3)}, ${Number(lon).toFixed(3)}`,
    coordinates: { lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4 },
    timezone: zone,
    localTime: now.toFormat('cccc, d LLLL yyyy, h:mm a'),
    current: {
      tempC: cur.temperature_2m ?? null,
      feelsLikeC: cur.apparent_temperature ?? null,
      humidityPct: cur.relative_humidity_2m ?? null,
      windKmh: cur.wind_speed_10m ?? null,
      precipitationMm: cur.precipitation ?? 0,
      condition: wmoDescription(cur.weather_code),
      isDay: cur.is_day !== 0,
    },
    forecast,
    source: 'Open-Meteo',
  };
  writeCache(weatherCache, cacheKey, out);
  return out;
}

/** Resolves the freshest permitted location across live request GPS, saved user prefs, and online device bridges. */
export function effectiveLocation(user, requestLocation = null, devices = []) {
  if (user?.prefs?.locationAccess === false) return null;
  const reqLoc = normalizeLocation(requestLocation);
  const savedLoc = normalizeLocation(user?.prefs?.location);
  const deviceLoc = (Array.isArray(devices) ? devices : [])
    .filter((d) => d?.online && d?.location)
    .map((d) => normalizeLocation({ ...d.location, source: 'device' }))
    .find(Boolean);
  if (reqLoc) {
    if (!reqLoc.label && savedLoc?.label && Math.hypot(reqLoc.lat - savedLoc.lat, reqLoc.lon - savedLoc.lon) < 0.02) {
      return { ...reqLoc, label: savedLoc.label };
    }
    return reqLoc;
  }
  return savedLoc || deviceLoc || null;
}

/** Persists a fresh GPS/device fix onto user.prefs.location (when locationAccess is on) so all surfaces share it. */
export async function rememberLocation(user, rawLocation, fallbackTz = '') {
  if (!user?._id || user.prefs?.locationAccess === false) return null;
  const loc = normalizeLocation(rawLocation, fallbackTz);
  if (!loc) return null;
  const prev = normalizeLocation(user.prefs?.location);
  const sameSpot = prev && Math.hypot(loc.lat - prev.lat, loc.lon - prev.lon) < 0.015;
  if (!loc.label) {
    loc.label = sameSpot && prev.label ? prev.label : await reverseGeocode(loc.lat, loc.lon);
  }
  if (!user.prefs) user.prefs = {};
  user.prefs.location = loc;
  User.updateOne({ _id: user._id }, { $set: { 'prefs.location': loc } }).catch(() => {});
  return loc;
}

/** Formats location + exact local time instructions for both Voice and Chat/Agent system prompts. */
export function describeLocationContext({ location, timezone, now, locationAccess = true }) {
  const timeStr = `${now.toFormat('cccc, d LLLL yyyy, h:mm a')} (${now.zoneName}; ${timezone})`;
  if (locationAccess === false) {
    return `Current local time: ${timeStr}. Location sharing is turned off in the user's Settings; ask for a city when they want local weather, or mention they can turn Location access on in Settings.`;
  }
  if (location) {
    const place = location.label ? `${location.label} (${location.lat.toFixed(3)}, ${location.lon.toFixed(3)})` : `${location.lat.toFixed(3)}, ${location.lon.toFixed(3)}`;
    return `Current local time: ${timeStr}. User's live location (shared via ${location.source}): ${place}. You HAVE their location and local time — never say you cannot access their location; call \`get_weather\` directly for their current weather or forecast without asking for their city.`;
  }
  return `Current local time: ${timeStr}. Location access is enabled, waiting for a browser/device GPS fix. If the user asks for local weather right now, call \`get_weather\` (or ask them to click the Location/GPS button in Karjak Live or Settings to share their browser GPS).`;
}

export function _clearLocationCaches() {
  geoCache.clear();
  weatherCache.clear();
}
