import { useEffect, useRef } from 'react';

/**
 * Runs a 3D scene inside the element that gets the returned ref.
 * `load` resolves to a mount(element) function, so three.js downloads only when a scene is on the page.
 * `value` goes to the scene's set() now and on every change.
 */
export function useScene(load, value) {
  const host = useRef(null);
  const scene = useRef(null);
  const latest = useRef(value);
  latest.current = value;

  useEffect(() => {
    let alive = true;
    load()
      .then((mount) => {
        if (!alive) return;
        scene.current = mount(host.current);
        scene.current.set(latest.current);
      })
      .catch(() => {
        /* decoration only: styles/12-effects.css has the fallback */
      });
    return () => {
      alive = false;
      scene.current?.dispose();
      scene.current = null;
    };
  }, []);

  useEffect(() => {
    scene.current?.set(value);
  }, [value]);

  return host;
}
