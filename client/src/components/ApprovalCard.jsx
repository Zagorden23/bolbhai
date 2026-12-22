import { useEffect, useState } from 'react';
import { Check, Loader2, ShieldAlert } from 'lucide-react';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';

/** The Safety Gate question. `approval` is the server's approval_required event; onClose runs once it is answered or expired. */
export default function ApprovalCard({ approval, onClose, inline = false }) {
  const { notify } = useApp();
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(0);

  useEffect(() => {
    const update = () => setLeft(Math.max(0, Math.ceil((approval.expiresAt - Date.now()) / 1000)));
    update();
    const t = setInterval(update, 500);
    return () => clearInterval(t);
  }, [approval]);

  const answer = async (approved) => {
    setBusy(true);
    try {
      await api.post(`/chat/confirm/${approval.token}`, { approved });
      notify(approved ? 'Approved. BolBhai is carrying on.' : 'Rejected. BolBhai will not do it.', approved ? 'success' : 'warning');
    } catch (err) {
      notify(err?.message || 'This request has expired.', 'error');
    } finally {
      setBusy(false);
      onClose();
    }
  };

  return (
    <div className={`sd-approval-pill ${inline ? 'is-inline' : ''}`} role="alertdialog" aria-label="Safety confirmation" aria-describedby="approval-detail">
      <div className="sd-approval-copy">
        <span className="sd-approval-kicker">
          <ShieldAlert size={12} /> {approval.label || 'Safety Gate'} · {left}s
        </span>
        <strong>{approval.title}</strong>
        <span id="approval-detail" className="sd-approval-detail" tabIndex={0}>
          {approval.detail}
        </span>
      </div>
      <div className="sd-approval-actions">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => answer(false)} disabled={busy}>
          Reject
        </button>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => answer(true)} disabled={busy}>
          {busy ? <Loader2 size={13} className="spin" /> : <Check size={13} />} Approve
        </button>
      </div>
    </div>
  );
}
