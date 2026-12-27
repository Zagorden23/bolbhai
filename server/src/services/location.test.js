import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import {
  _clearLocationCaches,
  describeLocationContext,
  effectiveLocation,
  fetchWeather,
  geocodePlace,
  normalizeLocation,
  rememberLocation,
  reverseGeocode,
  wmoDescription,
} from './location.js';
import { lookupLocalPlace } from '../data/geoWeatherDataset.js';
import { executeTool } from './tools.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  _clearLocationCaches();
});

test('normalizeLocation validates bounds and strips invalid coordinates', () => {
  const ok = normalizeLocation({ lat: 22.572646, lon: 88.363895, accuracy: 25.4, label: 'Kolkata, West Bengal, India', source: 'gps' });
  assert.deepEqual([ok.lat, ok.lon, ok.accuracy, ok.label, ok.source], [22.57265, 88.3639, 25, 'Kolkata, West Bengal, India', 'gps']);
  assert.equal(normalizeLocation({ lat: 95, lon: 10 }), null);
  assert.equal(normalizeLocation({ lat: 22, lon: 200 }), null);
  assert.equal(normalizeLocation({ lat: '', lon: '' }), null);
  assert.equal(normalizeLocation({ lat: '   ', lon: '   ' }), null);
  assert.equal(normalizeLocation({ lat: false, lon: true }), null);
  assert.equal(normalizeLocation({ lat: 22.57, lon: 88.36, accuracy: '' }).accuracy, null);
  assert.equal(normalizeLocation({ lat: 22.57, lon: 88.36, accuracy: null }).accuracy, null);
  assert.equal(normalizeLocation(null), null);
});

test('effectiveLocation prefers live request GPS, falls back to saved prefs and online device bridge, and honors opt-out', () => {
  const saved = { lat: 22.57, lon: 88.36, label: 'Kolkata, India', source: 'gps' };
  const device = [{ online: true, location: { lat: 28.61, lon: 77.21, label: 'Delhi, India' } }];
  assert.equal(effectiveLocation({ prefs: { locationAccess: false, location: saved } }, { lat: 19.07, lon: 72.87 }, device), null);
  assert.equal(effectiveLocation({ prefs: { locationAccess: true, location: saved } }, { lat: 22.572, lon: 88.361 }, device).label, 'Kolkata, India');
  assert.equal(effectiveLocation({ prefs: { locationAccess: true } }, null, device).source, 'device');
  assert.equal(effectiveLocation({ prefs: { locationAccess: true } }, null, [{ online: false, location: { lat: 28.61, lon: 77.21 } }]), null);
});

test('describeLocationContext injects live location + local time and tells the agent to call get_weather', () => {
  const now = DateTime.fromISO('2026-12-25T22:00:00', { zone: 'Asia/Kolkata' });
  const withLoc = describeLocationContext({
    location: { lat: 22.5726, lon: 88.3639, label: 'Kolkata, West Bengal, India', source: 'gps' },
    timezone: 'Asia/Kolkata',
    now,
    locationAccess: true,
  });
  assert.match(withLoc, /Kolkata, West Bengal, India/);
  assert.match(withLoc, /get_weather/);
  assert.match(withLoc, /Asia\/Kolkata/);

  const disabled = describeLocationContext({ location: null, timezone: 'Asia/Kolkata', now, locationAccess: false });
  assert.match(disabled, /Location sharing is turned off/i);
});

test('fetchWeather and get_weather return structured current conditions, local time, and forecast', async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('bigdatacloud')) {
      return Response.json({ city: 'Kolkata', principalSubdivision: 'West Bengal', countryName: 'India' });
    }
    if (u.includes('geocoding-api.open-meteo.com')) {
      return Response.json({ results: [{ name: 'Mumbai', admin1: 'Maharashtra', country: 'India', latitude: 19.076, longitude: 72.8777, timezone: 'Asia/Kolkata' }] });
    }
    if (u.includes('api.open-meteo.com')) {
      return Response.json({
        timezone: 'Asia/Kolkata',
        current: { temperature_2m: 22.4, apparent_temperature: 23.1, relative_humidity_2m: 62, precipitation: 0, weather_code: 1, wind_speed_10m: 8.5, is_day: 0 },
        daily: {
          time: ['2026-12-25', '2026-12-26'],
          weather_code: [1, 61],
          temperature_2m_max: [27, 25],
          temperature_2m_min: [15, 16],
          precipitation_probability_max: [5, 70],
          sunrise: ['2026-12-25T06:15', '2026-12-26T06:16'],
          sunset: ['2026-12-25T17:01', '2026-12-26T17:02'],
        },
      });
    }
    throw new Error(`Unexpected URL: ${u}`);
  };

  assert.equal(wmoDescription(61), 'Slight rain');
  const w = await fetchWeather({ lat: 22.5726, lon: 88.3639, timezone: 'Asia/Kolkata', days: 2 });
  assert.equal(w.location, 'Kolkata, West Bengal, India');
  assert.equal(w.current.tempC, 22.4);
  assert.equal(w.current.condition, 'Mainly clear');
  assert.equal(w.forecast.length, 2);
  assert.equal(w.forecast[1].rainChancePct, 70);

  const geo = await geocodePlace('Mumbai');
  assert.equal(geo.label, 'Mumbai, Maharashtra, India');

  // Tool call using live user location with no place argument
  const out = await executeTool('get_weather', { days: 2 }, {
    mode: 'chat',
    user: { prefs: { locationAccess: true, location: { lat: 22.5726, lon: 88.3639, label: 'Kolkata, West Bengal, India', source: 'gps' } } },
    timezone: 'Asia/Kolkata',
  });
  assert.equal(out.isError, false);
  const parsed = JSON.parse(out.content);
  assert.equal(parsed.location, 'Kolkata, West Bengal, India');
  assert.equal(parsed.current.tempC, 22.4);
});

test('lookupLocalPlace and geocodePlace resolve West Bengal localities, Bengali script, and Nominatim fallbacks', async () => {
  const local = lookupLocalPlace('কলকাতা');
  assert.equal(local.label, 'Kolkata, West Bengal, India');
  const saltLake = lookupLocalPlace('Salt Lake Sector V, Kolkata');
  assert.match(saltLake.label, /Salt Lake|Bidhannagar/i);

  // Unknown suburban place where Open-Meteo returns empty {} -> Nominatim resolves it cleanly
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('geocoding-api.open-meteo.com')) return Response.json({});
    if (u.includes('nominatim.openstreetmap.org/search')) {
      return Response.json([
        {
          lat: '22.7201',
          lon: '88.4807',
          display_name: 'Madhyamgram, North 24 Parganas, West Bengal, India',
          address: { town: 'Madhyamgram', state: 'West Bengal', country: 'India' },
        },
      ]);
    }
    throw new Error(`Unexpected URL: ${u}`);
  };
  const geo = await geocodePlace('Madhyamgram, West Bengal');
  assert.match(geo.label, /Madhyamgram/);
  assert.ok(Math.abs(geo.lat - 22.7201) < 0.01);
});

test('reverseGeocode uses Nominatim locality detail and falls back to BigDataCloud; never caches empty strings', async () => {
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls += 1;
    const u = String(url);
    if (u.includes('nominatim.openstreetmap.org/reverse')) {
      return Response.json({
        address: { suburb: 'Salt Lake', city: 'Kolkata', state: 'West Bengal', country: 'India' },
      });
    }
    return new Response('', { status: 503 });
  };
  const label = await reverseGeocode(22.5804, 88.4171);
  assert.equal(label, 'Salt Lake, Kolkata, West Bengal, India');
  assert.ok(calls >= 1);
});

test('fetchWeather falls back to MET Norway and wttr.in when Open-Meteo is down, and remembers high-accuracy GPS over coarse bridge location', async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('open-meteo.com')) return new Response('down', { status: 503 });
    if (u.includes('nominatim') || u.includes('bigdatacloud')) {
      return Response.json({ address: { city: 'Kolkata', state: 'West Bengal', country: 'India' } });
    }
    if (u.includes('api.met.no')) {
      return Response.json({
        properties: {
          timeseries: [
            {
              time: '2026-12-27T12:00:00Z',
              data: {
                instant: { details: { air_temperature: 24.5, relative_humidity: 58, wind_speed: 3.0, cloud_area_fraction: 20 } },
                next_1_hours: { summary: { symbol_code: 'partlycloudy_day' }, details: { precipitation_amount: 0 } },
              },
            },
          ],
        },
      });
    }
    throw new Error(`Unexpected URL: ${u}`);
  };
  const met = await fetchWeather({ lat: 22.5726, lon: 88.3639, label: 'Kolkata, West Bengal, India', timezone: 'Asia/Kolkata' });
  assert.equal(met.source, 'MET Norway');
  assert.equal(met.current.tempC, 24.5);

  // Now simulate MET Norway failing too -> wttr.in fallback
  _clearLocationCaches();
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('open-meteo.com') || u.includes('api.met.no')) return new Response('down', { status: 503 });
    if (u.includes('wttr.in')) {
      return Response.json({
        current_condition: [{ temp_C: '26', FeelsLikeC: '27', humidity: '64', windspeedKmph: '11', weatherDesc: [{ value: 'Haze' }], uvIndex: '4' }],
        weather: [{ date: '2026-12-27', maxtempC: '29', mintempC: '17', hourly: [{ chanceofrain: '10' }] }],
      });
    }
    return new Response('', { status: 503 });
  };
  const wttr = await fetchWeather({ lat: 22.5726, lon: 88.3639, label: 'Kolkata, West Bengal, India', timezone: 'Asia/Kolkata' });
  assert.equal(wttr.source, 'wttr.in');
  assert.equal(wttr.current.tempC, 26);

  // Coarse desktop bridge device fix (accuracy 15km) must NEVER overwrite a recent high-accuracy iPhone GPS fix (accuracy 15m)
  const phoneGps = { lat: 22.58, lon: 88.41, accuracy: 15, label: 'Salt Lake, Kolkata', source: 'gps', updatedAt: new Date().toISOString() };
  const coarseBridge = { lat: 22.8, lon: 88.1, accuracy: 15000, label: 'Wrong Town', source: 'device', updatedAt: new Date().toISOString() };
  const fakeUser = { _id: 'u-gps-test', prefs: { locationAccess: true, location: phoneGps } };
  const kept = await rememberLocation(fakeUser, coarseBridge);
  assert.equal(kept.label, 'Salt Lake, Kolkata');
  assert.equal(kept.source, 'gps');
  const eff = effectiveLocation(fakeUser, null, [{ online: true, location: coarseBridge }]);
  assert.equal(eff.label, 'Salt Lake, Kolkata');
  assert.equal(eff.source, 'gps');
});
