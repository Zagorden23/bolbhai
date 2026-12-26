import { useMemo, useState } from 'react';
import { Activity, Brain, Loader2, Sparkles, Zap } from 'lucide-react';
import { api } from '../lib/api.js';
import { cn } from '../lib/utils.js';

const HEMISPHERE_META = {
  left: { label: 'Left Cortex', sub: 'Analytical · Rules · Facts', color: '#d99b66' },
  bilateral: { label: 'Corpus Callosum', sub: 'Bilateral Hubs', color: '#c8a2d8' },
  right: { label: 'Right Cortex', sub: 'Holistic · Style · Context', color: '#7ec8a3' },
};

const CORTEX_LABEL = {
  procedural: 'Procedural',
  semantic: 'Semantic',
  episodic: 'Episodic',
  affective: 'Affective',
};

/** Deterministic polar-elliptical layout inside each anatomical cortical lobe. */
function layoutNodes(nodes) {
  const groups = { left: [], bilateral: [], right: [] };
  for (const n of (nodes || []).slice(0, 36)) {
    const h = groups[n.hemisphere] ? n.hemisphere : 'left';
    groups[h].push(n);
  }

  const placed = new Map();
  const placeEllipse = (list, cx, cy, rx, ry) => {
    const total = list.length;
    list.forEach((node, i) => {
      if (total === 1) {
        placed.set(node.id, { ...node, x: cx, y: cy });
        return;
      }
      const ring = total > 8 && i >= Math.ceil(total / 2) ? 0.56 : 0.94;
      const inRing = total > 8 ? (i >= Math.ceil(total / 2) ? total - Math.ceil(total / 2) : Math.ceil(total / 2)) : total;
      const idx = total > 8 && i >= Math.ceil(total / 2) ? i - Math.ceil(total / 2) : i;
      const angle = (idx / Math.max(1, inRing)) * Math.PI * 2 - Math.PI / 2;
      placed.set(node.id, {
        ...node,
        x: Number((cx + Math.cos(angle) * rx * ring).toFixed(1)),
        y: Number((cy + Math.sin(angle) * ry * ring).toFixed(1)),
      });
    });
  };

  placeEllipse(groups.left, 185, 145, 108, 76);
  placeEllipse(groups.right, 575, 145, 108, 76);

  // Bilateral hubs sit along the Corpus Callosum midline bridge.
  groups.bilateral.forEach((node, i) => {
    const count = groups.bilateral.length;
    const y = count === 1 ? 145 : 88 + (i / (count - 1)) * 114;
    const x = 380 + (i % 2 === 0 ? -12 : 12);
    placed.set(node.id, { ...node, x, y: Number(y.toFixed(1)) });
  });

  return placed;
}

function edgePath(a, b, kind) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy) || 1;
  const bend = kind === 'callosal' ? -Math.min(46, dist * 0.16) : Math.min(24, dist * 0.14);
  const cx = kind === 'callosal' ? mx : mx - (dy / dist) * bend;
  const cy = kind === 'callosal' ? Math.max(32, my + bend) : my + (dx / dist) * bend;
  return `M ${a.x} ${a.y} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${b.x} ${b.y}`;
}

export default function BrainMap({ network, loading, onSelectHemisphere, activeHemisphere }) {
  const [probe, setProbe] = useState('');
  const [probing, setProbing] = useState(false);
  const [pulse, setPulse] = useState(null);
  const [selectedId, setSelectedId] = useState('');

  const placed = useMemo(() => layoutNodes(network?.nodes || []), [network]);
  const nodeList = useMemo(() => [...placed.values()], [placed]);
  const edges = useMemo(
    () => (network?.edges || []).filter((e) => placed.has(e.source) && placed.has(e.target)),
    [network, placed],
  );

  const pulseById = useMemo(() => {
    const map = new Map();
    for (const n of pulse?.nodes || []) map.set(n.id, n);
    return map;
  }, [pulse]);

  const activeBridgeKeys = useMemo(() => {
    const set = new Set();
    for (const b of pulse?.callosalBridges || []) set.add([b.fromId, b.toId].sort().join('--'));
    return set;
  }, [pulse]);

  const selected = selectedId ? placed.get(selectedId) : null;
  const stats = network?.stats || {};

  const runStimulus = async (e) => {
    e.preventDefault();
    const q = probe.trim();
    if (!q || probing) return;
    setProbing(true);
    try {
      const data = await api.post('/memories/stimulate', { query: q });
      setPulse(data);
      if (data.topIds?.[0]) setSelectedId(data.topIds[0]);
    } catch {
      /* read-only visual probe */
    } finally {
      setProbing(false);
    }
  };

  const clearPulse = () => {
    setPulse(null);
    setProbe('');
  };

  if (loading && !network) {
    return (
      <div className="brain-card brain-card-loading" aria-busy="true">
        <Loader2 size={16} className="spin" /> Loading bi-hemispheric neural map…
      </div>
    );
  }

  if (!stats.totalMemories) return null;

  const leftPct = Math.round(((pulse?.drive?.leftDrive ?? stats.lastLeftDrive ?? 0.5) || 0.5) * 100);
  const rightPct = 100 - leftPct;

  return (
    <section className="brain-card" aria-label="Bi-hemispheric neural memory map">
      <div className="brain-head">
        <div className="brain-title">
          <span className="brain-title-icon" aria-hidden="true">
            <Brain size={17} />
          </span>
          <div>
            <h3>Bi-Hemispheric Neural Connectome</h3>
            <p>
              Left analytical rules &amp; facts linked to Right holistic preferences &amp; context through Corpus Callosum synapses.
            </p>
          </div>
        </div>
        <div className="brain-kpis">
          <button
            type="button"
            className={cn('brain-kpi is-left', activeHemisphere === 'left' && 'is-active')}
            onClick={() => onSelectHemisphere?.(activeHemisphere === 'left' ? 'all' : 'left')}
          >
            <strong>{stats.leftCount ?? 0}</strong>
            <span>Left cortex</span>
          </button>
          <button
            type="button"
            className={cn('brain-kpi is-callosal', activeHemisphere === 'bilateral' && 'is-active')}
            onClick={() => onSelectHemisphere?.(activeHemisphere === 'bilateral' ? 'all' : 'bilateral')}
          >
            <strong>{stats.callosalBridges ?? 0}</strong>
            <span>Callosal links</span>
          </button>
          <button
            type="button"
            className={cn('brain-kpi is-right', activeHemisphere === 'right' && 'is-active')}
            onClick={() => onSelectHemisphere?.(activeHemisphere === 'right' ? 'all' : 'right')}
          >
            <strong>{stats.rightCount ?? 0}</strong>
            <span>Right cortex</span>
          </button>
          <div className="brain-kpi is-meta" title="Average Ebbinghaus memory consolidation stability and LTP stimulations">
            <strong>{stats.avgStabilityDays ?? 21}d</strong>
            <span>{stats.totalStimulations ? `${stats.totalStimulations} fires` : 'Stability'}</span>
          </div>
        </div>
      </div>

      <form className="brain-probe" onSubmit={runStimulus}>
        <Zap size={14} className="brain-probe-icon" aria-hidden="true" />
        <input
          type="text"
          value={probe}
          onChange={(e) => setProbe(e.target.value)}
          placeholder="Stimulate neural pathways with a sample cue (e.g. build an IEEE report in my style)…"
          aria-label="Test sensory stimulation across both hemispheres"
          maxLength={240}
        />
        {pulse ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={clearPulse}>
            Reset
          </button>
        ) : null}
        <button type="submit" className="btn btn-primary btn-sm" disabled={probing || !probe.trim()}>
          {probing ? <Loader2 size={13} className="spin" /> : <Activity size={13} />}
          Stimulate
        </button>
      </form>

      <div className="brain-canvas-wrap">
        <svg className="brain-svg" viewBox="0 0 760 280" role="img" aria-label="Dual-hemisphere memory graph with Corpus Callosum synaptic links">
          <defs>
            <radialGradient id="bbLeftLobe" cx="50%" cy="50%" r="55%">
              <stop offset="0%" stopColor="rgba(217, 155, 102, 0.16)" />
              <stop offset="100%" stopColor="rgba(217, 155, 102, 0.02)" />
            </radialGradient>
            <radialGradient id="bbRightLobe" cx="50%" cy="50%" r="55%">
              <stop offset="0%" stopColor="rgba(126, 200, 163, 0.16)" />
              <stop offset="100%" stopColor="rgba(126, 200, 163, 0.02)" />
            </radialGradient>
          </defs>

          {/* Left Hemisphere cortical shell */}
          <ellipse cx="185" cy="145" rx="142" ry="102" fill="url(#bbLeftLobe)" stroke="rgba(217,155,102,0.28)" strokeWidth="1.2" />
          {/* Right Hemisphere cortical shell */}
          <ellipse cx="575" cy="145" rx="142" ry="102" fill="url(#bbRightLobe)" stroke="rgba(126,200,163,0.28)" strokeWidth="1.2" />
          {/* Corpus Callosum commissure bridge */}
          <path
            d="M 308 118 Q 380 96 452 118 L 452 172 Q 380 194 308 172 Z"
            fill="rgba(200,162,216,0.08)"
            stroke="rgba(200,162,216,0.28)"
            strokeDasharray="3 4"
            strokeWidth="1"
          />

          <text x="185" y="30" textAnchor="middle" className="brain-lobe-label is-left">
            LEFT HEMISPHERE · ANALYTICAL &amp; RULES ({leftPct}%)
          </text>
          <text x="380" y="30" textAnchor="middle" className="brain-lobe-label is-callosal">
            CORPUS CALLOSUM
          </text>
          <text x="575" y="30" textAnchor="middle" className="brain-lobe-label is-right">
            RIGHT HEMISPHERE · HOLISTIC &amp; CONTEXT ({rightPct}%)
          </text>

          {/* Synaptic links */}
          {edges.map((e) => {
            const a = placed.get(e.source);
            const b = placed.get(e.target);
            const pairKey = [e.source, e.target].sort().join('--');
            const isBridgeHot = activeBridgeKeys.has(pairKey);
            const isSelectedEdge = selectedId && (e.source === selectedId || e.target === selectedId);
            const cls = cn(
              'brain-edge',
              `is-${e.kind}`,
              isBridgeHot && 'is-firing',
              isSelectedEdge && 'is-selected',
            );
            return (
              <path
                key={`${e.source}-${e.target}-${e.kind}`}
                d={edgePath(a, b, e.kind)}
                className={cls}
                strokeWidth={isBridgeHot || isSelectedEdge ? 2.2 : Math.max(0.9, e.weight * 1.9)}
              />
            );
          })}

          {/* Engram neurons */}
          {nodeList.map((n) => {
            const p = pulseById.get(n.id);
            const act = p ? p.activation : 0;
            const hot = pulse && act >= 0.42;
            const dim = pulse && act < 0.24;
            const isSelected = selectedId === n.id;
            const r = 5.5 + Math.min(4.5, (n.salience || 1) * 1.6 + (hot ? act * 2.4 : 0));
            const color = HEMISPHERE_META[n.hemisphere]?.color || '#d99b66';
            return (
              <g
                key={n.id}
                className={cn('brain-node', hot && 'is-hot', dim && 'is-dim', isSelected && 'is-selected')}
                transform={`translate(${n.x}, ${n.y})`}
                onClick={() => setSelectedId((curr) => (curr === n.id ? '' : n.id))}
                role="button"
                tabIndex={0}
                aria-label={`${HEMISPHERE_META[n.hemisphere]?.label}: ${n.content}`}
                onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && (ev.preventDefault(), setSelectedId((curr) => (curr === n.id ? '' : n.id)))}
              >
                {hot || isSelected ? <circle r={r + 5.5} fill={color} opacity={isSelected ? 0.28 : 0.18} /> : null}
                <circle r={r} fill={color} stroke="#1a100b" strokeWidth="1.5" />
                <title>{`${HEMISPHERE_META[n.hemisphere]?.label} (${CORTEX_LABEL[n.cortex] || n.cortex}): ${n.content}`}</title>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="brain-foot">
        <div className="brain-legend">
          <span><i className="dot is-callosal" /> Corpus Callosum bridge</span>
          <span><i className="dot is-associative" /> Intra-hemispheric synapse</span>
          <span><i className="dot is-inhibitory" /> Inhibitory override</span>
        </div>
        {pulse?.callosalBridges?.length ? (
          <div className="brain-pulse-note">
            <Sparkles size={13} />
            <span>
              <strong>{pulse.callosalBridges.length} callosal bridge{pulse.callosalBridges.length === 1 ? '' : 's'} fired:</strong>{' '}
              “{pulse.callosalBridges[0].fromContent.slice(0, 52)}” ↔ “{pulse.callosalBridges[0].toContent.slice(0, 52)}”
            </span>
          </div>
        ) : selected ? (
          <div className="brain-pulse-note">
            <strong>{HEMISPHERE_META[selected.hemisphere]?.label} · {CORTEX_LABEL[selected.cortex] || selected.cortex}</strong>
            <span>
              “{selected.content.slice(0, 96)}{selected.content.length > 96 ? '…' : ''}” · {selected.synapseCount} synapse{selected.synapseCount === 1 ? '' : 's'} · {selected.stability}d stability
              {pulseById.has(selected.id) ? ` · activation ${pulseById.get(selected.id).activation.toFixed(2)}` : ''}
            </span>
          </div>
        ) : (
          <div className="brain-pulse-note is-muted">
            Click any neuron or enter a cue above to inspect cross-hemispheric spreading activation.
          </div>
        )}
      </div>
    </section>
  );
}
