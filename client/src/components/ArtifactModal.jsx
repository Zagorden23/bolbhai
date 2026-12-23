import { useEffect, useMemo, useState } from 'react';
import {
  AppWindow,
  Braces,
  Check,
  Code2,
  Copy,
  Download,
  FileCode2,
  FileText,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  Pencil,
  ScrollText,
  Table2,
  Trash2,
  X,
  Loader2,
} from 'lucide-react';
import { api } from '../lib/api.js';
import { copyText, downloadBlob, safeFilename, artifactExtension, artifactMime, formatDateTime } from '../lib/utils.js';
import { useApp } from '../context/AppContext.jsx';
import Modal from './Modal.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import Markdown from './Markdown.jsx';

export const KIND_META = {
  html: { label: 'HTML App', icon: AppWindow, color: '#f6b76b' },
  markdown: { label: 'Document', icon: FileText, color: '#aac9f0' },
  code: { label: 'Code', icon: FileCode2, color: '#9de8b8' },
  svg: { label: 'SVG Graphic', icon: ImageIcon, color: '#ffae7a' },
  json: { label: 'JSON', icon: Braces, color: '#ffe08a' },
  csv: { label: 'Dataset', icon: Table2, color: '#d8bdf5' },
  text: { label: 'Text', icon: ScrollText, color: '#cdb094' },
};

export function KindBadge({ kind }) {
  const meta = KIND_META[kind] || KIND_META.text;
  const Icon = meta.icon;
  return (
    <span className={`kind-badge kind-${kind}`}>
      <Icon size={12} />
      {meta.label}
    </span>
  );
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let inQuotes = false;
  const src = String(text || '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n') {
      row.push(cur);
      cur = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      if (rows.length >= 600) break;
    } else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) {
    row.push(cur);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
  }
  return rows;
}

export function ArtifactPreview({ artifact, height = 'min(64vh, 720px)' }) {
  const content = artifact?.content || '';
  const kind = artifact?.kind || 'text';

  if (!content.trim()) {
    return (
      <div className="artifact-empty">
        <ScrollText size={26} />
        <p>This artifact is empty.</p>
      </div>
    );
  }

  if (kind === 'html') {
    return (
      <iframe
        className="artifact-frame"
        style={{ height }}
        title={artifact.title || 'HTML artifact preview'}
        srcDoc={content}
        sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock"
        referrerPolicy="no-referrer"
      />
    );
  }

  if (kind === 'svg') {
    const doc = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:transparent;overflow:hidden;}body{display:flex;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;}svg{max-width:100%;max-height:100%;height:auto;}</style></head><body>${content}</body></html>`;
    return (
      <iframe
        className="artifact-frame artifact-frame-svg"
        style={{ height }}
        title={artifact.title || 'SVG artifact preview'}
        srcDoc={doc}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
      />
    );
  }

  if (kind === 'markdown') {
    return (
      <div className="artifact-doc" style={{ maxHeight: height }}>
        <Markdown>{content}</Markdown>
      </div>
    );
  }

  if (kind === 'csv') {
    const rows = parseCsv(content);
    if (!rows.length) return <pre className="artifact-code"><code>{content}</code></pre>;
    const head = rows[0];
    const body = rows.slice(1);
    return (
      <div className="artifact-table-wrap" style={{ maxHeight: height }}>
        <table className="artifact-table">
          <thead>
            <tr>
              {head.map((cell, i) => (
                <th key={i}>{cell}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((r, ri) => (
              <tr key={ri}>
                {head.map((_, ci) => (
                  <td key={ci}>{r[ci] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  let display = content;
  if (kind === 'json') {
    try {
      display = JSON.stringify(JSON.parse(content), null, 2);
    } catch {
      display = content;
    }
  }
  return (
    <div className="artifact-code-wrap" style={{ maxHeight: height }}>
      <pre className="artifact-code">
        <code>{display}</code>
      </pre>
    </div>
  );
}

export default function ArtifactModal({ artifactId, initialArtifact = null, onClose, onChanged, onDeleted }) {
  const { notify } = useApp();
  const id = artifactId || initialArtifact?.id || '';
  const [artifact, setArtifact] = useState(initialArtifact?.content !== undefined ? initialArtifact : null);
  const [loading, setLoading] = useState(!initialArtifact || initialArtifact.content === undefined);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('preview');
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [draft, setDraft] = useState({ title: '', description: '', kind: 'markdown', language: '', content: '' });

  useEffect(() => {
    let alive = true;
    setEditing(false);
    setError('');
    setExpanded(false);
    setTab('preview');
    if (!id) {
      setLoading(false);
      return () => {};
    }
    if (initialArtifact && initialArtifact.content !== undefined) {
      setArtifact(initialArtifact);
      setLoading(false);
      return () => {};
    }
    setLoading(true);
    api
      .get(`/artifacts/${id}`)
      .then((data) => {
        if (!alive) return;
        setArtifact(data.artifact);
        setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err?.message || 'Could not load this artifact.');
        setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const meta = KIND_META[artifact?.kind] || KIND_META.text;
  const tabIsUseful = artifact && artifact.kind !== 'text';

  const startEdit = () => {
    if (!artifact) return;
    setDraft({
      title: artifact.title || '',
      description: artifact.description || '',
      kind: artifact.kind || 'markdown',
      language: artifact.language || '',
      content: artifact.content || '',
    });
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!artifact) return;
    if (!draft.title.trim()) {
      notify('Give the artifact a title.', 'warning');
      return;
    }
    if (!draft.content.trim()) {
      notify('Artifact content cannot be empty.', 'warning');
      return;
    }
    setSaving(true);
    try {
      const data = await api.patch(`/artifacts/${artifact.id}`, draft);
      setArtifact(data.artifact);
      setEditing(false);
      onChanged?.(data.artifact);
      notify('Artifact saved.', 'success');
    } catch (err) {
      notify(err?.message || 'Could not save the artifact.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const onCopy = async () => {
    if (!artifact) return;
    const text = tab === 'source' || artifact.kind !== 'markdown' ? artifact.content : artifact.content;
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  const onDownload = () => {
    if (!artifact) return;
    const filename = `${safeFilename(artifact.title)}.${artifactExtension(artifact.kind, artifact.language)}`;
    downloadBlob(filename, artifact.content, `${artifactMime(artifact.kind, artifact.language)};charset=utf-8`);
  };

  const doDelete = async () => {
    if (!artifact) return;
    setDeleting(true);
    try {
      await api.delete(`/artifacts/${artifact.id}`);
      setConfirmDelete(false);
      notify('Artifact deleted.', 'success');
      onDeleted?.(artifact.id);
      onClose?.();
    } catch (err) {
      notify(err?.message || 'Could not delete the artifact.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Modal
        open
        onClose={onClose}
        size="artifact"
        className={expanded ? 'artifact-modal-expanded' : ''}
        hideClose
      >
        {loading ? (
          <div className="artifact-loading">
            <Loader2 size={24} className="spin" />
            <span>Opening artifact…</span>
          </div>
        ) : error ? (
          <div className="artifact-empty">
            <X size={24} />
            <p>{error}</p>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Close
            </button>
          </div>
        ) : artifact ? (
          <div className="artifact-shell">
            <div className="artifact-topbar">
              <div className="artifact-ident">
                <span className={`artifact-kind-icon kind-${artifact.kind}`} style={{ color: meta.color }}>
                  <meta.icon size={18} />
                </span>
                <div className="artifact-ident-text">
                  {editing ? (
                    <input
                      className="input artifact-title-input"
                      value={draft.title}
                      onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
                      placeholder="Artifact title"
                      maxLength={140}
                      data-autofocus
                    />
                  ) : (
                    <h2 title={artifact.title}>{artifact.title}</h2>
                  )}
                  <div className="artifact-subline">
                    <KindBadge kind={artifact.kind} />
                    <span>{(artifact.chars || artifact.content?.length || 0).toLocaleString()} chars</span>
                    {artifact.updatedAt ? <span>Updated {formatDateTime(artifact.updatedAt)}</span> : null}
                    {artifact.source === 'user' ? <span>Edited by you</span> : null}
                  </div>
                </div>
              </div>
              <div className="artifact-actions">
                {editing ? (
                  <>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(false)} disabled={saving}>
                      Cancel
                    </button>
                    <button type="button" className="btn btn-primary btn-sm" onClick={saveEdit} disabled={saving}>
                      {saving ? <Loader2 size={14} className="spin" /> : <Check size={14} />}
                      Save
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="icon-btn" onClick={onCopy} title="Copy" aria-label="Copy artifact content">
                      {copied ? <Check size={16} /> : <Copy size={16} />}
                    </button>
                    <button type="button" className="icon-btn" onClick={onDownload} title="Download" aria-label="Download artifact">
                      <Download size={16} />
                    </button>
                    <button type="button" className="icon-btn" onClick={startEdit} title="Edit" aria-label="Edit artifact">
                      <Pencil size={16} />
                    </button>
                    <button type="button" className="icon-btn icon-btn-danger" onClick={() => setConfirmDelete(true)} title="Delete" aria-label="Delete artifact">
                      <Trash2 size={16} />
                    </button>
                    <span className="artifact-actions-sep" />
                    <button type="button" className="icon-btn" onClick={() => setExpanded((v) => !v)} title={expanded ? 'Exit full screen' : 'Full screen'} aria-label="Toggle full screen">
                      {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
                    </button>
                    <button type="button" className="icon-btn" onClick={onClose} title="Close" aria-label="Close artifact viewer">
                      <X size={18} />
                    </button>
                  </>
                )}
              </div>
            </div>

            {editing ? (
              <div className="artifact-edit">
                <div className="form-row">
                  <label className="field">
                    <span>Description</span>
                    <input
                      className="input"
                      value={draft.description}
                      onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                      placeholder="One-line summary"
                      maxLength={300}
                    />
                  </label>
                  <label className="field field-sm">
                    <span>Kind</span>
                    <select className="input" value={draft.kind} onChange={(e) => setDraft((d) => ({ ...d, kind: e.target.value }))}>
                      {Object.keys(KIND_META).map((k) => (
                        <option key={k} value={k}>
                          {KIND_META[k].label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {draft.kind === 'code' ? (
                    <label className="field field-sm">
                      <span>Language</span>
                      <input className="input" value={draft.language} onChange={(e) => setDraft((d) => ({ ...d, language: e.target.value }))} placeholder="javascript" />
                    </label>
                  ) : null}
                </div>
                <label className="field">
                  <span>Content</span>
                  <textarea
                    className="input artifact-edit-area"
                    value={draft.content}
                    onChange={(e) => setDraft((d) => ({ ...d, content: e.target.value }))}
                    spellCheck={false}
                  />
                </label>
              </div>
            ) : (
              <>
                {artifact.description ? <p className="artifact-desc">{artifact.description}</p> : null}
                <div className="artifact-tabs">
                  <button type="button" className={tab === 'preview' ? 'active' : ''} onClick={() => setTab('preview')}>
                    <Code2 size={14} /> Preview
                  </button>
                  {tabIsUseful ? (
                    <button type="button" className={tab === 'source' ? 'active' : ''} onClick={() => setTab('source')}>
                      <FileCode2 size={14} /> Source
                    </button>
                  ) : null}
                </div>
                <div className={`artifact-stage ${expanded ? 'artifact-stage-expanded' : ''}`}>
                  {tab === 'source' ? (
                    <div className="artifact-code-wrap" style={{ maxHeight: expanded ? 'none' : 'min(64vh, 720px)' }}>
                      <pre className="artifact-code">
                        <code>{artifact.content}</code>
                      </pre>
                    </div>
                  ) : (
                    <ArtifactPreview artifact={artifact} height={expanded ? 'calc(100vh - 190px)' : 'min(64vh, 720px)'} />
                  )}
                </div>
              </>
            )}
          </div>
        ) : null}
      </Modal>
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={doDelete}
        loading={deleting}
        title={`Delete “${artifact?.title || 'artifact'}”?`}
        message="This permanently removes the artifact from your Library. This action cannot be undone."
        confirmLabel="Delete artifact"
      />
    </>
  );
}
