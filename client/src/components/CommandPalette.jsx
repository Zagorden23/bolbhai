import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  BarChart3,
  Clock,
  Command,
  FilePlus2,
  Library,
  MessageSquare,
  Mic,
  Plus,
  Search,
  Settings,
  Sparkles,
  SquarePen,
  X,
  Zap,
} from 'lucide-react';
import Modal from './Modal.jsx';
import WordSuggest from './WordSuggest.jsx';
import { BrandName } from './Logo.jsx';
import { useApp } from '../context/AppContext.jsx';
import { api } from '../lib/api.js';
import { timeAgo } from '../lib/utils.js';

const STATIC_ACTIONS = [
  { id: 'new-chat', label: 'New chat', hint: 'Start a fresh conversation', icon: SquarePen, keywords: 'new chat ask agent', run: (navigate) => navigate('/app', { state: { newChat: Date.now() } }) },
  { id: 'talk', label: 'Talk to BolBhai', hint: 'Live voice call', icon: Mic, keywords: 'talk voice call speak microphone', run: () => window.dispatchEvent(new Event('bb:talk')) },
  { id: 'autopilot', label: 'Open Autopilot', hint: 'Scheduled & recurring tasks', icon: Zap, keywords: 'autopilot schedule automation', run: (navigate) => navigate('/autopilot') },
  { id: 'new-automation', label: 'New automation', hint: 'Schedule a task on autopilot', icon: Clock, keywords: 'new automation schedule cron reminder', run: (navigate) => navigate('/autopilot?new=1') },
  { id: 'library', label: 'Open Library', hint: 'Artifacts & memories', icon: Library, keywords: 'library artifacts files', run: (navigate) => navigate('/library') },
  { id: 'new-artifact', label: 'New artifact', hint: 'Create an HTML app, doc or dataset', icon: FilePlus2, keywords: 'new artifact create html document', run: (navigate) => navigate('/library?new=1') },
  { id: 'memories', label: 'Manage memories', hint: 'What BolBhai remembers about you', icon: Sparkles, keywords: 'memory memories remember', run: (navigate) => navigate('/library?tab=memories') },
  { id: 'insights', label: 'Open Insights', hint: 'Your use by hour, and what BolBhai learned', icon: BarChart3, keywords: 'insights chart usage analytics statistics habits activity', run: (navigate) => navigate('/insights') },
  { id: 'settings', label: 'Open Settings', hint: 'Profile, preferences, security', icon: Settings, keywords: 'settings preferences account password', run: (navigate) => navigate('/settings') },
];

export default function CommandPalette({ open, onClose }) {
  const navigate = useNavigate();
  const { words } = useApp();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [conversations, setConversations] = useState([]);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
    const t = setTimeout(() => inputRef.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const data = await api.get(`/conversations?limit=8${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ''}`);
        if (alive) setConversations(data.conversations || []);
      } catch {
        if (alive) setConversations([]);
      } finally {
        if (alive) setLoading(false);
      }
    }, 140);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [open, query]);

  const actions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return STATIC_ACTIONS;
    return STATIC_ACTIONS.filter((a) => `${a.label} ${a.hint} ${a.keywords}`.toLowerCase().includes(q));
  }, [query]);

  const results = useMemo(() => {
    const list = [];
    for (const a of actions) list.push({ type: 'action', key: `a-${a.id}`, action: a });
    for (const c of conversations.slice(0, 8)) list.push({ type: 'conversation', key: `c-${c.id}`, conversation: c });
    return list;
  }, [actions, conversations]);

  useEffect(() => {
    setActive((prev) => Math.min(Math.max(0, prev), Math.max(0, results.length - 1)));
  }, [results.length]);

  const runItem = (item) => {
    if (!item) return;
    onClose();
    if (item.type === 'action') item.action.run(navigate);
    else navigate(`/app/c/${item.conversation.id}`);
  };

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((p) => (results.length ? (p + 1) % results.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((p) => (results.length ? (p - 1 + results.length) % results.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runItem(results[active]);
    }
  };

  if (!open) return null;

  let flatIndex = -1;
  let lastType = null;

  return (
    <Modal open onClose={onClose} size="palette" hideClose className="palette-modal">
      <div className="palette">
        <div className="palette-search">
          <Search size={18} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search chats or jump to an action…"
            aria-label="Command palette search"
          />
          <kbd>ESC</kbd>
          <button type="button" className="icon-btn palette-close" onClick={onClose} aria-label="Close dialog">
            <X size={18} />
          </button>
        </div>
        <WordSuggest texts={words.chats} value={query} onChange={setQuery} inputRef={inputRef} />
        <div className="palette-list" role="listbox">
          {results.length === 0 && !loading ? (
            <div className="palette-empty">
              <Search size={20} />
              <span>No results for “{query}”. Try another phrase.</span>
            </div>
          ) : null}
          {results.map((item, idx) => {
            const header = item.type !== lastType ? (item.type === 'action' ? 'Actions' : 'Conversations') : null;
            lastType = item.type;
            flatIndex += 1;
            const myIndex = flatIndex;
            if (item.type === 'action') {
              const Icon = item.action.icon;
              return (
                <div key={item.key}>
                  {header ? <div className="palette-group">{header}</div> : null}
                  <button
                    type="button"
                    role="option"
                    aria-selected={active === myIndex}
                    className={`palette-item ${active === myIndex ? 'is-active' : ''}`}
                    onMouseEnter={() => setActive(myIndex)}
                    onClick={() => runItem(item)}
                  >
                    <span className="palette-item-icon">
                      <Icon size={16} />
                    </span>
                    <span className="palette-item-text">
                      <strong>{item.action.label}</strong>
                      <em>{item.action.hint}</em>
                    </span>
                    <ArrowRight size={14} className="palette-arrow" />
                  </button>
                </div>
              );
            }
            const c = item.conversation;
            return (
              <div key={item.key}>
                {header ? <div className="palette-group">{header}</div> : null}
                <button
                  type="button"
                  role="option"
                  aria-selected={active === myIndex}
                  className={`palette-item ${active === myIndex ? 'is-active' : ''}`}
                  onMouseEnter={() => setActive(myIndex)}
                  onClick={() => runItem(item)}
                >
                  <span className="palette-item-icon">
                    <MessageSquare size={16} />
                  </span>
                  <span className="palette-item-text">
                    <strong>{c.title}</strong>
                    <em>
                      {c.mode} · {timeAgo(c.lastMessageAt)}
                    </em>
                  </span>
                  {c.pinned ? <span className="palette-pin">Pinned</span> : null}
                </button>
              </div>
            );
          })}
          {loading && results.length === 0 ? <div className="palette-empty">Searching…</div> : null}
        </div>
        <div className="palette-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> navigate
          </span>
          <span>
            <kbd>↵</kbd> open
          </span>
          <span>
            <kbd>esc</kbd> close
          </span>
          <span className="palette-brand">
            <Command size={12} /> <BrandName /> command
          </span>
        </div>
      </div>
    </Modal>
  );
}
