import { BrandName } from './Logo.jsx';

export default function CompanionCursor({ cursor }) {
  if (!cursor?.visible) return null;
  const xPct = `${Math.max(1, Math.min(99, Number(cursor.x || 500) / 10))}%`;
  const flip = Number(cursor.x) > 650; // near the right edge the name goes to the left, or it is cut off
  const yPct = `${Math.max(1, Math.min(99, Number(cursor.y || 500) / 10))}%`;

  return (
    <div
      className={`sd-cursor ${cursor.clicking ? 'is-clicking' : ''} ${cursor.thinking ? 'is-thinking' : ''} ${flip ? 'is-flipped' : ''}`}
      style={{ left: xPct, top: yPct }}
      aria-live="polite"
    >
      {cursor.clicking ? <span className="sd-cursor-ripple" aria-hidden="true" /> : null}
      <svg className="sd-cursor-svg" width="26" height="26" viewBox="0 0 28 28" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="bbCursorGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#ffb347" />
            <stop offset="55%" stopColor="#ff7b54" />
            <stop offset="100%" stopColor="#8b7cff" />
          </linearGradient>
        </defs>
        <path
          d="M4 3L23 12.2L14.5 15.1L11.4 23.6L4 3Z"
          fill="url(#bbCursorGrad)"
          stroke="#ffffff"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
      <div className="sd-cursor-pill">
        <span className="sd-cursor-dot" />
        <strong>
          <BrandName />
        </strong>
        {cursor.label ? <em>{cursor.label}</em> : null}
      </div>
    </div>
  );
}
