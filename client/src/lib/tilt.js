// Cards that lean toward the pointer in 3D. The transform itself is in styles/12-effects.css.
const CARDS = '.bento-card, .mode-card, .suggest-card, .template-card, .lib-card, .lib-stat, .auto-stat, .auth-points li';
const MAX_DEG = 7;

/** Watches the pointer for the whole page. Returns a function that stops it. */
export function startTilt() {
  if (!window.matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)').matches) return () => {};
  let card = null;
  const onMove = (e) => {
    const next = e.target.closest?.(CARDS) || null;
    if (card && card !== next) {
      card.style.removeProperty('--tilt-x');
      card.style.removeProperty('--tilt-y');
    }
    card = next;
    if (!card) return;
    const box = card.getBoundingClientRect();
    card.style.setProperty('--tilt-x', `${(0.5 - (e.clientY - box.top) / box.height) * MAX_DEG}deg`);
    card.style.setProperty('--tilt-y', `${((e.clientX - box.left) / box.width - 0.5) * MAX_DEG}deg`);
  };
  document.addEventListener('pointermove', onMove, { passive: true });
  return () => document.removeEventListener('pointermove', onMove);
}
