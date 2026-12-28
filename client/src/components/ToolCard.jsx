import { useState } from 'react';
import {
  AlertTriangle,
  AudioLines,
  Brain,
  Bookmark,
  CalendarClock,
  Check,
  ChevronDown,
  CirclePlay,
  CloudSun,
  Code2,
  Eraser,
  ExternalLink,
  Eye,
  FileCode2,
  FileDown,
  FolderOpen,
  FileText,
  Globe,
  GraduationCap,
  Laptop,
  Layers,
  Loader2,
  LogIn,
  Mail,
  MousePointerClick,
  Pencil,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wrench,
  Clock,
  ArrowUpRight,
} from 'lucide-react';
import { KIND_META } from './ArtifactModal.jsx';
import Found from './Found.jsx';

const TOOL_META = {
  web_search: { icon: Globe, tint: 'blue' },
  read_url: { icon: FileText, tint: 'blue' },
  find_papers: { icon: GraduationCap, tint: 'blue' },
  find_file: { icon: FileDown, tint: 'mint' },
  play_video: { icon: CirclePlay, tint: 'pink' },
  identify_song: { icon: AudioLines, tint: 'pink' },
  get_weather: { icon: CloudSun, tint: 'amber' },
  device_control: { icon: SlidersHorizontal, tint: 'mint' },
  run_javascript: { icon: Code2, tint: 'mint' },
  create_artifact: { icon: Sparkles, tint: 'amber' },
  update_artifact: { icon: Pencil, tint: 'amber' },
  list_artifacts: { icon: Layers, tint: 'amber' },
  read_artifact: { icon: FileText, tint: 'amber' },
  delete_artifact: { icon: Trash2, tint: 'red' },
  save_memory: { icon: Brain, tint: 'violet' },
  search_memories: { icon: Search, tint: 'violet' },
  delete_memory: { icon: Trash2, tint: 'violet' },
  create_schedule: { icon: CalendarClock, tint: 'cyan' },
  list_schedules: { icon: Clock, tint: 'cyan' },
  delete_schedule: { icon: Trash2, tint: 'cyan' },
  send_email: { icon: Mail, tint: 'pink' },
  annotate_screen: { icon: Eye, tint: 'cyan' },
  clear_annotations: { icon: Eraser, tint: 'cyan' },
  karjak_cursor_action: { icon: MousePointerClick, tint: 'amber' },
  web_inspect_dom: { icon: Globe, tint: 'blue' },
  save_routine: { icon: Bookmark, tint: 'violet' },
  list_routines: { icon: Layers, tint: 'violet' },
  delete_routine: { icon: Trash2, tint: 'red' },
  pc_tool: { icon: Laptop, tint: 'mint' },
  desktop: { icon: Laptop, tint: 'mint' },
  ask_sign_in: { icon: LogIn, tint: 'amber' },
  files: { icon: FolderOpen, tint: 'mint' },
};

function shortenArgs(args = {}) {
  const out = {};
  for (const [k, v] of Object.entries(args || {})) {
    if (typeof v === 'string') {
      if (k === 'content' && v.length > 600) out[k] = `[${v.length.toLocaleString()} characters of ${args.kind || 'content'}]`;
      else out[k] = v.length > 1400 ? `${v.slice(0, 1400)}…` : v;
    } else out[k] = v;
  }
  return out;
}

const safeUrl = (url) => (typeof url === 'string' && /^(https?:\/\/|\/api\/)/i.test(url.trim()) ? url.trim() : '#');

export default function ToolCard({ block, live = false, short = false, onOpenArtifact }) {
  const [open, setOpen] = useState(false);
  const meta = TOOL_META[block.name] || { icon: Wrench, tint: 'gray' };
  const Icon = meta.icon;
  const status = block.status || 'done';
  const d = block.display || {};
  const artifact = d.artifact && block.name !== 'read_artifact' ? d.artifact : null;
  const sources = Array.isArray(d.sources) ? d.sources : [];

  let preview = block.preview || '';
  if (!preview) {
    if (status === 'running') preview = 'Working…';
    else if (status === 'error') preview = block.error || d.error || 'Failed';
    else preview = 'Done';
  }

  return (
    <div className={`tool-card tool-${status} tint-${meta.tint}`}>
      <button type="button" className="tool-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="tool-icon">
          <Icon size={15} />
        </span>
        <span className="tool-main">
          <span className="tool-label">{block.label || block.name}</span>
          <span className={`tool-preview ${status === 'error' ? 'is-error' : ''}`}>{preview}</span>
        </span>
        <span className="tool-status">
          {status === 'running' ? (
            <Loader2 size={14} className="spin" />
          ) : status === 'error' ? (
            <AlertTriangle size={14} />
          ) : (
            <Check size={14} />
          )}
          {block.durationMs ? <em>{block.durationMs < 1000 ? `${block.durationMs}ms` : `${(block.durationMs / 1000).toFixed(1)}s`}</em> : null}
          <ChevronDown size={14} className={`tool-chev ${open ? 'open' : ''}`} />
        </span>
      </button>

      <Found display={d} live={live} short={short} />

      {artifact ? (
        <div className="tool-artifact">
          <div className="tool-artifact-info">
            <span className="tool-artifact-glyph" style={{ color: (KIND_META[artifact.kind] || KIND_META.text).color }}>
              <FileCode2 size={17} />
            </span>
            <div>
              <strong>{artifact.title}</strong>
              <span>
                {(KIND_META[artifact.kind] || KIND_META.text).label}
                {artifact.description ? ` · ${artifact.description}` : ''}
              </span>
            </div>
          </div>
          <button type="button" className="btn btn-artifact-open" onClick={() => onOpenArtifact?.(artifact)}>
            Open artifact <ArrowUpRight size={14} />
          </button>
        </div>
      ) : null}

      {open ? (
        <div className="tool-detail">
          {status === 'error' ? <div className="tool-error-line">{block.error || d.error || d.deviceControl?.error || 'The tool failed.'}</div> : null}
          {Object.keys(block.args || {}).length ? (
            <div className="tool-detail-section">
              <span className="tool-detail-label">Input</span>
              <pre>{JSON.stringify(shortenArgs(block.args), null, 2)}</pre>
            </div>
          ) : null}
          {d.output || d.deviceControl?.summary ? (
            <div className="tool-detail-section">
              <span className="tool-detail-label">Output</span>
              <pre>{d.output || d.deviceControl?.summary}</pre>
            </div>
          ) : null}
          {d.saved?.content ? (
            <div className="tool-detail-section">
              <span className="tool-detail-label">Saved memory</span>
              <pre>{d.saved.content}</pre>
            </div>
          ) : null}
          {sources.length ? (
            <div className="tool-detail-section">
              <span className="tool-detail-label">Sources</span>
              <ul className="tool-sources">
                {sources.map((s, i) => (
                  <li key={`${s.url || i}-${i}`}>
                    <a href={safeUrl(s.url)} target="_blank" rel="noopener noreferrer">
                      <span>{s.title || s.url}</span>
                      <ExternalLink size={12} />
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {d.url && block.name === 'read_url' ? (
            <a className="tool-link" href={safeUrl(d.url)} target="_blank" rel="noopener noreferrer">
              {d.url} <ExternalLink size={12} />
            </a>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
