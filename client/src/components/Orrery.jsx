import { useEffect, useRef } from 'react';

/**
 * BolBhai's 3D armillary sphere. mood: 'idle' | 'listening' | 'working'.
 * three.js loads only when this is on the page. Without WebGL the CSS rings behind it stay (styles/12-effects.css).
 */
export default function Orrery({ mood = 'idle', className = '' }) {
  const host = useRef(null);
  const sphere = useRef(null);
  const latestMood = useRef(mood);
  latestMood.current = mood;

  useEffect(() => {
    let alive = true;
    import('../lib/orrery.js')
      .then(({ mountOrrery }) => {
        if (!alive) return;
        sphere.current = mountOrrery(host.current);
        sphere.current.setMood(latestMood.current);
      })
      .catch(() => {
        /* decoration only: the CSS rings are the fallback */
      });
    return () => {
      alive = false;
      sphere.current?.dispose();
      sphere.current = null;
    };
  }, []);

  useEffect(() => {
    sphere.current?.setMood(mood);
  }, [mood]);

  return <div ref={host} className={`orrery ${className}`} aria-hidden="true" />;
}
