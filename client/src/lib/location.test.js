import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { cachedLocation, clearCachedLocation, requestBrowserLocation, syncBrowserLocation } from './location.js';

const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const origStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

function mockBrowser({ ua, maxTouchPoints = 0, permissions, geolocation, store = new Map() }) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userAgent: ua, maxTouchPoints, permissions, geolocation },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  });
  return store;
}

afterEach(() => {
  clearCachedLocation();
  if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc);
  else delete globalThis.navigator;
  if (origStorageDesc) Object.defineProperty(globalThis, 'localStorage', origStorageDesc);
  else delete globalThis.localStorage;
});

test('iPhone Safari: acquires high-accuracy GPS, persists bb:geo_granted, and silently refreshes even when permissions.query throws or stays prompt', async () => {
  const calls = [];
  const store = mockBrowser({
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1',
    maxTouchPoints: 5,
    permissions: {
      query: async () => ({ state: 'prompt' }), // classic iOS Safari quirk even after grant
    },
    geolocation: {
      getCurrentPosition(ok, _err, opts) {
        calls.push(opts);
        ok({ coords: { latitude: 22.58042, longitude: 88.41711, accuracy: 16.2 } });
      },
    },
  });

  // First explicit prompt succeeds with enableHighAccuracy: true and writes bb:geo_granted
  const first = await requestBrowserLocation({ prompt: true });
  assert.equal(first.lat, 22.58042);
  assert.equal(first.lon, 88.41711);
  assert.equal(first.accuracy, 16);
  assert.equal(calls[0].enableHighAccuracy, true);
  assert.equal(store.get('bb:geo_granted'), '1');

  // Later silent forceRefresh on iOS Safari STILL runs even though permissions.query says 'prompt'
  const second = await requestBrowserLocation({ prompt: false, forceRefresh: true });
  assert.equal(second.lat, 22.58042);
  assert.equal(calls.length, 2);
});

test('iPadOS / Request Desktop Website Safari (Macintosh UA + touch) honors prior grant when permissions API is missing', async () => {
  const store = new Map([['bb:geo_granted', '1']]);
  mockBrowser({
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    maxTouchPoints: 5,
    permissions: undefined,
    geolocation: {
      getCurrentPosition(ok) {
        ok({ coords: { latitude: 22.57265, longitude: 88.3639, accuracy: 22 } });
      },
    },
    store,
  });

  const loc = await requestBrowserLocation({ prompt: false });
  assert.equal(loc.lat, 22.57265);
  assert.equal(loc.accuracy, 22);
});

test('2-stage GPS falls back to standard accuracy on high-accuracy timeout, and rejects coarse >30km fix over an accurate fix', async () => {
  let attempt = 0;
  mockBrowser({
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X)',
    maxTouchPoints: 5,
    permissions: { query: async () => ({ state: 'granted' }) },
    geolocation: {
      getCurrentPosition(ok, err, opts) {
        attempt += 1;
        if (attempt === 1) {
          assert.equal(opts.enableHighAccuracy, true);
          return err({ code: 3 }); // timeout on GPS lock
        }
        if (attempt === 2) {
          assert.equal(opts.enableHighAccuracy, false);
          return ok({ coords: { latitude: 22.5804, longitude: 88.4171, accuracy: 40 } });
        }
        // Subsequent refresh returns wildly coarse cell-tower drift (45 km)
        return ok({ coords: { latitude: 22.95, longitude: 88.1, accuracy: 45000 } });
      },
    },
  });

  const first = await requestBrowserLocation({ prompt: true, timeoutMs: 200 });
  assert.equal(first.lat, 22.5804);
  assert.equal(first.accuracy, 40);
  assert.equal(cachedLocation().lat, 22.5804);

  // Coarse 45km fix must NOT overwrite the fresh 40m fix
  const second = await requestBrowserLocation({ prompt: true, forceRefresh: true, timeoutMs: 200 });
  assert.equal(second.lat, 22.5804);
  assert.equal(second.accuracy, 40);
});

test('PERMISSION_DENIED clears bb:geo_granted and does not retry standard accuracy', async () => {
  let calls = 0;
  const store = new Map([['bb:geo_granted', '1']]);
  mockBrowser({
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    permissions: { query: async () => ({ state: 'prompt' }) },
    geolocation: {
      getCurrentPosition(_ok, err) {
        calls += 1;
        err({ code: 1 });
      },
    },
    store,
  });

  const res = await requestBrowserLocation({ prompt: true });
  assert.match(res.error, /Location permission was blocked/i);
  assert.equal(calls, 1);
  assert.equal(store.has('bb:geo_granted'), false);
});

test('rejects coarse desktop IP geolocation (>15km) instead of saving a wrong district', async () => {
  mockBrowser({
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    permissions: { query: async () => ({ state: 'granted' }) },
    geolocation: {
      getCurrentPosition(ok) {
        ok({ coords: { latitude: 26.3826, longitude: 88.7589, accuracy: 50000 } });
      },
    },
  });

  // Silent background refresh ignores the 50km IP guess completely
  assert.equal(await requestBrowserLocation({ prompt: false }), null);
  assert.equal(cachedLocation(), null);

  // Explicit user click says why, and what helps: Wi-Fi on a computer, or the town by hand
  const prompted = await syncBrowserLocation({ prompt: true });
  assert.match(prompted.error, /±50 km.*Wi-Fi.*pin your town/i);
  assert.equal(prompted.rough, true);
  assert.equal(prompted.kept, undefined);
  assert.equal(cachedLocation(), null);

  // With a town that is saved already nothing is wrong: it stays, and the note says so
  const kept = await syncBrowserLocation({ prompt: true, saved: { label: 'Hasnabad, West Bengal, India', source: 'manual' } });
  assert.match(kept.error, /stays Hasnabad, West Bengal, India/);
  assert.equal(kept.kept, true);
  assert.equal(cachedLocation(), null);
});
