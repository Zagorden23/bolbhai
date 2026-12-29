import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useScene } from '../lib/useScene.js';
import { isMobilePerformanceMode } from '../lib/viewport.js';

/** The 3D night sky behind every page. It turns to a new view when the page changes, and dims behind an open chat. */
export default function Sky() {
  const { pathname } = useLocation();
  const host = useScene(() => import('../lib/sky.js').then(({ mountSky }) => mountSky), pathname);

  // Under 16 frames a second, three seconds in a row: this device is too slow for a moving background (.is-slow in 01-base.css).
  // Skipped on mobile phones where 3D WebGL is already disabled, avoiding an idle rAF loop burning phone battery.
  useEffect(() => {
    if (isMobilePerformanceMode()) return undefined;
    let from = performance.now();
    let frames = 0;
    let slow = 0;
    let id = requestAnimationFrame(function frame(now) {
      frames += 1;
      const took = now - from;
      if (took >= 1000) {
        slow = took < 3000 && (frames * 1000) / took < 16 ? slow + 1 : 0; // a longer gap is a hidden tab, not slowness
        from = now;
        frames = 0;
      }
      if (slow < 3) id = requestAnimationFrame(frame);
      else document.documentElement.classList.add('is-slow');
    });
    return () => cancelAnimationFrame(id);
  }, []);

  return (
    <div ref={host} className={`sky ${pathname.startsWith('/app/c/') ? 'is-quiet' : ''}`} aria-hidden="true">
      {/* Painted beneath the 3D canvas, and the whole sky when WebGL is unavailable. */}
      <div className="sky-ambient">
        <span className="sky-blob sky-blob-a" />
        <span className="sky-swirl" />
        <span className="sky-blob sky-blob-b" />
        <span className="sky-blob sky-blob-c" />
        <span className="sky-cream" />
        <span className="sky-vignette" />
      </div>
    </div>
  );
}
