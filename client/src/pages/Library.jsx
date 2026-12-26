import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  Brain,
  Check,
  Clock,
  Download,
  FilePlus2,
  FolderOpen,
  Info,
  Layers,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import Modal from '../components/Modal.jsx';
import ConfirmDialog from '../components/ConfirmDialog.jsx';
import ArtifactModal, { KIND_META, KindBadge } from '../components/ArtifactModal.jsx';
import BrainMap from '../components/BrainMap.jsx';
import { BrandName, withBrand } from '../components/Logo.jsx';
import Orrery from '../components/Orrery.jsx';
import WordSuggest from '../components/WordSuggest.jsx';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';
import {
  artifactExtension,
  artifactMime,
  cn,
  downloadBlob,
  formatDateTime,
  formatNumber,
  safeFilename,
  timeAgo,
} from '../lib/utils.js';

const KINDS = ['html', 'markdown', 'code', 'svg', 'json', 'csv', 'text'];

const KIND_BLURB = {
  html: 'Interactive page or dashboard',
  markdown: 'Report, doc or brief',
  code: 'Snippet or script',
  svg: 'Vector graphic or diagram',
  json: 'Structured data',
  csv: 'Table or dataset',
  text: 'Plain text note',
};

const CATEGORIES = [
  { id: 'fact', label: 'Fact', hint: 'Durable things about you or your work' },
  { id: 'preference', label: 'Preference', hint: 'How you like answers and outputs' },
  { id: 'context', label: 'Context', hint: 'Ongoing projects and situations' },
  { id: 'instruction', label: 'Instruction', hint: 'Rules to follow every time' },
];

const CATEGORY_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.label]));

const HEMISPHERES = [
  { id: 'auto', label: 'Auto', hint: 'Classify cortex automatically' },
  { id: 'left', label: 'Left Cortex', hint: 'Analytical rules, logic & facts' },
  { id: 'right', label: 'Right Cortex', hint: 'Holistic style, taste & context' },
  { id: 'bilateral', label: 'Bilateral', hint: 'Bridges both hemispheres' },
];

const HEMISPHERE_BADGE = {
  left: 'Left · Analytical',
  right: 'Right · Holistic',
  bilateral: 'Bilateral Hub',
};

const KIND_EXAMPLES = {
  html: '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8" />\n  <title>My page</title>\n</head>\n<body>\n  <h1>Hello</h1>\n</body>\n</html>',
  markdown: '# Title\n\nWrite your document here.',
  code: 'export function hello(name) {\n  return `Hello, ${name}!`;\n}',
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120">\n  <rect width="240" height="120" rx="16" fill="#1e120c" />\n  <text x="120" y="66" text-anchor="middle" fill="#bf9274" font-family="sans-serif" font-size="20">Hello</text>\n</svg>',
  json: '{\n  "name": "example",\n  "items": []\n}',
  csv: 'name,value\nalpha,1\nbeta,2',
  text: 'Write anything here.',
};

/* ------------------------------------------------------------------ */
/* New artifact modal                                                  */
/* ------------------------------------------------------------------ */

function NewArtifactModal({ open, onClose, onCreated }) {
  const { notify } = useApp();
  const [form, setForm] = useState({ title: '', description: '', kind: 'markdown', language: '', content: '' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [kindOpen, setKindOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm({ title: '', description: '', kind: 'markdown', language: '', content: '' });
    setError('');
    setSaving(false);
    setKindOpen(false);
  }, [open]);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  const pickKind = (kind) => {
    setForm((f) => {
      const empty = !f.content.trim() || f.content === KIND_EXAMPLES[f.kind];
      return { ...f, kind, language: kind === 'code' ? f.language || 'javascript' : f.language, content: empty ? KIND_EXAMPLES[kind] : f.content };
    });
    setKindOpen(false);
  };

  const submit = async (e) => {
    e.preventDefault();
    if (saving) return;
    const title = form.title.trim();
    const content = form.content;
    if (!title) {
      setError('Give the artifact a title.');
      return;
    }
    if (!content.trim()) {
      setError('Add some content so there is something to preview.');
      return;
    }
    if (content.length > 600_000) {
      setError('Content is too large — keep it under 600,000 characters.');
      return;
    }
    setError('');
    setSaving(true);
    try {
      const payload = {
        title,
        kind: form.kind,
        description: form.description.trim(),
        language: form.kind === 'code' ? form.language.trim() : '',
        content,
      };
      const data = await api.post('/artifacts', payload);
      notify('Artifact saved to your Library.', 'success');
      onCreated?.(data.artifact);
    } catch (err) {
      setError(err?.message || 'Could not save the artifact.');
    } finally {
      setSaving(false);
    }
  };

  const activeMeta = KIND_META[form.kind] || KIND_META.text;
  const ActiveIcon = activeMeta.icon;
  const overLimit = form.content.length > 600_000;

  return (
    <Modal
      open={open}
      onClose={saving ? () => {} : onClose}
      title="New artifact"
      subtitle="Create a page, doc, dataset or snippet you can preview, edit, download and reopen anytime."
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="new-artifact-form" className="btn btn-primary" disabled={saving}>
            {saving ? <Loader2 size={15} className="spin" /> : <Plus size={15} />}
            {saving ? 'Saving…' : 'Create artifact'}
          </button>
        </>
      }
    >
      <form id="new-artifact-form" className="artifact-form" onSubmit={submit} noValidate>
        {error ? (
          <div className="form-error" role="alert">
            <AlertTriangle size={15} />
            <span>{error}</span>
          </div>
        ) : null}

        <div className="form-row">
          <label className="field field-wide">
            <span>Title</span>
            <input
              className="input"
              value={form.title}
              onChange={(e) => set({ title: e.target.value })}
              placeholder="e.g. Q3 launch plan"
              maxLength={140}
              data-autofocus
            />
          </label>
          <div className="field field-sm kind-select-field">
            <span>Kind</span>
            <div className="kind-select">
              <button type="button" className={cn('input kind-select-btn', kindOpen && 'is-open')} onClick={() => setKindOpen((v) => !v)} aria-expanded={kindOpen}>
                <span className="kind-select-value">
                  <ActiveIcon size={14} style={{ color: activeMeta.color }} />
                  {activeMeta.label}
                </span>
                <span className="kind-select-caret">▾</span>
              </button>
              {kindOpen ? (
                <>
                  <div className="kind-select-scrim" onClick={() => setKindOpen(false)} aria-hidden="true" />
                  <div className="kind-select-menu" role="listbox" aria-label="Artifact kind">
                    {KINDS.map((k) => {
                      const km = KIND_META[k] || KIND_META.text;
                      const Icon = km.icon;
                      return (
                        <button
                          key={k}
                          type="button"
                          role="option"
                          aria-selected={form.kind === k}
                          className={cn('kind-select-option', form.kind === k && 'is-active')}
                          onClick={() => pickKind(k)}
                        >
                          <Icon size={15} style={{ color: km.color }} />
                          <span>
                            <strong>{km.label}</strong>
                            <em>{KIND_BLURB[k]}</em>
                          </span>
                          {form.kind === k ? <Check size={14} /> : null}
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>

        <div className="form-row">
          <label className="field field-wide">
            <span>Description <em className="field-optional">optional</em></span>
            <input
              className="input"
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
              placeholder="One-line summary of what this artifact is for"
              maxLength={300}
            />
          </label>
          {form.kind === 'code' ? (
            <label className="field field-sm">
              <span>Language</span>
              <input
                className="input"
                value={form.language}
                onChange={(e) => set({ language: e.target.value })}
                placeholder="javascript"
                maxLength={32}
              />
            </label>
          ) : null}
        </div>

        <label className="field">
          <span className="field-label-row">
            <span>Content</span>
            <em className={cn('field-counter', overLimit && 'is-over')}>
              {formatNumber(form.content.length)} / 600,000
            </em>
          </span>
          <textarea
            className="input artifact-form-area"
            value={form.content}
            onChange={(e) => set({ content: e.target.value })}
            placeholder={KIND_EXAMPLES[form.kind]}
            spellCheck={false}
          />
        </label>
        <p className="field-hint">
          <Sparkles size={12} /> {KIND_BLURB[form.kind]}. You can edit, download or delete it later from the Library.
        </p>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Memory modal                                                        */
/* ------------------------------------------------------------------ */

function MemoryModal({ open, memory, onClose, onSaved }) {
  const { notify } = useApp();
  const editing = Boolean(memory);
  const [content, setContent] = useState('');
  const [category, setCategory] = useState('fact');
  const [hemisphere, setHemisphere] = useState('auto');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setContent(memory?.content || '');
    setCategory(memory?.category || 'fact');
    setHemisphere(memory?.hemisphere || 'auto');
    setError('');
    setSaving(false);
  }, [open, memory]);

  const submit = async (e) => {
    e.preventDefault();
    if (saving) return;
    const text = content.trim();
    if (text.length < 3) {
      setError('Write at least a few characters so it is useful later.');
      return;
    }
    if (text.length > 400) {
      setError('Keep memories under 400 characters — shorter ones are easier to use.');
      return;
    }
    setError('');
    setSaving(true);
    try {
      const payload = { content: text, category, ...(hemisphere !== 'auto' ? { hemisphere } : {}) };
      const data = editing
        ? await api.patch(`/memories/${memory.id}`, payload)
        : await api.post('/memories', payload);
      notify(editing ? 'Memory updated.' : 'Memory saved.', 'success');
      onSaved?.(data.memory, editing);
    } catch (err) {
      setError(err?.message || 'Could not save this memory.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={saving ? () => {} : onClose}
      title={editing ? 'Edit memory' : 'Add a memory'}
      subtitle={withBrand('Memories are small durable notes BolBhai carries into future chats. You stay in control of every one.')}
      size="md"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="memory-form" className="btn btn-primary" disabled={saving}>
            {saving ? <Loader2 size={15} className="spin" /> : editing ? <Check size={15} /> : <Brain size={15} />}
            {saving ? 'Saving…' : editing ? 'Save changes' : 'Save memory'}
          </button>
        </>
      }
    >
      <form id="memory-form" className="memory-form" onSubmit={submit} noValidate>
        {error ? (
          <div className="form-error" role="alert">
            <AlertTriangle size={15} />
            <span>{error}</span>
          </div>
        ) : null}
        <label className="field">
          <span className="field-label-row">
            <span>Memory</span>
            <em className={cn('field-counter', content.trim().length > 400 && 'is-over')}>{content.trim().length} / 400</em>
          </span>
          <textarea
            className="input memory-textarea"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="e.g. Prefers concise answers with numbers first and no fluff."
            maxLength={460}
            data-autofocus
          />
        </label>
        <div className="field">
          <span>Category</span>
          <div className="category-picker" role="radiogroup" aria-label="Memory category">
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={category === c.id}
                className={cn('category-option', category === c.id && 'is-active')}
                onClick={() => setCategory(c.id)}
              >
                <strong>{c.label}</strong>
                <em>{c.hint}</em>
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span>Hemisphere routing</span>
          <div className="category-picker" role="radiogroup" aria-label="Hemisphere routing">
            {HEMISPHERES.map((h) => (
              <button
                key={h.id}
                type="button"
                role="radio"
                aria-checked={hemisphere === h.id}
                className={cn('category-option', hemisphere === h.id && 'is-active')}
                onClick={() => setHemisphere(h.id)}
              >
                <strong>{h.label}</strong>
                <em>{h.hint}</em>
              </button>
            ))}
          </div>
        </div>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Card components                                                     */
/* ------------------------------------------------------------------ */

function ArtifactCard({ artifact, onOpen, onDelete, onDownload, downloading }) {
  const meta = KIND_META[artifact.kind] || KIND_META.text;
  const Icon = meta.icon;
  return (
    <article className="lib-card artifact-card" onClick={() => onOpen(artifact)} role="button" tabIndex={0} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen(artifact))}>
      <div className="lib-card-top">
        <span className={`lib-card-icon kind-${artifact.kind}`} style={{ color: meta.color }}>
          <Icon size={19} />
        </span>
        <div className="lib-card-head">
          <h3 title={artifact.title}>{artifact.title}</h3>
          <KindBadge kind={artifact.kind} />
        </div>
        <span className="lib-card-open" aria-hidden="true">
          <ArrowUpRight size={15} />
        </span>
      </div>
      <p className={cn('lib-card-desc', !artifact.description && 'is-muted')}>
        {artifact.description || `${meta.label} · ${formatNumber(artifact.chars || 0)} characters`}
      </p>
      <div className="lib-card-foot">
        <span className="lib-card-meta">
          <Clock size={12} /> {timeAgo(artifact.updatedAt || artifact.createdAt)}
        </span>
        <span className="lib-card-meta">{formatNumber(artifact.chars || 0)} chars</span>
        <span className={cn('lib-source-pill', artifact.source === 'user' ? 'is-user' : 'is-agent')}>
          {artifact.source === 'user' ? 'By you' : withBrand('By BolBhai')}
        </span>
        <span className="lib-card-actions" onClick={(e) => e.stopPropagation()}>
          <button type="button" className="icon-btn icon-btn-xs" title="Download" aria-label={`Download ${artifact.title}`} onClick={(e) => onDownload(artifact, e)} disabled={downloading}>
            {downloading ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
          </button>
          <button type="button" className="icon-btn icon-btn-xs icon-btn-danger" title="Delete" aria-label={`Delete ${artifact.title}`} onClick={(e) => onDelete(artifact, e)}>
            <Trash2 size={13} />
          </button>
        </span>
      </div>
    </article>
  );
}

function MemoryCard({ memory, onEdit, onDelete }) {
  const hemi = memory.hemisphere || (memory.category === 'preference' || memory.category === 'context' ? 'right' : 'left');
  return (
    <article className="lib-card memory-card">
      <div className="memory-card-top">
        <span className={`memory-cat cat-${memory.category}`}>{CATEGORY_LABEL[memory.category] || memory.category}</span>
        <span className={`memory-hemi hemi-${hemi}`}>{HEMISPHERE_BADGE[hemi] || hemi}</span>
        <span className={cn('lib-source-pill', memory.source === 'user' ? 'is-user' : 'is-agent')}>
          {memory.source === 'user' ? 'Added by you' : withBrand('Saved by BolBhai')}
        </span>
        <span className="memory-card-actions">
          <button type="button" className="icon-btn icon-btn-xs" title="Edit memory" aria-label="Edit memory" onClick={() => onEdit(memory)}>
            <Pencil size={13} />
          </button>
          <button type="button" className="icon-btn icon-btn-xs icon-btn-danger" title="Delete memory" aria-label="Delete memory" onClick={() => onDelete(memory)}>
            <Trash2 size={13} />
          </button>
        </span>
      </div>
      <p className="memory-content">{memory.content}</p>
      <div className="memory-foot">
        <span>
          <Clock size={12} /> Updated {timeAgo(memory.updatedAt || memory.createdAt)}
        </span>
        {memory.synapseCount > 0 ? (
          <span title={`Consolidation stability: ${memory.stability || 21} days`}>
            {memory.synapseCount} synapse{memory.synapseCount === 1 ? '' : 's'}
            {memory.callosalCount > 0 ? ` · ${memory.callosalCount} callosal` : ''}
          </span>
        ) : memory.createdAt ? (
          <span title={formatDateTime(memory.createdAt)}>Added {formatDateTime(memory.createdAt)}</span>
        ) : null}
      </div>
    </article>
  );
}

function CardSkeletons({ count = 6, tall = false }) {
  return (
    <div className="lib-grid" aria-hidden="true">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className={cn('lib-card lib-card-skeleton', tall && 'is-tall')}>
          <div className="skeleton skeleton-pill" />
          <div className="skeleton skeleton-line w-70" />
          <div className="skeleton skeleton-line w-90" />
          <div className="skeleton skeleton-line w-40" />
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export default function Library() {
  const { user, notify, words } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get('tab') === 'memories' ? 'memories' : 'artifacts';

  const [overview, setOverview] = useState(null);

  // Artifacts
  const [artifacts, setArtifacts] = useState([]);
  const [artLoading, setArtLoading] = useState(true);
  const [artError, setArtError] = useState('');
  const [artQuery, setArtQuery] = useState('');
  const [artKind, setArtKind] = useState('all');
  const [newOpen, setNewOpen] = useState(false);
  const [artifactModal, setArtifactModal] = useState(null);
  const [deletingArtifact, setDeletingArtifact] = useState(null);
  const [artifactDeleteBusy, setArtifactDeleteBusy] = useState(false);
  const [downloadingId, setDownloadingId] = useState('');
  const artReq = useRef(0);
  const artSearchRef = useRef(null);
  const memSearchRef = useRef(null);

  // Memories
  const [memories, setMemories] = useState([]);
  const [memLoading, setMemLoading] = useState(true);
  const [memError, setMemError] = useState('');
  const [memQuery, setMemQuery] = useState('');
  const [memCategory, setMemCategory] = useState('all');
  const [memHemisphere, setMemHemisphere] = useState('all');
  const [brainNetwork, setBrainNetwork] = useState(null);
  const [brainLoading, setBrainLoading] = useState(false);
  const [memModal, setMemModal] = useState(null);
  const [deletingMemory, setDeletingMemory] = useState(null);
  const [memoryDeleteBusy, setMemoryDeleteBusy] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const memReq = useRef(0);

  const loadOverview = useCallback(async () => {
    try {
      const data = await api.get('/meta/overview');
      setOverview(data.counts || null);
    } catch {
      /* counts are optional */
    }
  }, []);

  const loadArtifacts = useCallback(
    async (q = artQuery, kind = artKind) => {
      const reqId = ++artReq.current;
      setArtLoading(true);
      setArtError('');
      try {
        const params = new URLSearchParams();
        if (q.trim()) params.set('q', q.trim());
        if (kind !== 'all') params.set('kind', kind);
        params.set('limit', '100');
        const data = await api.get(`/artifacts?${params.toString()}`);
        if (reqId !== artReq.current) return;
        setArtifacts(data.artifacts || []);
      } catch (err) {
        if (reqId !== artReq.current) return;
        if (err?.status !== 401) setArtError(err?.message || 'Could not load your artifacts.');
      } finally {
        if (reqId === artReq.current) setArtLoading(false);
      }
    },
    [artQuery, artKind],
  );

  const loadBrainNetwork = useCallback(async () => {
    setBrainLoading(true);
    try {
      const data = await api.get('/memories/network');
      setBrainNetwork(data);
    } catch {
      /* neural map is optional */
    } finally {
      setBrainLoading(false);
    }
  }, []);

  const loadMemories = useCallback(
    async (q = memQuery, category = memCategory, hemisphere = memHemisphere) => {
      const reqId = ++memReq.current;
      setMemLoading(true);
      setMemError('');
      try {
        const params = new URLSearchParams();
        if (q.trim()) params.set('q', q.trim());
        if (category !== 'all') params.set('category', category);
        if (hemisphere !== 'all') params.set('hemisphere', hemisphere);
        const data = await api.get(`/memories?${params.toString()}`);
        if (reqId !== memReq.current) return;
        setMemories(data.memories || []);
      } catch (err) {
        if (reqId !== memReq.current) return;
        if (err?.status !== 401) setMemError(err?.message || 'Could not load your memories.');
      } finally {
        if (reqId === memReq.current) setMemLoading(false);
      }
    },
    [memQuery, memCategory, memHemisphere],
  );

  useEffect(() => {
    document.title = 'Library · BolBhai';
    loadOverview();
    return () => {
      document.title = 'BolBhai — The autonomous AI workspace';
    };
  }, [loadOverview]);

  useEffect(() => {
    if (tab !== 'artifacts') return undefined;
    const t = setTimeout(() => loadArtifacts(artQuery, artKind), artQuery ? 200 : 0);
    return () => clearTimeout(t);
  }, [tab, artQuery, artKind, loadArtifacts]);

  useEffect(() => {
    if (tab !== 'memories') return undefined;
    const t = setTimeout(() => loadMemories(memQuery, memCategory, memHemisphere), memQuery ? 200 : 0);
    return () => clearTimeout(t);
  }, [tab, memQuery, memCategory, memHemisphere, loadMemories]);

  useEffect(() => {
    if (tab !== 'memories') return;
    loadBrainNetwork();
  }, [tab, loadBrainNetwork]);

  // ?new=1 opens the new artifact modal once, then cleans the URL.
  useEffect(() => {
    if (searchParams.get('new') !== '1') return;
    setNewOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete('new');
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const setTab = (next) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'memories') params.set('tab', 'memories');
    else params.delete('tab');
    setSearchParams(params, { replace: true });
  };

  const refreshAll = () => {
    loadOverview();
    if (tab === 'artifacts') loadArtifacts(artQuery, artKind);
    else {
      loadMemories(memQuery, memCategory, memHemisphere);
      loadBrainNetwork();
    }
  };

  const onArtifactCreated = (artifact) => {
    setNewOpen(false);
    setArtKind('all');
    if (artQuery) {
      setArtQuery('');
    } else {
      setArtifacts((prev) => [artifact, ...prev.filter((a) => a.id !== artifact.id)]);
    }
    loadOverview();
    if (artifact) setArtifactModal({ id: artifact.id });
  };

  const onArtifactChanged = (updated) => {
    setArtifacts((prev) => prev.map((a) => (a.id === updated.id ? { ...a, ...updated, content: undefined } : a)));
  };

  const onArtifactDeleted = (id) => {
    setArtifacts((prev) => prev.filter((a) => a.id !== id));
    loadOverview();
  };

  const confirmDeleteArtifact = async () => {
    if (!deletingArtifact) return;
    setArtifactDeleteBusy(true);
    try {
      await api.delete(`/artifacts/${deletingArtifact.id}`);
      onArtifactDeleted(deletingArtifact.id);
      notify('Artifact deleted.', 'success');
      setDeletingArtifact(null);
    } catch (err) {
      notify(err?.message || 'Could not delete the artifact.', 'error');
    } finally {
      setArtifactDeleteBusy(false);
    }
  };

  const downloadArtifact = async (artifact, e) => {
    e?.stopPropagation?.();
    if (downloadingId) return;
    setDownloadingId(artifact.id);
    try {
      const data = await api.get(`/artifacts/${artifact.id}`);
      const full = data.artifact || artifact;
      const filename = `${safeFilename(full.title || 'artifact')}.${artifactExtension(full.kind, full.language)}`;
      downloadBlob(filename, full.content || '', `${artifactMime(full.kind, full.language)};charset=utf-8`);
    } catch (err) {
      notify(err?.message || 'Could not download the artifact.', 'error');
    } finally {
      setDownloadingId('');
    }
  };

  const onMemorySaved = (memory, wasEdit) => {
    setMemModal(null);
    if (wasEdit) setMemories((prev) => prev.map((m) => (m.id === memory.id ? memory : m)));
    else setMemories((prev) => [memory, ...prev.filter((m) => m.id !== memory.id)]);
    loadOverview();
    loadBrainNetwork();
  };

  const confirmDeleteMemory = async () => {
    if (!deletingMemory) return;
    setMemoryDeleteBusy(true);
    try {
      await api.delete(`/memories/${deletingMemory.id}`);
      setMemories((prev) => prev.filter((m) => m.id !== deletingMemory.id));
      setDeletingMemory(null);
      loadOverview();
      loadBrainNetwork();
      notify('Memory forgotten.', 'success');
    } catch (err) {
      notify(err?.message || 'Could not delete this memory.', 'error');
    } finally {
      setMemoryDeleteBusy(false);
    }
  };

  const confirmClearMemories = async () => {
    setClearing(true);
    try {
      await api.delete('/memories');
      setMemories([]);
      setBrainNetwork(null);
      setClearOpen(false);
      loadOverview();
      notify('All memories cleared.', 'success');
    } catch (err) {
      notify(err?.message || 'Could not clear memories.', 'error');
    } finally {
      setClearing(false);
    }
  };

  const kindCounts = useMemo(() => {
    if (artLoading || artQuery.trim() || artKind !== 'all') return null;
    const counts = { all: artifacts.length };
    for (const a of artifacts) counts[a.kind] = (counts[a.kind] || 0) + 1;
    return counts;
  }, [artifacts, artLoading, artQuery, artKind]);

  const memoryOff = user?.prefs?.memoryEnabled === false;
  const stats = overview || {};

  return (
    <div className="page lib-page">
      <div className="page-inner">
        <header className="page-head">
          <Orrery shape="shelf" className="orrery-page" />
          <div className="page-head-copy">
            <span className="section-kicker">Your workspace assets</span>
            <h1 className="page-title">Library</h1>
            <p className="page-sub">Every artifact and memory your workspace has built — ready to preview, edit, download or forget.</p>
          </div>
          <div className="page-head-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={refreshAll} title="Refresh">
              <RefreshCw size={14} className={artLoading || memLoading ? 'spin' : ''} />
              Refresh
            </button>
            {tab === 'artifacts' ? (
              <button type="button" className="btn btn-primary" onClick={() => setNewOpen(true)}>
                <FilePlus2 size={16} />
                New artifact
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => setMemModal({ memory: null })}>
                <Brain size={16} />
                Add memory
              </button>
            )}
          </div>
        </header>

        <div className="lib-stats">
          <div className="lib-stat">
            <span className="lib-stat-icon amber"><FilePlus2 size={16} /></span>
            <div>
              <strong>{stats.artifacts ?? artifacts.length}</strong>
              <span>Artifacts</span>
            </div>
          </div>
          <div className="lib-stat">
            <span className="lib-stat-icon violet"><Brain size={16} /></span>
            <div>
              <strong>{stats.memories ?? memories.length}</strong>
              <span>Memories</span>
            </div>
          </div>
          <div className="lib-stat">
            <span className="lib-stat-icon mint"><Layers size={16} /></span>
            <div>
              <strong>{stats.conversations ?? '—'}</strong>
              <span>Conversations</span>
            </div>
          </div>
          <div className="lib-stat">
            <span className="lib-stat-icon cyan"><Clock size={16} /></span>
            <div>
              <strong>{stats.schedules ?? '—'}</strong>
              <span>Automations</span>
            </div>
          </div>
        </div>

        <div className="lib-tabs-row">
          <div className="segmented lib-tabs" role="tablist" aria-label="Library sections">
            <button type="button" role="tab" aria-selected={tab === 'artifacts'} className={cn('segmented-btn', tab === 'artifacts' && 'is-active')} onClick={() => setTab('artifacts')}>
              <FilePlus2 size={14} /> Artifacts
              <span className="seg-count">{stats.artifacts ?? artifacts.length}</span>
            </button>
            <button type="button" role="tab" aria-selected={tab === 'memories'} className={cn('segmented-btn', tab === 'memories' && 'is-active')} onClick={() => setTab('memories')}>
              <Brain size={14} /> Memories
              <span className="seg-count">{stats.memories ?? memories.length}</span>
            </button>
          </div>

          {tab === 'artifacts' ? (
            <div className="lib-tools search-with-words">
              <div className="search-field">
                <Search size={15} />
                <input ref={artSearchRef} value={artQuery} onChange={(e) => setArtQuery(e.target.value)} placeholder="Search artifacts…" aria-label="Search artifacts" />
                {artQuery ? (
                  <button type="button" onClick={() => setArtQuery('')} aria-label="Clear artifact search">
                    <X size={13} />
                  </button>
                ) : null}
              </div>
              <WordSuggest texts={words.artifacts} value={artQuery} onChange={setArtQuery} inputRef={artSearchRef} />
            </div>
          ) : (
            <div className="lib-tools search-with-words">
              <div className="search-field">
                <Search size={15} />
                <input ref={memSearchRef} value={memQuery} onChange={(e) => setMemQuery(e.target.value)} placeholder="Search memories…" aria-label="Search memories" />
                {memQuery ? (
                  <button type="button" onClick={() => setMemQuery('')} aria-label="Clear memory search">
                    <X size={13} />
                  </button>
                ) : null}
              </div>
              <WordSuggest texts={words.memories} value={memQuery} onChange={setMemQuery} inputRef={memSearchRef} />
            </div>
          )}
        </div>

        {tab === 'artifacts' ? (
          <section className="lib-section" aria-label="Artifacts">
            <div className="filter-chips" role="tablist" aria-label="Filter artifacts by kind">
              <button type="button" className={cn('filter-chip', artKind === 'all' && 'is-active')} onClick={() => setArtKind('all')}>
                All{kindCounts ? <em>{kindCounts.all}</em> : null}
              </button>
              {KINDS.map((k) => {
                const km = KIND_META[k];
                const Icon = km.icon;
                return (
                  <button key={k} type="button" className={cn('filter-chip', artKind === k && 'is-active')} onClick={() => setArtKind(k)}>
                    <Icon size={13} style={{ color: artKind === k ? undefined : km.color }} />
                    {km.label}
                    {kindCounts && kindCounts[k] ? <em>{kindCounts[k]}</em> : null}
                  </button>
                );
              })}
            </div>

            {artLoading && artifacts.length === 0 ? (
              <CardSkeletons count={6} />
            ) : artError ? (
              <div className="lib-empty lib-empty-error">
                <span className="lib-empty-icon"><AlertTriangle size={24} /></span>
                <h3>Could not load artifacts</h3>
                <p>{artError}</p>
                <button type="button" className="btn btn-ghost" onClick={() => loadArtifacts(artQuery, artKind)}>
                  <RefreshCw size={14} /> Try again
                </button>
              </div>
            ) : artifacts.length === 0 ? (
              <div className="lib-empty">
                <span className="lib-empty-icon"><FolderOpen size={26} /></span>
                <h3>{artQuery.trim() || artKind !== 'all' ? 'No artifacts match that filter' : 'Your Library is ready for its first artifact'}</h3>
                <p>
                  {artQuery.trim() || artKind !== 'all'
                    ? 'Try a broader search or a different kind.'
                    : withBrand('Ask BolBhai in Create or Agent mode to build a dashboard, brief or dataset — or create one yourself.')}
                </p>
                <div className="lib-empty-actions">
                  {artQuery.trim() || artKind !== 'all' ? (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => {
                        setArtQuery('');
                        setArtKind('all');
                      }}
                    >
                      Clear filters
                    </button>
                  ) : (
                    <>
                      <button type="button" className="btn btn-primary" onClick={() => setNewOpen(true)}>
                        <Plus size={15} /> New artifact
                      </button>
                      <Link to="/app" state={{ newChat: Date.now() }} className="btn btn-ghost">
                        <Sparkles size={15} /> <span>{withBrand('Ask BolBhai to build one')}</span>
                      </Link>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="lib-result-line">
                  <span>
                    {artifacts.length} artifact{artifacts.length === 1 ? '' : 's'}
                    {artLoading ? ' · refreshing…' : ''}
                  </span>
                  {(artQuery.trim() || artKind !== 'all') && (
                    <button type="button" className="link-btn" onClick={() => { setArtQuery(''); setArtKind('all'); }}>
                      Reset filters
                    </button>
                  )}
                </div>
                <div className="lib-grid">
                  {artifacts.map((a) => (
                    <ArtifactCard
                      key={a.id}
                      artifact={a}
                      onOpen={(art) => setArtifactModal({ id: art.id })}
                      onDelete={(art, e) => {
                        e.stopPropagation();
                        setDeletingArtifact(art);
                      }}
                      onDownload={downloadArtifact}
                      downloading={downloadingId === a.id}
                    />
                  ))}
                </div>
              </>
            )}
          </section>
        ) : (
          <section className="lib-section" aria-label="Memories">
            {memoryOff ? (
              <div className="lib-banner">
                <Info size={16} />
                <div>
                  <strong>Memory is turned off</strong>
                  <span><BrandName /> will not read or save memories in chats until you turn it back on in Settings. You can still manage existing ones here.</span>
                </div>
                <Link to="/settings" className="btn btn-ghost btn-sm">
                  Open Settings
                </Link>
              </div>
            ) : (
              <div className="lib-banner lib-banner-muted">
                <Brain size={16} />
                <div>
                  <strong>Your memory, your rules</strong>
                  <span>These notes are shared with <BrandName /> across chats. Edit anything that drifted, or forget it entirely.</span>
                </div>
                {memories.length > 0 ? (
                  <button type="button" className="btn btn-ghost btn-sm btn-danger-ghost" onClick={() => setClearOpen(true)}>
                    <Trash2 size={14} /> Clear all
                  </button>
                ) : null}
              </div>
            )}

            <BrainMap
              network={brainNetwork}
              loading={brainLoading}
              activeHemisphere={memHemisphere}
              onSelectHemisphere={setMemHemisphere}
            />

            <div className="filter-chips" role="tablist" aria-label="Filter memories by category and hemisphere">
              <button type="button" className={cn('filter-chip', memCategory === 'all' && 'is-active')} onClick={() => setMemCategory('all')}>
                All
              </button>
              {CATEGORIES.map((c) => (
                <button key={c.id} type="button" className={cn('filter-chip', memCategory === c.id && 'is-active')} onClick={() => setMemCategory(c.id)}>
                  {c.label}
                </button>
              ))}
              <span className="filter-sep" aria-hidden="true" />
              {['left', 'right', 'bilateral'].map((h) => (
                <button
                  key={h}
                  type="button"
                  className={cn('filter-chip', `is-hemi-${h}`, memHemisphere === h && 'is-active')}
                  onClick={() => setMemHemisphere((curr) => (curr === h ? 'all' : h))}
                >
                  {HEMISPHERE_BADGE[h]}
                </button>
              ))}
            </div>

            {memLoading && memories.length === 0 ? (
              <CardSkeletons count={4} tall />
            ) : memError ? (
              <div className="lib-empty lib-empty-error">
                <span className="lib-empty-icon"><AlertTriangle size={24} /></span>
                <h3>Could not load memories</h3>
                <p>{memError}</p>
                <button type="button" className="btn btn-ghost" onClick={() => loadMemories(memQuery, memCategory, memHemisphere)}>
                  <RefreshCw size={14} /> Try again
                </button>
              </div>
            ) : memories.length === 0 ? (
              <div className="lib-empty">
                <span className="lib-empty-icon"><Brain size={26} /></span>
                <h3>{memQuery.trim() || memCategory !== 'all' || memHemisphere !== 'all' ? 'No memories match that filter' : 'Nothing saved to memory yet'}</h3>
                <p>
                  {memQuery.trim() || memCategory !== 'all' || memHemisphere !== 'all'
                    ? 'Try a different search, category, or hemisphere.'
                    : withBrand('When you tell BolBhai to remember something — or it spots a durable preference — it shows up here. You can also add one yourself.')}
                </p>
                <div className="lib-empty-actions">
                  {memQuery.trim() || memCategory !== 'all' || memHemisphere !== 'all' ? (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => {
                        setMemQuery('');
                        setMemCategory('all');
                        setMemHemisphere('all');
                      }}
                    >
                      Clear filters
                    </button>
                  ) : (
                    <button type="button" className="btn btn-primary" onClick={() => setMemModal({ memory: null })}>
                      <Plus size={15} /> Add memory
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="lib-result-line">
                  <span>
                    {memories.length} memor{memories.length === 1 ? 'y' : 'ies'}
                    {memLoading ? ' · refreshing…' : ''}
                  </span>
                  {(memQuery.trim() || memCategory !== 'all' || memHemisphere !== 'all') && (
                    <button type="button" className="link-btn" onClick={() => { setMemQuery(''); setMemCategory('all'); setMemHemisphere('all'); }}>
                      Reset filters
                    </button>
                  )}
                </div>
                <div className="lib-grid lib-grid-memories">
                  {memories.map((m) => (
                    <MemoryCard key={m.id} memory={m} onEdit={(mem) => setMemModal({ memory: mem })} onDelete={(mem) => setDeletingMemory(mem)} />
                  ))}
                </div>
              </>
            )}
          </section>
        )}
      </div>

      <NewArtifactModal open={newOpen} onClose={() => setNewOpen(false)} onCreated={onArtifactCreated} />

      <MemoryModal
        open={Boolean(memModal)}
        memory={memModal?.memory || null}
        onClose={() => setMemModal(null)}
        onSaved={onMemorySaved}
      />

      {artifactModal ? (
        <ArtifactModal
          artifactId={artifactModal.id}
          onClose={() => setArtifactModal(null)}
          onChanged={onArtifactChanged}
          onDeleted={onArtifactDeleted}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(deletingArtifact)}
        onClose={() => (artifactDeleteBusy ? null : setDeletingArtifact(null))}
        onConfirm={confirmDeleteArtifact}
        loading={artifactDeleteBusy}
        title={`Delete “${deletingArtifact?.title || 'artifact'}”?`}
        message="This permanently removes the artifact from your Library. This action cannot be undone."
        confirmLabel="Delete artifact"
      />

      <ConfirmDialog
        open={Boolean(deletingMemory)}
        onClose={() => (memoryDeleteBusy ? null : setDeletingMemory(null))}
        onConfirm={confirmDeleteMemory}
        loading={memoryDeleteBusy}
        title="Forget this memory?"
        message={withBrand('BolBhai will stop carrying this note into future conversations. This cannot be undone.')}
        confirmLabel="Forget memory"
      />

      <ConfirmDialog
        open={clearOpen}
        onClose={() => (clearing ? null : setClearOpen(false))}
        onConfirm={confirmClearMemories}
        loading={clearing}
        title="Clear all memories?"
        message="Every saved memory is removed permanently. Chats, artifacts and automations are not touched."
        confirmLabel="Clear all memories"
      />
    </div>
  );
}
