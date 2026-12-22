import { useLocation } from 'react-router-dom';
import { useScene } from '../lib/useScene.js';

/** The 3D night sky behind every page. It turns to a new view when the page changes, and dims behind an open chat. */
export default function Sky() {
  const { pathname } = useLocation();
  const host = useScene(() => import('../lib/sky.js').then(({ mountSky }) => mountSky), pathname);
  return <div ref={host} className={`sky ${pathname.startsWith('/app/c/') ? 'is-quiet' : ''}`} aria-hidden="true" />;
}
