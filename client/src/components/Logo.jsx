import { useId } from 'react';
import { Link } from 'react-router-dom';

export function LogoMark({ size = 30, glow = false }) {
  // Unique per instance so a hidden duplicate (responsive logo) can never
  // leave a visible logo pointing at a gradient inside a display:none tree.
  const gradId = `bb-logo-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <span className={`logo-mark ${glow ? 'logo-mark-glow' : ''}`} style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 64 64" width={size} height={size}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#fff1d6" />
            <stop offset="0.52" stopColor="#f6b76b" />
            <stop offset="1" stopColor="#d98d4c" />
          </linearGradient>
        </defs>
        <rect width="64" height="64" rx="17" fill="#2c1a10" />
        <rect x="0.75" y="0.75" width="62.5" height="62.5" rx="16.25" fill="none" stroke="rgba(255,240,222,0.16)" strokeWidth="1.5" />
        <path
          d="M17 15.5h19.2c9.2 0 14.1 4.7 14.1 11.6 0 4.4-2.3 7.6-5.8 9.2 4.6 1.5 7.5 5 7.5 10.1 0 7.9-5.9 12.6-15.6 12.6H17V15.5Zm10.5 8.8v8.9h7.4c2.8 0 4.4-1.6 4.4-4.5 0-2.9-1.6-4.4-4.4-4.4h-7.4Zm0 16.8v9.3h8.5c3.1 0 4.9-1.7 4.9-4.6 0-3-1.8-4.7-4.9-4.7h-8.5Z"
          fill={`url(#${gradId})`}
        />
      </svg>
    </span>
  );
}

/** The product name. It is always written in bold italic. */
export function BrandName() {
  return (
    <b className="brand-name">
      Bol<span>Bhai</span>
    </b>
  );
}

/** Plain text with every "BolBhai" in it written as the brand name. */
export const withBrand = (text) => String(text).split('BolBhai').flatMap((part, i) => (i ? [<BrandName key={i} />, part] : [part]));

export function Logo({ to = '/', compact = false, size = 30 }) {
  return (
    <Link to={to} className="brand" aria-label="BolBhai home">
      <LogoMark size={size} />
      {!compact ? (
        <span className="brand-word">
          <BrandName />
        </span>
      ) : null}
    </Link>
  );
}
