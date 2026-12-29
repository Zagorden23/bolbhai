import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMobilePerformanceMode, syncVisualViewport } from './viewport.js';

test('isMobilePerformanceMode enables light mode on phones, coarse tablets, reduced motion, and Save-Data', () => {
  const mk = ({ width = 1440, coarse = false, reduced = false, saveData = false, deviceMemory = 8 } = {}) => ({
    innerWidth: width,
    navigator: { connection: { saveData }, deviceMemory },
    matchMedia: (q) => ({
      matches: q.includes('pointer: coarse') ? coarse : q.includes('reduced-motion') ? reduced : false,
    }),
  });

  assert.equal(isMobilePerformanceMode(mk({ width: 1440 })), false);
  assert.equal(isMobilePerformanceMode(mk({ width: 390, coarse: true })), true);
  assert.equal(isMobilePerformanceMode(mk({ width: 360 })), true);
  assert.equal(isMobilePerformanceMode(mk({ width: 820, coarse: true })), true);
  assert.equal(isMobilePerformanceMode(mk({ width: 1024, coarse: true })), true);
  assert.equal(isMobilePerformanceMode(mk({ width: 1440, reduced: true })), true);
  assert.equal(isMobilePerformanceMode(mk({ width: 1440, saveData: true })), true);
});

test('syncVisualViewport tracks --vvh, toggles kb-open on mobile keyboard open/close, and prevents iOS scroll drift', () => {
  const listeners = new Map();
  const vvListeners = new Map();
  const styles = new Map();
  const classes = new Set();
  const scrolled = [];

  const vv = {
    height: 844,
    offsetTop: 0,
    addEventListener: (ev, fn) => vvListeners.set(ev, fn),
    removeEventListener: (ev) => vvListeners.delete(ev),
  };
  const win = {
    innerWidth: 390,
    innerHeight: 844,
    visualViewport: vv,
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    removeEventListener: (ev) => listeners.delete(ev),
    scrollTo: (x, y) => scrolled.push([x, y]),
  };
  const doc = {
    activeElement: { tagName: 'TEXTAREA' },
    querySelector: (sel) => (sel === '.shell' ? {} : null),
    documentElement: {
      style: { setProperty: (k, v) => styles.set(k, v) },
      classList: {
        toggle: (cls, force) => (force ? classes.add(cls) : classes.delete(cls)),
      },
    },
  };

  const stop = syncVisualViewport(win, doc);
  assert.equal(styles.get('--vvh'), '844px');
  assert.equal(classes.has('kb-open'), false);

  // Virtual keyboard shrinks visualViewport to 504px and shifts offsetTop on iOS Safari
  vv.height = 504;
  vv.offsetTop = 64;
  vvListeners.get('resize')();
  assert.equal(styles.get('--vvh'), '504px');
  assert.equal(classes.has('kb-open'), true);
  assert.deepEqual(scrolled, [[0, 0]]);

  // Keyboard closes cleanly
  vv.height = 844;
  vv.offsetTop = 0;
  vvListeners.get('resize')();
  assert.equal(styles.get('--vvh'), '844px');
  assert.equal(classes.has('kb-open'), false);

  stop();
  assert.equal(vvListeners.size, 0);
  assert.equal(listeners.size, 0);
});
