import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ExternalLink, Loader2, Plus } from 'lucide-react';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';
import { withBrand } from './Logo.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import Modal from './Modal.jsx';

const AUTO_TEXT = 'Auto then gives real work to your models and keeps easy questions on the free ones.';

function AddAccount({ companies, onClose, onAdded }) {
  const [form, setForm] = useState({ company: companies[0].id, key: '', baseUrl: '', name: '', auto: true });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const company = companies.find((c) => c.id === form.company);
  const other = company.id === 'other';

  const submit = async (e) => {
    e.preventDefault();
    e.stopPropagation(); // this window sits inside the preferences form, which must not be saved by it
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const { account } = await api.post('/own-ai', form);
      onAdded(account);
    } catch (err) {
      setError(err?.message || 'The key could not be checked. Please try again.');
      setBusy(false);
    }
  };

  return (
    <Modal
      onClose={busy ? () => {} : onClose}
      title="Bring your own key"
      subtitle="Only you can use its models. You pay the company directly, if it charges you at all."
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="own-ai-form" className="btn btn-primary" disabled={busy || !form.key.trim() || (other && !form.baseUrl.trim())}>
            {busy ? <Loader2 size={15} className="spin" /> : <Plus size={15} />}
            {busy ? 'Checking the key…' : 'Check and add'}
          </button>
        </>
      }
    >
      <form id="own-ai-form" className="own-ai-form" onSubmit={submit} noValidate>
        {error ? (
          <div className="form-error" role="alert">
            <AlertTriangle size={15} />
            <span>{error}</span>
          </div>
        ) : null}
        <label className="field">
          <span>Company</span>
          <select className="input" value={form.company} onChange={(e) => set({ company: e.target.value })} data-autofocus>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.free ? ' · has free keys' : ''}
              </option>
            ))}
          </select>
        </label>
        {other ? (
          <>
            <label className="field">
              <span>Address</span>
              <input className="input" type="url" value={form.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} placeholder="https://api.example.com/v1" autoComplete="off" />
              <em className="field-hint">The company calls it “base URL”. It works with every service that says it is “OpenAI-compatible”.</em>
            </label>
            <label className="field">
              <span>
                Name <em className="field-optional">optional</em>
              </span>
              <input className="input" value={form.name} onChange={(e) => set({ name: e.target.value })} maxLength={60} autoComplete="off" />
            </label>
          </>
        ) : null}
        <label className="field">
          <span>Key</span>
          <input className="input" type="password" value={form.key} onChange={(e) => set({ key: e.target.value })} placeholder="Paste the key here" autoComplete="off" spellCheck={false} />
          <em className="field-hint">
            A long code that the company gives you, also called “API key”. An app subscription such as ChatGPT Plus or Claude Pro does not include one.
          </em>
        </label>
        {company.keysUrl ? (
          <a className="btn btn-outline btn-sm" href={company.keysUrl} target="_blank" rel="noreferrer">
            <ExternalLink size={14} /> Get a key from {company.name.replace(/ \(.*/, '')}
          </a>
        ) : null}
        <label className="own-ai-auto">
          <input type="checkbox" checked={form.auto} onChange={(e) => set({ auto: e.target.checked })} />
          <span>
            <strong>Let Auto use it</strong>
            {AUTO_TEXT} The company may charge you for that. You can turn this off at any time.
          </span>
        </label>
        <p className="field-hint">The key is stored encrypted and is only ever sent to this company. So is what you ask its models.</p>
      </form>
    </Modal>
  );
}

/** Bring your own key (BYOK): with a key from any AI company, its models appear in the model menus for them alone. */
export default function OwnAi() {
  const { notify, loadMeta, refreshUser } = useApp();
  const [data, setData] = useState(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);

  const load = useCallback(() => api.get('/own-ai').then(setData, (err) => notify(err?.message || 'Your AI accounts could not be loaded.', 'error')), [notify]);
  useEffect(() => {
    load();
    if (window.location.hash === '#own-ai') ref.current?.scrollIntoView({ block: 'center' }); // from the model menu
  }, [load]);

  const added = (account) => {
    setAdding(false);
    notify(`${account.name} is added, with ${account.modelCount} model${account.modelCount === 1 ? '' : 's'}. Choose one at the top of any chat.`, 'success');
    load();
    loadMeta();
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api.delete(`/own-ai/${removing.id}`);
      notify(`${removing.name} is removed, and its key is deleted here.`, 'success');
      setRemoving(null);
      await Promise.all([load(), loadMeta(), refreshUser()]);
    } catch (err) {
      notify(err?.message || 'That did not work. Please try again.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const setAuto = async (account, auto) => {
    const show = (value) => setData((d) => ({ ...d, accounts: d.accounts.map((a) => (a.id === account.id ? { ...a, auto: value } : a)) }));
    show(auto);
    try {
      await api.patch(`/own-ai/${account.id}`, { auto });
    } catch (err) {
      show(!auto);
      notify(err?.message || 'That did not work. Please try again.', 'error');
    }
  };

  const accounts = data?.accounts || [];
  return (
    <div className="pref-block" id="own-ai" ref={ref}>
      <div className="pref-block-head">
        <strong>Bring your own key (BYOK)</strong>
        <span>{withBrand('Optional. BolBhai is free without it, and with a smarter model it plans further, works longer and checks more.')}</span>
      </div>
      {accounts.map((a) => (
        <div key={a.id} className="provider-row">
          <span className="provider-dot is-ok" />
          <div className="provider-row-copy">
            <strong>{a.name}</strong>
            <span>
              {a.modelCount} model{a.modelCount === 1 ? '' : 's'}, only for you. {a.auto ? 'Auto may use them.' : 'They answer only when you choose them.'}
            </span>
          </div>
          <label className="switch" title={`Let Auto use ${a.name}`}>
            <input type="checkbox" checked={a.auto} onChange={(e) => setAuto(a, e.target.checked)} aria-label={`Let Auto use ${a.name}`} />
            <span className="switch-track">
              <span className="switch-thumb" />
            </span>
          </label>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRemoving(a)} aria-label={`Remove ${a.name}`}>
            Remove
          </button>
        </div>
      ))}
      <div className="provider-row">
        <div className="provider-row-copy">
          <strong>{accounts.length ? 'Add another AI company' : 'Use a key from any AI company'}</strong>
          <span>OpenAI, Anthropic, Google, xAI, DeepSeek, Mistral, Groq and more, or any address that is “OpenAI-compatible”.</span>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => setAdding(true)} disabled={!data}>
          Add key
        </button>
      </div>
      {adding ? <AddAccount companies={data.companies} onClose={() => setAdding(false)} onAdded={added} /> : null}
      <ConfirmDialog
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={remove}
        loading={busy}
        title={`Remove ${removing?.name || ''}?`}
        message="Its models leave your menus and the key is deleted here. Chats that used them continue with Auto. Your account at the company stays as it is."
        confirmLabel="Remove"
      />
    </div>
  );
}
