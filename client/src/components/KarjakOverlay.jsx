import { X } from 'lucide-react';

const COLOR_MAP = {
  amber: { stroke: '#bf9274', fill: 'rgba(191, 146, 116, 0.14)', text: '#e4cdbd' },
  cyan: { stroke: '#9fe3e8', fill: 'rgba(159, 227, 232, 0.14)', text: '#d6f7fa' },
  mint: { stroke: '#9de8b8', fill: 'rgba(157, 232, 184, 0.14)', text: '#d0f7de' },
  violet: { stroke: '#d8bdf5', fill: 'rgba(216, 189, 245, 0.16)', text: '#efe1fc' },
  rose: { stroke: '#ffaac6', fill: 'rgba(255, 170, 198, 0.16)', text: '#ffd8e4' },
};

function pct(n) {
  return `${Math.max(0, Math.min(100, Number(n || 0) / 10))}%`;
}

export default function KarjakOverlay({ annotations = [], onDismiss }) {
  if (!annotations.length) return null;

  const arrows = annotations.filter((a) => a.kind === 'arrow');

  return (
    <div className="sd-overlay-layer" aria-label="BolBhai visual screen overlays">
      {arrows.length > 0 ? (
        <svg className="sd-overlay-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            {Object.entries(COLOR_MAP).map(([name, c]) => (
              <marker
                key={name}
                id={`sd-arrow-${name}`}
                viewBox="0 0 12 12"
                refX="9"
                refY="6"
                markerWidth="8"
                markerHeight="8"
                orient="auto-start-reverse"
              >
                <path d="M 1 1 L 11 6 L 1 11 z" fill={c.stroke} />
              </marker>
            ))}
          </defs>
          {arrows.map((a) => {
            const c = COLOR_MAP[a.color] || COLOR_MAP.cyan;
            const x1 = Number(a.x || 200);
            const y1 = Number(a.y || 200);
            const x2 = Number(a.toX ?? Math.min(960, x1 + 160));
            const y2 = Number(a.toY ?? Math.min(960, y1 + 100));
            const mx = (x1 + x2) / 2;
            const my = (y1 + y2) / 2 - 45;
            return (
              <path
                key={a.id}
                d={`M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`}
                fill="none"
                stroke={c.stroke}
                strokeWidth="4"
                strokeLinecap="round"
                markerEnd={`url(#sd-arrow-${a.color in COLOR_MAP ? a.color : 'cyan'})`}
                className="sd-arrow-path"
              />
            );
          })}
        </svg>
      ) : null}

      {annotations.map((a) => {
        const c = COLOR_MAP[a.color] || COLOR_MAP.amber;
        const styleVars = {
          '--ov-stroke': c.stroke,
          '--ov-fill': c.fill,
          '--ov-text': c.text,
          left: pct(a.x),
          top: pct(a.y),
        };

        if (a.kind === 'box' || a.kind === 'highlight') {
          return (
            <div
              key={a.id}
              className={`sd-ov sd-ov-${a.kind}`}
              style={{ ...styleVars, width: pct(a.width || 180), height: pct(a.height || 75) }}
            >
              {a.label ? <span className="sd-ov-tag">{a.label}</span> : null}
              <button
                type="button"
                className="sd-ov-close"
                onClick={() => onDismiss?.(a.id)}
                title="Dismiss overlay"
                aria-label={`Dismiss ${a.label || 'overlay'}`}
              >
                <X size={10} />
              </button>
            </div>
          );
        }

        if (a.kind === 'circle') {
          return (
            <div
              key={a.id}
              className="sd-ov sd-ov-circle"
              style={{ ...styleVars, width: pct(a.width || 90), height: pct(a.height || 90) }}
            >
              {a.label ? <span className="sd-ov-tag">{a.label}</span> : null}
              <button
                type="button"
                className="sd-ov-close"
                onClick={() => onDismiss?.(a.id)}
                title="Dismiss overlay"
                aria-label="Dismiss circle overlay"
              >
                <X size={10} />
              </button>
            </div>
          );
        }

        if (a.kind === 'step') {
          return (
            <div key={a.id} className="sd-ov sd-ov-step" style={styleVars}>
              <span className="sd-ov-step-num">{a.stepNumber || 1}</span>
              {a.label ? <span className="sd-ov-step-label">{a.label}</span> : null}
              <button
                type="button"
                className="sd-ov-close"
                onClick={() => onDismiss?.(a.id)}
                title="Dismiss step"
                aria-label="Dismiss step overlay"
              >
                <X size={10} />
              </button>
            </div>
          );
        }

        if (a.kind === 'pointer') {
          return (
            <div key={a.id} className="sd-ov sd-ov-pointer" style={styleVars}>
              <span className="sd-ov-pulse" />
              <span className="sd-ov-dot" />
              {a.label ? <span className="sd-ov-tag">{a.label}</span> : null}
              <button
                type="button"
                className="sd-ov-close"
                onClick={() => onDismiss?.(a.id)}
                title="Dismiss pointer"
                aria-label="Dismiss pointer overlay"
              >
                <X size={10} />
              </button>
            </div>
          );
        }

        if (a.kind === 'arrow') {
          if (!a.label) return null;
          return (
            <div key={a.id} className="sd-ov sd-ov-callout" style={styleVars}>
              <span>{a.label}</span>
              <button
                type="button"
                className="sd-ov-close"
                onClick={() => onDismiss?.(a.id)}
                title="Dismiss arrow label"
                aria-label="Dismiss arrow overlay"
              >
                <X size={10} />
              </button>
            </div>
          );
        }

        return (
          <div key={a.id} className="sd-ov sd-ov-callout" style={styleVars}>
            <span>{a.label || 'Note'}</span>
            <button
              type="button"
              className="sd-ov-close"
              onClick={() => onDismiss?.(a.id)}
              title="Dismiss note"
              aria-label="Dismiss note overlay"
            >
              <X size={10} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
