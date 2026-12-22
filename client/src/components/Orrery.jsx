import { useScene } from '../lib/useScene.js';

/**
 * BolBhai's 3D emblems. mood: 'idle' | 'listening' | 'working'.
 * shape: 'sphere' (armillary sphere), 'clock' (gears), 'shelf' (floating pages), 'gyro' (gyroscope) or 'computer'.
 */
export default function Orrery({ mood = 'idle', shape = 'sphere', className = '' }) {
  const host = useScene(() => import('../lib/orrery.js').then(({ mountOrrery }) => (el) => mountOrrery(el, shape)), mood);
  return <div ref={host} className={`orrery ${className}`} aria-hidden="true" />;
}
