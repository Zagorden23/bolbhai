import { DateTime } from 'luxon';
import { aqiCategory, compassDirection, lookupLocalPlace, uvCategory } from '../data/geoWeatherDataset.js';
import { User } from '../models/User.js';
import { normalizeTimezone } from '../utils/scheduleUtils.js';
import { cleanString } from '../utils/validate.js';

const GEO_CACHE_MS = 6 * 60 * 60 * 1000;
const WEATHER_CACHE_MS = 10 * 60 * 1000;
const geoCache = new Map();
const weatherCache = new Map();

const GEO_UA = 'BolBhai/1.0 (https://bolbhai-app.onrender.com)';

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

const MET_SYMBOLS = {
  clearsky: 'Clear sky',
  fair: 'Mainly clear',
  partlycloudy: 'Partly cloudy',
  cloudy: 'Overcast',
  fog: 'Fog',
  lightrain: 'Slight rain',
  rain: 'Moderate rain',
  heavyrain: 'Heavy rain',
  lightrainshowers: 'Slight rain showers',
  rainshowers: 'Moderate rain showers',
  heavyrainshowers: 'Violent rain showers',
  lightsleet: 'Light sleet',
  sleet: 'Sleet',
  lightsnow: 'Slight snow',
  snow: 'Moderate snow',
  heavysnow: 'Heavy snow',
  rainandthunder: 'Thunderstorm',
  heavyrainandthunder: 'Heavy thunderstorm',
  lightrainshowersandthunder: 'Thunderstorm showers',
};

export const wmoDescription = (code) => WMO_CODES[Number(code)] || 'Mixed conditions';

const metSymbolText = (symbolCode) => {
  const base = String(symbolCode || '').replace(/_(day|night|polartwilight)$/, '');
  return MET_SYMBOLS[base] || base.replace(/([a-z])([A-Z])/g, '$1 $2') || 'Mixed conditions';
};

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

function fetchTimeout(signal, ms) {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
}

/** Formats OpenStreetMap Nominatim address object cleanly into "Locality/City, State, Country". */
function formatNominatimAddress(addr) {
  if (!addr || typeof addr !== 'object') return '';
  const local = addr.suburb || addr.neighbourhood || addr.quarter || addr.town || addr.village || addr.municipality || '';
  const city = addr.city || addr.town || addr.municipality || addr.state_district || addr.county || '';
  const state = addr.state || addr.region || '';
  const country = addr.country || '';
  const parts = [local, city, state, country]
    .map((p) => cleanString(p || '', 45))
    .filter((p, i, arr) => p && !arr.slice(0, i).some((prev) => prev.toLowerCase() === p.toLowerCase()));
  return parts.slice(0, 4).join(', ').slice(0, 120);
}

async function reverseBigDataCloud(lat, lon, signal) {
  const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&localityLanguage=en`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: fetchTimeout(signal, 4500),
  });
  if (!res.ok) return '';
  const data = await res.json();
  const locality = cleanString(data.locality || '', 40);
  const city = cleanString(data.city || '', 40);
  const parts = [locality && locality.toLowerCase() !== city.toLowerCase() ? locality : '', city, data.principalSubdivision, data.countryName]
    .map((p) => cleanString(p || '', 40))
    .filter((p, i, arr) => p && !arr.slice(0, i).some((prev) => prev.toLowerCase() === p.toLowerCase()));
  return parts.join(', ').slice(0, 120);
}

async function reverseNominatim(lat, lon, signal) {
  const url = `https://nominatim.openstreetmap.org/reverse?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&format=jsonv2&zoom=14&addressdetails=1&accept-language=en`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': GEO_UA },
    signal: fetchTimeout(signal, 5000),
  });
  if (!res.ok) return '';
  const data = await res.json();
  return formatNominatimAddress(data?.address) || cleanString(data?.display_name || '', 120);
}

/**
 * High-accuracy keyless reverse-geocoding of GPS coordinates (cached 6h at ~550m precision).
 * Queries OpenStreetMap Nominatim (far better town/suburb accuracy in India & worldwide) + BigDataCloud in parallel;
 * prefers Nominatim's granular locality/city/state/country, falling back cleanly to BigDataCloud. Never caches empty strings.
 */
export async function reverseGeocode(lat, lon, { signal } = {}) {
  const key = `${(Math.round(Number(lat) * 200) / 200).toFixed(3)},${(Math.round(Number(lon) * 200) / 200).toFixed(3)}`;
  const cached = readCache(geoCache, key, GEO_CACHE_MS);
  if (cached) return cached;
  const [nom, bdc] = await Promise.allSettled([reverseNominatim(lat, lon, signal), reverseBigDataCloud(lat, lon, signal)]);
  const nomLabel = nom.status === 'fulfilled' ? nom.value : '';
  const bdcLabel = bdc.status === 'fulfilled' ? bdc.value : '';
  const label = nomLabel || bdcLabel || '';
  if (label) writeCache(geoCache, key, label);
  return label;
}

async function openMeteoGeocode(query, { qualifier = '', preferredCountry = '', signal } = {}) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=6&language=en&format=json`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: fetchTimeout(signal, 6000),
  });
  if (!res.ok) return null;
  const data = await res.json();
  const list = Array.isArray(data?.results) ? data.results.filter((r) => Number.isFinite(r?.latitude) && Number.isFinite(r?.longitude)) : [];
  if (!list.length) return null;
  const qualWords = qualifier
    .toLowerCase()
    .split(/[\s,]+/)
    .filter((w) => w.length > 1);
  const scored = list.map((r, i) => {
    const hay = `${r.name || ''} ${r.admin1 || ''} ${r.admin2 || ''} ${r.country || ''} ${r.country_code || ''}`.toLowerCase();
    let score = Math.log10(Math.max(100, Number(r.population) || 1000)) - i * 0.25;
    if (qualWords.length) {
      const hits = qualWords.filter((w) => hay.includes(w)).length;
      score += (hits / qualWords.length) * 12;
    } else if (preferredCountry && String(r.country_code || '').toUpperCase() === preferredCountry) {
      score += 2.5;
    }
    return { r, score };
  });
  scored.sort((a, b) => b.score - a.score);
  const top = scored[0].r;
  const parts = [top.name, top.admin1, top.country].filter((p, i, arr) => p && arr.indexOf(p) === i);
  return {
    lat: Math.round(top.latitude * 1e5) / 1e5,
    lon: Math.round(top.longitude * 1e5) / 1e5,
    label: parts.join(', ').slice(0, 120),
    timezone: top.timezone ? normalizeTimezone(top.timezone) : '',
  };
}

async function nominatimGeocode(query, { signal } = {}) {
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=jsonv2&addressdetails=1&accept-language=en&limit=5`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': GEO_UA },
    signal: fetchTimeout(signal, 6500),
  });
  if (!res.ok) return null;
  const list = await res.json();
  if (!Array.isArray(list) || !list.length) return null;
  const top = list.find((r) => Number.isFinite(Number(r?.lat)) && Number.isFinite(Number(r?.lon)));
  if (!top) return null;
  return {
    lat: Math.round(Number(top.lat) * 1e5) / 1e5,
    lon: Math.round(Number(top.lon) * 1e5) / 1e5,
    label: formatNominatimAddress(top.address) || cleanString(top.display_name || query, 120),
    timezone: '',
  };
}

function countryHintFromTimezone(tz) {
  if (/^Asia\/(Kolkata|Calcutta)$/i.test(tz || '')) return 'IN';
  if (/^Asia\/Dhaka$/i.test(tz || '')) return 'BD';
  if (/^Europe\/London$/i.test(tz || '')) return 'GB';
  if (/^America\/(New_York|Chicago|Denver|Los_Angeles)/i.test(tz || '')) return 'US';
  return '';
}

/**
 * Multi-provider keyless city/locality/PIN/multilingual place lookup:
 *   1. Curated multilingual alias table (Bengali, Hindi, West Bengal towns/suburbs, Indian & world cities)
 *   2. Open-Meteo Geocoding (comma-smart + qualifier & country disambiguation)
 *   3. OpenStreetMap Nominatim (handles neighborhoods, suburbs, "Locality, City, State", PIN codes, Unicode scripts)
 */
export async function geocodePlace(place, { signal, timezone = '' } = {}) {
  const query = cleanString(place || '', 120);
  if (!query) return null;

  const localHit = lookupLocalPlace(query);
  if (localHit) return localHit;

  const preferredCountry = countryHintFromTimezone(timezone);
  const commaParts = query.split(',').map((s) => s.trim()).filter(Boolean);
  const primary = commaParts[0] || query;
  const qualifier = commaParts.slice(1).join(' ');
  const nonLatinOrComplex = /[^\u0000-\u007F]/.test(query) || commaParts.length >= 2 || /\b\d{5,6}\b/.test(query);

  if (nonLatinOrComplex) {
    // Nominatim excels at Bengali/Hindi scripts, suburbs ("Salt Lake Sector V, Kolkata"), and postal codes.
    const [nom, om] = await Promise.allSettled([
      nominatimGeocode(query, { signal }),
      openMeteoGeocode(primary, { qualifier, preferredCountry, signal }),
    ]);
    const nomHit = nom.status === 'fulfilled' ? nom.value : null;
    const omHit = om.status === 'fulfilled' ? om.value : null;
    if (nomHit) return { ...nomHit, timezone: nomHit.timezone || omHit?.timezone || '' };
    if (omHit) return omHit;
    return null;
  }

  const omHit = await openMeteoGeocode(query, { qualifier, preferredCountry, signal }).catch(() => null);
  if (omHit) return omHit;
  return nominatimGeocode(query, { signal }).catch(() => null);
}

/** Best-effort Open-Meteo Air Quality fetch (never fails the weather call). */
async function fetchAirQuality(lat, lon, signal) {
  try {
    const res = await fetch(
      `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&current=us_aqi,pm2_5,pm10`,
      { headers: { Accept: 'application/json' }, signal: fetchTimeout(signal, 3500) },
    );
    if (!res.ok) return null;
    const data = await res.json();
    const c = data?.current;
    if (!c || !Number.isFinite(Number(c.us_aqi))) return null;
    const usAqi = Math.round(Number(c.us_aqi));
    return {
      usAqi,
      category: aqiCategory(usAqi),
      pm25: Number.isFinite(Number(c.pm2_5)) ? Math.round(Number(c.pm2_5) * 10) / 10 : null,
      pm10: Number.isFinite(Number(c.pm10)) ? Math.round(Number(c.pm10) * 10) / 10 : null,
    };
  } catch {
    return null;
  }
}

async function fetchOpenMeteoWeather({ lat, lon, timezone, nDays, resolvedLabel, signal }) {
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,dew_point_2m,precipitation,rain,weather_code,cloud_cover,surface_pressure,wind_speed_10m,wind_direction_10m,wind_gusts_10m,is_day',
    hourly: 'temperature_2m,precipitation_probability,weather_code',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,uv_index_max,sunrise,sunset',
    timezone: timezone || 'auto',
    forecast_days: String(nDays),
  });
  const [res, airQuality] = await Promise.all([
    fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, {
      headers: { Accept: 'application/json' },
      signal: fetchTimeout(signal, 5000),
    }),
    fetchAirQuality(lat, lon, signal),
  ]);
  if (!res.ok) throw new Error(`Open-Meteo returned HTTP ${res.status}.`);
  const data = await res.json();
  const zone = normalizeTimezone(data.timezone || timezone || 'UTC');
  const now = DateTime.now().setZone(zone);
  const cur = data.current || {};
  const daily = data.daily || {};
  const hourly = data.hourly || {};
  const dates = Array.isArray(daily.time) ? daily.time : [];
  const forecast = dates.slice(0, nDays).map((date, i) => {
    const uv = daily.uv_index_max?.[i];
    return {
      date,
      day: DateTime.fromISO(date, { zone }).toFormat('ccc, d LLL'),
      condition: wmoDescription(daily.weather_code?.[i]),
      minC: daily.temperature_2m_min?.[i] ?? null,
      maxC: daily.temperature_2m_max?.[i] ?? null,
      rainChancePct: daily.precipitation_probability_max?.[i] ?? null,
      rainMm: daily.precipitation_sum?.[i] ?? null,
      uvMax: uv != null ? Math.round(Number(uv) * 10) / 10 : null,
      uvCategory: uv != null ? uvCategory(uv) : '',
      sunrise: typeof daily.sunrise?.[i] === 'string' ? daily.sunrise[i].slice(11, 16) : '',
      sunset: typeof daily.sunset?.[i] === 'string' ? daily.sunset[i].slice(11, 16) : '',
    };
  });

  // Next 12 hours outlook (every 3h slice for concise, accurate short-term forecast).
  const nextHours = [];
  if (Array.isArray(hourly.time)) {
    const nowIsoHour = now.toFormat("yyyy-MM-dd'T'HH:00");
    const startIdx = Math.max(0, hourly.time.findIndex((t) => String(t) >= nowIsoHour));
    for (let i = startIdx; i < Math.min(hourly.time.length, startIdx + 12); i += 3) {
      nextHours.push({
        time: String(hourly.time[i]).slice(11, 16),
        tempC: hourly.temperature_2m?.[i] ?? null,
        rainChancePct: hourly.precipitation_probability?.[i] ?? null,
        condition: wmoDescription(hourly.weather_code?.[i]),
      });
    }
  }

  return {
    location: resolvedLabel || `${Number(lat).toFixed(3)}, ${Number(lon).toFixed(3)}`,
    coordinates: { lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4 },
    timezone: zone,
    localTime: now.toFormat('cccc, d LLLL yyyy, h:mm a'),
    current: {
      tempC: cur.temperature_2m ?? null,
      feelsLikeC: cur.apparent_temperature ?? null,
      humidityPct: cur.relative_humidity_2m ?? null,
      dewPointC: cur.dew_point_2m ?? null,
      windKmh: cur.wind_speed_10m ?? null,
      windGustsKmh: cur.wind_gusts_10m ?? null,
      windDir: compassDirection(cur.wind_direction_10m),
      cloudCoverPct: cur.cloud_cover ?? null,
      pressureHpa: cur.surface_pressure != null ? Math.round(cur.surface_pressure) : null,
      precipitationMm: cur.precipitation ?? 0,
      condition: wmoDescription(cur.weather_code),
      isDay: cur.is_day !== 0,
    },
    ...(airQuality ? { airQuality } : {}),
    ...(nextHours.length ? { nextHours } : {}),
    forecast,
    source: 'Open-Meteo',
  };
}

/** Fallback 1: MET Norway Locationforecast 2.0 (free, keyless, global numerical weather model). */
async function fetchMetNorwayWeather({ lat, lon, timezone, nDays, resolvedLabel, signal }) {
  const res = await fetch(
    `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${encodeURIComponent(Number(lat).toFixed(4))}&lon=${encodeURIComponent(Number(lon).toFixed(4))}`,
    { headers: { Accept: 'application/json', 'User-Agent': GEO_UA }, signal: fetchTimeout(signal, 8000) },
  );
  if (!res.ok) throw new Error(`MET Norway returned HTTP ${res.status}.`);
  const data = await res.json();
  const series = data?.properties?.timeseries;
  if (!Array.isArray(series) || !series.length) throw new Error('MET Norway returned empty timeseries.');
  const zone = normalizeTimezone(timezone || 'UTC');
  const now = DateTime.now().setZone(zone);
  const first = series[0];
  const det = first?.data?.instant?.details || {};
  const next1 = first?.data?.next_1_hours || first?.data?.next_6_hours || {};

  const byDay = new Map();
  for (const row of series) {
    const dt = DateTime.fromISO(row.time, { zone });
    if (!dt.isValid) continue;
    const dKey = dt.toISODate();
    const t = row?.data?.instant?.details?.air_temperature;
    const sym = row?.data?.next_6_hours?.summary?.symbol_code || row?.data?.next_1_hours?.summary?.symbol_code || '';
    const rain = row?.data?.next_6_hours?.details?.precipitation_amount ?? row?.data?.next_1_hours?.details?.precipitation_amount ?? 0;
    const prev = byDay.get(dKey) || { date: dKey, minC: Infinity, maxC: -Infinity, rainMm: 0, symbol: sym };
    if (Number.isFinite(t)) {
      prev.minC = Math.min(prev.minC, t);
      prev.maxC = Math.max(prev.maxC, t);
    }
    prev.rainMm += Number(rain) || 0;
    if (!prev.symbol && sym) prev.symbol = sym;
    byDay.set(dKey, prev);
  }
  const forecast = [...byDay.values()].slice(0, nDays).map((d) => ({
    date: d.date,
    day: DateTime.fromISO(d.date, { zone }).toFormat('ccc, d LLL'),
    condition: metSymbolText(d.symbol),
    minC: Number.isFinite(d.minC) ? Math.round(d.minC * 10) / 10 : null,
    maxC: Number.isFinite(d.maxC) ? Math.round(d.maxC * 10) / 10 : null,
    rainChancePct: d.rainMm > 0.2 ? 65 : 10,
    sunrise: '',
    sunset: '',
  }));

  return {
    location: resolvedLabel || `${Number(lat).toFixed(3)}, ${Number(lon).toFixed(3)}`,
    coordinates: { lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4 },
    timezone: zone,
    localTime: now.toFormat('cccc, d LLLL yyyy, h:mm a'),
    current: {
      tempC: det.air_temperature ?? null,
      feelsLikeC: det.air_temperature ?? null,
      humidityPct: det.relative_humidity ?? null,
      windKmh: det.wind_speed != null ? Math.round(det.wind_speed * 3.6 * 10) / 10 : null,
      windDir: compassDirection(det.wind_from_direction),
      cloudCoverPct: det.cloud_area_fraction ?? null,
      pressureHpa: det.air_pressure_at_sea_level != null ? Math.round(det.air_pressure_at_sea_level) : null,
      precipitationMm: next1?.details?.precipitation_amount ?? 0,
      condition: metSymbolText(next1?.summary?.symbol_code),
      isDay: now.hour >= 6 && now.hour < 18,
    },
    forecast,
    source: 'MET Norway',
  };
}

/** Fallback 2: wttr.in JSON API (keyless global fallback). */
async function fetchWttrWeather({ lat, lon, timezone, nDays, resolvedLabel, signal }) {
  const res = await fetch(`https://wttr.in/${encodeURIComponent(`${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`)}?format=j1`, {
    headers: { Accept: 'application/json', 'User-Agent': GEO_UA },
    signal: fetchTimeout(signal, 8000),
  });
  if (!res.ok) throw new Error(`wttr.in returned HTTP ${res.status}.`);
  const data = await res.json();
  const cur = data?.current_condition?.[0];
  if (!cur) throw new Error('wttr.in returned no current condition.');
  const zone = normalizeTimezone(timezone || 'UTC');
  const now = DateTime.now().setZone(zone);
  const forecast = (Array.isArray(data?.weather) ? data.weather : []).slice(0, nDays).map((d) => ({
    date: d.date,
    day: DateTime.fromISO(d.date, { zone }).toFormat('ccc, d LLL'),
    condition: cleanString(d.hourly?.[4]?.weatherDesc?.[0]?.value || cur.weatherDesc?.[0]?.value || 'Mixed conditions', 60),
    minC: strictNum(d.mintempC),
    maxC: strictNum(d.maxtempC),
    rainChancePct: Math.max(...(d.hourly || []).map((h) => Number(h.chanceofrain) || 0), 0),
    sunrise: d.astronomy?.[0]?.sunrise || '',
    sunset: d.astronomy?.[0]?.sunset || '',
  }));

  return {
    location: resolvedLabel || `${Number(lat).toFixed(3)}, ${Number(lon).toFixed(3)}`,
    coordinates: { lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4 },
    timezone: zone,
    localTime: now.toFormat('cccc, d LLLL yyyy, h:mm a'),
    current: {
      tempC: Number.isFinite(strictNum(cur.temp_C)) ? strictNum(cur.temp_C) : null,
      feelsLikeC: Number.isFinite(strictNum(cur.FeelsLikeC)) ? strictNum(cur.FeelsLikeC) : null,
      humidityPct: Number.isFinite(strictNum(cur.humidity)) ? strictNum(cur.humidity) : null,
      windKmh: Number.isFinite(strictNum(cur.windspeedKmph)) ? strictNum(cur.windspeedKmph) : null,
      windDir: cleanString(cur.winddir16Point || '', 8),
      cloudCoverPct: Number.isFinite(strictNum(cur.cloudcover)) ? strictNum(cur.cloudcover) : null,
      pressureHpa: Number.isFinite(strictNum(cur.pressure)) ? strictNum(cur.pressure) : null,
      precipitationMm: Number.isFinite(strictNum(cur.precipMM)) ? strictNum(cur.precipMM) : 0,
      condition: cleanString(cur.weatherDesc?.[0]?.value || 'Mixed conditions', 60),
      isDay: now.hour >= 6 && now.hour < 18,
    },
    forecast,
    source: 'wttr.in',
  };
}

/** Multi-provider keyless current conditions + AQI + multi-day forecast (cached 10m). */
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

  const args = { lat, lon, timezone, nDays, resolvedLabel, signal };
  const providers = [fetchOpenMeteoWeather, fetchMetNorwayWeather, fetchWttrWeather];
  let lastErr = null;
  for (const fn of providers) {
    try {
      const out = await fn(args);
      writeCache(weatherCache, cacheKey, out);
      return out;
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw err;
      lastErr = err;
    }
  }
  throw new Error(lastErr?.message || 'Weather services are temporarily unavailable. Please try again in a moment.');
}

export const MAX_DEVICE_ACCURACY_M = 5_000;
export const MAX_GPS_ACCURACY_M = 15_000;

/**
 * Returns true when a location fix is a coarse network/IP-gateway estimate (e.g. Windows 50 km fallback)
 * rather than genuine GPS/Wi-Fi triangulation or an explicit manual city pin.
 */
export function isCoarseLocation(loc) {
  if (!loc || typeof loc !== 'object') return false;
  if (loc.source === 'manual') return false;
  if (!Number.isFinite(loc.accuracy)) return false;
  const limit = loc.source === 'device' ? MAX_DEVICE_ACCURACY_M : MAX_GPS_ACCURACY_M;
  return loc.accuracy > limit;
}

function locationQuality(loc, now = Date.now()) {
  if (!loc) return -Infinity;
  if (loc.source === 'manual') return 42; // user-pinned town/city stays authoritative unless fresh real GPS arrives
  const sourceWeight = loc.source === 'gps' ? 30 : 10;
  const acc = Number.isFinite(loc.accuracy) ? loc.accuracy : loc.source === 'gps' ? 500 : 15_000;
  const accScore = acc <= 100 ? 15 : acc <= 1000 ? 10 : acc <= 5000 ? 4 : acc <= 25_000 ? -4 : -14;
  const ageHrs = loc.updatedAt ? Math.max(0, (now - Date.parse(loc.updatedAt)) / 3_600_000) : 24;
  const agePenalty = Math.min(25, ageHrs * 1.2);
  return sourceWeight + accScore - agePenalty;
}

/**
 * Resolves the best permitted location across live request GPS, saved user prefs, and online device bridges.
 * Rejects coarse ISP/IP-gateway fixes (> 5 km desktop device, > 15 km browser) so a laptop without GPS never
 * reports a wrong city hundreds of kilometers away.
 */
export function effectiveLocation(user, requestLocation = null, devices = []) {
  if (user?.prefs?.locationAccess === false) return null;
  const rawReq = normalizeLocation(requestLocation);
  const reqLoc = rawReq && !isCoarseLocation(rawReq) ? rawReq : null;
  const rawSaved = normalizeLocation(user?.prefs?.location);
  const savedLoc = rawSaved && !isCoarseLocation(rawSaved) ? rawSaved : null;
  const deviceLoc = (Array.isArray(devices) ? devices : [])
    .filter((d) => d?.online && d?.location)
    .map((d) => normalizeLocation({ ...d.location, source: 'device' }))
    .find((loc) => loc && !isCoarseLocation(loc));
  if (reqLoc) {
    if (savedLoc?.source === 'manual' && reqLoc.accuracy != null && reqLoc.accuracy > 2000) {
      return savedLoc;
    }
    if (!reqLoc.label && savedLoc?.label && Math.hypot(reqLoc.lat - savedLoc.lat, reqLoc.lon - savedLoc.lon) < 0.01) {
      return { ...reqLoc, label: savedLoc.label };
    }
    return reqLoc;
  }
  if (savedLoc && deviceLoc) {
    return locationQuality(savedLoc) >= locationQuality(deviceLoc) ? savedLoc : deviceLoc;
  }
  return savedLoc || deviceLoc || null;
}

/**
 * Persists a fresh GPS/device/manual fix onto user.prefs.location (when locationAccess is on) so all surfaces share it.
 * Rejects coarse IP-gateway estimates and never lets a coarse desktop/browser fix overwrite a manual pin or accurate GPS.
 */
export async function rememberLocation(user, rawLocation, fallbackTz = '') {
  if (!user?._id || user.prefs?.locationAccess === false) return null;
  const loc = normalizeLocation(rawLocation, fallbackTz);
  if (!loc) return null;
  const rawPrev = normalizeLocation(user.prefs?.location);
  const prev = rawPrev && !isCoarseLocation(rawPrev) ? rawPrev : null;
  if (isCoarseLocation(loc)) return prev;
  if (loc.source !== 'manual' && prev?.source === 'manual') {
    const incomingPreciseGps = loc.source === 'gps' && loc.accuracy != null && loc.accuracy <= 2000;
    if (!incomingPreciseGps) return prev;
  }
  if (loc.source === 'device' && prev?.source === 'gps') {
    const prevAgeMs = prev.updatedAt ? Date.now() - Date.parse(prev.updatedAt) : Infinity;
    const prevAccurate = prev.accuracy == null || prev.accuracy <= 5000;
    const incomingCoarse = loc.accuracy == null || loc.accuracy > 5000;
    if (prevAgeMs < 6 * 60 * 60_000 && (prevAccurate || incomingCoarse)) {
      return prev;
    }
  }
  const sameSpot = prev && Math.hypot(loc.lat - prev.lat, loc.lon - prev.lon) < 0.008;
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
  if (location && !isCoarseLocation(location)) {
    const place = location.label ? `${location.label} (${location.lat.toFixed(3)}, ${location.lon.toFixed(3)})` : `${location.lat.toFixed(3)}, ${location.lon.toFixed(3)}`;
    const accNote = location.accuracy != null && location.accuracy > 5000 ? ` (approximate ±${Math.round(location.accuracy / 1000)} km)` : '';
    const src = location.source === 'manual' ? 'pinned city' : location.source;
    return `Current local time: ${timeStr}. User's live location (${src}${accNote}): ${place}. You HAVE their location and local time — NEVER guess a different city name or web-scrape weather; call \`get_weather\` directly (omit \`place\` for their saved location, or if they say they are in a different place, call \`get_weather\` with \`place\` and \`save_as_my_location: true\` to update it immediately).`;
  }
  return `Current local time: ${timeStr}. Location access is enabled, but this device has not provided an accurate GPS fix yet (desktop/laptop IP estimates are ignored when inaccurate). If the user asks for local weather without naming a place, ask for their town/city once (or mention Settings → Device location); as soon as they tell you their town/city, call \`get_weather\` with \`place\` and \`save_as_my_location: true\` so it stays pinned.`;
}

export function _clearLocationCaches() {
  geoCache.clear();
  weatherCache.clear();
}
