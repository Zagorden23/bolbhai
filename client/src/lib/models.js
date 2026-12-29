import { useEffect, useState } from 'react';
import { api } from './api.js';

export const EFFORTS = [
  { id: 'auto', label: 'Auto', text: 'BolBhai picks the level for each message.' },
  { id: 'low', label: 'Low', text: 'Quick answers for simple things, from a light model.' },
  { id: 'medium', label: 'Medium', text: 'A balance of speed and thinking.' },
  { id: 'high', label: 'High', text: 'Thinks longer and starts with the smartest model.' },
  { id: 'very_high', label: 'Very high', text: 'Deep thinking, with half again as many steps.' },
  { id: 'max', label: 'Max', text: 'Deepest thinking, twice the steps and a final self-check.' },
];

/** How smart a model is next to the best of today, by the level the server gives it (services/modelRatings.js). */
export const LEVELS = ['', 'Basic', 'Smart', 'Very smart', 'Brilliant'];

/** Models that run in OpenCode or Antigravity on the user's own computer. */
export const isPcModel = (id) => /^(agy|opencode):/.test(String(id || ''));

/** Top 4 Google Antigravity agent-based Gemini models (shown prominently whenever advertised by Antigravity ACP). */
export const AGY_TOP_GEMINI = [
  { id: 'agy:gemini-4-neon', name: 'Gemini Neon', description: 'Flagship Antigravity Gemini 4 agent model.' },
  { id: 'agy:gemini-4-carbon', name: 'Gemini Carbon', description: 'Deep-reasoning Antigravity Gemini 4 agent model.' },
  { id: 'agy:gemini-helium', name: 'Gemini Helium', description: 'Fast next-gen Antigravity Gemini agent model.' },
  { id: 'agy:gemini-4-hydrogen', name: 'Gemini Hydrogen', description: 'Balanced Antigravity Gemini 4 Hydrogen agent model.' },
];
const AGY_TOP_ORDER = new Map(AGY_TOP_GEMINI.map((m, i) => [m.id, i]));
const AGY_TOP_META = new Map(AGY_TOP_GEMINI.map((m) => [m.id, m]));

export const isAgyTopGemini = (m) => AGY_TOP_ORDER.has(typeof m === 'string' ? m : m?.id);

export function agyTopGeminiModels(bridge) {
  const agy = (bridge?.engines || []).find((e) => e.id === 'agy');
  if (!agy?.models?.length) return [];
  return agy.models
    .filter(isAgyTopGemini)
    .map((m) => ({ ...m, name: m.name || AGY_TOP_META.get(m.id)?.name, description: m.description || AGY_TOP_META.get(m.id)?.description }))
    .sort((a, b) => (AGY_TOP_ORDER.get(a.id) ?? 99) - (AGY_TOP_ORDER.get(b.id) ?? 99));
}

/** Goes to OpenRouter's own sign-in page. It sends the browser back to Settings, connected. */
export async function connectOpenRouter() {
  const { url } = await api.post('/openrouter/connect', {});
  window.location.assign(url);
}

/** The name to show for a model id. '' is Auto; an unknown id (for example a PC model while the PC is off) is shortened. */
export function modelName(id, meta, bridge) {
  if (!id) return 'Auto';
  const pcModels = (bridge?.engines || []).flatMap((e) => e.models);
  const known = [...(meta?.models || []), ...pcModels].find((m) => m.id === id);
  return known?.name || AGY_TOP_META.get(id)?.name || String(id).replace(/:free$/, '').split(/[:/]/).pop();
}

/** The paired computer's status and models, kept fresh while `active`. null = not loaded yet. */
export function useBridge(active) {
  const [bridge, setBridge] = useState(null);
  useEffect(() => {
    if (!active) return undefined;
    let alive = true;
    let timer = null;
    const load = async () => {
      const status = await api.get('/bridge/status').catch(() => null);
      if (!alive) return;
      if (status) setBridge(status);
      // The bridge needs a few seconds to ask both programs for their models.
      const looking = status?.online && status.info?.agents && !status.engines;
      timer = setTimeout(load, looking ? 1500 : 15000);
    };
    load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [active]);
  return bridge;
}
