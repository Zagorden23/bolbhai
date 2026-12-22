import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';
import { connectOpenRouter } from '../lib/models.js';
import { cn } from '../lib/utils.js';

/** Connects the user's own free OpenRouter account and shows what is left of today's free requests. */
export default function OpenRouterAccount() {
  const { user, setUser, notify } = useApp();
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const connected = Boolean(user?.openRouter);

  useEffect(() => {
    let alive = true;
    setStatus(null);
    if (connected) {
      api.get('/openrouter').then(
        (s) => alive && setStatus(s),
        () => {}, // the count is a comfort; the row still says that it is connected
      );
    }
    return () => {
      alive = false;
    };
  }, [connected]);

  const run = (work) => async () => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      notify(err?.message || 'That did not work. Please try again.', 'error');
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    const data = await api.delete('/openrouter');
    setUser(data.user);
    notify('OpenRouter is disconnected. You can also delete the BolBhai key at openrouter.ai/keys.', 'success');
  };

  let text = 'GLM 5.3, INTELLECT-4, Particle-1 and more, free. You sign in on their site once; no card and no key to copy.';
  if (status?.problem) text = status.problem;
  else if (status?.limit) text = `Connected. ${status.left} of ${status.limit} free requests left today. One answer can use several.`;
  else if (connected) text = 'Connected. Auto starts with its free models.';

  return (
    <div className="provider-row">
      <span className={cn('provider-dot', connected && !status?.problem ? 'is-ok' : 'is-bad')} />
      <div className="provider-row-copy">
        <strong>Your free OpenRouter account</strong>
        <span>{text}</span>
        <span>Free models may keep what you send, so never send passwords or private papers.</span>
      </div>
      {connected && !status?.problem ? (
        <button type="button" className="btn btn-ghost btn-sm" onClick={run(disconnect)} disabled={busy}>
          Disconnect
        </button>
      ) : (
        <button type="button" className="btn btn-primary btn-sm" onClick={run(connectOpenRouter)} disabled={busy}>
          {busy ? <Loader2 size={14} className="spin" /> : null} Connect
        </button>
      )}
    </div>
  );
}
