import { useEffect, useState } from 'react';
import { Check, ExternalLink, Loader2, LogIn, ShieldAlert } from 'lucide-react';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';

/**
 * The Safety Gate question. `approval` is the server's approval_required event; onClose runs once it is answered or
 * expired. With `onAnswer(yes)` the answer goes there, not to a run. With `approval.done` it is no question but something
 * only the user can do, such as a sign-in, and `approval.url` is the page for it when BolBhai could not open it.
 */
export default function ApprovalCard({ approval, onClose, onAnswer, inline = false }) {
  const { notify } = useApp();
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(0);
  const [opened, setOpened] = useState(!approval.url); // first the page, then "I'm signed in"
  const theirs = Boolean(approval.done);
  const Icon = theirs ? LogIn : ShieldAlert;

  useEffect(() => {
    const update = () => setLeft(Math.max(0, Math.ceil((approval.expiresAt - Date.now()) / 1000)));
    update();
    const t = setInterval(update, 500);
    return () => clearInterval(t);
  }, [approval]);

  const answer = async (approved) => {
    if (onAnswer) {
      onAnswer(approved);
      return;
    }
    setBusy(true);
    try {
      await api.post(`/chat/confirm/${approval.token}`, { approved });
      if (theirs) notify(approved ? 'Thanks. BolBhai is carrying on.' : 'All right. BolBhai goes on without it.', approved ? 'success' : 'warning');
      else notify(approved ? 'Approved. BolBhai is carrying on.' : 'Rejected. BolBhai will not do it.', approved ? 'success' : 'warning');
    } catch (err) {
      notify(err?.message || 'This request has expired.', 'error');
    } finally {
      setBusy(false);
      onClose();
    }
  };

  return (
    <div className={`sd-approval-pill ${inline ? 'is-inline' : ''} ${theirs ? 'is-turn' : ''}`} role="alertdialog" aria-label={theirs ? 'Your turn' : 'Safety confirmation'} aria-describedby="approval-detail">
      <div className="sd-approval-copy">
        <span className="sd-approval-kicker">
          <Icon size={12} /> {approval.label || 'Safety Gate'} · {left > 90 ? `${Math.ceil(left / 60)} min` : `${left}s`}
        </span>
        <strong>{approval.title}</strong>
        <span id="approval-detail" className="sd-approval-detail" tabIndex={0}>
          {approval.detail}
        </span>
      </div>
      <div className="sd-approval-actions">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => answer(false)} disabled={busy}>
          {theirs ? "I can't" : 'Reject'}
        </button>
        {approval.url ? (
          <a className={`btn btn-sm ${opened ? 'btn-outline' : 'btn-primary'}`} href={approval.url} target="_blank" rel="noreferrer" onClick={() => setOpened(true)}>
            <ExternalLink size={13} /> Open the page
          </a>
        ) : null}
        <button type="button" className={`btn btn-sm ${opened ? 'btn-primary' : 'btn-outline'}`} onClick={() => answer(true)} disabled={busy}>
          {busy ? <Loader2 size={13} className="spin" /> : <Check size={13} />} {approval.done || 'Approve'}
        </button>
      </div>
    </div>
  );
}
