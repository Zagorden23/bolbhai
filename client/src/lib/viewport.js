/**
 * Mobile viewport & device capability helpers for smooth iOS Safari and Android Chrome UX.
 * - `isMobilePerformanceMode()` detects phones / narrow touch devices so heavy Three.js WebGL
 *   canvases are skipped in favor of lightweight CSS/SVG surfaces (saves ~600 KB JS + GPU battery).
 * - `syncVisualViewport()` keeps CSS `--vvh` matched to `window.visualViewport.height` and toggles
 *   `.kb-open` on `<html>` when the virtual keyboard opens, preventing fixed composers & modals
 *   from hiding under the keyboard or locking iOS Safari scroll.
 */

export function isMobilePerformanceMode(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false;
  const width = Number(win.innerWidth) || 0;
  const coarse = Boolean(win.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches);
  const reduced = Boolean(win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  const saveData = Boolean(win.navigator?.connection?.saveData);
  const lowMem = Number(win.navigator?.deviceMemory) > 0 && Number(win.navigator.deviceMemory) <= 4;
  return reduced || saveData || width <= 900 || (coarse && width <= 1080) || (coarse && lowMem);
}

export function syncVisualViewport(win = typeof window !== 'undefined' ? window : null, doc = typeof document !== 'undefined' ? document : null) {
  if (!win || !doc?.documentElement) return () => {};
  const root = doc.documentElement;
  const vv = win.visualViewport;
  let rafId = 0;

  const apply = () => {
    rafId = 0;
    const height = Math.round(vv?.height || win.innerHeight || 0);
    if (height > 0) root.style.setProperty('--vvh', `${height}px`);

    const layoutH = Number(win.innerHeight) || height;
    const focused = doc.activeElement;
    const isInput = Boolean(focused && /^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName));
    const keyboardOpen = Boolean(vv && layoutH - vv.height > 120 && (isInput || win.innerWidth <= 900));
    root.classList.toggle('kb-open', keyboardOpen);

    // iOS Safari occasionally scrolls the layout viewport beneath a fixed .shell when the keyboard opens.
    if (keyboardOpen && vv && vv.offsetTop > 0 && doc.querySelector?.('.shell')) {
      win.scrollTo?.(0, 0);
    }
  };

  const schedule = () => {
    if (rafId) return;
    if (typeof win.requestAnimationFrame === 'function') rafId = win.requestAnimationFrame(apply);
    else apply();
  };

  apply();
  vv?.addEventListener?.('resize', schedule);
  vv?.addEventListener?.('scroll', schedule);
  win.addEventListener?.('resize', schedule, { passive: true });
  win.addEventListener?.('orientationchange', schedule, { passive: true });

  return () => {
    if (rafId && typeof win.cancelAnimationFrame === 'function') win.cancelAnimationFrame(rafId);
    vv?.removeEventListener?.('resize', schedule);
    vv?.removeEventListener?.('scroll', schedule);
    win.removeEventListener?.('resize', schedule);
    win.removeEventListener?.('orientationchange', schedule);
  };
}
